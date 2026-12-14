import assert from "node:assert/strict";
import test from "node:test";
import { parseStyleEvidence, validateStyleCardCitations } from "../src/lib/writer-context";
import { computeStyleCorpusStats } from "../src/lib/style-reference";

const evidence = [{ sourceId: "a", quote: "先把事情讲清楚，再顺势说自己的看法。" }];
test("蒸馏卡无需编号、固定章节或引用，也兼容旧卡", () => {
  validateStyleCardCitations("# 讲述特点\n评价融入叙述，先给读者理解事情的线索。", evidence);
  validateStyleCardCitations("自然讲述，按内容安排节奏。");
  validateStyleCardCitations(`### S01｜讲述\n[[a]]「${evidence[0].quote}」`, evidence);
});
test("可选引用仍核验来源和连续原句，容忍无害全半角标点与外层空格", () => {
  validateStyleCardCitations("说明：[[a]]「先把事情讲清楚」", evidence);
  validateStyleCardCitations("说明：[[a]]「 先把事情讲清楚,再顺势说自己的看法。 」", evidence);
  const parsed = parseStyleEvidence(JSON.stringify({ summary: "先讲事再说看法", quotes: ["先把事情讲清楚,再顺势说自己的看法。"] }), evidence[0].quote, "标点容错");
  assert.deepEqual(parsed.quotes, [evidence[0].quote]);
  assert.throws(() => validateStyleCardCitations("[[b]]「先把事情讲清楚」", evidence), /引用/);
  assert.throws(() => validateStyleCardCitations("[[a]]「先说自己的看法」", evidence), /引用/);
  assert.throws(() => validateStyleCardCitations("[[a]]「先把事情讲清楚」"), /引用/);
  assert.throws(() => validateStyleCardCitations("[[a]]「先把事情讲清楚", evidence), /引用/);
});
test("空结果仍失败，避免覆盖可用风格卡", () => {
  assert.throws(() => validateStyleCardCitations("  ", evidence), /内容为空/);
});
test("computeStyleCorpusStats 准确统计账号篇幅、双形态分型与短行特征", () => {
  const shortLines = [
    "别人入门学心法\n他们入门学刑法\n在这个门派里没有武德\n这合理吗？\n当然不合理",
    "昨天刚说游戏凉了\n今天排队三小时\n玩家嘴上骂着\n手却很诚实"
  ];
  const stats = computeStyleCorpusStats(shortLines);
  assert.equal(stats.sampleCount, 2);
  assert.ok(stats.lengthProfile && stats.lengthProfile.median > 20);
  assert.ok(stats.avgSentenceChars > 0 && stats.avgSentenceChars <= 15);
  assert.equal(stats.shortLineStyle, true);
  assert.ok(stats.questionSentenceRatio > 0);
  assert.equal(stats.shortFormatProfile, null);

  const bimodal = computeStyleCorpusStats([
    "单事件快爆内容。".repeat(120),
    "单事件快爆二号。".repeat(110),
    "多事件乐子周报超长合集。".repeat(320),
    "多事件乐子周报超长合集二。".repeat(300)
  ]);
  assert.ok(bimodal.shortFormatProfile && bimodal.shortFormatProfile.count === 2);
  assert.ok(bimodal.longFormatProfile && bimodal.longFormatProfile.count === 2);
});
