"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import type { FeedbackInput } from "./FeedbackProvider";
import { useFeedback } from "./FeedbackProvider";
import {
  invalidateImageRecordsCache,
  cancelJob,
  getJob,
  getJobs,
  invalidateDouyinHotlistCache,
  invalidateDraftsCache,
  invalidateEngagementRecordsCache,
  invalidateGrossMarginLibraryCache,
  invalidateHotspotRadarCache,
  retryJob as retryJobRequest,
  startJob
} from "@/lib/client";
import { invalidateTranscriptCache } from "@/lib/transcript-cache";
import { invalidateAccountDetail } from "@/lib/detail-cache";
import { formatJobErrorMessage } from "@/lib/job-messages";
import { defaultJobHref, getJobResultHref } from "@/lib/job-links";
import { applyJobListResponse, isActiveJob, isTerminalJob } from "@/lib/job-sync";
import type { JobKind, JobListItem, JobRecord, JobStartInput } from "@/lib/types";
import { invalidateLibraryOverviewCache, useLibrary } from "./LibraryProvider";

type TaskContextValue = {
  jobs: JobRecord[];
  activeJobs: JobRecord[];
  recentJobs: JobRecord[];
  loading: boolean;
  error: string;
  refreshJobs: () => Promise<void>;
  startTask: (input: JobStartInput) => Promise<JobRecord>;
  cancelTask: (jobId: string) => Promise<JobRecord>;
  retryTask: (jobId: string) => Promise<JobRecord>;
};

const TaskContext = createContext<TaskContextValue | null>(null);
const NOTIFIED_STORAGE_KEY = "style-workbench-notified-jobs";
const WATCHED_STORAGE_KEY = "style-workbench-watched-jobs";
const ACTIVE_JOB_POLL_INTERVAL_MS = 1500;
const ACTIVE_JOB_POLL_MAX_INTERVAL_MS = 5000;
const INITIAL_TASK_REFRESH_DELAY_MS = 1600;
const ROUTE_TASK_REFRESH_DELAY_MS = 800;
const FOCUS_TASK_REFRESH_COOLDOWN_MS = 15_000;

