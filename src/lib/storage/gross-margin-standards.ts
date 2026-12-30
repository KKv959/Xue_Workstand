import path from "path";
import { parseWecomMaintenanceStandardSheet } from "../gross-margin-standards";
import { fetchWecomSheetContent } from "../wecom-account-source";
import type { GrossMarginMaintenanceStandardSource } from "../types";
import { libraryRoot } from "./core";
import { readJsonFile, storageFs as fs, writeJsonFile } from "./fs";
import { withMutationLock } from "./mutation-lock";
import { parseStoredRecord, versionStoredRecord } from "./schemas";

const DEFAULT_MAINTENANCE_STANDARD_SHEET_URL =
  "https://doc.weixin.qq.com/sheet/e3_AFQA1AYcAE4CNF3moLzRMSUmKTYJY?scode=ABQA4wclAAsEM4SC5fAFQA1AYcAE4&tab=0gstwy";
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

const globalStandardsSync = globalThis as typeof globalThis & {
  __styleWorkbenchGrossMarginStandardsSyncQueues?: Map<string, Promise<unknown>>;
};
const syncQueues = globalStandardsSync.__styleWorkbenchGrossMarginStandardsSyncQueues ||= new Map<string, Promise<unknown>>();

function sourceUrl() {
  if (process.env.WECOM_MAINTENANCE_STANDARD_SHEET_URL !== undefined) {
    return process.env.WECOM_MAINTENANCE_STANDARD_SHEET_URL.trim();
  }
  return DEFAULT_MAINTENANCE_STANDARD_SHEET_URL;
}

function cacheTtlMs() {
  const raw = Number(process.env.WECOM_ACCOUNT_SHEET_CACHE_TTL_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_CACHE_TTL_MS;
}

function cachePath() {
  return path.join(libraryRoot(), "gross-margin", "maintenance-standards.wecom-cache.json");
}

export async function getGrossMarginMaintenanceStandardSource(): Promise<GrossMarginMaintenanceStandardSource> {
  const url = sourceUrl();
  const target = cachePath();
  const raw = await readJsonFile<unknown>(target);
  if (raw === null) {
    return { standards: [], stale: Boolean(url) };
  }
  const cached = parseStoredRecord<GrossMarginMaintenanceStandardSource>(target, raw, "gross-margin-standard-cache");
  const fetchedAt = cached.fetchedAt ? Date.parse(cached.fetchedAt) : Number.NaN;
  const stale = Boolean(url) && (!Number.isFinite(fetchedAt) || Date.now() - fetchedAt >= cacheTtlMs());
  return {
    standards: cached.standards,
    fetchedAt: cached.fetchedAt,
    stale
  };
}

export async function syncGrossMarginMaintenanceStandardSource(
  options: { signal?: AbortSignal } = {}
): Promise<GrossMarginMaintenanceStandardSource> {
  const url = sourceUrl();
  if (!url) {
    return { standards: [], stale: false, warning: "未配置企业微信维护标准表链接。" };
  }
  const target = cachePath();
  return withMutationLock(syncQueues, target, async () => {
    options.signal?.throwIfAborted();
    const content = await fetchWecomSheetContent(url, { signal: options.signal });
    const standards = parseWecomMaintenanceStandardSheet(content);
    if (!standards.length) {
      throw new Error("在线维护标准表没有识别到「抖音(副本)」或「B站」账号标准。");
    }
    const result: GrossMarginMaintenanceStandardSource = {
      standards,
      fetchedAt: new Date().toISOString(),
      stale: false
    };
    options.signal?.throwIfAborted();
    await fs.mkdir(path.dirname(target), { recursive: true });
    const versioned = versionStoredRecord(result);
    parseStoredRecord(target, versioned, "gross-margin-standard-cache");
    await writeJsonFile(target, versioned);
    return result;
  });
}
