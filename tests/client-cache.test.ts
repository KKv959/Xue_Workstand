import assert from "node:assert/strict";
import test from "node:test";
import { createKeyedCache, createSingletonCache } from "../src/lib/client-cache";

test("createSingletonCache 去重并发请求，失效后不写入迟到的旧响应", async () => {
  const cache = createSingletonCache<string>({ ttlMs: 60_000 });
  let resolveFirst!: (value: string) => void;
  let calls = 0;

  const first = cache.load(() => {
    calls += 1;
    return new Promise<string>((resolve) => { resolveFirst = resolve; });
  });
  const deduped = cache.load(() => {
    calls += 1;
    return Promise.resolve("unexpected");
  });

  assert.equal(calls, 1);
  assert.equal(first, deduped);

  cache.invalidate();
  resolveFirst("stale-value");
  assert.equal(await first, "stale-value");
  assert.equal(cache.peek(), null);

  cache.set("fresh-value");
  assert.equal(cache.peek(), "fresh-value");
});

test("createSingletonCache seed 仅在缓存为空时注水，不覆盖已有客户端新状态", () => {
  const cache = createSingletonCache<string>({ ttlMs: 60_000 });
  cache.seed("ssr-initial");
  assert.equal(cache.peek(), "ssr-initial");

  cache.set("client-updated");
  cache.seed("ssr-stale");
  assert.equal(cache.peek(), "client-updated");
});

test("createKeyedCache 支持 LRU 上限与 TTL 过期清理", () => {
  const lru = createKeyedCache<number>({ maxEntries: 2 });
  lru.set("a", 1);
  lru.set("b", 2);
  assert.equal(lru.peek("a"), 1); // touch "a"
  lru.set("c", 3); // evicts "b"
  assert.equal(lru.peek("b"), null);
  assert.equal(lru.peek("a"), 1);
  assert.equal(lru.peek("c"), 3);

  const realNow = Date.now;
  let now = 1_000;
  Date.now = () => now;
  try {
    const timed = createKeyedCache<string>({ ttlMs: 100 });
    timed.set("k", "v");
    assert.equal(timed.peek("k"), "v");
    now += 150;
    assert.equal(timed.peek("k"), null);
  } finally {
    Date.now = realNow;
  }
});