export function TaskProvider({ children, allowedKinds }: { children: React.ReactNode; allowedKinds?: JobKind[] }) {
  const pathname = usePathname();
  const { refresh, loading: libraryLoading } = useLibrary();
  const { notify } = useFeedback();
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [operationError, setOperationError] = useState("");
  const [readError, setReadError] = useState("");
  const jobsRef = useRef<JobRecord[]>([]);
  const cursorRef = useRef<string | undefined>(undefined);
  const firstLoadRef = useRef(true);
  const didInitialLoadRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const lastPollRttMsRef = useRef(0);
  const hasActiveJobsRef = useRef(false);
  const mountedAtRef = useRef(Date.now());
  const fullJobCacheRef = useRef<Map<string, JobRecord>>(new Map());
  const initialFailureShownRef = useRef(false);
  const notifiedRef = useRef<Set<string>>(new Set());
  const watchedRef = useRef<Set<string>>(new Set());
  const pendingRefreshRef = useRef(false);
  const pathnameRef = useRef(pathname);
  const previousStatusRef = useRef<Map<string, JobRecord["status"]>>(new Map());
  const previousDataRevisionRef = useRef<Map<string, number>>(new Map());
  const refreshPromiseRef = useRef<Promise<void> | null>(null);
  const hydrationErrorsRef = useRef<Map<string, string>>(new Map());
  const allowedKindKey = allowedKinds?.join("|") || "";

  useEffect(() => {
    notifiedRef.current = readNotifiedJobIds();
    watchedRef.current = readWatchedJobIds();
  }, []);

  useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);

  const refreshJobsInternal = useCallback(async (options: { queueIfBusy?: boolean } = {}) => {
    if (refreshPromiseRef.current) {
      if (options.queueIfBusy) {
        pendingRefreshRef.current = true;
      }
      return refreshPromiseRef.current;
    }

    didInitialLoadRef.current = true;
    const run = async (): Promise<void> => {
      const startedAt = Date.now();
      lastRefreshAtRef.current = startedAt;
      try {
        const data = await getJobs(cursorRef.current);
        lastPollRttMsRef.current = Date.now() - startedAt;
        cursorRef.current = data.cursor;
        const previousJobs = jobsRef.current;
        const summaries = applyJobListResponse(previousJobs, data);
        let cacheOrErrorChanged = false;
        for (const removedJobId of data.removedJobIds) {
          if (fullJobCacheRef.current.delete(removedJobId)) cacheOrErrorChanged = true;
          if (hydrationErrorsRef.current.delete(removedJobId)) cacheOrErrorChanged = true;
        }
        const hydratedAny = await hydrateTrackedJobs(
          summaries,
          previousStatusRef.current,
          fullJobCacheRef.current,
          hydrationErrorsRef.current,
          pathnameRef.current
        );
        pruneFullJobCache(fullJobCacheRef.current, summaries);

        const nextReadError = (data.readErrors || []).join("\n");
        const canReusePrevious =
          !firstLoadRef.current
          && summaries === previousJobs
          && !cacheOrErrorChanged
          && !hydratedAny;

        const mergedJobs = canReusePrevious
          ? previousJobs
          : mergeJobSummaries(
              summaries,
              fullJobCacheRef.current,
              hydrationErrorsRef.current,
              pathnameRef.current,
              previousJobs
            ).filter((job) => !allowedKindKey || allowedKindKey.split("|").includes(job.kind));

        const listChanged =
          mergedJobs !== previousJobs
          && (
            mergedJobs.length !== previousJobs.length
            || mergedJobs.some((item, index) => item !== previousJobs[index])
          );

        if (listChanged) {
          jobsRef.current = mergedJobs;
          setJobs(mergedJobs);
        }
        setReadError((current) => (current === nextReadError ? current : nextReadError));
        handleJobDataSync(
          listChanged ? mergedJobs : previousJobs,
          firstLoadRef.current,
          previousStatusRef.current,
          previousDataRevisionRef.current,
          refresh,
          mountedAtRef.current
        );
        handleJobNotifications(
          listChanged ? mergedJobs : previousJobs,
          firstLoadRef.current,
          notifiedRef.current,
          previousStatusRef.current,
          notify,
          initialFailureShownRef,
          watchedRef.current
        );
        firstLoadRef.current = false;
        lastRefreshAtRef.current = Date.now();
      } catch (err) {
        setReadError(err instanceof Error ? err.message : "读取任务状态失败");
      } finally {
        setLoading(false);
      }

      if (pendingRefreshRef.current) {
        pendingRefreshRef.current = false;
        return run();
      }
    };

    refreshPromiseRef.current = run().finally(() => {
      refreshPromiseRef.current = null;
    });
    return refreshPromiseRef.current;
  }, [allowedKindKey, notify, refresh]);

  const refreshJobs = useCallback(() => refreshJobsInternal({ queueIfBusy: false }), [refreshJobsInternal]);

  useEffect(() => {
    const previousPathname = pathnameRef.current;
    pathnameRef.current = pathname;
    setJobs((current) => {
      if (!current.length) return current;
      const merged = mergeJobSummaries(current, fullJobCacheRef.current, hydrationErrorsRef.current, pathname, current);
      const changed = merged.some((item, index) => item !== current[index]);
      return changed ? merged : current;
    });
    if (previousPathname === pathname || firstLoadRef.current) return;

    const needsResultHydration = jobsRef.current.some((job, index) =>
      shouldHydrateJob(
        job as JobListItem,
        index,
        previousStatusRef.current,
        fullJobCacheRef.current,
        pathname
      )
    );
    if (!needsResultHydration) return;

    const timeoutId = window.setTimeout(() => {
      void refreshJobs();
    }, ROUTE_TASK_REFRESH_DELAY_MS);
    return () => window.clearTimeout(timeoutId);
  }, [pathname, refreshJobs]);

  useEffect(() => {
    if (libraryLoading || didInitialLoadRef.current) return;
    const timeoutId = window.setTimeout(() => {
      if (didInitialLoadRef.current) return;
      didInitialLoadRef.current = true;
      void refreshJobs();
    }, INITIAL_TASK_REFRESH_DELAY_MS);
    return () => window.clearTimeout(timeoutId);
  }, [refreshJobs, libraryLoading]);

  useEffect(() => {
    const maybeRefresh = () => {
      const now = Date.now();
      if (refreshPromiseRef.current) return;
      if (!hasActiveJobsRef.current && lastRefreshAtRef.current > 0 && now - lastRefreshAtRef.current < FOCUS_TASK_REFRESH_COOLDOWN_MS) {
        return;
      }
      if (hasActiveJobsRef.current && lastRefreshAtRef.current > 0 && now - lastRefreshAtRef.current < ACTIVE_JOB_POLL_INTERVAL_MS) {
        return;
      }
      void refreshJobs();
    };
    const onFocus = () => {
      if (document.visibilityState === "visible") maybeRefresh();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") maybeRefresh();
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshJobs]);

  const activeJobs = useMemo(
    () => jobs.filter(isActiveJob),
    [jobs]
  );
  const hasActiveJobs = activeJobs.length > 0;
  hasActiveJobsRef.current = hasActiveJobs;

  // Active jobs continue running in the server process, so keep polling while visible until they settle.
  useEffect(() => {
    if (!hasActiveJobs) return;

    let stopped = false;
    let timeoutId: number | undefined;

    const scheduleNext = () => {
      if (stopped || document.visibilityState !== "visible") return;
      const adaptiveDelay = Math.max(
        ACTIVE_JOB_POLL_INTERVAL_MS,
        Math.min(ACTIVE_JOB_POLL_MAX_INTERVAL_MS, Math.round(lastPollRttMsRef.current * 2))
      );
      timeoutId = window.setTimeout(() => {
        timeoutId = undefined;
        void poll();
      }, adaptiveDelay);
    };

    const poll = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        await refreshJobs();
      } finally {
        scheduleNext();
      }
    };

    const onVisibility = () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        if (timeoutId === undefined) scheduleNext();
      } else if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState === "visible") scheduleNext();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [hasActiveJobs, refreshJobs]);

  const startTask = useCallback(
    async (input: JobStartInput) => {
      try {
        const result = await startJob(input);
        watchedRef.current.add(result.job.id);
        persistWatchedJobIds(watchedRef.current);
        setOperationError("");
        await refreshJobsInternal({ queueIfBusy: true });
        return result.job;
      } catch (err) {
        setOperationError(err instanceof Error ? err.message : "启动后台任务失败");
        throw err;
      }
    },
    [refreshJobsInternal]
  );

  const cancelTask = useCallback(async (jobId: string) => {
    try {
      const result = await cancelJob(jobId);
      setOperationError("");
      await refreshJobsInternal({ queueIfBusy: true });
      return result.job;
    } catch (err) {
      setOperationError(err instanceof Error ? err.message : "停止后台任务失败");
      throw err;
    }
  }, [refreshJobsInternal]);

  const retryTask = useCallback(async (jobId: string) => {
    try {
      const result = await retryJobRequest(jobId);
      watchedRef.current.add(result.job.id);
      persistWatchedJobIds(watchedRef.current);
      setOperationError("");
      await refreshJobsInternal({ queueIfBusy: true });
      return result.job;
    } catch (err) {
      setOperationError(err instanceof Error ? err.message : "重试后台任务失败");
      throw err;
    }
  }, [refreshJobsInternal]);

  const value = useMemo(
    () => ({
      jobs,
      activeJobs,
      recentJobs: jobs.slice(0, 12),
      loading,
      error: operationError || readError,
      refreshJobs,
      startTask,
      cancelTask,
      retryTask
    }),
    [activeJobs, cancelTask, jobs, loading, operationError, readError, refreshJobs, retryTask, startTask]
  );

  return (
    <TaskContext.Provider value={value}>
      {children}
    </TaskContext.Provider>
  );
}

