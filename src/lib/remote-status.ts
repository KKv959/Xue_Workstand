import { execFile } from "child_process";
import { constants as fsConstants, promises as fs } from "fs";
import { promisify } from "util";
import packageJson from "../../package.json";
import { getChatRuntimeConfig, getWebResearchCapability } from "./ai";
import { getImageRuntimeConfig } from "./image-runtime";
import { getAppMode } from "./app-mode";
import { resolveOpenCliCommand } from "./opencli-runtime";
import { libraryRoot } from "./storage";
import type { RemoteServiceHealth, RemoteStatusResponse } from "./types";

const execFileAsync = promisify(execFile);
const startedAt = process.env.APP_STARTED_AT || new Date().toISOString();
const CACHE_TTL_MS = 60_000;
// 过期但不太旧的结果先返回，后台再体检；体检要启动 opencli / ffmpeg，约 1 秒。
const STALE_MAX_MS = 10 * 60_000;
const PUBLIC_FRESH_MIN_INTERVAL_MS = 10_000;

const globalRemoteStatus = globalThis as typeof globalThis & {
  __remoteStatusCache?: { expiresAt: number; updatedAt: number; value: RemoteStatusResponse } | null;
  __remoteStatusPending?: Promise<RemoteStatusResponse> | null;
};

export async function getRemoteStatus(options: { fresh?: boolean; publicRequest?: boolean } = {}) {
  const now = Date.now();
  const cached = globalRemoteStatus.__remoteStatusCache ?? null;
  const pending = globalRemoteStatus.__remoteStatusPending ?? null;
  if (options.fresh && options.publicRequest && cached && now - cached.updatedAt < PUBLIC_FRESH_MIN_INTERVAL_MS) {
    return cached.value;
  }
  if (!options.fresh && cached && cached.expiresAt > now) return cached.value;
  if (!options.fresh && cached && cached.expiresAt + STALE_MAX_MS > now) {
    if (!pending) void startRemoteStatusRefresh().catch(() => undefined);
    return cached.value;
  }
  // 即使 fresh=1 也合并在途体检请求，避免并发刷新放大本机子进程数量。
  if (pending) return pending;
  return startRemoteStatusRefresh();
}

function startRemoteStatusRefresh(): Promise<RemoteStatusResponse> {
  const request: Promise<RemoteStatusResponse> = buildRemoteStatus().then((value) => {
    const now = Date.now();
    globalRemoteStatus.__remoteStatusCache = {
      expiresAt: now + CACHE_TTL_MS,
      updatedAt: now,
      value
    };
    return value;
  }).finally(() => {
    if (globalRemoteStatus.__remoteStatusPending === request) {
      globalRemoteStatus.__remoteStatusPending = null;
    }
  });
  globalRemoteStatus.__remoteStatusPending = request;
  return request;
}

async function buildRemoteStatus(): Promise<RemoteStatusResponse> {
  const chat = getChatRuntimeConfig();
  const webResearch = getWebResearchCapability();
  const image = getImageRuntimeConfig();
  const [storage, localOpenCli, localFfmpeg] = await Promise.all([
    checkStorage(),
    checkLocalOpenCli(),
    checkCommand(process.env.FFMPEG_BIN || "ffmpeg", ["-version"], "ffmpeg")
  ]);
  const opencli = localOpenCli || service("unavailable", "OpenCLI 状态未知");
  const ffmpeg = localFfmpeg || service("unavailable", "ffmpeg 状态未知");
  const browserBridge = await checkBrowserBridge(opencli.status === "ok");
  const services = {
    storage,
    opencli,
    browserBridge,
    ffmpeg,
    chat: chat.configured
      ? service("ok", `已配置 ${chat.model}`)
      : service("unconfigured", "未配置对话模型"),
    image: image.configured
      ? service("ok", `已配置 ${image.model}`)
      : service("unconfigured", "未配置图片模型")
  } satisfies RemoteStatusResponse["services"];
  const degraded = Object.values(services).some((item) => item.status === "unavailable");

  return {
    app: {
      status: degraded ? "degraded" : "ok",
      version: packageJson.version,
      buildId: process.env.APP_BUILD_ID || `dev-${packageJson.version}`,
      startedAt,
      appMode: getAppMode()
    },
    services,
    capabilities: {
      webResearch
    },
    checkedAt: new Date().toISOString()
  };
}

async function checkStorage(): Promise<RemoteServiceHealth> {
  try {
    await fs.access(libraryRoot(), fsConstants.R_OK | fsConstants.W_OK);
    return service("ok", "本地素材库可读写");
  } catch {
    return service("unavailable", "本地素材库不可读写");
  }
}

async function checkLocalOpenCli(): Promise<RemoteServiceHealth> {
  const runtime = resolveOpenCliCommand();
  return checkCommand(runtime.command, [...runtime.argsPrefix, "--version"], "OpenCLI");
}

async function checkBrowserBridge(openCliAvailable: boolean): Promise<RemoteServiceHealth> {
  if (!openCliAvailable) return service("unavailable", "OpenCLI 不可用，无法检查浏览器桥接");

  const runtime = resolveOpenCliCommand();
  try {
    const { stdout, stderr } = await execFileAsync(runtime.command, [...runtime.argsPrefix, "doctor"], {
      env: {
        ...process.env,
        OPENCLI_BROWSER_CONNECT_TIMEOUT: "1"
      },
      timeout: 2_500,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    });
    let connected = false;
    try {
      const report = JSON.parse(stdout);
      connected = report?.ok === true && report.data?.daemonRunning === true &&
        report.data.extensionConnected === true && report.data.connectivity?.ok === true;
    } catch {
      // 兼容旧版文本；JSON 损坏时不从字段名或提示文字猜测连接状态。
      const output = `${stdout}\n${stderr}`;
      connected = !stdout.trimStart().startsWith("{") && output.split("\n").some(line =>
        /(?:Extension|Browser Bridge|:)/i.test(line) && /\bconnected\b|已连接/i.test(line) &&
        !/\b(?:disconnected|not\s+connected)\b|未连接/i.test(line));
    }
    if (connected) {
      return service("ok", "浏览器桥接已连接");
    }
    return service("unavailable", "浏览器桥接未连接，请保持 Chrome 扩展在线");
  } catch {
    return service("unavailable", "浏览器桥接未连接或检查超时");
  }
}

async function checkCommand(command: string, args: string[], label: string): Promise<RemoteServiceHealth> {
  try {
    await execFileAsync(command, args, {
      timeout: 2_500,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    });
    return service("ok", `${label} 可用`);
  } catch {
    return service("unavailable", `${label} 不可用`);
  }
}

function service(status: RemoteServiceHealth["status"], message: string): RemoteServiceHealth {
  return { status, message };
}
