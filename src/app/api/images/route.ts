import { getJob, isJobExecuting, listJobSummaries } from "@/lib/jobs";
import { z } from "zod";
import { apiJson, parseJsonBody } from "@/lib/api-route";
import { assertJobKindAllowedForAppMode } from "@/lib/app-mode";
import { mapWithConcurrency } from "@/lib/concurrency";
import { deleteImageRecords, getImageMetadata, getImageRecord, listImageRecords } from "@/lib/storage/images";
import { imageCanvasIdSchema, type ImageFile } from "@/lib/image-generation-types";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return apiJson(async () => {
    assertJobKindAllowedForAppMode("image-generation");
    const searchParams = new URL(request.url).searchParams;
    const rawDetailIds = searchParams.getAll("detailId").filter(Boolean);
    if (rawDetailIds.length > 0) {
      const detailIds = z.array(imageCanvasIdSchema).max(40).parse([...new Set(rawDetailIds)]);
      const refCache = new Map<string, Promise<ImageFile>>();
      const getRef = (refId: string) => {
        let pending = refCache.get(refId);
        if (!pending) {
          pending = getImageMetadata(refId);
          refCache.set(refId, pending);
        }
        return pending;
      };
      const items = (await mapWithConcurrency(detailIds, 8, async (id) => {
        const record = await getImageRecord(id);
        if (!record || record.deletedAt) return null;
        const references = await Promise.all(record.referenceIds.map(getRef));
        return { record, references };
      })).filter((item): item is { record: NonNullable<Awaited<ReturnType<typeof getImageRecord>>>; references: ImageFile[] } => Boolean(item));
      return { items };
    }
    const offset = z.coerce.number().int().min(0).parse(searchParams.get("offset") || 0);
    const canvasId = imageCanvasIdSchema.optional().parse(searchParams.get("canvasId") || undefined);
    const limit = z.coerce.number().int().min(1).max(100).parse(searchParams.get("limit") || 40);
    return listImageRecords(offset, limit, canvasId);
  }, { fallbackMessage: "读取生图历史失败" });
}

const deleteSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("delete"), id: imageCanvasIdSchema }),
  z.object({ action: z.literal("clear-failed") })
]);
export async function DELETE(request: Request) {
  return apiJson(async () => {
    assertJobKindAllowedForAppMode("image-generation");
    const input = await parseJsonBody(request, deleteSchema);
    if (input.action === "delete") {
      const job = await getJob(input.id).catch(() => null);
      if (isJobExecuting(input.id) || (job && (job.status === "running" || job.status === "queued"))) throw Object.assign(new Error("图片仍在生成，请等待完成或停止后再删除。"), { statusCode: 409 });
      return deleteImageRecords([input.id]);
    }
    const jobs = await listJobSummaries({ all: true });
    const failedJobIds = jobs
      .filter((job) => job.kind === "image-generation" && job.status === "failed" && !isJobExecuting(job.id))
      .map((job) => job.id);
    const records = await mapWithConcurrency(failedJobIds, 8, (jobId) => getImageRecord(jobId));
    const ids = records
      .filter((record): record is NonNullable<Awaited<ReturnType<typeof getImageRecord>>> => Boolean(record && !record.deletedAt && !record.images.length))
      .map((record) => record.id);
    return deleteImageRecords(ids);
  }, { fallbackMessage: "删除生图记录失败" });
}