export function useTasks() {
  const context = useContext(TaskContext);
  if (!context) throw new Error("useTasks must be used inside TaskProvider");
  return context;
}

export function useOptionalTasks() {
  return useContext(TaskContext);
}

type UseScopedTasksOptions = {
  href?: string;
  kinds?: JobKind[];
};

export function useScopedTasks(options: UseScopedTasksOptions = {}) {
  const context = useContext(TaskContext);
  const kindKey = options.kinds?.join("|") || "";
  const kindSet = useMemo(() => (kindKey ? new Set(kindKey.split("|") as JobKind[]) : null), [kindKey]);
  const scopedJobs = useMemo(
    () => (context?.jobs ?? []).filter((job) => isJobInScope(job, options.href, kindSet)),
    [context?.jobs, kindSet, options.href]
  );

  const scopedContext = useMemo(() => {
    if (!context) return null;
    const activeJobs = scopedJobs.filter((job) => isActiveJob(job));
    return {
      jobs: scopedJobs,
      activeJobs,
      recentJobs: scopedJobs.slice(0, 12),
      loading: context.loading,
      error: context.error,
      refreshJobs: context.refreshJobs,
      startTask: context.startTask,
      cancelTask: context.cancelTask,
      retryTask: context.retryTask
    };
  }, [context, scopedJobs]);

  if (!scopedContext) throw new Error("useScopedTasks must be used inside TaskProvider");
  return scopedContext;
}

