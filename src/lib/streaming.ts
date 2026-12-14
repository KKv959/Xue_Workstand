export type StreamEvent =
  | { type: "stage"; stage: string; message: string; progress?: number; jobId?: string }
  | { type: "context"; data: unknown }
  | { type: "delta"; delta: string }
  | { type: "batch-start"; variants: unknown[]; preparationFailures: unknown[] }
  | { type: "variant-delta"; styleKey: string; delta: string }
  | { type: "variant-done"; styleKey: string; data: unknown }
  | { type: "variant-error"; styleKey: string; failure: unknown }
  | { type: "result"; data: unknown }
  | { type: "error"; message: string }
  | { type: "done" };

const encoder = new TextEncoder();
const HEARTBEAT_CHUNK = encoder.encode("\n");
const STREAM_HEARTBEAT_INTERVAL_MS = 15_000;

function encodeEvent(event: StreamEvent) {
  return encoder.encode(`${JSON.stringify(event)}\n`);
}

export function createNdjsonStream(
  handler: (emit: (event: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
  options: { signal?: AbortSignal; heartbeatMs?: number } = {}
) {
  const abortController = new AbortController();
  const abortFromRequest = () => abortController.abort();

  if (options.signal?.aborted) {
    abortController.abort();
  } else {
    options.signal?.addEventListener("abort", abortFromRequest, { once: true });
  }

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed || abortController.signal.aborted) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
          abortController.abort();
        }
      };
      const emit = (event: StreamEvent) => {
        safeEnqueue(encodeEvent(event));
      };
      const heartbeatMs = options.heartbeatMs ?? STREAM_HEARTBEAT_INTERVAL_MS;
      const heartbeatTimer = heartbeatMs > 0
        ? setInterval(() => safeEnqueue(HEARTBEAT_CHUNK), heartbeatMs)
        : null;
      heartbeatTimer?.unref?.();

      try {
        await handler(emit, abortController.signal);
        if (!closed && !abortController.signal.aborted) {
          emit({ type: "done" });
        }
      } catch (error) {
        if (!closed && !abortController.signal.aborted) {
          emit({
            type: "error",
            message: error instanceof Error ? error.message : "请求处理失败"
          });
        }
      } finally {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        closed = true;
        options.signal?.removeEventListener("abort", abortFromRequest);
        try {
          controller.close();
        } catch {
          // The consumer may have already cancelled the stream.
        }
      }
    },
    cancel() {
      abortController.abort();
      options.signal?.removeEventListener("abort", abortFromRequest);
    }
  });
}
