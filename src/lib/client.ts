import { createKeyedCache, createSingletonCache } from "./client-cache";
import { extractEngagementResearchProjectName } from "./engagement-identity";
import { loadCachedTranscript, invalidateTranscriptCache, type TranscriptIdentity } from "./transcript-cache";
import type { ImageFile, ImageGenerationConfig, ImageGenerationList, ImageGenerationRecord } from "./image-generation-types";
import type { WriterPromptAssistResult } from "./writer-prompt-assist";

export function polishWriterPrompt(prompt: string, signal: AbortSignal) {
  return requestJson<WriterPromptAssistResult>("/api/write/prompt-assist", {
    method: "POST", body: JSON.stringify({ prompt }), signal
  });
}

const aiSettingsCache = createSingletonCache<import("./ai-policy-catalog").AiSettingsView>({ ttlMs: 60_000 });
export function getCachedAiModelSettings() {
  return aiSettingsCache.peek();
}
export function seedAiModelSettings(view: import("./ai-policy-catalog").AiSettingsView | null | undefined) {
  aiSettingsCache.seed(view);
}
export function getAiModelSettings(options: { force?: boolean } = {}) {
  return aiSettingsCache.load(() => requestJson<import("./ai-policy-catalog").AiSettingsView>("/api/ai-settings"), options);
}
export function saveAiModelSettings(value: import("./ai-policy-catalog").AiSettings) {
  return requestJson<import("./ai-policy-catalog").AiSettingsView>("/api/ai-settings", {
    method: "PUT", body: JSON.stringify(value)
  }).then((saved) => aiSettingsCache.set(saved));
}
import {
  AccountDraftInput,
  AccountDetail,
  BatchTranscribeResult,
  CollectOrder,
  CollectResult,
  Draft,
  DraftSummary,
  DouyinHotlistRefreshResult,
  DouyinHotlistResponse,
  EngagementGenerationRequest,
  EngagementRecord,
  EngagementRecordSummary,
  GrossMarginLibrary,
  GrossMarginMonitorRecord,
  GrossMarginPriceTable,
  GrossMarginPriceTableSaveItem,
  GrossMarginReviewTemplate,
  GrossMarginServiceKind,
  JobListResponse,
  JobRecord,
  JobStartInput,
  LibraryTrashOperation,
  LibraryOverviewResponse,
  Platform,
  ProjectDraftInput,
  RemoteStatusResponse,
  ServiceMode,
  ServiceModeStatus,
  TranscriptVersion,
  Video,
  WriteAction,
  WriteBatchResult,
  WriteGenerationResult,
  WriteRevisionScope,
  WriteResult,
  WriteStyleReferenceInput,
  WriterSourceFileImport
} from "./types";
import type { PublishCopyInput, PublishCopyResult } from "./publish-copy-types";
import type { DouyinHotlistRefreshLogResponse } from "./douyin-hotlist-refresh-log";

let draftsCache: { drafts: DraftSummary[] } | null = null;
let draftsRequest: Promise<{ drafts: DraftSummary[] }> | null = null;
let draftsCacheRevision = 0;
const MAX_OVERRIDE_CACHE_ENTRIES = 30;
const draftOverrides = new Map<string, Draft>();
const deletedDraftIds = new Set<string>();
let engagementRecordsCache: { records: EngagementRecordSummary[] } | null = null;
let engagementRecordsRequest: Promise<{ records: EngagementRecordSummary[] }> | null = null;
let engagementRecordsCacheRevision = 0;
const engagementRecordOverrides = new Map<string, EngagementRecord>();
let grossMarginLibraryCache: GrossMarginLibrary | null = null;
let grossMarginLibraryRequest: Promise<GrossMarginLibrary> | null = null;
let grossMarginLibraryRequestFresh = false;
let grossMarginLibraryCacheRevision = 0;
let grossMarginLibraryCacheExpiresAt = 0;
const grossMarginProjectSourceCache = createSingletonCache<import("./types").GrossMarginProjectSource>({ ttlMs: 60_000 });
const DEFAULT_DOUYIN_HOTLIST_WINDOW_DAYS = 3;
const DEFAULT_DOUYIN_HOTLIST_WINDOW = "3d";
const douyinHotlistCache = createKeyedCache<DouyinHotlistResponse>({ ttlMs: 60_000 });
const douyinHotlistRefreshLogsCache = createSingletonCache<DouyinHotlistRefreshLogResponse>({ ttlMs: 30_000 });
const trendRadarNativeStatusCache = createSingletonCache<import("./trendradar-native-types").TrendRadarNativeStatus>({ ttlMs: 60_000 });

type DraftSaveInput = Omit<AccountDraftInput, "assets"> | Omit<ProjectDraftInput, "assets">;

type WriteCopyRequest = {
  action?: WriteAction;
  targetType?: "account";
  platform?: Platform;
  accountId?: string;
  styleRefs?: WriteStyleReferenceInput[];
  mode: Draft["mode"];
  prompt?: string;
  originalSourceInput?: string;
  sourceText?: string;
  supportDocLinks?: string;
  save?: boolean;
  useWebResearch?: boolean;
  parentDraftId?: string;
  revisionTargets?: Array<{ parentDraftId: string; currentContent: string }>;
  currentContent?: string;
  revisionInstruction?: string;
  revisionScope?: WriteRevisionScope;
  revisionMode?: "edit" | "recalibrate";
  selectedText?: string;
};

async function readJsonOrErrorBody(response: Response) {
  const text = await response.text().catch(() => "");
  if (text) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // Fall through to HTTP error summary for non-JSON responses.
    }
  }
  return { error: summarizeHttpError(response.status, text, response.headers.get("content-type")) };
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  let response: Response;

  try {
    response = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers || {})
      },
      cache: "no-store"
    });
  } catch (error) {
    throw new Error(describeRequestError(error));
  }

  const data = await readJsonOrErrorBody(response);

  if (!response.ok) {
    throw new Error(formatApiErrorResponse(response, data));
  }
  return data as T;
}

async function readApiErrorResponse(response: Response) {
  const data = await readJsonOrErrorBody(response);
  return formatApiErrorResponse(response, data);
}

function formatApiErrorResponse(response: Response, data: unknown) {
  const error = data && typeof data === "object" && "error" in data ? (data as { error?: unknown }).error : undefined;
  return normalizeApiError(error) || summarizeHttpError(response.status);
}

function normalizeApiError(error: unknown) {
  if (typeof error !== "string") return "";
  const message = error.trim();
  if (!message) return "";

  const zodMessage = summarizeZodErrorMessage(message);
  return zodMessage || message;
}

function summarizeZodErrorMessage(message: string) {
  if (!message.startsWith("[") && !message.startsWith("{")) return "";

  try {
    const parsed = JSON.parse(message) as unknown;
    const issues = Array.isArray(parsed) ? parsed : [parsed];
    const firstIssue = issues.find(
      (issue): issue is { code?: unknown; message?: unknown; path?: unknown; validation?: unknown } =>
        Boolean(issue) && typeof issue === "object"
    );
    if (!firstIssue) return "";

    const path = Array.isArray(firstIssue.path) ? firstIssue.path.join(".") : "";
    if (firstIssue.validation === "url" || path.endsWith("url") || path.endsWith("mediaUrl")) {
      return "链接格式不正确，请粘贴完整的 http(s) 地址。";
    }
    if (typeof firstIssue.message === "string" && firstIssue.message.trim() && !/^Invalid\b/i.test(firstIssue.message)) {
      return firstIssue.message.trim();
    }
    return "请求参数不完整或格式不正确。";
  } catch {
    return "";
  }
}