function handleJobDataSync(
  jobs: JobRecord[],
  isFirstLoad: boolean,
  previousStatus: Map<string, JobRecord["status"]>,
  previousDataRevision: Map<string, number>,
  refreshLibrary: (options?: { force?: boolean }) => Promise<void>,
  mountedAt: number
) {
  let libraryChanged = false;
  const nextDataRevision = new Map<string, number>();

  for (const job of jobs) {
    const dataRevision = job.dataRevision || 0;
    nextDataRevision.set(job.id, dataRevision);
    // 历史完成任务只建立基线；挂载后完成/分批落盘的任务仍同步，覆盖首屏读取期间的竞态。
    const dataChanged = !isFirstLoad && dataRevision > (previousDataRevision.get(job.id) || 0);
    const becameCompleted = !isFirstLoad && job.status === "completed" && previousStatus.get(job.id) !== "completed";
    const changedDuringInitialLoad = isFirstLoad && +new Date(job.updatedAt) >= mountedAt && (dataRevision > 0 || job.status === "completed");
    if (!dataChanged && !becameCompleted && !changedDuringInitialLoad) continue;
    libraryChanged = invalidateJobClientCaches(job) || libraryChanged;
  }

  previousDataRevision.clear();
  nextDataRevision.forEach((revision, jobId) => previousDataRevision.set(jobId, revision));
  if (libraryChanged) {
    invalidateLibraryOverviewCache();
    void refreshLibrary({ force: false });
  }
}

function invalidateJobClientCaches(job: JobRecord) {
  if (job.kind === "image-generation") invalidateImageRecordsCache();
  if (job.dataChange?.resource === "douyin-hotlist" || job.kind === "hotlist-refresh") {
    invalidateDouyinHotlistCache();
  }
  if (job.dataChange?.resource === "gross-margin" || job.kind === "gross-margin-refresh") {
    invalidateGrossMarginLibraryCache();
  }
  if (job.kind === "hotspot-refresh") invalidateHotspotRadarCache();
  if (job.kind === "write-copy") invalidateDraftsCache();
  if (job.kind === "engagement") {
    invalidateEngagementRecordsCache();
    if (job.scope?.draftId) invalidateDraftsCache();
  }

  const updatesAccount =
    job.dataChange?.resource === "library-account" ||
    job.kind === "account-style" ||
    job.kind === "transcribe-video" ||
    job.kind === "batch-transcribe" ||
    job.kind === "collect-account";
  if (updatesAccount) {
    const platform = job.scope?.platform;
    const accountId = job.dataChange?.accountId || job.scope?.accountId;
    invalidateTranscriptCache(platform, accountId, job.kind === "transcribe-video" ? job.scope?.videoId : undefined);
    if (platform && accountId) invalidateAccountDetail(platform, accountId);
    else invalidateAccountDetail();
  }

  return updatesAccount || job.kind === "write-copy" || job.kind === "engagement";
}

function handleJobNotifications(
  jobs: JobRecord[],
  isFirstLoad: boolean,
  notified: Set<string>,
  previousStatus: Map<string, JobRecord["status"]>,
  notify: (input: FeedbackInput) => void,
  initialFailureShown: React.MutableRefObject<boolean>,
  watched: Set<string>
) {
  const nextStatus = new Map<string, JobRecord["status"]>();

  for (const job of jobs) {
    nextStatus.set(job.id, job.status);
    if (isFirstLoad) {
      const watchedTerminalJob = isTerminalJob(job) && watched.has(job.id) && !notified.has(job.id);
      if (watchedTerminalJob) {
        notifyJob(job, notify);
      } else if (
        job.status === "failed" &&
        isRecentJob(job) &&
        !notified.has(job.id) &&
        !initialFailureShown.current
      ) {
        initialFailureShown.current = true;
        notifyJob(job, notify);
      }
      if (isTerminalJob(job)) {
        notified.add(job.id);
        watched.delete(job.id);
      }
      continue;
    }

    const previous = previousStatus.get(job.id);
    const becameTerminal = isTerminalJob(job) && previous !== job.status;
    if (!becameTerminal || notified.has(job.id)) continue;

    notified.add(job.id);
    persistNotifiedJobIds(notified);
    watched.delete(job.id);
    persistWatchedJobIds(watched);
    notifyJob(job, notify);
  }

  previousStatus.clear();
  nextStatus.forEach((status, jobId) => previousStatus.set(jobId, status));
  if (isFirstLoad) {
    persistNotifiedJobIds(notified);
    persistWatchedJobIds(watched);
  }
}

