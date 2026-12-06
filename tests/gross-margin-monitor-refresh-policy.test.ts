import assert from "node:assert/strict";
import test from "node:test";
import { getAutomaticMonitorRefreshRecordIds, MONITOR_AUTO_REFRESH_INTERVAL_MS } from "../src/app/gross-margin/_lib/monitor-refresh-policy";
import {
  compareMonitorRecords,
  formatMetricPercent,
  formatRefreshAge,
  getGrowthTone,
  getMetricProgress,
  isMetricMet,
  parseMonitorSortMode,
  partitionDisplayMetrics
} from "../src/app/gross-margin/monitor/_lib/monitor-format";
import { getGrossMarginLibrary, invalidateGrossMarginLibraryCache, refreshGrossMarginLibraryCache } from "../src/lib/client";
import type { GrossMarginMonitorMetric, GrossMarginMonitorRecord } from "../src/lib/types";

const now = Date.parse("2026-10-15T12:00:00+08:00");
const record = (id: string, minutesAgo: number) => ({ id, lastRefreshedAt: new Date(now - minutesAgo * 60_000).toISOString(), createdAt: new Date(now - 24 * 60 * 60_000).toISOString() });

test("满一小时才自动抓取，手动刚刷新过的记录跳过", () => {
  assert.equal(MONITOR_AUTO_REFRESH_INTERVAL_MS, 60 * 60_000);
  assert.deepEqual(getAutomaticMonitorRefreshRecordIds([record("59m", 59), record("60m", 60), record("61m", 61), record("manual", 1)], now, 0), ["60m", "61m"]);
});

test("启动失败、取消与终态后仍有小时冷却，不会每分钟重试", () => {
  assert.deepEqual(getAutomaticMonitorRefreshRecordIds([record("old", 120)], now, now - 59 * 60_000), []);
  assert.deepEqual(getAutomaticMonitorRefreshRecordIds([record("old", 120)], now, now - 60 * 60_000), ["old"]);
});

test("新记录以创建时间为基线，时钟回退不重复抓取", () => {
  const records = [{ id: "new", createdAt: new Date(now - 5 * 60_000).toISOString() }, { id: "due", createdAt: new Date(now - 60 * 60_000).toISOString() }];
  assert.deepEqual(getAutomaticMonitorRefreshRecordIds(records, now, 0), ["due"]);
  assert.deepEqual(getAutomaticMonitorRefreshRecordIds(records, now, now + 1), []);
});

test("refreshGrossMarginLibraryCache 不会复用刷新前仍在途的旧请求，并走 cachedAccounts=1", async () => {
  invalidateGrossMarginLibraryCache();
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  let resolveStale!: (value: Response) => void;
  let callIndex = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    callIndex += 1;
    if (callIndex === 1) {
      return new Promise<Response>((resolve) => {
        resolveStale = resolve;
      });
    }
    return new Response(JSON.stringify({
      root: "/tmp",
      tables: [],
      templates: [],
      accounts: [],
      monitorRecords: [{ id: "rec-1", lastRefreshedAt: "2026-12-06T14:30:31.845Z" }],
      monitorProjects: []
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const stalePromise = getGrossMarginLibrary();
    const freshPromise = refreshGrossMarginLibraryCache();
    resolveStale(new Response(JSON.stringify({
      root: "/tmp",
      tables: [],
      templates: [],
      accounts: [],
      monitorRecords: [{ id: "rec-1", lastRefreshedAt: "2026-12-06T13:00:00.000Z" }],
      monitorProjects: []
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    const [fresh, staleResolved] = await Promise.all([freshPromise, stalePromise]);
    assert.deepEqual(requestedUrls, ["/api/gross-margin", "/api/gross-margin?cachedAccounts=1"]);
    assert.equal(fresh.monitorRecords[0]?.lastRefreshedAt, "2026-12-06T14:30:31.845Z");
    assert.equal(staleResolved.monitorRecords[0]?.lastRefreshedAt, "2026-12-06T14:30:31.845Z");
  } finally {
    globalThis.fetch = originalFetch;
    invalidateGrossMarginLibraryCache();
  }
});

test("监控排序、已达标判定与更新时间格式化行为正确", () => {
  const metMetric: GrossMarginMonitorMetric = {
    service: "like",
    label: "点赞",
    target: 1000,
    current: 1200,
    difference: 0,
    differencePercent: 0,
    highRisk: false
  };
  const gapMetric: GrossMarginMonitorMetric = {
    service: "play",
    label: "播放量",
    target: 10000,
    current: 2000,
    difference: 8000,
    differencePercent: 0.8,
    highRisk: true
  };
  assert.equal(isMetricMet(metMetric), true);
  assert.equal(formatMetricPercent(metMetric), "已达标");
  assert.equal(isMetricMet(gapMetric), false);
  assert.equal(formatMetricPercent(gapMetric), "80.0%");
  assert.equal(parseMonitorSortMode("gap"), "gap");
  assert.equal(parseMonitorSortMode("unknown"), "recent");
  assert.equal(formatRefreshAge(new Date(now - 20_000).toISOString(), now), "刚刚更新");
  assert.equal(formatRefreshAge(new Date(now - 12 * 60_000).toISOString(), now), "12分钟前");

  const makeRecord = (id: string, accountName: string, publishedAt: string, metrics: GrossMarginMonitorMetric[]): GrossMarginMonitorRecord => ({
    id,
    platform: "bilibili",
    accountName,
    videoUrl: `https://www.bilibili.com/video/${id}`,
    videoKey: `bilibili:${id}`,
    title: id,
    sourceText: "",
    publishedAt,
    targetStats: {},
    currentStats: {},
    metrics,
    maxDifferencePercent: Math.max(0, ...metrics.map((m) => m.differencePercent)),
    highRisk: metrics.some((m) => m.highRisk),
    status: "completed",
    warnings: [],
    createdAt: publishedAt,
    updatedAt: publishedAt
  });

  const lowGap = makeRecord("low", "A账号", "2026-12-06T10:00:00Z", [metMetric]);
  const highGap = makeRecord("high", "B账号", "2026-12-01T10:00:00Z", [gapMetric]);
  const sortedByGap = [lowGap, highGap].sort((a, b) => compareMonitorRecords(a, b, "gap", (s) => s || ""));
  assert.deepEqual(sortedByGap.map((item) => item.id), ["high", "low"]);

  const tinyProgress: GrossMarginMonitorMetric = { ...gapMetric, current: 50, target: 10000, difference: 9950, differencePercent: 0.995 };
  const zeroProgress: GrossMarginMonitorMetric = { ...gapMetric, current: 0, target: 10000, difference: 10000, differencePercent: 1 };
  assert.equal(getMetricProgress(tinyProgress), 4);
  assert.equal(getMetricProgress(zeroProgress), 0);
  assert.equal(getGrowthTone({ delta: 0, durationMs: 1000, sampleCount: 2, first: { capturedAt: "", value: 1, source: "refresh" }, latest: { capturedAt: "", value: 1, source: "refresh" } }), "muted");

  const mixed = makeRecord("mix", "C账号", "2026-12-06T10:00:00Z", [metMetric, { ...gapMetric, service: "comment", differencePercent: 0.3 }, gapMetric]);
  const partitioned = partitionDisplayMetrics(mixed);
  assert.deepEqual(partitioned.pending.map((m) => m.service), ["play", "comment"]);
  assert.deepEqual(partitioned.met.map((m) => m.service), ["like"]);
});