function describeRequestError(error: unknown) {
  if (!(error instanceof Error)) {
    return "请求失败：无法连接到本地服务，请确认开发服务器仍在运行。";
  }

  if (error.name === "AbortError") {
    return "请求失败：连接超时，请稍后重试。";
  }

  if (/Failed to fetch|Load failed|NetworkError/i.test(error.message)) {
    return "请求失败：无法连接到本地服务，请确认开发服务器仍在运行。";
  }

  return `请求失败：${error.message || "网络异常"}`;
}

function summarizeHttpError(status: number, body = "", contentType?: string | null) {
  const trimmed = body.trim();
  if (!trimmed) return `请求失败：服务返回 ${status}`;

  const isHtml = Boolean(contentType?.includes("text/html")) || /^<!doctype html\b/i.test(trimmed) || /^<html\b/i.test(trimmed);
  if (isHtml) {
    const title = trimmed.match(/<title>([^<]+)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim();
    return title ? `请求失败：服务返回异常页面（${title}）` : `请求失败：服务返回异常页面（${status}）`;
  }

  return trimmed.replace(/\s+/g, " ").slice(0, 220);
}

async function readNdjsonStream<TEvent extends { type: string }>(
  url: string,
  options: RequestInit,
  onEvent: (event: TEvent) => void | Promise<void>
) {
  const response = await fetch(url, {
    ...options,
    cache: "no-store"
  }).catch((error) => {
    if (options.signal?.aborted) throw error;
    throw new Error(describeRequestError(error));
  });

  if (!response.ok) {
    throw new Error(await readApiErrorResponse(response));
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error("请求失败：服务没有返回可读取的流式内容。");

  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;

  const handleLine = async (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let event: TEvent;
    try {
      event = JSON.parse(trimmed) as TEvent;
    } catch {
      throw new Error("请求失败：服务返回了无法解析的流式事件。");
    }

    if (!event || typeof event !== "object" || typeof (event as { type?: unknown }).type !== "string") {
      throw new Error("请求失败：服务返回了无效的流式事件。");
    }

    if (event.type === "error") {
      const message = (event as { message?: unknown }).message;
      throw new Error(typeof message === "string" && message.trim() ? message : "请求处理失败");
    }

    if (event.type === "done") {
      sawDone = true;
      return;
    }

    await onEvent(event);
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        await handleLine(line);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      await handleLine(buffer);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }

  if (!sawDone) {
    throw new Error("请求失败：流式响应提前结束，请重试。");
  }
}

function setBoundedMapEntry<T>(map: Map<string, T>, key: string, value: T, maxEntries = MAX_OVERRIDE_CACHE_ENTRIES) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function draftUpdatedAt(draft: Pick<Draft, "updatedAt"> | Pick<DraftSummary, "updatedAt">) {
  const value = Date.parse(draft.updatedAt);
  return Number.isFinite(value) ? value : 0;
}

function rememberDrafts(drafts: Draft[]) {
  const activeDrafts = drafts.filter((draft) => !deletedDraftIds.has(draft.id));
  if (!activeDrafts.length) return;
  for (const draft of activeDrafts) setBoundedMapEntry(draftOverrides, draft.id, draft);
  draftsCache = {
    drafts: mergeDraftOverrides(draftsCache?.drafts ?? [], activeDrafts.map(draftSummaryFromDraft))
  };
}

function rememberDraftList(drafts: DraftSummary[]) {
  for (const draft of drafts) {
    const current = draftOverrides.get(draft.id);
    if (current && draftUpdatedAt(draft) > draftUpdatedAt(current)) {
      draftOverrides.delete(draft.id);
    }
  }
  draftsCache = {
    drafts: mergeDraftOverrides(drafts)
  };
  return draftsCache;
}

function mergeDraftOverrides(drafts: DraftSummary[], additions: DraftSummary[] = []) {
  const byId = new Map(
    [...drafts, ...additions]
      .filter((draft) => !deletedDraftIds.has(draft.id))
      .map((draft) => [draft.id, draft])
  );
  for (const [draftId, draft] of draftOverrides) {
    if (deletedDraftIds.has(draftId)) continue;
    const existing = byId.get(draftId);
    if (!existing || draftUpdatedAt(draft) >= draftUpdatedAt(existing)) {
      byId.set(draftId, draftSummaryFromDraft(draft));
    }
  }
  return [...byId.values()].sort(compareCreatedAtDesc);
}

export function draftSummaryFromDraft(draft: Draft): DraftSummary {
  const base = {
    id: draft.id,
    title: draft.title,
    mode: draft.mode,
    version: draft.version,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt
  };
  return draft.targetType === "project"
    ? { ...base, targetType: "project", projectId: draft.projectId, projectName: draft.projectName }
    : { ...base, targetType: draft.targetType, platform: draft.platform, accountId: draft.accountId, accountName: draft.accountName };
}

function rememberDraftFromJob(job: JobRecord) {
  const result = job.result;
  if (!result || typeof result !== "object") return;

  if ((result as { kind?: string }).kind === "write-batch") {
    const drafts = ((result as { results?: Array<Partial<WriteResult>> }).results || [])
      .map((item) => item.draft)
      .filter((draft): draft is Draft => Boolean(draft && typeof draft === "object" && typeof draft.id === "string"));
    rememberDrafts(drafts);
    return;
  }

  const draft = (result as Partial<WriteResult>).draft;
  if (draft && typeof draft === "object" && typeof draft.id === "string") rememberDrafts([draft as Draft]);
}

function rememberEngagementRecordFromJob(job: JobRecord) {
  if (job.kind !== "engagement" || !job.result || typeof job.result !== "object") return;
  const record = (job.result as { record?: EngagementRecord }).record;
  if (!record || typeof record.id !== "string") return;
  rememberEngagementRecords([record]);
}

function rememberEngagementRecords(records: EngagementRecord[]) {
  if (!records.length) return;
  for (const record of records) {
    const current = engagementRecordOverrides.get(record.id);
    if (!current || recordUpdatedAt(record) >= recordUpdatedAt(current)) {
      setBoundedMapEntry(engagementRecordOverrides, record.id, record);
    }
  }
  const rememberedRecords = records
    .map((record) => engagementRecordOverrides.get(record.id))
    .filter((record): record is EngagementRecord => Boolean(record));
  engagementRecordsCache = {
    records: mergeById(rememberedRecords.map(engagementSummaryFromRecord), engagementRecordsCache?.records ?? [], compareCreatedAtDesc)
  };
}

function rememberEngagementRecordList(records: EngagementRecordSummary[]) {
  for (const record of records) {
    const current = engagementRecordOverrides.get(record.id);
    if (current && recordUpdatedAt(record) > recordUpdatedAt(current)) {
      engagementRecordOverrides.delete(record.id);
    }
  }
  const completedRecords = [...engagementRecordOverrides.values()].map(engagementSummaryFromRecord);
  engagementRecordsCache = {
    records: mergeById(completedRecords, records, compareCreatedAtDesc)
  };
  return engagementRecordsCache;
}

function recordUpdatedAt(record: Pick<EngagementRecord, "updatedAt"> | Pick<EngagementRecordSummary, "updatedAt">) {
  const value = Date.parse(record.updatedAt);
  return Number.isFinite(value) ? value : 0;
}

export function engagementSummaryFromRecord(record: EngagementRecord): EngagementRecordSummary {
  return {
    id: record.id,
    sourceType: record.sourceType,
    title: record.title,
    sourceAccountName: record.sourceAccountName,
    projectName: record.projectName?.trim() || extractEngagementResearchProjectName(record),
    sourceUrl: record.sourceUrl,
    platform: record.platform,
    draftId: record.draftId,
    fallback: record.fallback,
    fallbackReason: record.fallbackReason,
    commentCount: record.comments?.items.length || 0,
    danmakuCount: record.danmaku?.items.length || 0,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  };
}

function rememberGrossMarginLibrary(library: GrossMarginLibrary, invalidatePending = true) {
  if (invalidatePending) {
    grossMarginLibraryCacheRevision += 1;
    grossMarginLibraryRequest = null;
  }
  grossMarginLibraryCache = library;
  grossMarginLibraryCacheExpiresAt = Date.now() + 5 * 60 * 1000;
}

function getDouyinHotlistWindowDays(windowDays?: number) {
  if (!Number.isFinite(windowDays)) return DEFAULT_DOUYIN_HOTLIST_WINDOW_DAYS;
  return Math.max(1, Math.min(14, Math.trunc(windowDays || DEFAULT_DOUYIN_HOTLIST_WINDOW_DAYS)));
}

function getDouyinHotlistWindowKey(input: { windowDays?: number; window?: string } = {}) {
  const window = input.window?.trim().toLowerCase();
  if (window) return window;
  const windowDays = getDouyinHotlistWindowDays(input.windowDays);
  return windowDays === DEFAULT_DOUYIN_HOTLIST_WINDOW_DAYS ? DEFAULT_DOUYIN_HOTLIST_WINDOW : `${windowDays}d`;
}

function rememberDouyinHotlist(snapshot: DouyinHotlistResponse) {
  douyinHotlistCache.set(snapshot.summary.windowKey || getDouyinHotlistWindowKey({ windowDays: snapshot.summary.windowDays }), snapshot);
}

export function seedDouyinHotlist(snapshot: DouyinHotlistResponse | null | undefined) {
  if (!snapshot) return;
  const key = snapshot.summary.windowKey || getDouyinHotlistWindowKey({ windowDays: snapshot.summary.windowDays });
  douyinHotlistCache.seed(key, snapshot);
}

function resetDouyinHotlistCache(snapshot?: DouyinHotlistResponse) {
  douyinHotlistCache.invalidate();
  douyinHotlistRefreshLogsCache.invalidate();
  if (snapshot) rememberDouyinHotlist(snapshot);
}

export function invalidateDouyinHotlistCache() {
  resetDouyinHotlistCache();
}

function mergeById<T extends { id: string }>(
  nextItems: T[],
  currentItems: T[],
  compare: (left: T, right: T) => number
) {
  const byId = new Map(currentItems.map((item) => [item.id, item]));
  for (const item of nextItems) byId.set(item.id, item);
  return [...byId.values()].sort(compare);
}

function compareCreatedAtDesc(left: { createdAt: string }, right: { createdAt: string }) {
  return +new Date(right.createdAt) - +new Date(left.createdAt);
}

function fileNameFromContentDisposition(header: string | null) {
  if (!header) return "";
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  }

  return header.match(/filename="?([^";]+)"?/i)?.[1] || "";
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function getLibraryBootstrap(query: string) {
  return requestJson<import("./types").LibraryBootstrapResponse>(`/api/library/bootstrap?${query}`);
}

export function getLibraryOverview() {
  return requestJson<LibraryOverviewResponse>("/api/library/overview");
}

export function getGrossMarginLibrary(options: { fresh?: boolean; revalidate?: boolean; _attempt?: number } = {}): Promise<GrossMarginLibrary> {
  if (!options.fresh && !options.revalidate && grossMarginLibraryCache && !grossMarginLibraryCache.accountSourceRefreshing && Date.now() < grossMarginLibraryCacheExpiresAt) return Promise.resolve(grossMarginLibraryCache);
  if (grossMarginLibraryRequest && (!options.fresh || grossMarginLibraryRequestFresh)) return grossMarginLibraryRequest;
  if (options.fresh) grossMarginLibraryCacheRevision += 1;

  const suffix = options.fresh ? "?refreshAccounts=1" : options.revalidate ? "?cachedAccounts=1" : "";
  const cacheRevision = grossMarginLibraryCacheRevision;
  const attempt = options._attempt ?? 0;
  const request = requestJson<GrossMarginLibrary>(`/api/gross-margin${suffix}`)
    .then((library) => {
      if (cacheRevision === grossMarginLibraryCacheRevision) {
        rememberGrossMarginLibrary(library, false);
        return library;
      }
      if (grossMarginLibraryCache) return grossMarginLibraryCache;
      if (attempt < 1) return getGrossMarginLibrary({ revalidate: options.revalidate, _attempt: attempt + 1 });
      return library;
    })
    .finally(() => {
      if (grossMarginLibraryRequest === request) grossMarginLibraryRequest = null;
    });
  grossMarginLibraryRequest = request;
  grossMarginLibraryRequestFresh = Boolean(options.fresh);
  return grossMarginLibraryRequest;
}

export function getCachedGrossMarginLibrary() {
  if (grossMarginLibraryCache && !grossMarginLibraryCache.accountSourceRefreshing && Date.now() < grossMarginLibraryCacheExpiresAt) {
    return grossMarginLibraryCache;
  }
  return null;
}

export function seedGrossMarginLibrary(library: GrossMarginLibrary | null | undefined) {
  if (!library) return;
  if (getCachedGrossMarginLibrary()) return;
  rememberGrossMarginLibrary(library, false);
}

export function invalidateGrossMarginLibraryCache() {
  grossMarginLibraryCacheRevision += 1;
  grossMarginLibraryCache = null;
  grossMarginLibraryRequest = null;
  grossMarginProjectSourceCache.invalidate();
}

export function refreshGrossMarginLibraryCache(options: { cachedAccountsOnly?: boolean } = {}) {
  invalidateGrossMarginLibraryCache();
  return getGrossMarginLibrary({ revalidate: options.cachedAccountsOnly ?? true });
}

export function getCachedGrossMarginProjectSource() {
  return grossMarginProjectSourceCache.peek();
}

export function seedGrossMarginProjectSource(source: import("./types").GrossMarginProjectSource | null | undefined) {
  grossMarginProjectSourceCache.seed(source);
}

export function getGrossMarginProjectSource(signal?: AbortSignal) {
  return grossMarginProjectSourceCache.load(
    () => requestJson<import("./types").GrossMarginProjectSource>("/api/gross-margin?projectOrders=1", { signal, cache: "no-store" }),
    { signal }
  );
}

export function saveGrossMarginPriceTable(input: { platform: GrossMarginPriceTable["platform"]; items: GrossMarginPriceTableSaveItem[] }) {
  return requestJson<{ table: GrossMarginPriceTable; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "savePriceTable", ...input })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function saveGrossMarginReviewTemplate(input: Pick<GrossMarginReviewTemplate, "platform" | "content">) {
  return requestJson<{ template: GrossMarginReviewTemplate; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "saveReviewTemplate", ...input })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function resolveGrossMarginVideoAccount(videoUrl: string, options: { signal?: AbortSignal } = {}) {
  return requestJson<{
    platform: GrossMarginPriceTable["platform"];
    accountName: string;
    videoTitle: string;
    currentPlayCount: number | null;
    videoUrl: string;
  }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "resolveVideoAccount", videoUrl }),
    signal: options.signal
  });
}