function isRecentJob(job: Pick<JobRecord, "completedAt" | "updatedAt" | "createdAt">) {
  const time = Date.parse(job.completedAt || job.updatedAt || job.createdAt);
  return Number.isFinite(time) && Date.now() - time < 15 * 60 * 1000;
}

async function hydrateTrackedJobs(
  jobs: JobListItem[],
  previousStatus: Map<string, JobRecord["status"]>,
  cache: Map<string, JobRecord>,
  hydrationErrors: Map<string, string>,
  pathname: string
): Promise<boolean> {
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  const jobIds = jobs
    .filter((job, index) => shouldHydrateJob(job, index, previousStatus, cache, pathname))
    .map((job) => job.id);
  if (!jobIds.length) return false;

  let changed = false;
  const fullJobs = await Promise.all(
    [...new Set(jobIds)].map(async (jobId) => {
      try {
        const job = (await getJob(jobId)).job;
        if (hydrationErrors.delete(jobId)) changed = true;
        return job;
      } catch (err) {
        const summary = jobsById.get(jobId);
        if (summary && shouldExposeHydrationError(summary)) {
          const formatted = formatHydrationError(err);
          if (hydrationErrors.get(jobId) !== formatted) {
            hydrationErrors.set(jobId, formatted);
            changed = true;
          }
        }
        return null;
      }
    })
  );

  for (const job of fullJobs) {
    if (job) {
      cache.set(job.id, job);
      changed = true;
    }
  }
  return changed;
}

function shouldHydrateJob(
  job: JobListItem,
  index: number,
  previousStatus: Map<string, JobRecord["status"]>,
  cache: Map<string, JobRecord>,
  pathname: string
) {
  if (job.kind === "image-generation") return false;
  const relevantToCurrentPage = isJobRelevantToHref(job, pathname);
  const needsFullJob = Boolean(job.hasResult || job.hasPartialText);
  if (isActiveJob(job)) return relevantToCurrentPage && needsFullJob;
  if (!isTerminalJob(job)) return false;
  if (!relevantToCurrentPage || !needsFullJob) return false;
  const previous = previousStatus.get(job.id);
  if (previous && previous !== job.status) return true;
  const cachedJob = cache.get(job.id);
  if (cachedJob?.status === job.status && (cachedJob.dataRevision || 0) >= (job.dataRevision || 0) && (!job.hasResult || typeof cachedJob.result !== "undefined")) return false;
  return index < 12 && isRecentJob(job);
}

function shouldExposeHydrationError(job: JobListItem) {
  return isTerminalJob(job) && Boolean(job.hasResult);
}

function formatHydrationError(err: unknown) {
  const message = err instanceof Error ? err.message : "";
  return `任务已结束，但读取生成结果失败${message ? `：${formatJobErrorMessage(message)}。` : "。"}请刷新任务中心后重试。`;
}

function isJobRelevantToHref(job: Pick<JobRecord, "kind" | "href" | "resultRef">, targetHref: string) {
  const relevantHref = job.resultRef?.href || job.href || defaultJobHref(job.kind);
  if (!relevantHref) return false;
  const jobPath = relevantHref.split("?")[0] || "/";
  const targetPath = targetHref.split("?")[0] || "/";
  if (jobPath === "/") return targetPath === "/";
  return targetPath === jobPath || targetPath.startsWith(`${jobPath}/`);
}

function isJobInScope(job: JobListItem, href: string | undefined, kinds: Set<JobKind> | null) {
  if (kinds && !kinds.has(job.kind)) return false;
  if (href && !isJobRelevantToHref(job, href)) return false;
  return true;
}

