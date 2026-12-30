import { apiJson } from "@/lib/api-route";
import { assertJobKindAllowedForAppMode } from "@/lib/app-mode";
import { mapWithConcurrency } from "@/lib/concurrency";
import { detectImageFormat, saveImageFile } from "@/lib/storage/images";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return apiJson(async () => {
    assertJobKindAllowedForAppMode("image-generation");
    const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > 61 * 1024 * 1024) throw bad("参考图合计不能超过 60MB。");
    const form = await request.formData();
    const files = form.getAll("files");
    if (!files.length || files.length > 6) throw bad("请上传 1 至 6 张参考图。");
    let totalBytes = 0;
    const fileItems: File[] = [];
    for (const file of files) {
      if (!(file instanceof File) || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw bad("参考图仅支持 PNG、JPEG 或 WebP。");
      if (!file.size || file.size > 10 * 1024 * 1024) throw bad("每张参考图需小于 10MB，且不能为空。");
      totalBytes += file.size;
      if (totalBytes > 60 * 1024 * 1024) throw bad("参考图合计不能超过 60MB。");
      fileItems.push(file);
    }
    const validated = await mapWithConcurrency(fileItems, 3, async (file) => {
      const bytes = Buffer.from(await file.arrayBuffer());
      detectImageFormat(bytes);
      return { bytes, name: file.name };
    }, { stopOnError: true });
    const references = await mapWithConcurrency(validated, 3, (file) => saveImageFile(file.bytes, file.name), { stopOnError: true });
    return { references };
  }, { fallbackMessage: "上传参考图失败，请重新选择图片" });
}
