import path from "path";
import { getGrossMarginProjectMonth, parseWecomProjectSheet } from "../gross-margin-projects";
import { fetchWecomSheetContent } from "../wecom-account-source";
import { shortHash } from "../utils";
import type { GrossMarginProjectOrder, GrossMarginProjectSource } from "../types";
import { mapWithConcurrency } from "../concurrency";
import { createFileStatCache, type FileStatCache } from "./file-cache";
import { libraryRoot, normalizeStorageSegment } from "./core";
import { readJsonFile, storageFs as fs, writeJsonFile } from "./fs";
import { withMutationLock } from "./mutation-lock";
import { parseStoredRecord, versionStoredRecord } from "./schemas";

const defaultProjectSheetUrl = "https://doc.weixin.qq.com/sheet/e3_AZAA8QaHAAg6TaNa0YvQVyENOHn13?scode=ABQA4wclAAsf9prvNyAFQA1AYcAE4";
const globalProjectSync = globalThis as typeof globalThis & {
  __styleWorkbenchGrossMarginProjectSyncQueues?: Map<string, Promise<unknown>>;
  __styleWorkbenchGrossMarginProjectOrderCache?: FileStatCache<GrossMarginProjectOrder[]>;
};
const syncQueues = globalProjectSync.__styleWorkbenchGrossMarginProjectSyncQueues ||= new Map<string, Promise<unknown>>();
const projectOrderCache = globalProjectSync.__styleWorkbenchGrossMarginProjectOrderCache ??= createFileStatCache<GrossMarginProjectOrder[]>(120);

function sourceUrl() { return process.env.WECOM_PROJECT_SHEET_URL?.trim() || defaultProjectSheetUrl; }
function cachePath(month: string, url: string) {
  return path.join(libraryRoot(), "gross-margin", "project-orders", normalizeStorageSegment(`${month}-${shortHash(url)}.json`, "项目报价缓存"));
}

export async function getGrossMarginProjectSource(): Promise<GrossMarginProjectSource> {
  const month = getGrossMarginProjectMonth();
  const target = cachePath(month, sourceUrl());
  const raw = await readJsonFile<unknown>(target);
  if (raw === null) return { month, orders: [], stale: true };
  const cached = parseStoredRecord<GrossMarginProjectSource>(target, raw, "gross-margin-project-cache");
  if (cached.month !== month) throw new Error("项目报价缓存月份不一致，请重新同步当月项目表。");
  return { ...cached, stale: !cached.fetchedAt || Date.now() - Date.parse(cached.fetchedAt) >= 5 * 60 * 1000 };
}

export async function getAllCachedGrossMarginProjectOrders(): Promise<GrossMarginProjectOrder[]> {
  const dir = path.join(libraryRoot(), "gross-margin", "project-orders");
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const jsonFiles = files.filter((file) => file.endsWith(".json")).sort((left, right) => right.localeCompare(left));
  const targets = jsonFiles.map((file) => path.join(dir, file));
  projectOrderCache.pruneWithin(`${dir}${path.sep}`, new Set(targets));
  const sources = await mapWithConcurrency(targets, 8, async (target) => {
    const cached = await projectOrderCache.read(target, async () => {
      const raw = await readJsonFile<unknown>(target).catch(() => null);
      if (raw === null) return null;
      try {
        return parseStoredRecord<GrossMarginProjectSource>(target, raw, "gross-margin-project-cache").orders;
      } catch {
        return null;
      }
    });
    return cached || [];
  });
  return sources.flat();
}

export async function syncGrossMarginProjectSource(options: { signal?: AbortSignal; onProgress: (attempt: number) => Promise<void> }) {
  const month = getGrossMarginProjectMonth();
  const url = sourceUrl();
  const target = cachePath(month, url);
  return withMutationLock(syncQueues, target, async () => {
    options.signal?.throwIfAborted();
    const content = await fetchWecomSheetContent(url, options);
    const orders = parseWecomProjectSheet(content, month);
    const result: GrossMarginProjectSource = { month, orders, fetchedAt: new Date().toISOString(), stale: false };
    options.signal?.throwIfAborted();
    const versioned = versionStoredRecord(result);
    parseStoredRecord(target, versioned, "gross-margin-project-cache");
    await writeJsonFile(target, versioned);
    return result;
  });
}