function mergeJobSummaries(
  jobs: JobListItem[],
  cache: Map<string, JobRecord>,
  hydrationErrors: Map<string, string>,
  pathname: string,
  previousJobs: JobRecord[] = []
) {
  const previousById = new Map(previousJobs.map((job) => [job.id, job]));
  return jobs.map((job) => {
    const prev = previousById.get(job.id);
    // Keep the stored status intact; pages treat a recovery failure as interrupted.
    if (job.recoveryError) job = { ...job, status: "interrupted", error: job.recoveryError, message: job.recoveryError };
    const hydrationError = hydrationErrors.get(job.id);
    const fullJob = cache.get(job.id);
    if (fullJob) {
      const mergedJob = { ...fullJob, ...job,
        ...(job.hasResult && (job.dataRevision || 0) > (fullJob.dataRevision || 0) ? { result: undefined } : {}) };
      const finalJob = hydrationError ? { ...mergedJob, error: hydrationError, message: hydrationError } : mergedJob;
      return prev && isSameMergedJob(prev, finalJob) ? prev : finalJob;
    }
    if (isJobRelevantToHref(job, pathname)) {
      const finalJob = hydrationError ? { ...job, error: hydrationError, message: hydrationError } : job;
      return prev && isSameMergedJob(prev, finalJob) ? prev : finalJob;
    }
    if (prev && prev.partialText === undefined && prev.result === undefined && isSameMergedJob(prev, job)) {
      return prev;
    }
    return { ...job, partialText: undefined, result: undefined };
  });
}

function isSameMergedJob(left: JobRecord, right: JobRecord) {
  return left.id === right.id
    && left.status === right.status
    && left.updatedAt === right.updatedAt
    && left.stage === right.stage
    && left.progress === right.progress
    && left.message === right.message
    && left.error === right.error
    && left.recoveryError === right.recoveryError
    && left.dataRevision === right.dataRevision
    && left.partialText === right.partialText
    && left.result === right.result;
}

function pruneFullJobCache(cache: Map<string, JobRecord>, jobs: JobListItem[]) {
  const keepIds = new Set(jobs.slice(0, 20).map((job) => job.id));
  for (const jobId of cache.keys()) {
    if (!keepIds.has(jobId)) cache.delete(jobId);
  }
}

function notifyJob(job: JobRecord, notify: (input: FeedbackInput) => void) {
  if (job.status === "cancelled") return;
  const hydrationFailed = job.status === "completed" && Boolean(job.error) && Boolean((job as { hasResult?: boolean }).hasResult);
  const failed = job.status === "failed" || hydrationFailed;
  const interrupted = job.status === "interrupted" || Boolean(job.recoveryError);
  const partialFailure = !failed && hasPartialRefreshFailure(job);
  const usedRelay = resultUsedRelay(job.result) || /中转|兜底|备用模型/i.test(job.message || job.error || job.recoveryError || "");
  const resultHref = getJobResultHref(job);
  notify({
    tone: failed ? "error" : interrupted || partialFailure || usedRelay ? "warning" : "success",
    title: hydrationFailed ? "任务结果同步失败" : failed ? `${job.title}失败` : interrupted ? `${job.title}已中断` : partialFailure ? `${job.title}部分完成` : `${job.title}完成`,
    message: failed || interrupted ? formatJobErrorMessage(job.recoveryError || job.error || job.message) : job.message,
    durationMs: failed || interrupted || partialFailure ? 15000 : resultHref ? 10000 : 5000,
    action:
      resultHref
        ? {
            label: job.resultRef?.label || (failed ? "查看任务" : "查看结果"),
            href: resultHref
          }
        : undefined
  });
}

function resultUsedRelay(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.fallback === true) return true;
  if (typeof record.fallbackReason === "string" && /中转|兜底|备用模型/i.test(record.fallbackReason)) return true;
  return Array.isArray(record.results) && record.results.some(resultUsedRelay);
}

function hasPartialRefreshFailure(job: JobRecord) {
  if (job.kind !== "hotlist-refresh" || job.status !== "completed" || !job.result || typeof job.result !== "object") return false;
  const refresh = (job.result as { refresh?: { failed?: unknown } }).refresh;
  return typeof refresh?.failed === "number" && refresh.failed > 0;
}

function readNotifiedJobIds() {
  if (typeof window === "undefined") return new Set<string>();
  try {
    const parsed = JSON.parse(window.localStorage.getItem(NOTIFIED_STORAGE_KEY) || "[]") as string[];
    return new Set(parsed.filter(Boolean));
  } catch {
    return new Set<string>();
  }
}

function persistNotifiedJobIds(ids: Set<string>) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(NOTIFIED_STORAGE_KEY, JSON.stringify([...ids].slice(-80)));
}

function readWatchedJobIds() {
  if (typeof window === "undefined") return new Set<string>();
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(WATCHED_STORAGE_KEY) || "[]") as string[];
    return new Set(parsed.filter(Boolean));
  } catch {
    return new Set<string>();
  }
}

function persistWatchedJobIds(ids: Set<string>) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(WATCHED_STORAGE_KEY, JSON.stringify([...ids].slice(-20)));
}
