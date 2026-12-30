import { buildDouyinVideoUrl, extractDouyinAwemeId, isLikelyDirectMediaUrl, normalizeLinkInput, normalizeRemoteImageUrl } from "./platform-links";
import { parseJsonish, runPersistentOpenCliBrowserAdapter, type OpenCliTimingOptions } from "./opencli-runtime";

const DOUYIN_ID_PATTERN = /^\d{16,20}$/;
const DOUYIN_TRUSTED_HOSTS = new Set([
  "douyin.com",
  "www.douyin.com",
  "m.douyin.com",
  "v.douyin.com",
  "iesdouyin.com",
  "www.iesdouyin.com",
  "m.iesdouyin.com"
]);
const IESDOUYIN_HOSTS = new Set(["iesdouyin.com", "www.iesdouyin.com", "m.iesdouyin.com"]);
const DOUYIN_MOBILE_SHARE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const DOUYIN_SHARE_IDENTITY_TIMEOUT_MS = 4_500;
const MAX_DOUYIN_SHARE_REDIRECTS = 6;

export type DouyinVideoIdentity = {
  url: string;
  title: string;
  authorName: string;
};

export type DouyinSingleVideoReference = {
  id: string;
  url: string;
  title: string;
  authorName: string;
  authorSecUid: string;
  coverUrl: string;
  mediaUrl: string;
};

function createDouyinAbortError() {
  const error = new Error("任务已停止");
  error.name = "AbortError";
  return error;
}

