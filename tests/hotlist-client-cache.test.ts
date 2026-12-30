import assert from "node:assert/strict";
import test from "node:test";
import { getDouyinHotlist, getCachedDouyinHotlist, invalidateDouyinHotlistCache } from "../src/lib/client";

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
