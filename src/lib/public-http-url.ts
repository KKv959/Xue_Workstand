import { promises as dns } from "dns";
import { isIP } from "net";
import { createWriteStream, promises as fs } from "fs";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import { Agent, request } from "undici";

const DEFAULT_MAX_MEDIA_BYTES = 512 * 1024 * 1024;
const CROSS_ORIGIN_SENSITIVE_HEADERS = new Set(["authorization", "cookie", "origin", "referer"]);

function stripCrossOriginHeaders(headers: Record<string, string> | undefined) {
  if (!headers) return undefined;
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!CROSS_ORIGIN_SENSITIVE_HEADERS.has(key.toLowerCase())) filtered[key] = value;
  }
  return filtered;
}

export async function downloadPublicHttpMedia(
  value: string,
  target: string,
  options: { signal?: AbortSignal; headers?: Record<string, string>; maxBytes?: number } = {}
) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_MEDIA_BYTES;
  const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000), ...(options.signal ? [options.signal] : [])]);
  let url = value;
  let headers = options.headers;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    signal.throwIfAborted();
    const addresses = await assertPublicHttpUrl(url);
    const address = addresses[0];
    const dispatcher = new Agent({ connect: { lookup: (_host, lookupOptions, callback) => {
      if (lookupOptions.all) callback(null, addresses);
      else callback(null, address.address, address.family);
    } } });
    try {
      const response = await request(url, { dispatcher, signal, headers });
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.body.destroy();
        const location = Array.isArray(response.headers.location) ? response.headers.location[0] : response.headers.location;
        if (!location || redirects === 5) throw new Error("媒体链接重定向过多或缺少目标地址。");
        const nextUrl = new URL(location, url);
        if (nextUrl.origin !== new URL(url).origin) headers = stripCrossOriginHeaders(headers);
        url = nextUrl.href;
        continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.body.destroy();
        throw new Error(`媒体下载失败（HTTP ${response.statusCode}），请刷新媒体地址后重试。`);
      }
      const contentLength = Number(Array.isArray(response.headers["content-length"]) ? response.headers["content-length"][0] : response.headers["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        response.body.destroy();
        throw new Error("远程媒体体积超过允许上限，已停止下载。");
      }
      let downloaded = 0;
      const limiter = new Transform({
        transform(chunk, _encoding, callback) {
          downloaded += chunk.length;
          if (downloaded > maxBytes) {
            callback(new Error("远程媒体体积超过允许上限，已停止下载。"));
            return;
          }
          callback(null, chunk);
        }
      });
      try {
        await pipeline(response.body, limiter, createWriteStream(target, { flags: "wx" }), { signal });
      } catch (error) {
        await fs.rm(target, { force: true }).catch(() => undefined);
        throw error;
      }
      return;
    } finally {
      await dispatcher.close();
    }
  }
}

export async function assertPublicHttpUrl(value: string) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw Object.assign(new Error("媒体链接格式不正确。"), { statusCode: 400 });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw Object.assign(new Error("远程媒体只支持 HTTP/HTTPS 链接。"), { statusCode: 400 });
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || parsed.username || parsed.password) {
    throw Object.assign(new Error("远程媒体不能指向本机或内网地址，也不能包含登录凭据。"), { statusCode: 400 });
  }
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw Object.assign(new Error("远程媒体不能指向本机或内网地址。"), { statusCode: 400 });
  }
  return addresses;
}

