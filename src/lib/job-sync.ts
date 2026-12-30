import type { JobKind, JobListItem, JobListResponse, JobRecord } from "./types";

const JOB_LIST_LIMIT = 80;

export function isRetiredJobKind(kind: JobKind) {
  return kind === "project-style" || kind === "image-cover" || kind === "hotspot-refresh";
}

export function isTerminalJob(job: Pick<JobRecord, "status">) {
  return job.status === "completed" || job.status === "failed" || job.status === "cancelled" || job.status === "interrupted";
}

export function isActiveJob(job: Pick<JobRecord, "status" | "recoveryError">) {
  return !job.recoveryError && (job.status === "queued" || job.status === "running");
}

export function applyJobListResponse(current: JobListItem[], response: JobListResponse) {
  if (!response.reset && response.jobs.length === 0 && response.removedJobIds.length === 0) {
    if (!response.recoveryErrors) return current;
    let recoveryChanged = false;
    const next = current.map((job) => {
      const nextRecoveryError = isTerminalJob(job) ? undefined : response.recoveryErrors?.[job.id];
      if (job.recoveryError === nextRecoveryError) return job;
      recoveryChanged = true;
      return { ...job, recoveryError: nextRecoveryError };
    });
    return recoveryChanged ? selectJobList(next) : current;
  }

  const removed = new Set(response.removedJobIds);
  const merged = new Map((response.reset ? [] : current).filter((job) => !removed.has(job.id)).map((job) => [job.id, job]));
  for (const job of response.jobs) merged.set(job.id, job);
  return selectJobList([...merged.values()].map((job) => {
    if (!response.recoveryErrors) return job;
    const nextRecoveryError = isTerminalJob(job) ? undefined : response.recoveryErrors[job.id];
    return job.recoveryError === nextRecoveryError ? job : { ...job, recoveryError: nextRecoveryError };
  }));
}

export function selectJobList(jobs: JobListItem[]) {
  let recentCount = 0;
  return [...jobs]
    .sort((left, right) => +new Date(right.updatedAt) - +new Date(left.updatedAt))
    .filter((job) => isActiveJob(job) || recentCount++ < JOB_LIST_LIMIT);
}
