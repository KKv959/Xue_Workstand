import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createEngagementIdentityLookup,
  formatEngagementHistoryLabel,
  getEngagementHistoryTitleTooltip
} from "../src/lib/engagement-identity";
import { startJobSchema } from "../src/lib/job-validation";
import { commentPipelineCheckpointSchema } from "../src/lib/storage/schemas";
import {
  enrichEngagementRecordIdentity,
  getEngagementRecordSummaries,
  saveEngagementRecord,
  upsertGrossMarginMonitorRecord
} from "../src/lib/storage";
import type { EngagementRecord, GrossMarginMonitorRecord, GrossMarginProjectOrder } from "../src/lib/types";

test("评论生成上限支持 300 条并拒绝超限值", () => {
  const ok = startJobSchema.safeParse({
    kind: "engagement",
    input: {
      sourceType: "text",
      text: "测试文案",
      targetPlatform: "douyin",
      includeComments: true,
      commentCount: 300,
      includeDanmaku: false,
      danmakuCount: 50
    }
  });
  assert.equal(ok.success, true);

  const tooHigh = startJobSchema.safeParse({
    kind: "engagement",
    input: {
      sourceType: "text",
      text: "测试文案",
      targetPlatform: "douyin",
      includeComments: true,
      commentCount: 301,
      includeDanmaku: false,
      danmakuCount: 50
    }
  });
  assert.equal(tooHigh.success, false);

  const baseCheckpoint = {
    schemaVersion: 1,
    signature: "sig",
    referenceSignature: "ref",
    updatedAt: "2026-12-14T03:00:00.000Z",
    research: {
      usedQueries: ["白银之城 实机"],
      searchAnchors: ["白银之城"],
      searchEventTerms: [],
      failedQueries: [],
      capturedCommentCount: 1,
      relatedVideoCount: 1,
      relatedCommentCount: 1,
      freshCommentCount: 1,
      targetPlatformCommentCount: 1,
      matchedLibraryCommentCount: 0,
      replySampleCount: 0,
      longCommentCount: 0,
      lengthBuckets: { short: 1, medium: 0, long: 0 },
      intentBuckets: { reaction: 1, question: 0, price: 0, comparison: 0, skeptical: 0, experience: 0, follow: 0, chatter: 0 },
      sourceStats: [],
      quarantinedVideoCount: 0,
      quarantinedCommentCount: 0,
      quarantinedSources: [],
      quarantineClassifierStatus: "not_needed",
      hotComments: ["测试"],
      reusableComments: [],
      sampleLibraryCount: 0,
      themes: [],
      phrases: [],
      questions: [],
      objections: [],
      recentTopics: [],
      legacyTopics: [],
      playerLifeAngles: [],
      platformAngles: [],
      replyAngles: [],
      longCommentPatterns: [],
      chatterAngles: []
    },
    rounds: [{ requestedCount: 300, batchIds: [0] }],
    batches: [{ index: 0, requestedCount: 300, model: "m", attempts: 1 }],
    exhausted: false
  };
  assert.equal(commentPipelineCheckpointSchema.safeParse(baseCheckpoint).success, true);
  assert.equal(commentPipelineCheckpointSchema.safeParse({
    ...baseCheckpoint,
    rounds: [{ requestedCount: 301, batchIds: [0] }],
    batches: [{ index: 0, requestedCount: 301, model: "m", attempts: 1 }]
  }).success, false);
});