export function saveGrossMarginMonitorRecord(input: {
  platform: GrossMarginPriceTable["platform"];
  accountName: string;
  projectName?: string;
  maintenanceProjectName?: string;
  projectOrderId?: string;
  videoUrl: string;
  sourceText: string;
  targetStats: Partial<Record<GrossMarginServiceKind, number>>;
}) {
  return requestJson<{ record: GrossMarginMonitorRecord; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "saveMonitorRecord", ...input })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function bulkSaveGrossMarginMonitorRecords(input: {
  template: string;
  createProject?: boolean;
  projectName?: string;
}) {
  return requestJson<{
    records: GrossMarginMonitorRecord[];
    library: GrossMarginLibrary;
    project: { id: string; name: string } | null;
    parsed: unknown;
  }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "bulkSaveMonitorRecords", ...input })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function refreshGrossMarginMonitorRecord(recordId: string) {
  return requestJson<{ record: GrossMarginMonitorRecord; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "refreshMonitorRecord", recordId })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function refreshGrossMarginMonitorRecords(recordIds?: string[]) {
  return requestJson<{ records: GrossMarginMonitorRecord[]; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "refreshMonitorRecords", recordIds })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function updateGrossMarginMonitorPlayTarget(recordId: string, target: number) {
  return requestJson<{ record: GrossMarginMonitorRecord; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "updateMonitorPlayTarget", recordId, target })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function updateGrossMarginMonitorPlayCurrent(recordId: string, current: number) {
  return requestJson<{ record: GrossMarginMonitorRecord; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "updateMonitorPlayCurrent", recordId, current })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function updateGrossMarginMonitorMustFireCurrent(recordId: string, current: number, revision: number) {
  return requestJson<{ record: GrossMarginMonitorRecord; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "updateMonitorMustFireCurrent", recordId, current, revision })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function updateGrossMarginMonitorProject(recordId: string, projectOrderId: string | undefined, revision: number, projectName?: string) {
  return requestJson<{ record: GrossMarginMonitorRecord; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "updateMonitorProject", recordId, projectOrderId, projectName, revision })
  }).then(result => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function deleteGrossMarginMonitorRecord(recordId: string) {
  return requestJson<{ deleted: string; library: GrossMarginLibrary }>("/api/gross-margin", {
    method: "POST",
    body: JSON.stringify({ action: "deleteMonitorRecord", recordId })
  }).then((result) => {
    rememberGrossMarginLibrary(result.library);
    return result;
  });
}

export function getAccountDetail(input: { platform: Platform; accountId: string; includeStyle?: boolean }) {
  const params = new URLSearchParams({
    platform: input.platform,
    accountId: input.accountId
  });
  if (input.includeStyle) params.set("includeStyle", "1");
  return requestJson<AccountDetail>(`/api/accounts?${params.toString()}`);
}

export async function exportAccountTranscripts(input: { platform: Platform; accountId: string; videoIds?: string[] }) {
  const params = new URLSearchParams({ platform: input.platform, accountId: input.accountId });
  input.videoIds?.forEach((videoId) => params.append("videoId", videoId));
  const response = await fetch(`/api/accounts/transcripts-export?${params.toString()}`, {
    cache: "no-store"
  }).catch((error) => {
    throw new Error(describeRequestError(error));
  });

  if (!response.ok) {
    throw new Error(await readApiErrorResponse(response));
  }

  const fileName = fileNameFromContentDisposition(response.headers.get("content-disposition")) || "账号转写稿.docx";
  const transcriptCount = Number(response.headers.get("x-transcript-count") || 0);
  downloadBlob(await response.blob(), fileName);
  return { fileName, transcriptCount };
}

export function getJobs(cursor?: string) {
  const params = new URLSearchParams();
  if (cursor) params.set("cursor", cursor);
  const query = params.size ? `?${params.toString()}` : "";
  return requestJson<JobListResponse>(`/api/jobs${query}`);
}

export function getLibraryTrashOperations() {
  return requestJson<{ operations: LibraryTrashOperation[] }>("/api/library/trash");
}

export function restoreLibraryTrashOperation(operationId: string) {
  invalidateTranscriptCache();
  return requestJson<{ operation: LibraryTrashOperation }>("/api/library/trash", {
    method: "POST",
    body: JSON.stringify({ action: "restore", operationId })
  }).finally(() => {
    deletedDraftIds.clear();
    invalidateDraftsCache();
    invalidateEngagementRecordsCache();
    invalidateImageRecordsCache();
    invalidateGrossMarginLibraryCache();
    invalidateTranscriptCache();
  });
}

export function getJob(jobId: string) {
  return requestJson<{ job: JobRecord }>(`/api/jobs/${encodeURIComponent(jobId)}`).then((result) => {
    rememberDraftFromJob(result.job);
    rememberEngagementRecordFromJob(result.job);
    return result;
  });
}

export function startJob(input: JobStartInput) {
  return requestJson<{ job: JobRecord; jobId: string }>("/api/jobs", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function cancelJob(jobId: string) {
  return requestJson<{ job: JobRecord }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    body: JSON.stringify({ action: "cancel" })
  });
}

export function retryJob(jobId: string) {
  return requestJson<{ job: JobRecord }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    body: JSON.stringify({ action: "retry" })
  });
}

