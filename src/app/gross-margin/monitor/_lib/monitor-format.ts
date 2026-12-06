import { parseGrossMarginMetric } from "@/lib/gross-margin-calculator";
import type { GrossMarginMonitorMetric, GrossMarginMonitorRecord } from "@/lib/types";
import { formatSampleDuration, getMonitorPlayGrowth, type PlayGrowthRange } from "../../_lib/monitor-growth";

export function formatTargetSummary(record: GrossMarginMonitorRecord) {
  return record.metrics
    .slice(0, 4)
    .map((metric) => `${getMetricLabel(metric)}${formatMetric(metric.target, record.platform)}`)
    .join("，") || "无可监控目标";
}

export function buildMonitorDifferenceText(record: GrossMarginMonitorRecord) {
  const lines = getDisplayMetrics(record)
    .filter((metric) => metric.difference > 0)
    .map((metric) => `${getMetricLabel(metric)}：${formatGapMetric(metric.difference, metric.service, record.platform)}`)
    .filter(Boolean);
  const growth = getMonitorPlayGrowth(record.playSamples, Date.now());
  const growthLines = growth.day ? [
    `近24小时采样增长：${formatPlayGrowth(growth.day, record.platform)}`,
    `采样时段：${formatDateTime(growth.day.first.capturedAt)} 至 ${formatDateTime(growth.day.latest.capturedAt)}（实测${formatSampleDuration(growth.day.durationMs)}）${growth.stale ? "，数据待更新" : ""}`
  ] : [];

  return ["目前差额：", ...lines, ...growthLines].join("\n");
}

export function isBlueLinkFetchWarning(warning: string) {
  return warning.includes("蓝链点击目前没有稳定公开抓取来源");
}

export function getMetricLabel(metric: GrossMarginMonitorMetric) {
  if (metric.service === "play") return "播放";
  return metric.label;
}

export function getDisplayMetrics(record: GrossMarginMonitorRecord) {
  const order: GrossMarginMonitorMetric["service"][] = ["play", "danmaku", "comment", "like", "favorite", "coin", "share", "blueLink", "douPlus", "mustFire"];
  const index = new Map(order.map((service, position) => [service, position]));
  return [...record.metrics].sort((left, right) => (index.get(left.service) ?? 999) - (index.get(right.service) ?? 999));
}

export function getPlayActivity(growth: ReturnType<typeof getMonitorPlayGrowth>) {
  if (!growth.latest) return { label: "待采样", tone: "pending" };
  if (growth.stale) return { label: "待更新", tone: "pending" };
  if (!growth.recent) return { label: "待对比", tone: "pending" };
  if (growth.recent.delta > 0) return { label: "有增长", tone: "positive" };
  if (growth.recent.delta < 0) return { label: "有回落", tone: "negative" };
  return { label: "未增长", tone: "neutral" };
}

export function partitionDisplayMetrics(record: GrossMarginMonitorRecord) {
  const metrics = getDisplayMetrics(record);
  const pending: GrossMarginMonitorMetric[] = [];
  const met: GrossMarginMonitorMetric[] = [];
  for (const metric of metrics) {
    if (isMetricMet(metric)) met.push(metric);
    else pending.push(metric);
  }
  // 未达标项按缺口比例从高到低排，同比例保留原有指标顺序。
  pending.sort((left, right) => {
    const leftRatio = typeof left.current === "number" ? left.differencePercent : -1;
    const rightRatio = typeof right.current === "number" ? right.differencePercent : -1;
    return rightRatio - leftRatio;
  });
  return { pending, met };
}

export function getGrowthTone(range: PlayGrowthRange | null) {
  return range === null || range.delta === 0 ? "muted" : range.delta > 0 ? "positive" : "negative";
}

export function getOverallGap(record: GrossMarginMonitorRecord) {
  const refreshedMetrics = record.metrics.filter((metric) => typeof metric.current === "number" && metric.target > 0);
  const target = refreshedMetrics.reduce((sum, metric) => sum + metric.target, 0);
  const difference = refreshedMetrics.reduce((sum, metric) => sum + metric.difference, 0);
  return {
    difference,
    percent: target > 0 ? difference / target : 0,
    target
  };
}