export async function readLimitedResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw Object.assign(new Error("远程响应体积超过允许上限。"), { statusCode: 413 });
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw Object.assign(new Error("远程响应体积超过允许上限。"), { statusCode: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

export async function readLimitedResponseBuffer(response: Response, maxBytes: number, tooLargeMessage = "远程文件体积超过允许上限。"): Promise<Buffer> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw Object.assign(new Error(tooLargeMessage), { statusCode: 413 });
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw Object.assign(new Error(tooLargeMessage), { statusCode: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function fetchPublicHttpBuffer(
  value: string,
  options: { signal?: AbortSignal; headers?: Record<string, string>; maxBytes: number; maxRedirects?: number; tooLargeMessage?: string }
): Promise<{ buffer: Buffer; contentType: string; finalUrl: string; statusCode: number }> {
  const maxRedirects = options.maxRedirects ?? 5;
  let url = value;
  let headers = options.headers;
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    options.signal?.throwIfAborted();
    const addresses = await assertPublicHttpUrl(url);
    const address = addresses[0];
    const dispatcher = new Agent({
      connect: {
        lookup: (_host, lookupOptions, callback) => {
          if (lookupOptions.all) callback(null, addresses);
          else callback(null, address.address, address.family);
        }
      }
    });
    try {
      const response = await request(url, { dispatcher, signal: options.signal, headers });
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.body.destroy();
        const location = Array.isArray(response.headers.location) ? response.headers.location[0] : response.headers.location;
        if (!location || redirects === maxRedirects) throw new Error("远程链接重定向过多或缺少目标地址。");
        const nextUrl = new URL(location, url);
        if (nextUrl.origin !== new URL(url).origin) headers = stripCrossOriginHeaders(headers);
        url = nextUrl.href;
        continue;
      }
      const contentTypeHeader = Array.isArray(response.headers["content-type"])
        ? response.headers["content-type"][0]
        : response.headers["content-type"];
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.body.destroy();
        throw Object.assign(new Error(`远程请求失败（HTTP ${response.statusCode}）。`), { statusCode: response.statusCode >= 500 ? 502 : response.statusCode });
      }
      const contentLength = Number(Array.isArray(response.headers["content-length"]) ? response.headers["content-length"][0] : response.headers["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
        response.body.destroy();
        throw Object.assign(new Error(options.tooLargeMessage || "远程文件体积超过允许上限。"), { statusCode: 413 });
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of response.body) {
        options.signal?.throwIfAborted();
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > options.maxBytes) {
          response.body.destroy();
          throw Object.assign(new Error(options.tooLargeMessage || "远程文件体积超过允许上限。"), { statusCode: 413 });
        }
        chunks.push(buf);
      }
      return {
        buffer: Buffer.concat(chunks, total),
        contentType: contentTypeHeader || "",
        finalUrl: url,
        statusCode: response.statusCode
      };
    } finally {
      await dispatcher.close();
    }
  }
  throw new Error("远程链接重定向过多。");
}

function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0];
  if (normalized.startsWith("::ffff:")) return isPrivateAddress(normalized.slice(7));
  if (isIP(normalized) === 4) {
    const [a, b] = normalized.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
  }
  if (isIP(normalized) === 6) {
    // IPv4-mapped hexadecimal addresses must not bypass the IPv4 checks.
    if (/^::ffff:[\da-f]+:[\da-f]+$/.test(normalized)) {
      const parts = normalized.split(":").slice(-2).map((part) => parseInt(part, 16));
      return isPrivateAddress(`${parts[0] >> 8}.${parts[0] & 255}.${parts[1] >> 8}.${parts[1] & 255}`);
    }
    // NAT64 (64:ff9b::/96, 64:ff9b:1::/48), 6to4 (2002::/16), Teredo (2001:0::/32),
    // discard (100::/64), documentation (2001:db8::/32), IPv4-compatible (::/96).
    const expanded = expandIpv6(normalized);
    if (!expanded) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = expanded;
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true; // ::/96 (includes ::, ::1, IPv4-compatible)
    if (g0 === 0x0064 && g1 === 0xff9b) return true; // NAT64
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // 100::/64 discard
    if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) return true; // Teredo & documentation
    if (g0 === 0x2002) {
      // 6to4 embeds IPv4 in g1:g2
      const ipv4 = `${g1 >> 8}.${g1 & 0xff}.${g2 >> 8}.${g2 & 0xff}`;
      if (isPrivateAddress(ipv4)) return true;
    }
    if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    void g6; void g7;
    return false;
  }
  return true;
}

function expandIpv6(address: string): number[] | null {
  let input = address;
  const lastColon = input.lastIndexOf(":");
  if (lastColon !== -1 && input.slice(lastColon + 1).includes(".")) {
    const ipv4Parts = input.slice(lastColon + 1).split(".").map(Number);
    if (ipv4Parts.length !== 4 || ipv4Parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((ipv4Parts[0] << 8) | ipv4Parts[1]).toString(16);
    const lo = ((ipv4Parts[2] << 8) | ipv4Parts[3]).toString(16);
    input = `${input.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const nums = groups.map((part) => parseInt(part, 16));
  return nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff) ? null : nums;
}
