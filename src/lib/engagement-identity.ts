import { getGrossMarginAccountDisplayName, normalizeGrossMarginAccountName } from "./gross-margin-account-names";
import { getGrossMarginMonitorProjectName } from "./gross-margin-projects";
import { extractBvid, extractDouyinAwemeId, getVideoComparableKey } from "./platform-links";
import type {
  EngagementRecord,
  EngagementRecordSummary,
  GrossMarginMonitorRecord,
  GrossMarginProjectOrder
} from "./types";

export type EngagementIdentityResolution = {
  sourceAccountName?: string;
  projectName?: string;
};

export type EngagementIdentityInput = Pick<
  EngagementRecord,
  "sourceAccountName" | "projectName" | "sourceUrl" | "resolvedUrl" | "comments"
> & {
  researchProjectName?: string;
};

export type EngagementIdentityLookup = {
  resolve: (record: EngagementIdentityInput) => EngagementIdentityResolution;
};

export function buildEngagementVideoMatchKeys(...values: Array<string | undefined>) {
  const keys = new Set<string>();
  for (const value of values) {
    const input = value?.trim();
    if (!input) continue;

    if (isStableMonitorKey(input)) keys.add(input.toLowerCase());

    const bvid = extractBvid(input);
    if (bvid) keys.add(`bilibili:${bvid.toUpperCase()}`);

    const awemeId = extractDouyinAwemeId(input);
    if (awemeId) keys.add(`douyin:${awemeId}`);

    const comparableKey = getVideoComparableKey(input);
    if (isStableMonitorKey(comparableKey)) keys.add(comparableKey.toLowerCase());

    const urlKey = normalizeUrlKey(input);
    if (urlKey) keys.add(urlKey);
  }
  return keys;
}

export function hasSharedEngagementVideoKey(left: Set<string>, right: Set<string>) {
  for (const key of left) {
    if (right.has(key)) return true;
  }
  return false;
}

export function extractEngagementResearchProjectName(
  record: Pick<EngagementRecord, "comments">
) {
  const anchor = record.comments?.diagnostics?.relatedResearch?.searchAnchors
    ?.map((item) => item.trim())
    .find(Boolean);
  return anchor || undefined;
}

export function createEngagementIdentityLookup(
  monitorRecords: GrossMarginMonitorRecord[],
  projectOrders: GrossMarginProjectOrder[]
): EngagementIdentityLookup {
  const monitorByKey = new Map<string, GrossMarginMonitorRecord>();
  for (const item of monitorRecords) {
    for (const key of buildEngagementVideoMatchKeys(item.videoUrl, item.videoKey)) {
      if (!monitorByKey.has(key)) monitorByKey.set(key, item);
    }
  }

  const orderByKey = new Map<string, GrossMarginProjectOrder>();
  for (const order of projectOrders) {
    if (!order.videoUrl?.trim()) continue;
    for (const key of buildEngagementVideoMatchKeys(order.videoUrl)) {
      if (!orderByKey.has(key)) orderByKey.set(key, order);
    }
  }

  return {
    resolve(record) {
      const recordKeys = buildEngagementVideoMatchKeys(record.sourceUrl, record.resolvedUrl);
      let monitorRecord: GrossMarginMonitorRecord | undefined;
      let projectOrder: GrossMarginProjectOrder | undefined;

      for (const key of recordKeys) {
        if (!monitorRecord) monitorRecord = monitorByKey.get(key);
        if (!projectOrder) projectOrder = orderByKey.get(key);
        if (monitorRecord && projectOrder) break;
      }

      const sourceAccountName = record.sourceAccountName?.trim()
        || monitorRecord?.accountName?.trim()
        || projectOrder?.accountName?.trim()
        || undefined;
      const monitorProjectName = monitorRecord
        ? getGrossMarginMonitorProjectName(monitorRecord, projectOrders).trim()
        : "";
      const projectName = monitorProjectName
        || projectOrder?.projectName?.trim()
        || record.projectName?.trim()
        || record.researchProjectName?.trim()
        || extractEngagementResearchProjectName(record)
        || undefined;

      return { sourceAccountName, projectName };
    }
  };
}

export function formatEngagementHistoryLabel(
  record: Pick<EngagementRecordSummary, "title" | "sourceAccountName" | "projectName">
) {
  const rawAccount = record.sourceAccountName?.trim() || "";
  const account = rawAccount ? (getGrossMarginAccountDisplayName(rawAccount) || rawAccount) : "";
  const project = record.projectName?.trim() || record.title?.trim() || "";

  if (account && project) {
    if (normalizeGrossMarginAccountName(account) === normalizeGrossMarginAccountName(project)) {
      return account;
    }
    return `${account} · ${project}`;
  }
  return account || project || "未命名记录";
}

export function getEngagementHistoryTitleTooltip(
  record: Pick<EngagementRecordSummary, "title" | "sourceAccountName" | "projectName">
) {
  const label = formatEngagementHistoryLabel(record);
  const rawTitle = record.title?.trim() || "";
  if (rawTitle && rawTitle !== label && rawTitle !== record.projectName?.trim()) {
    return `${label}｜${rawTitle}`;
  }
  return label;
}

function isStableMonitorKey(value: string) {
  return /^douyin:\d{10,}$/i.test(value) || /^bilibili:BV[0-9A-Za-z]+$/i.test(value);
}

function normalizeUrlKey(value?: string) {
  const input = value?.trim();
  if (!input) return "";
  try {
    const parsed = new URL(input);
    const host = parsed.hostname.replace(/^www\./, "");
    const pathname = parsed.pathname.replace(/\/$/, "");
    const searchKey = getStableSearchKey(parsed.searchParams);
    if (!pathname && !searchKey) return "";
    if (pathname === "/" && !searchKey) return "";
    if (searchKey) return `${host}${pathname}?${searchKey}`.toLowerCase();
    return `${host}${pathname}`.toLowerCase();
  } catch {
    const normalized = input.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "").toLowerCase();
    return normalized.includes("/") ? normalized : "";
  }
}

function getStableSearchKey(searchParams: URLSearchParams) {
  for (const key of ["bvid", "aid", "aweme_id", "modal_id", "item_id"]) {
    const value = searchParams.get(key)?.trim();
    if (value) return `${key}=${value}`;
  }
  return "";
}
