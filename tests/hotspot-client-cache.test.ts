import assert from "node:assert/strict";
import test from "node:test";
import { getCachedTrendRadarNativeStatus, getTrendRadarNativeStatus, invalidateHotspotRadarCache, getDouyinHotlist, getCachedDouyinHotlist, invalidateDouyinHotlistCache } from "../src/lib/client";

test("TrendRadar 原生状态去重、复用与失效；旧请求不能恢复过期缓存", async () => {
  const previousFetch = globalThis.fetch;
  let requests = 0;
  let finishOld: ((response: Response) => void) | undefined;
  invalidateHotspotRadarCache();
  try {
    globalThis.fetch = async () => {
      requests += 1;
      if (requests === 1) return new Promise<Response>((resolve) => { finishOld = resolve; });
      return Response.json({ report: { generatedAt: "new" } });
    };
    const old = getTrendRadarNativeStatus();
    assert.equal(getTrendRadarNativeStatus(), old);
    invalidateHotspotRadarCache();
    const current = await getTrendRadarNativeStatus();
    finishOld!(Response.json({ report: { generatedAt: "old" } }));
    await old;
    assert.equal(getCachedTrendRadarNativeStatus(), current);
    assert.equal(await getTrendRadarNativeStatus(), current);
    assert.equal(requests, 2, "切回页面无需再请求已有状态");
    invalidateHotspotRadarCache();
    await getTrendRadarNativeStatus();
    assert.equal(requests, 3, "任务更新失效后重新读取");
  } finally {
    invalidateHotspotRadarCache();
    globalThis.fetch = previousFetch;
  }
});

test("热榜窗口缓存随时间过期，重读本地列表并合并并发请求", async () => {
  const previousFetch = globalThis.fetch, previousNow = Date.now;
  let now = previousNow(), requests = 0;
  invalidateDouyinHotlistCache();
  try {
    Date.now = () => now;
    globalThis.fetch = async (url, options) => {
      assert.match(String(url), /\/api\/douyin-hotlist\?window=3h/);
      assert.notEqual(options?.method, "POST");
      requests++;
      return Response.json({ items: [], summary: { windowKey: "3h", windowDays: 1 } });
    };
    await getDouyinHotlist({ window: "3h" });
    assert.ok(getCachedDouyinHotlist({ window: "3h" }));
    await getDouyinHotlist({ window: "3h" });
    assert.equal(requests, 1);
    now += 60_001;
    assert.equal(getCachedDouyinHotlist({ window: "3h" }), null);
    await Promise.all([getDouyinHotlist({ window: "3h" }), getDouyinHotlist({ window: "3h" })]);
    assert.equal(requests, 2);
  } finally {
    Date.now = previousNow; globalThis.fetch = previousFetch;
    invalidateDouyinHotlistCache();
  }
});