function parseTrustedDouyinUrl(input: string, base?: string): URL | null {
  try {
    const parsed = new URL(input, base);
    if (
      parsed.protocol !== "https:" ||
      parsed.port ||
      parsed.username ||
      parsed.password ||
      !DOUYIN_TRUSTED_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function extractShareAwemeId(input: string): string {
  const trimmed = input.trim();
  if (DOUYIN_ID_PATTERN.test(trimmed)) return trimmed;
  const direct = extractDouyinAwemeId(trimmed);
  if (DOUYIN_ID_PATTERN.test(direct)) return direct;
  const noteOrSlides = trimmed.match(/\/(?:share\/)?(?:note|slides)\/(\d{16,20})(?:[/?#]|$)/i)?.[1] || "";
  return DOUYIN_ID_PATTERN.test(noteOrSlides) ? noteOrSlides : "";
}

function parseDouyinShareIdentityFromHtml(html: string, expectedId: string): DouyinVideoIdentity | null {
  const match = html.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/);
  if (!match?.[1]) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const loaderData = (parsed as Record<string, unknown>).loaderData;
  if (!loaderData || typeof loaderData !== "object" || Array.isArray(loaderData)) return null;

  for (const entry of Object.values(loaderData as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const infoRes = (record.videoInfoRes ?? record.noteInfoRes) as Record<string, unknown> | undefined;
    const itemList = infoRes && typeof infoRes === "object" && Array.isArray(infoRes.item_list) ? infoRes.item_list : null;
    const item = itemList?.[0];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const itemRecord = item as Record<string, unknown>;
    const id = typeof itemRecord.aweme_id === "string" ? itemRecord.aweme_id.trim() : "";
    if (!DOUYIN_ID_PATTERN.test(id) || (expectedId && id !== expectedId)) return null;
    const author = itemRecord.author && typeof itemRecord.author === "object" && !Array.isArray(itemRecord.author)
      ? itemRecord.author as Record<string, unknown>
      : null;
    const authorName = typeof author?.nickname === "string" ? author.nickname.trim() : "";
    if (!authorName) return null;
    const title = typeof itemRecord.desc === "string" ? itemRecord.desc.replace(/\s+/g, " ").trim() : "";
    const url = buildDouyinVideoUrl(id);
    if (!url) return null;
    return { url, title, authorName };
  }
  return null;
}

/** Fast HTTP path via public mobile share SSR page; falls back to OpenCLI when unavailable. */
async function readDouyinShareIdentity(
  input: string,
  options: OpenCliTimingOptions = {}
): Promise<{ identity: DouyinVideoIdentity | null; awemeId: string }> {
  if (options.signal?.aborted) throw createDouyinAbortError();
  const target = normalizeLinkInput(input);
  let resolvedAwemeId = "";
  let currentUrl = "";

  if (DOUYIN_ID_PATTERN.test(target)) {
    resolvedAwemeId = target;
    currentUrl = `https://www.iesdouyin.com/share/video/${target}/`;
  } else {
    const parsed = parseTrustedDouyinUrl(target);
    if (!parsed) return { identity: null, awemeId: "" };
    resolvedAwemeId = extractShareAwemeId(parsed.href);
    currentUrl = resolvedAwemeId && !IESDOUYIN_HOSTS.has(parsed.hostname.toLowerCase())
      ? `https://www.iesdouyin.com/share/video/${resolvedAwemeId}/`
      : parsed.href;
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const timeout = setTimeout(() => controller.abort(), DOUYIN_SHARE_IDENTITY_TIMEOUT_MS);
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const visited = new Set<string>();
    for (let hop = 0; hop < MAX_DOUYIN_SHARE_REDIRECTS; hop += 1) {
      if (visited.has(currentUrl)) return { identity: null, awemeId: resolvedAwemeId };
      visited.add(currentUrl);
      const response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": DOUYIN_MOBILE_SHARE_UA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9"
        }
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get("location");
        if (!location) return { identity: null, awemeId: resolvedAwemeId };
        const redirected = parseTrustedDouyinUrl(location, currentUrl);
        if (!redirected) return { identity: null, awemeId: resolvedAwemeId };
        const hopId = extractShareAwemeId(redirected.href);
        if (hopId) {
          if (resolvedAwemeId && hopId !== resolvedAwemeId) return { identity: null, awemeId: resolvedAwemeId };
          resolvedAwemeId = hopId;
        }
        const host = redirected.hostname.toLowerCase();
        if (IESDOUYIN_HOSTS.has(host)) {
          currentUrl = redirected.href;
        } else if (resolvedAwemeId) {
          currentUrl = `https://www.iesdouyin.com/share/video/${resolvedAwemeId}/`;
        } else if (host === "v.douyin.com") {
          currentUrl = redirected.href;
        } else {
          return { identity: null, awemeId: resolvedAwemeId };
        }
        continue;
      }

      const currentHost = new URL(currentUrl).hostname.toLowerCase();
      if (!response.ok || !IESDOUYIN_HOSTS.has(currentHost)) {
        await response.body?.cancel().catch(() => undefined);
        return { identity: null, awemeId: resolvedAwemeId };
      }
      const html = await response.text();
      return {
        identity: parseDouyinShareIdentityFromHtml(html, resolvedAwemeId),
        awemeId: resolvedAwemeId
      };
    }
    return { identity: null, awemeId: resolvedAwemeId };
  } catch {
    if (options.signal?.aborted) throw createDouyinAbortError();
    return { identity: null, awemeId: resolvedAwemeId };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** Single-work reads only; account pagination and batch media prefetch keep their own paths. */
async function readDouyinDetail(
  input: string,
  options: OpenCliTimingOptions = {}
) {
  if (options.signal?.aborted) {
    throw createDouyinAbortError();
  }
  const target = normalizeLinkInput(input);
  if (!DOUYIN_ID_PATTERN.test(target)) {
    let parsed: URL;
    try { parsed = new URL(target); } catch { throw new Error("抖音详情读取需要单条作品链接或作品 ID。"); }
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password ||
      !["douyin.com", "www.douyin.com", "v.douyin.com", "iesdouyin.com", "www.iesdouyin.com"].includes(parsed.hostname)) {
      throw new Error("抖音详情读取只支持 HTTPS 抖音作品链接，请检查输入。");
    }
  }
  let raw: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const stdout = await runPersistentOpenCliBrowserAdapter(["douyin", "detail", target, "-f", "json"], {
        ...options, timeout: 45_000, timingStage: "douyin.detail.single"
      });
      raw = parseJsonish(stdout);
      break;
    } catch (error) {
      if (options.signal?.aborted || error instanceof Error && error.name === "AbortError") throw error;
      if (attempt === 0 && /EMPTY_RESULT|detail returned no data|未返回详情/i.test(error instanceof Error ? error.message : String(error))) {
        continue;
      }
      throw new Error(`抖音单条作品读取失败：${error instanceof Error ? error.message : String(error)}。请检查 Chrome 抖音登录状态及作品是否可访问。`, { cause: error });
    }
  }
  if (!Array.isArray(raw)) throw new Error("抖音详情返回了无效结果，请检查 OpenCLI 版本后重试。");
  const rows = raw;
  const row = rows.length === 1 && rows[0] && typeof rows[0] === "object" ? rows[0] as Record<string, unknown> : null;
  const id = row && typeof row.aweme_id === "string" ? row.aweme_id : "";
  const expectedId = extractDouyinAwemeId(target);
  if (!row || !DOUYIN_ID_PATTERN.test(id) || expectedId && id !== expectedId) {
    throw new Error("抖音详情返回的作品 ID 缺失或与输入不匹配，请检查链接后重试。");
  }
  return {
    row, id, url: buildDouyinVideoUrl(id),
    title: typeof row.desc === "string" ? row.desc.trim() : "",
    authorName: typeof row.author === "string" ? row.author.trim() : ""
  };
}

export async function getDouyinVideoIdentity(input: string, options: OpenCliTimingOptions = {}) {
  const share = await readDouyinShareIdentity(input, options);
  if (share.identity) return share.identity;
  const { url, title, authorName } = await readDouyinDetail(share.awemeId || input, options);
  return { url, title, authorName };
}

export async function getDouyinSingleVideoReference(
  input: string,
  options: OpenCliTimingOptions = {}
): Promise<DouyinSingleVideoReference> {
  const { row, id, url, title, authorName } = await readDouyinDetail(input, options);
  const mediaUrl = typeof row.play_url === "string" ? row.play_url.trim() : "";
  if (!mediaUrl && Array.isArray(row.images) && row.images.length) {
    throw new Error("这条抖音作品是图文图集，没有可转写的视频音轨，请提供视频作品链接。");
  }
  if (!mediaUrl || !isLikelyDirectMediaUrl(mediaUrl)) {
    throw new Error("抖音详情没有返回有效视频媒体地址，请确认作品可播放后重试。");
  }
  return {
    id, url, mediaUrl, title, authorName,
    authorSecUid: typeof row.author_sec_uid === "string" ? row.author_sec_uid.trim() : "",
    coverUrl: normalizeRemoteImageUrl(typeof row.cover === "string" ? row.cover : "")
  };
}