export function getOverallGapTone(percent: number, status: GrossMarginMonitorRecord["status"]) {
  if (status === "pending") return "neutral";
  if (percent >= 0.75) return "danger";
  if (status === "partial") return "warning";
  if (percent >= 0.45) return "warning";
  if (percent >= 0.0005) return "calm";
  return "neutral";
}

export function getOverallGapLabel(
  gap: { percent: number; target: number },
  tone: ReturnType<typeof getOverallGapTone>,
  status: GrossMarginMonitorRecord["status"]
) {
  if (!gap.target) return status === "pending" ? "等待首刷" : "暂无目标";
  if (status === "failed") return "刷新失败";
  if (status === "partial") return "数据不完整";
  if (tone === "danger") return "严重缺口";
  if (tone === "warning") return "较大缺口";
  if (tone === "calm") return "轻微缺口";
  if (gap.percent > 0) return "基本达标";
  return "已达目标";
}

export function formatStatus(status: GrossMarginMonitorRecord["status"]) {
  if (status === "completed") return "已刷新";
  if (status === "partial") return "部分刷新";
  if (status === "failed") return "失败";
  return "待刷新";
}

export function formatOverallGap(gap: { percent: number; target: number }, status: GrossMarginMonitorRecord["status"]) {
  if (!gap.target) return status === "pending" ? "待刷新" : "无目标";
  return formatPercent(gap.percent);
}

export function formatMetricPercent(metric: GrossMarginMonitorMetric) {
  if (metric.manualOnly && metric.service !== "mustFire") return "/";
  if (metric.service === "mustFire" && typeof metric.current !== "number") return "待填写";
  if (typeof metric.current !== "number") return "待刷新";
  if (metric.difference <= 0) return "已达标";
  return formatPercent(metric.differencePercent);
}

export function isMetricMet(metric: GrossMarginMonitorMetric) {
  if (metric.manualOnly && metric.service !== "mustFire") return false;
  return typeof metric.current === "number" && metric.difference <= 0;
}

export function formatMetricCurrentValue(metric: GrossMarginMonitorMetric, platform: GrossMarginMonitorRecord["platform"]) {
  if (metric.service === "mustFire" && typeof metric.current === "number") return `${metric.current.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}元`;
  if (metric.manualOnly && typeof metric.current !== "number") return "手动确认";
  if (typeof metric.current !== "number") return "未刷新";
  return formatMetric(metric.current, platform);
}

export function getMetricProgress(metric: GrossMarginMonitorMetric) {
  if (typeof metric.current !== "number" || metric.current <= 0 || metric.target <= 0) return 0;
  return Math.min(100, Math.max(4, (metric.current / metric.target) * 100));
}

export function getMetricRefreshDelta(record: GrossMarginMonitorRecord, service: GrossMarginMonitorMetric["service"]) {
  const current = record.currentStats?.[service];
  if (typeof current !== "number" || record.status === "failed" || record.status === "pending") return null;
  if (service === "mustFire" || (service === "play" && record.platform === "douyin")) return null;
  const previous = record.previousStats?.[service];
  return typeof previous === "number" ? current - previous : null;
}

export function formatMetric(value: number, platform: GrossMarginMonitorRecord["platform"]) {
  if (value >= 10000) return `${stripZeros((value / 10000).toFixed(2))}${platform === "bilibili" ? "W" : "万"}`;
  return String(Math.round(value));
}

export function formatGapMetric(value: number, service: GrossMarginMonitorMetric["service"], platform: GrossMarginMonitorRecord["platform"]) {
  if (service === "play" && value >= 10000) {
    return `${stripZeros((value / 10000).toFixed(2))}${platform === "bilibili" ? "W" : "万"}`;
  }
  return String(Math.round(value));
}

export function formatMetricRefreshDelta(value: number, service: GrossMarginMonitorMetric["service"], platform: GrossMarginMonitorRecord["platform"]) {
  if (value === 0) return "0";
  const sign = value > 0 ? "+" : "-";
  const absolute = Math.abs(value);
  return `${sign}${formatGapMetric(absolute, service, platform)}`;
}