test("历史记录账号名与项目名按监控项目、报价表、调研锚点与标题回退解析", () => {
  const monitorRecords = [{
    id: "bili-1",
    platform: "bilibili",
    accountName: "薛定谔的机",
    maintenanceProject: { orderId: "custom-1", name: "wps灵犀" },
    videoUrl: "https://www.bilibili.com/video/BV1viCxzdEno/",
    videoKey: "bilibili:BV1VICXZDENO",
    sourceText: "",
    targetStats: {},
    metrics: [],
    maxDifferencePercent: 0,
    highRisk: false,
    status: "completed",
    warnings: [],
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z"
  }] as GrossMarginMonitorRecord[];

  const projectOrders: GrossMarginProjectOrder[] = [{
    id: "ord-1",
    month: "2026-11",
    platform: "douyin",
    accountName: "花无缺",
    projectName: "魔兽世界",
    orderAmount: 10000,
    rebateAmount: 0,
    finalPrice: 10000,
    videoUrl: "https://www.douyin.com/video/7718800216970874122",
    date: "11月1日"
  }];

  const lookup = createEngagementIdentityLookup(monitorRecords, projectOrders);

  const fromMonitor = lookup.resolve({
    sourceAccountName: "薛定谔的机-",
    sourceUrl: "https://www.bilibili.com/video/BV1viCxzdEno/?vd_source=abc",
    comments: {
      diagnostics: { relatedResearch: { searchAnchors: ["WPS灵犀", "AI年终总结"] } }
    } as EngagementRecord["comments"]
  });
  assert.deepEqual(fromMonitor, { sourceAccountName: "薛定谔的机-", projectName: "wps灵犀" });
  assert.equal(formatEngagementHistoryLabel({ title: "年终总结别再自己做", ...fromMonitor }), "薛定谔的机 · wps灵犀");
  assert.equal(
    getEngagementHistoryTitleTooltip({ title: "年终总结别再自己做", ...fromMonitor }),
    "薛定谔的机 · wps灵犀｜年终总结别再自己做"
  );

  const fromOrder = lookup.resolve({
    resolvedUrl: "https://www.douyin.com/video/7718800216970874122?previous_page=web_code_link"
  });
  assert.deepEqual(fromOrder, { sourceAccountName: "花无缺", projectName: "魔兽世界" });
  assert.equal(formatEngagementHistoryLabel({ title: "回归魔兽", ...fromOrder }), "花无缺 · 魔兽世界");

  const fromAnchor = lookup.resolve({
    sourceAccountName: "花无缺",
    sourceUrl: "https://v.douyin.com/VkBRMKxl-cQ/",
    comments: {
      diagnostics: { relatedResearch: { searchAnchors: ["白银之城"] } }
    } as EngagementRecord["comments"]
  });
  assert.deepEqual(fromAnchor, { sourceAccountName: "花无缺", projectName: "白银之城" });
  assert.equal(formatEngagementHistoryLabel({ title: "这还是我认识的灰姑娘吗", ...fromAnchor }), "花无缺 · 白银之城");

  assert.equal(formatEngagementHistoryLabel({ title: "粘贴文案测试" }), "粘贴文案测试");
  assert.equal(formatEngagementHistoryLabel({ title: "超人", sourceAccountName: "硬件侠" }), "硬件侠 · 超人");
});

test("存储层列表与单条读取统一附带解析后的账号名和项目名", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "eng-history-test-"));
  const previousRoot = process.env.STYLE_LIBRARY_DIR;
  process.env.STYLE_LIBRARY_DIR = tempRoot;
  try {
    await upsertGrossMarginMonitorRecord({
      platform: "bilibili",
      accountName: "硬件侠",
      maintenanceProject: { orderId: "custom-2", name: "漫步者耳机" },
      videoUrl: "https://www.bilibili.com/video/BV199CFzEET3/",
      videoKey: "bilibili:BV199CFZEET3",
      sourceText: "测试",
      targetStats: { play: 10000 }
    });

    const saved = await saveEngagementRecord({
      sourceType: "url",
      title: "处处稳",
      sourceAccountName: "硬件侠",
      sourceUrl: "https://www.bilibili.com/video/BV199CFzEET3/?spm_id_from=333",
      resolvedUrl: "https://www.bilibili.com/video/BV199CFzEET3/",
      platform: "bilibili",
      sourceText: "测试正文",
      options: {
        includeComments: true,
        commentCount: 300,
        includeDanmaku: false,
        danmakuCount: 50,
        targetPlatform: "bilibili"
      },
      fallback: false
    });

    const summaries = await getEngagementRecordSummaries();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].sourceAccountName, "硬件侠");
    assert.equal(summaries[0].projectName, "漫步者耳机");
    assert.equal(formatEngagementHistoryLabel(summaries[0]), "硬件侠 · 漫步者耳机");

    const enriched = await enrichEngagementRecordIdentity(saved);
    assert.equal(enriched.projectName, "漫步者耳机");
  } finally {
    if (previousRoot === undefined) delete process.env.STYLE_LIBRARY_DIR;
    else process.env.STYLE_LIBRARY_DIR = previousRoot;
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
