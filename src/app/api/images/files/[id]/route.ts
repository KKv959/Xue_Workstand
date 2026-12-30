import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { apiError } from "@/lib/api-route";
import { assertJobKindAllowedForAppMode } from "@/lib/app-mode";
import { getImageFileLocation } from "@/lib/storage/images";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertJobKindAllowedForAppMode("image-generation");
    const { id } = await context.params;
    const { image, filePath, size, etag, contentType } = await getImageFileLocation(id);
    const download = new URL(request.url).searchParams.get("download") === "1";
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(size),
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${image.id}.${image.format}"`
    };
    if (!download && request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    const stream = createReadStream(filePath);
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers });
  } catch (error) { return apiError(error, { fallbackMessage: "读取图片失败" }); }
}
