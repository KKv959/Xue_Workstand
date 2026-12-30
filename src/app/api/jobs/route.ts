import { apiJson, parseJsonBody } from "@/lib/api-route";
import { createJob, getJobReadErrors, getJobRecoveryErrors, listJobSummaryChanges } from "@/lib/jobs";
import { startJobSchema } from "@/lib/job-validation";
import { pendingJobCreations } from "@/lib/service-transition";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const response = await apiJson(async () => {
    const pendingCreations = pendingJobCreations();
    return {
      ...await listJobSummaryChanges(new URL(request.url).searchParams.get("cursor") || undefined),
      pendingCreations,
      readErrors: getJobReadErrors(),
      recoveryErrors: getJobRecoveryErrors()
    };
  }, {
    fallbackMessage: "读取任务失败",
    status: 500
  });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function POST(request: Request) {
  return apiJson(async () => {
    const input = await parseJsonBody(request, startJobSchema);
    if (input.kind === "engagement") delete input.checkpointId;
    const job = await createJob(input);
    return { job, jobId: job.id };
  }, {
    fallbackMessage: "创建任务失败"
  });
}
