import { apiJson, isLocalDirectRequest } from "@/lib/api-route";
import { NEWSNOW_URL, type NewsNowStatus } from "@/lib/newsnow";
import { readLimitedResponseText } from "@/lib/public-http-url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 3_000;
const MAX_PROBE_BYTES = 64 * 1024;
const globalNewsNowProbe = globalThis as typeof globalThis & {
  __newsNowProbeCache?: { expiresAt: number; value: NewsNowStatus } | null;
  __newsNowProbePending?: Promise<NewsNowStatus> | null;
};

async function probeNewsNow(signal: AbortSignal): Promise<NewsNowStatus> {
  const now = Date.now();
  const cached = globalNewsNowProbe.__newsNowProbeCache ?? null;
  if (cached && cached.expiresAt > now) return cached.value;
  if (globalNewsNowProbe.__newsNowProbePending) return globalNewsNowProbe.__newsNowProbePending;

  const task = (async (): Promise<NewsNowStatus> => {
    try {
      const response = await fetch(NEWSNOW_URL, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
      });
      const text = response.ok ? await readLimitedResponseText(response, MAX_PROBE_BYTES).catch(() => "") : "";
      if (!response.ok || !text.includes("NewsNow")) {
        return { available: false, message: "NewsNow 服务响应异常，请检查容器日志后重试。" };
      }
      return { available: true, message: "NewsNow 服务已连接" };
    } catch {
      // 健康检查将连接失败显式返回给页面，不替代资讯数据。
      return { available: false, message: "无法连接 NewsNow，请打开 Docker Desktop 并启动 NewsNow 容器后重试。" };
    }
  })().then((value) => {
    globalNewsNowProbe.__newsNowProbeCache = { expiresAt: Date.now() + CACHE_TTL_MS, value };
    return value;
  }).finally(() => {
    if (globalNewsNowProbe.__newsNowProbePending === task) {
      globalNewsNowProbe.__newsNowProbePending = null;
    }
  });

  globalNewsNowProbe.__newsNowProbePending = task;
  return task;
}

export async function GET(request: Request) {
  return apiJson(async (): Promise<NewsNowStatus> => {
    if (!isLocalDirectRequest(request)) {
      return { available: false, message: "NewsNow 仅支持在 Mac 本机页面访问。" };
    }
    return probeNewsNow(request.signal);
  }, { fallbackMessage: "检查 NewsNow 连接失败，请重试。" });
}
