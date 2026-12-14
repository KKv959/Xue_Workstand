import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getMonitorPlayGrowth } from "../src/app/gross-margin/_lib/monitor-growth";
import { createFileStatCache } from "../src/lib/storage/file-cache";
import { trimGrossMarginPlaySamplesForView } from "../src/lib/storage/gross-margin";
import type { GrossMarginMonitorPlaySample } from "../src/lib/types";

test("file-stat 缓存命中未改动文件，并在原子覆写与删除后自动失效", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "file-stat-cache-"));
  const target = path.join(dir, "sample.json");
  try {
    await fs.writeFile(target, JSON.stringify({ v: 1 }), "utf8");
    const cache = createFileStatCache<{ v: number }>(10);
    let loads = 0;
    const load = async () => {
      loads += 1;
      return JSON.parse(await fs.readFile(target, "utf8")) as { v: number };
    };

    assert.deepEqual(await cache.read(target, load), { v: 1 });
    assert.deepEqual(await cache.read(target, load), { v: 1 });
    assert.equal(loads, 1);

    // 原子重命名覆写同长度内容（同毫秒内也因 inode 变化立即失效）
    const tmp = `${target}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ v: 2 }), "utf8");
    await fs.rename(tmp, target);
    assert.deepEqual(await cache.read(target, load), { v: 2 });
    assert.equal(loads, 2);

    await fs.unlink(target);
    assert.equal(await cache.read(target, load), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("监控视图裁剪 playSamples 后体积大幅缩小，但 24h 与最近增速计算完全一致", () => {
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  const samples: GrossMarginMonitorPlaySample[] = Array.from({ length: 180 }, (_, index) => ({
    value: 10_000 + index * 120,
    capturedAt: new Date(now - (180 - index) * 30 * 60 * 1000).toISOString(),
    source: "refresh"
  }));

  const trimmed = trimGrossMarginPlaySamplesForView(samples, now);
  assert.ok(trimmed);
  assert.ok(trimmed.length < samples.length / 2);

  const fullGrowth = getMonitorPlayGrowth(samples, now);
  const trimmedGrowth = getMonitorPlayGrowth(trimmed, now);
  assert.deepEqual(trimmedGrowth, fullGrowth);

  // 所有样本都早于 26h 时仍保留最近 2 个点用于 recent 增量
  const staleSamples: GrossMarginMonitorPlaySample[] = [
    { value: 100, capturedAt: new Date(now - 90 * 3600 * 1000).toISOString(), source: "refresh" },
    { value: 200, capturedAt: new Date(now - 72 * 3600 * 1000).toISOString(), source: "refresh" },
    { value: 350, capturedAt: new Date(now - 48 * 3600 * 1000).toISOString(), source: "refresh" }
  ];
  const trimmedStale = trimGrossMarginPlaySamplesForView(staleSamples, now);
  assert.equal(trimmedStale?.length, 2);
  assert.deepEqual(getMonitorPlayGrowth(trimmedStale, now), getMonitorPlayGrowth(staleSamples, now));
});