export function collectAccount(input: {
  platform: Platform;
  name: string;
  uidOrUrl?: string;
  limit: number;
  order: CollectOrder;
  fromDate?: string;
  toDate?: string;
}) {
  return requestJson<CollectResult>("/api/collect", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function getDouyinHotlist(input: { force?: boolean; windowDays?: number; window?: string } = {}) {
  const windowKey = getDouyinHotlistWindowKey(input);
  if (input.force) resetDouyinHotlistCache();
  const params = new URLSearchParams();
  params.set("window", windowKey);
  if (input.force) params.set("force", "1");
  return douyinHotlistCache.load(
    windowKey,
    () => requestJson<DouyinHotlistResponse>(`/api/douyin-hotlist?${params.toString()}`),
    { force: input.force }
  );
}

export function getCachedDouyinHotlist(input: { windowDays?: number; window?: string } = {}) {
  return douyinHotlistCache.peek(getDouyinHotlistWindowKey(input));
}

export function getDouyinHotlistRefreshLogs(options: { signal?: AbortSignal; force?: boolean } = {}) {
  return douyinHotlistRefreshLogsCache.load(
    () => requestJson<DouyinHotlistRefreshLogResponse>("/api/douyin-hotlist/refresh-logs", { signal: options.signal }),
    options
  );
}

export function deleteDouyinHotlistGroup(input: { groupId: string; revision: number; window?: string }) {
  return requestJson<DouyinHotlistResponse>("/api/douyin-hotlist", {
    method: "POST", body: JSON.stringify({ ...input, action: "deleteGroup" })
  }).then((result) => {
    resetDouyinHotlistCache(result);
    return result;
  });
}

export function saveDouyinHotlistGroup(input: { groupId?: string; name: string; accountIds: string[]; revision: number; window?: string }) {
  return requestJson<DouyinHotlistResponse>("/api/douyin-hotlist", {
    method: "POST", body: JSON.stringify({ ...input, action: "saveGroup" })
  }).then((result) => {
    resetDouyinHotlistCache(result);
    return result;
  });
}

export function addDouyinHotlistAccount(input: { platform: Platform; query: string; window?: string }) {
  return requestJson<DouyinHotlistResponse>("/api/douyin-hotlist", {
    method: "POST",
    body: JSON.stringify({ action: "addAccount", ...input })
  }).then((result) => {
    resetDouyinHotlistCache(result);
    return result;
  });
}

export function removeDouyinHotlistAccount(accountId: string, input: { window?: string } = {}) {
  return requestJson<DouyinHotlistResponse>("/api/douyin-hotlist", {
    method: "POST",
    body: JSON.stringify({ action: "removeAccount", accountId, ...input })
  }).then((result) => {
    resetDouyinHotlistCache(result);
    return result;
  });
}

export function refreshDouyinHotlist(input: {
  accountIds?: string[];
  limit?: number;
  windowDays?: number;
  window?: string;
} = {}) {
  return requestJson<DouyinHotlistRefreshResult>("/api/douyin-hotlist", {
    method: "POST",
    body: JSON.stringify({ action: "refresh", ...input })
  }).then((result) => {
    resetDouyinHotlistCache(result);
    return result;
  });
}

export function getNewsNowStatus(signal?: AbortSignal) {
  return requestJson<import("./newsnow").NewsNowStatus>("/api/hotspots/newsnow", { signal, cache: "no-store" });
}

export function invalidateHotspotRadarCache() {
  trendRadarNativeStatusCache.invalidate();
}

export function deleteAccounts(accountIds: string[]) {
  invalidateTranscriptCache();
  return requestJson<{ deleted: string[] }>("/api/accounts", {
    method: "DELETE",
    body: JSON.stringify({ accountIds })
  }).finally(() => invalidateTranscriptCache());
}

export function transcribeVideo(input: {
  platform: Platform;
  accountId: string;
  videoId: string;
  mediaUrl?: string;
  allowRemoteDownload?: boolean;
}) {
  return requestJson("/api/transcribe", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function hydrateVideo(input: { platform: Platform; accountId: string; videoId: string }) {
  return requestJson<{ video: Video }>("/api/videos/hydrate", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function hydrateVideos(input: { platform: Platform; accountId: string; videoIds: string[] }) {
  return requestJson<{ videos: Video[]; failedCount: number }>("/api/videos/hydrate", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function batchTranscribe(input: {
  platform: Platform;
  accountId: string;
  limit: number | "all";
  videoIds?: string[];
  updateStyle?: boolean;
}) {
  return requestJson<BatchTranscribeResult>("/api/batch-transcribe", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function streamBatchTranscribe(
  input: {
    platform: Platform;
    accountId: string;
    limit: number | "all";
    videoIds?: string[];
    updateStyle?: boolean;
  },
  handlers: {
    onStage?: (payload: { stage: string; message: string; progress?: number }) => void;
    onVideo?: (payload: {
      videoId: string;
      title: string;
      status: "completed" | "skipped" | "failed";
      error?: string;
      completed: number;
      skipped: number;
      failed: number;
    }) => void;
    onResult?: (result: BatchTranscribeResult) => void;
  }
) {
  await readNdjsonStream<
    | { type: "stage"; stage: string; message: string; progress?: number }
    | { type: "result"; data: BatchTranscribeResult | ({ phase: "video" } & Record<string, unknown>) }
    | { type: "error"; message: string }
    | { type: "done" }
  >(
    "/api/batch-transcribe/stream",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    },
    (event) => {
      if (event.type === "stage") handlers.onStage?.(event);
      if (event.type === "result" && (event.data as { phase?: string }).phase === "video") {
        handlers.onVideo?.(event.data as never);
      }
      if (event.type === "result" && !(event.data as { phase?: string }).phase) {
        handlers.onResult?.(event.data as BatchTranscribeResult);
      }
    }
  );
}

export function getTranscript(input: TranscriptIdentity) {
  const params = new URLSearchParams({ platform: input.platform, accountId: input.accountId, videoId: input.videoId });
  return loadCachedTranscript(input, () => requestJson<{ transcript: string; revision: string | null; versions: TranscriptVersion[] }>(`/api/transcripts?${params.toString()}`));
}

export function saveTranscript(input: {
  platform: Platform;
  accountId: string;
  videoId: string;
  transcript: string;
  expectedRevision: string | null;
}) {
  invalidateTranscriptCache(input.platform, input.accountId, input.videoId);
  return requestJson<{
    transcript: string;
    revision: string | null;
    previousVersionCreated: boolean;
    versions: TranscriptVersion[];
  }>("/api/transcripts", {
    method: "PUT",
    body: JSON.stringify(input)
  }).finally(() => invalidateTranscriptCache(input.platform, input.accountId, input.videoId));
}

export function restoreTranscriptVersion(input: {
  platform: Platform;
  accountId: string;
  videoId: string;
  versionId: string;
  expectedRevision: string | null;
}) {
  invalidateTranscriptCache(input.platform, input.accountId, input.videoId);
  return requestJson<{
    transcript: string;
    revision: string | null;
    previousVersionCreated: boolean;
    versions: TranscriptVersion[];
  }>("/api/transcripts", {
    method: "PATCH",
    body: JSON.stringify(input)
  }).finally(() => invalidateTranscriptCache(input.platform, input.accountId, input.videoId));
}

export function getCachedEngagementRecords() {
  return engagementRecordsCache;
}

export function getEngagementRecords() {
  if (engagementRecordsCache) return Promise.resolve(engagementRecordsCache);
  if (engagementRecordsRequest) return engagementRecordsRequest;

  const cacheRevision = engagementRecordsCacheRevision;
  const request = requestJson<{ records: EngagementRecordSummary[] }>("/api/engagement")
    .then((result) => {
      return cacheRevision === engagementRecordsCacheRevision
        ? rememberEngagementRecordList(result.records)
        : result;
    })
    .finally(() => {
      if (engagementRecordsRequest === request) engagementRecordsRequest = null;
    });
  engagementRecordsRequest = request;
  return engagementRecordsRequest;
}

export function getEngagementRecord(recordId: string, options: { fresh?: boolean } = {}) {
  const cached = engagementRecordOverrides.get(recordId);
  if (cached && !options.fresh) return Promise.resolve(cached);
  return requestJson<{ record: EngagementRecord }>(`/api/engagement?recordId=${encodeURIComponent(recordId)}`)
    .then(({ record }) => {
      rememberEngagementRecords([record]);
      return record;
    });
}

export function invalidateEngagementRecordsCache() {
  engagementRecordsCacheRevision += 1;
  engagementRecordsCache = null;
  engagementRecordsRequest = null;
  engagementRecordOverrides.clear();
}

export function refreshEngagementRecords() {
  invalidateEngagementRecordsCache();
  return getEngagementRecords();
}

export type SingleVideoAssetKind = "video" | "cover" | "audio";

export type SingleVideoTranscribeResult = {
  url: string;
  resolvedUrl?: string;
  platform: Platform | "unknown";
  title?: string;
  sourceAccountName?: string;
  coverUrl?: string;
  mediaUrls?: string[];
  text: string;
  source: "platform_subtitle" | "volcengine" | "metadata";
  metadataTitle?: string;
  fallback?: boolean;
  fallbackReason?: string;
  timings?: { stage: string; ms: number }[];
};

export function transcribeSingleVideoLink(input: { url: string; titleHint?: string }) {
  return requestJson<{ result: SingleVideoTranscribeResult }>("/api/tools/single-video/transcribe", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function generatePublishCopy(input: PublishCopyInput) {
  return requestJson<PublishCopyResult>("/api/tools/publish-copy", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function downloadSingleVideoAsset(input: { url: string; kind: SingleVideoAssetKind }) {
  const response = await fetch("/api/tools/single-video/download", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(input),
    cache: "no-store"
  }).catch((error) => {
    throw new Error(describeRequestError(error));
  });

  if (!response.ok) {
    throw new Error(await readApiErrorResponse(response));
  }

  const fallbackName = input.kind === "cover" ? "视频封面.jpg" : input.kind === "audio" ? "视频音频.mp3" : "视频文件.mp4";
  const fileName = fileNameFromContentDisposition(response.headers.get("content-disposition")) || fallbackName;
  const blob = await response.blob().catch((error) => {
    throw new Error(`下载中断：${error instanceof Error && error.message ? error.message : "服务传输过程中断，请重试。"}`);
  });
  downloadBlob(blob, fileName);
  return { fileName };
}

export function deleteTranscript(input: { platform: Platform; accountId: string; videoId: string }) {
  invalidateTranscriptCache(input.platform, input.accountId, input.videoId);
  return requestJson<{ video: Video }>("/api/transcripts", {
    method: "DELETE",
    body: JSON.stringify(input)
  }).finally(() => invalidateTranscriptCache(input.platform, input.accountId, input.videoId));
}

export function deleteVideos(input: { platform: Platform; accountId: string; videoIds: string[] }) {
  invalidateTranscriptCache(input.platform, input.accountId, undefined);
  return requestJson<{ deleted: string[] }>("/api/videos", {
    method: "DELETE",
    body: JSON.stringify(input)
  }).finally(() => invalidateTranscriptCache(input.platform, input.accountId, undefined));
}

export type StyleGenerationResponse = {
  style: string;
  fallback: boolean;
  usedModel: string;
  fallbackReason?: string;
  cached?: boolean;
  generationMode?: "full" | "incremental" | "cached";
  sampleHash?: string;
  analysisCount?: number;
  analysisGeneratedCount?: number;
  analysisCachedCount?: number;
  analysisConcurrency?: number;
  inputChars?: number;
  firstDeltaMs?: number;
  totalMs?: number;
  wireApi?: string;
  reasoningEffort?: string;
  requestedServiceTier?: string;
  actualServiceTier?: string;
};

export function generateStyle(platform: Platform, accountId: string, force = false) {
  return requestJson<StyleGenerationResponse>("/api/style", {
    method: "POST",
    body: JSON.stringify({ platform, accountId, force })
  });
}

export async function streamGenerateStyle(
  input: {
    platform: Platform;
    accountId: string;
    force?: boolean;
  },
  handlers: {
    onStage?: (payload: { stage: string; message: string; progress?: number }) => void;
    onDelta?: (delta: string) => void;
    onResult?: (result: StyleGenerationResponse) => void;
  }
) {
  await readNdjsonStream<
    | { type: "stage"; stage: string; message: string; progress?: number }
    | { type: "delta"; delta: string }
    | { type: "result"; data: StyleGenerationResponse }
    | { type: "error"; message: string }
    | { type: "done" }
  >(
    "/api/style/stream",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    },
    (event) => {
      if (event.type === "stage") handlers.onStage?.(event);
      if (event.type === "delta") handlers.onDelta?.(event.delta);
      if (event.type === "result") handlers.onResult?.(event.data);
    }
  );
}

export function saveStyle(platform: Platform, accountId: string, content: string) {
  return requestJson<{ style: string }>("/api/style", {
    method: "PUT",
    body: JSON.stringify({ platform, accountId, content })
  });
}

export function writeCopy(input: WriteCopyRequest) {
  return requestJson<WriteGenerationResult>("/api/write", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function uploadWriterSourceFiles(files: File[]) {
  const formData = new FormData();
  files.forEach((file) => formData.append("files", file));

  const response = await fetch("/api/write/file", {
    method: "POST",
    body: formData,
    cache: "no-store"
  }).catch((error) => {
    throw new Error(describeRequestError(error));
  });

  if (!response.ok) {
    throw new Error(await readApiErrorResponse(response));
  }
  return response.json() as Promise<{ files: WriterSourceFileImport[] }>;
}

export type WriteChatStreamRequest = {
  styleRef: Extract<import("./types").WriteStyleReferenceInput, { targetType: "account" }>;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  useWebResearch?: boolean;
  parentDraftId?: string;
  sourceText?: string;
  supportDocLinks?: string;
  save?: boolean;
};

export type WriteChatStreamContext = {
  accountName: string;
  sampleTitles: string[];
  lengthProfile: { count: number; min: number; median: number; max: number } | null;
  research?: string;
  researchWarning?: string;
  reusedResearch?: boolean;
};

export type WriteChatStreamResult = WriteResult & {
  sampleTitles?: string[];
  lengthProfile?: { count: number; min: number; median: number; max: number } | null;
  researchWarning?: string;
  reusedResearch?: boolean;
};

export async function streamWriteChat(
  input: WriteChatStreamRequest,
  handlers: {
    signal?: AbortSignal;
    onStage?: (payload: { stage: string; message: string; progress?: number }) => void;
    onContext?: (context: WriteChatStreamContext) => void;
    onDelta?: (delta: string) => void;
    onResult?: (result: WriteChatStreamResult) => void;
  }
) {
  await readNdjsonStream<
    | { type: "stage"; stage: string; message: string; progress?: number }
    | { type: "context"; data: WriteChatStreamContext }
    | { type: "delta"; delta: string }
    | { type: "result"; data: WriteChatStreamResult }
    | { type: "error"; message: string }
    | { type: "done" }
  >(
    "/api/write/chat",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: handlers.signal
    },
    (event) => {
      if (event.type === "stage") handlers.onStage?.(event);
      if (event.type === "context") handlers.onContext?.(event.data);
      if (event.type === "delta") handlers.onDelta?.(event.delta);
      if (event.type === "result") {
        if (event.data.draft) rememberDrafts([event.data.draft]);
        handlers.onResult?.(event.data);
      }
    }
  );
}

export async function streamWriteCopy(
  input: WriteCopyRequest,
  handlers: {
    signal?: AbortSignal;
    onStage?: (payload: { stage: string; message: string; progress?: number }) => void;
    onDelta?: (delta: string) => void;
    onBatchStart?: (payload: {
      variants: Array<{ styleKey: string; styleTitle: string; sampleCount?: number }>;
      preparationFailures: import("./types").WriteVariantFailure[];
    }) => void;
    onVariantDelta?: (styleKey: string, delta: string) => void;
    onVariantDone?: (styleKey: string, result: import("./types").WriteVariantResult) => void;
    onVariantError?: (styleKey: string, failure: import("./types").WriteVariantFailure) => void;
    onResearch?: (research: string, warning?: string) => void;
    onResult?: (result: WriteGenerationResult) => void;
  }
) {
  await readNdjsonStream<
    | { type: "stage"; stage: string; message: string; progress?: number }
    | { type: "delta"; delta: string }
    | { type: "batch-start"; variants: Array<{ styleKey: string; styleTitle: string; sampleCount?: number }>; preparationFailures: import("./types").WriteVariantFailure[] }
    | { type: "variant-delta"; styleKey: string; delta: string }
    | { type: "variant-done"; styleKey: string; data: import("./types").WriteVariantResult }
    | { type: "variant-error"; styleKey: string; failure: import("./types").WriteVariantFailure }
    | { type: "result"; data: (Partial<WriteResult> & { phase?: string }) | WriteBatchResult }
    | { type: "error"; message: string }
    | { type: "done" }
  >(
    "/api/write/stream",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: handlers.signal
    },
    (event) => {
      if (event.type === "stage") {
        handlers.onStage?.(event);
      }
      if (event.type === "delta") {
        handlers.onDelta?.(event.delta);
      }
      if (event.type === "batch-start") {
        handlers.onBatchStart?.({ variants: event.variants, preparationFailures: event.preparationFailures });
      }
      if (event.type === "variant-delta") {
        handlers.onVariantDelta?.(event.styleKey, event.delta);
      }
      if (event.type === "variant-done") {
        if (event.data.draft) rememberDrafts([event.data.draft]);
        handlers.onVariantDone?.(event.styleKey, event.data);
      }
      if (event.type === "variant-error") {
        handlers.onVariantError?.(event.styleKey, event.failure);
      }
      if (event.type === "result") {
        if ("kind" in event.data && event.data.kind === "write-batch") {
          const drafts = event.data.results.flatMap(item => item.draft ? [item.draft] : []);
          if (drafts.length) rememberDrafts(drafts);
          handlers.onResult?.(event.data);
          return;
        }
        const singleData = event.data as Partial<WriteResult> & { phase?: string; researchWarning?: string };
        if (singleData.phase === "research" && (singleData.research || singleData.researchWarning)) {
          handlers.onResearch?.(singleData.research || "", singleData.researchWarning);
        }
        if (typeof singleData.content === "string" && typeof singleData.usedModel === "string") {
          if (singleData.draft) rememberDrafts([singleData.draft]);
          handlers.onResult?.({
            content: singleData.content,
            research: singleData.research,
            contextFingerprint: singleData.contextFingerprint,
            sourceDigest: singleData.sourceDigest,
            draft: singleData.draft,
            usedModel: singleData.usedModel,
            fallback: Boolean(singleData.fallback),
            fallbackReason: singleData.fallbackReason
          });
        }
      }
    }
  );
}

export function saveDraft(input: DraftSaveInput) {
  return requestJson<Draft>("/api/drafts", {
    method: "POST",
    body: JSON.stringify(input)
  }).then((draft) => {
    rememberDrafts([draft]);
    return draft;
  });
}

export function renameDraft(input: { draftId: string; title: string }) {
  return requestJson<Draft>("/api/drafts", {
    method: "PATCH",
    body: JSON.stringify(input)
  }).then((draft) => {
    rememberDrafts([draft]);
    return draft;
  });
}

export function getDrafts() {
  if (draftsCache) return Promise.resolve(draftsCache);
  if (draftsRequest) return draftsRequest;

  const cacheRevision = draftsCacheRevision;
  const request = requestJson<{ drafts: DraftSummary[] }>("/api/drafts")
    .then((result) => {
      return cacheRevision === draftsCacheRevision ? rememberDraftList(result.drafts) : result;
    })
    .finally(() => {
      if (draftsRequest === request) draftsRequest = null;
    });
  draftsRequest = request;
  return draftsRequest;
}

export function getDraft(draftId: string, options: { fresh?: boolean } = {}) {
  const cached = draftOverrides.get(draftId);
  if (cached && !options.fresh) return Promise.resolve(cached);
  return requestJson<{ draft: Draft }>(`/api/drafts?draftId=${encodeURIComponent(draftId)}`)
    .then(({ draft }) => {
      rememberDrafts([draft]);
      return draft;
    });
}

export function getWriterHistoryDraft(draftId: string) {
  return requestJson<{ draft: Draft; batch: Draft[] }>(`/api/drafts?draftId=${encodeURIComponent(draftId)}&includeBatch=1`)
    .then((result) => {
      rememberDrafts(result.batch);
      return result;
    });
}

export function invalidateDraftsCache() {
  draftsCacheRevision += 1;
  draftsCache = null;
  draftsRequest = null;
  draftOverrides.clear();
}

export function refreshDrafts() {
  invalidateDraftsCache();
  return getDrafts();
}

export function getCachedDrafts() {
  return draftsCache;
}

export function deleteDrafts(draftIds: string[]) {
  return requestJson<{ deleted: string[] }>("/api/drafts", {
    method: "DELETE",
    body: JSON.stringify({ draftIds })
  }).then((result) => {
    for (const draftId of result.deleted) {
      deletedDraftIds.add(draftId);
      draftOverrides.delete(draftId);
    }
    if (draftsCache) {
      const deleted = new Set(result.deleted);
      draftsCache = {
        drafts: draftsCache.drafts.filter((draft) => !deleted.has(draft.id))
      };
    }
    return result;
  });
}

export function deleteEngagementRecords(recordIds: string[]) {
  return requestJson<{ deleted: string[] }>("/api/engagement", {
    method: "DELETE",
    body: JSON.stringify({ recordIds })
  }).then((result) => {
    for (const recordId of result.deleted) engagementRecordOverrides.delete(recordId);
    if (engagementRecordsCache) {
      const deleted = new Set(result.deleted);
      engagementRecordsCache = {
        records: engagementRecordsCache.records.filter((record) => !deleted.has(record.id))
      };
    }
    return result;
  });
}

export async function exportEngagementRecord(recordId: string) {
  const params = new URLSearchParams({ recordId });
  const response = await fetch(`/api/engagement/export?${params.toString()}`, {
    cache: "no-store"
  }).catch((error) => {
    throw new Error(describeRequestError(error));
  });

  if (!response.ok) {
    throw new Error(await readApiErrorResponse(response));
  }

  const fileName = fileNameFromContentDisposition(response.headers.get("content-disposition")) || "数据维护.docx";
  downloadBlob(await response.blob(), fileName);
  return { fileName };
}

export function generateDraftEngagement(input: {
  draftId: string;
  commentCount: number;
  danmakuCount: number;
}) {
  return requestJson<{
    draft: Draft;
    comments?: Draft["assets"] extends infer Assets
      ? Assets extends { comments?: infer Comments }
        ? Comments
        : never
      : never;
    danmaku?: Draft["assets"] extends infer Assets
      ? Assets extends { danmaku?: infer Danmaku }
        ? Danmaku
        : never
      : never;
    supportsDanmaku: boolean;
  }>("/api/draft-assets/engagement", {
    method: "POST",
    body: JSON.stringify(input)
  }).then((result) => {
    rememberDrafts([result.draft]);
    return result;
  });
}

export function generateEngagement(input: EngagementGenerationRequest) {
  return requestJson<{
    draft?: Draft;
    record: EngagementRecord;
    comments?: EngagementRecord["comments"];
    danmaku?: EngagementRecord["danmaku"];
  }>("/api/engagement", {
    method: "POST",
    body: JSON.stringify(input)
  }).then((result) => {
    if (result.draft) rememberDrafts([result.draft]);
    rememberEngagementRecords([result.record]);
    return result;
  });
}

export function draftAssetFileUrl(draftId: string, path: string) {
  const params = new URLSearchParams({ draftId, path });
  return `/api/draft-assets/file?${params.toString()}`;
}

export function publishFeishuDocument(input: { title: string; content: string }) {
  return requestJson<{ title: string; documentId: string; url: string }>("/api/feishu/document", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export type WorkspaceHealthResponse = {
  appMode?: "workspace";
  opencli: { ok: boolean; bin: string; version: string };
  libraryRoot: string;
  volcengineAsrConfigured: boolean;
  chatConfigured: boolean;
  chatReachable: boolean;
  chat: {
    baseUrl: string;
    model: string;
    wireApi: "responses" | "chat_completions" | "auto";
    reasoningEffort: "none" | "low" | "medium" | "high" | "xhigh";
    serviceTier: string;
    responsesUrlConfigured: boolean;
    chatCompletionsUrlConfigured: boolean;
    proxyConfigured: boolean;
    configured: boolean;
    primary: {
      baseUrl: string;
      model: string;
      wireApi: "responses" | "chat_completions" | "auto";
      reasoningEffort: "none" | "low" | "medium" | "high" | "xhigh";
      serviceTier: string;
      responsesUrlConfigured: boolean;
      chatCompletionsUrlConfigured: boolean;
      proxyConfigured: boolean;
      configured: boolean;
    };
    fallback: {
      baseUrl: string;
      model: string;
      wireApi: "responses" | "chat_completions" | "auto";
      reasoningEffort: "none" | "low" | "medium" | "high" | "xhigh";
      serviceTier: string;
      responsesUrlConfigured: boolean;
      chatCompletionsUrlConfigured: boolean;
      proxyConfigured: boolean;
      configured: boolean;
    };
    fallbackEnabled: boolean;
    fallbackConfigured: boolean;
  };
  chatProbe: {
    ok: boolean;
    configured: boolean;
    source: "primary" | "fallback";
    model: string;
    wireApi: "responses" | "chat_completions" | "auto";
    attemptedWireApi?: "responses" | "chat_completions";
    endpoint?: string;
    latencyMs?: number;
    checkedAt: string;
    errorKind?: "not_configured" | "auth" | "quota" | "rate_limit" | "timeout" | "network" | "server" | "endpoint" | "parse" | "empty" | "unknown";
    message?: string;
    rawError?: string;
    primaryErrorKind?: "not_configured" | "auth" | "quota" | "rate_limit" | "timeout" | "network" | "server" | "endpoint" | "parse" | "empty" | "unknown";
    primaryMessage?: string;
    primaryRawError?: string;
  };
  imageConfigured?: boolean;
  image?: {
    baseUrl: string;
    model: string;
    size: string;
    quality: string;
    proxyConfigured: boolean;
    configured: boolean;
  };
  feishuConfigured: boolean;
  feishu: {
    configured: boolean;
    mode: "lark-cli";
    opencliBin: string;
    identity: string;
    folderConfigured: boolean;
    doctor: { ok: boolean; message: string };
  };
};

export type GrossMarginHealthResponse = {
  appMode: "gross-margin";
  opencli: { ok: boolean; version: string; error?: string };
  storage: { ok: boolean; root: string; error?: string };
};

export type HealthResponse = WorkspaceHealthResponse | GrossMarginHealthResponse;

export async function getHealth(): Promise<HealthResponse> {
  const response = await fetch("/api/health", {
    headers: { "Content-Type": "application/json" },
    cache: "no-store"
  }).catch((error) => {
    throw new Error(describeRequestError(error));
  });
  const fallbackResponse = response.clone();
  const data = await response.json().catch(async () => {
    const text = await fallbackResponse.text().catch(() => "");
    return { error: summarizeHttpError(response.status, text, response.headers.get("content-type")) };
  });

  if (!response.ok && !isGrossMarginHealthResponse(data)) {
    throw new Error(formatApiErrorResponse(response, data));
  }
  return data as HealthResponse;
}

export function getRemoteStatus(options: { fresh?: boolean; signal?: AbortSignal } = {}) {
  const params = new URLSearchParams();
  if (options.fresh) params.set("fresh", "1");
  const suffix = params.size ? `?${params.toString()}` : "";
  return requestJson<RemoteStatusResponse>(`/api/remote/status${suffix}`, {
    signal: options.signal
  });
}

export function getServiceMode(signal?: AbortSignal) {
  return requestJson<ServiceModeStatus>("/api/remote/service-mode", { signal });
}

export function switchServiceMode(mode: ServiceMode) {
  return requestJson<{ accepted: boolean }>("/api/remote/service-mode", {
    method: "POST", body: JSON.stringify({ mode })
  });
}

function isGrossMarginHealthResponse(value: unknown): value is GrossMarginHealthResponse {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as { appMode?: unknown }).appMode === "gross-margin" &&
    typeof (value as { opencli?: unknown }).opencli === "object" &&
    typeof (value as { storage?: unknown }).storage === "object"
  );
}

export function updateWriterPreference(input: { action: "remember"; draftId: string; text: string } | { action: "undo"; draftId: string; preferenceId: string }) {
  return requestJson<{ preferenceId: string; reference: import("./types").WriteStyleReferenceInput; action: "remember" | "undo" }>("/api/write/preference", { method: "POST", body: JSON.stringify(input) });
}

const imageRecordsCache = createSingletonCache<ImageGenerationList>();
const imageConfigCache = createSingletonCache<ImageGenerationConfig>();
const imageListRequests = new Map<string, Promise<ImageGenerationList>>();
const imageDetailCache = createKeyedCache<{ record: ImageGenerationRecord; references: ImageFile[] }>({ maxEntries: 60 });
export function getCachedImageRecords() {
  return imageRecordsCache.peek();
}
export function seedImageRecords(list: ImageGenerationList | null | undefined) {
  imageRecordsCache.seed(list);
}
export function getCachedImageGenerationConfig() {
  return imageConfigCache.peek();
}
export function seedImageGenerationConfig(config: ImageGenerationConfig | null | undefined) {
  imageConfigCache.seed(config);
}
export function getCachedImageGenerationRecord(id: string) {
  return imageDetailCache.peek(id);
}
export function invalidateImageRecordsCache() {
  imageRecordsCache.invalidate();
  imageListRequests.clear();
  imageDetailCache.invalidate();
}
export function getImageRecords(offset = 0, canvasId?: string, limit = 40) {
  if (canvasId || offset || limit !== 40) {
    const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    if (canvasId) params.set("canvasId", canvasId);
    const url = `/api/images?${params}`;
    const pending = imageListRequests.get(url);
    if (pending) return pending;
    const request = requestJson<ImageGenerationList>(url).finally(() => { if (imageListRequests.get(url) === request) imageListRequests.delete(url); });
    imageListRequests.set(url, request);
    return request;
  }
  return imageRecordsCache.load(() => requestJson<ImageGenerationList>("/api/images"));
}
export function getImageGenerationConfig() {
  return imageConfigCache.load(() => requestJson<ImageGenerationConfig>("/api/images/config"));
}
export function getImageGenerationRecord(id: string) {
  return imageDetailCache.load(id, () => requestJson<{ record: ImageGenerationRecord; references: ImageFile[] }>(`/api/images/${encodeURIComponent(id)}`));
}
export function getImageGenerationRecordsBatch(ids: string[]) {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (!uniqueIds.length) return Promise.resolve<Array<{ record: ImageGenerationRecord; references: ImageFile[] }>>([]);
  const missing = uniqueIds.filter((id) => !imageDetailCache.peek(id));
  if (!missing.length) {
    return Promise.resolve(
      uniqueIds
        .map((id) => imageDetailCache.peek(id))
        .filter((item): item is { record: ImageGenerationRecord; references: ImageFile[] } => Boolean(item))
    );
  }
  const params = new URLSearchParams();
  missing.forEach((id) => params.append("detailId", id));
  return requestJson<{ items: Array<{ record: ImageGenerationRecord; references: ImageFile[] }> }>(`/api/images?${params.toString()}`)
    .then(({ items }) => {
      for (const item of items) {
        imageDetailCache.set(item.record.id, item);
      }
      return uniqueIds
        .map((id) => imageDetailCache.peek(id))
        .filter((item): item is { record: ImageGenerationRecord; references: ImageFile[] } => Boolean(item));
    });
}
export async function uploadImageReferences(files: File[]) {
  const form = new FormData();
  files.forEach((file) => form.append("files", file));
  const response = await fetch("/api/images/references", { method: "POST", body: form }).catch((error) => {
    throw new Error(describeRequestError(error));
  });
  const data = await response.json().catch(() => { throw new Error("上传图片响应无效，请检查服务状态。"); }) as { references: ImageFile[]; error?: unknown };
  if (!response.ok) throw new Error(normalizeApiError(data.error) || "上传参考图失败，请重试。");
  return data;
}

export async function deleteImageGenerationRecords(input: { action: "delete"; id: string } | { action: "clear-failed" }) {
  const result = await requestJson<import("./image-generation-types").ImageRecordDeleteResult>("/api/images", { method: "DELETE", body: JSON.stringify(input) });
  invalidateImageRecordsCache();
  return result;
}

export function getCachedTrendRadarNativeStatus() {
  return trendRadarNativeStatusCache.peek();
}

export function seedTrendRadarNativeStatus(status: import("./trendradar-native-types").TrendRadarNativeStatus | null | undefined) {
  trendRadarNativeStatusCache.seed(status);
}

export function getTrendRadarNativeStatus(signal?: AbortSignal, options: { force?: boolean } = {}) {
  return trendRadarNativeStatusCache.load(
    () => requestJson<import("./trendradar-native-types").TrendRadarNativeStatus>("/api/hotspots/native", { signal, cache: "no-store" }),
    { signal, force: options.force }
  );
}