export function formatPlayGrowth(range: PlayGrowthRange | null, platform: GrossMarginMonitorRecord["platform"]) {
  return range ? formatMetricRefreshDelta(range.delta, "play", platform) : "—";
}

export function formatPlayGrowthTitle(range: PlayGrowthRange | null, platform: GrossMarginMonitorRecord["platform"]) {
  if (!range) return "至少需要两次有效播放采样；未采样不代表没有增长。";
  return `${formatDateTime(range.first.capturedAt)} 至 ${formatDateTime(range.latest.capturedAt)}：${formatMetric(range.first.value, platform)} → ${formatMetric(range.latest.value, platform)}。实测${formatSampleDuration(range.durationMs)}，${range.sampleCount}次采样。仅计算实际采样差值，不推算未覆盖时段，也不代表投放带来的净增长。`;
}

export function formatPercent(value: number) {
  return `${(value * 100).toFixed(1)}%`;
}

export function formatEditableMetricValue(value: number) {
  return String(Math.round(value));
}

export function parseMetricInput(value: string) {
  const parsed = parseGrossMarginMetric(value);
  return parsed === null ? null : Math.round(parsed);
}

export function stripZeros(value: string) {
  return value.replace(/\.?0+$/, "");
}

export function formatDateTime(value?: string) {
  if (!value) return "尚未刷新";
  const date = new Date(value);
  if (Number.isNaN(+date)) return "时间无效";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function formatMonthDay(value?: string) {
  if (!value) return "--/--";
  const date = new Date(value);
  if (Number.isNaN(+date)) return "--/--";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit"
  });
}

export function formatRefreshAge(value: string | undefined, now: number) {
  if (!value) return "尚未刷新";
  const time = +new Date(value);
  if (Number.isNaN(time)) return "尚未刷新";
  const diffMs = Math.max(0, now - time);
  if (diffMs < 60_000) return "刚刚更新";
  if (diffMs < 60 * 60_000) return `${Math.floor(diffMs / 60_000)}分钟前`;
  const date = new Date(time);
  const current = new Date(now);
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) {
    return `更新 ${date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  }
  return `更新 ${formatDateTime(value)}`;
}

export type MonitorSortMode = "recent" | "gap" | "account";

export function parseMonitorSortMode(value: string | null): MonitorSortMode {
  if (value === "account" || value === "gap") return value;
  return "recent";
}

export function compareMonitorRecords(
  left: GrossMarginMonitorRecord,
  right: GrossMarginMonitorRecord,
  sortMode: MonitorSortMode,
  normalizeAccount: (name: string) => string
) {
  if (sortMode === "account") {
    const leftAccount = normalizeAccount(left.accountName || "");
    const rightAccount = normalizeAccount(right.accountName || "");
    if (!leftAccount && rightAccount) return 1;
    if (leftAccount && !rightAccount) return -1;
    const accountDiff = leftAccount.localeCompare(rightAccount, "zh-CN", { numeric: true });
    if (accountDiff !== 0) return accountDiff;
  } else if (sortMode === "gap") {
    const leftGap = getOverallGap(left);
    const rightGap = getOverallGap(right);
    const gapPercentDiff = rightGap.percent - leftGap.percent;
    if (Math.abs(gapPercentDiff) > 0.0001) return gapPercentDiff;
    const maxGapDiff = (right.maxDifferencePercent || 0) - (left.maxDifferencePercent || 0);
    if (Math.abs(maxGapDiff) > 0.0001) return maxGapDiff;
  }
  const publishedTimeDiff = getSortTime(right.publishedAt) - getSortTime(left.publishedAt);
  if (publishedTimeDiff !== 0) return publishedTimeDiff;
  return getSortTime(right.updatedAt) - getSortTime(left.updatedAt);
}

export function getSortTime(value?: string) {
  if (!value) return Number.NEGATIVE_INFINITY;
  const time = +new Date(value);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

export function getDayBoundaryTime(value: string, mode: "start" | "end") {
  if (!value) return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  return mode === "start"
    ? new Date(year, month, day, 0, 0, 0, 0).getTime()
    : new Date(year, month, day, 23, 59, 59, 999).getTime();
}
