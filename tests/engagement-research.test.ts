import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeCoordinatedCommentSection,
  buildEngagementResearchPlanningPrompt,
  buildPlatformResearchTasks,
  buildSourceStats,
  filterQuarantinedVideoCommentSamples,
  isHarshDetractorComment,
  isNoisyReferenceComment,
  isShillOrWaterArmyComment,
  normalizeEngagementResearchPlan
} from "../src/lib/engagement-research";
import {
  filterRelevantRelatedVideos,
  isExcludedRelatedVideo
} from "../src/lib/opencli-normalizers";



test("全网评论调研不再使用固定评论类别比例", async () => {
  const source = await import("../src/lib/engagement-research");
  assert.equal("buildEngagementResearchLaneSequence" in source, false);
});

test("相关视频搜索在抓评论前排除输入视频本身", () => {
  assert.equal(isExcludedRelatedVideo("7684475511262825737", ["7684475511262825737"]), true);
  assert.equal(isExcludedRelatedVideo("BV1ABC123456", ["bv1abc123456"]), true);
  assert.equal(isExcludedRelatedVideo("7682995913781972258", ["7684475511262825737"]), false);
});

test("高一致营销模板会被识别为人机评论区", () => {
  const analysis = analyzeCoordinatedCommentSection([
    "真的太好用了，效率直接拉满！",
    "颜值在线实力也在线，闭眼入不亏",
    "用了以后幸福感提升太多，真心推荐",
    "质感满满，性价比真的拉满了",
    "功能全面又实用，这波直接冲",
    "体验感绝了，买到就是赚到",
    "细节做得很到位，值得入手",
    "这才是年轻人的首选，已经安排上了"
  ]);

  assert.equal(analysis.quarantined, true);
  assert.ok(analysis.signals.marketingRatio >= 0.75);
  assert.match(analysis.reasons.join("；"), /广告结论|购买号召|营销话术/);
});

test("商单视频下的自然分歧评论不会仅因商业属性被误杀", () => {
  const analysis = analyzeCoordinatedCommentSection([
    "这价格我还是先看看吧",
    "有没有人说下真实续航？",
    "镜头那段没看懂，为啥突然切了",
    "我用上一代，最大问题其实是发热",
    "笑死，评论区已经有人开始算分期了",
    "别急着冲，等第一批用户反馈",
    "外观确实好看，但这个颜色不耐脏吧",
    "路过蹲一个半年后的评测"
  ]);

  assert.equal(analysis.quarantined, false);
  assert.ok(analysis.signals.naturalStanceRatio >= 0.5);
});

test("一个视频命中人机评论源后整组评论全部隔离", () => {
  const samples = [
    { platform: "douyin" as const, videoId: "ad-video", text: "模板夸赞一" },
    { platform: "douyin" as const, videoId: "ad-video", text: "看起来像真人的一条" },
    { platform: "douyin" as const, videoId: "organic-video", text: "正常评论" },
    { platform: "bilibili" as const, videoId: "ad-video", text: "不同平台同 ID 不连坐" }
  ];

  assert.deepEqual(
    filterQuarantinedVideoCommentSamples(samples, ["douyin:ad-video"]),
    [samples[2], samples[3]]
  );
});

test("评论调研同时采两个平台，目标平台来源更多", () => {
  assert.deepEqual(buildPlatformResearchTasks("苹果折叠屏", "bilibili"), [
    { source: "bilibili", query: "苹果折叠屏", videoLimit: 6 },
    { source: "douyin", query: "苹果折叠屏", videoLimit: 3 }
  ]);
  assert.deepEqual(buildPlatformResearchTasks("苹果折叠屏", "douyin"), [
    { source: "douyin", query: "苹果折叠屏", videoLimit: 6 },
    { source: "bilibili", query: "苹果折叠屏", videoLimit: 3 }
  ]);
});

test("只采抖音时，不把未请求的 B站报告成失败", () => {
  const rows = [{ source: "douyin" as const, query: "篮球少女", videos: [], comments: [], replyCommentCount: 0, thresholdLabel: "未命中", error: "没有自然评论" }];
  const stats = buildSourceStats(rows);
  assert.deepEqual(stats.map((row) => row.source), ["douyin"]);
  assert.equal(stats[0].status, "failed");
  assert.equal(stats[0].error, "没有自然评论");
});

const shortAnchorBrief = {
  summary: "呆皇下单百万陪玩", topic: "呆皇陪玩约战", subjects: ["呆皇"],
  keyFacts: ["呆皇下单陪玩"], discussionAngles: [], skepticalAngles: [], anchorTerms: ["呆皇"]
};





test("关键词计划保留 AI 的语义表达、顺序和数量，不按原文字面过滤", () => {
  const queries = ["折叠手机真的适合普通人吗", "苹果入局折叠屏的意义"];
  assert.deepEqual(normalizeEngagementResearchPlan({ queries }), { queries, anchors: [], eventTerms: [] });
  assert.deepEqual(normalizeEngagementResearchPlan({ queries: ["为什么还要买直板机"], anchors: ["普通消费者"], eventTerms: ["选择成本"] }), {
    queries: ["为什么还要买直板机"], anchors: ["普通消费者"], eventTerms: ["选择成本"]
  });
});

test("计划只拒绝错误格式和超过执行上限，不静默截断", () => {
  for (const value of [{ queries: [] }, { queries: [42] }, { queries: [""] }, { queries: "关键词" }, { queries: Array(4).fill("词") }]) {
    assert.throws(() => normalizeEngagementResearchPlan(value));
  }
});

test("正文理解阶段接收全文，不注入机械摘要或具体搜索词示例", () => {
  const fullText = "正文内容。".repeat(3000) + "结尾的真正观点";
  const prompt = buildEngagementResearchPlanningPrompt({ ...shortAnchorBrief, fullText });
  assert.ok(prompt.includes(fullText));
  assert.equal(prompt.includes(shortAnchorBrief.summary), false);
});

test("搜索来源依据必须和每个词一一对应并保留，不能只生成后丢失", () => {
  const sources = [{ query: "少女篮球", videoType: "宣传片讨论", discussion: "对校园故事的反应" }];
  assert.deepEqual(normalizeEngagementResearchPlan({ queries: ["少女篮球"], sources }).sources, sources);
  assert.deepEqual(normalizeEngagementResearchPlan({ queries: ["少女篮球"], sources, organicAngles: ["画风有点眼熟", "担心后面太氪"] }).organicAngles, ["画风有点眼熟", "担心后面太氪"]);
  assert.throws(() => normalizeEngagementResearchPlan({ queries: ["少女篮球"], sources: [] }), /每个搜索词/);
  assert.throws(() => normalizeEngagementResearchPlan({ queries: ["少女篮球"], sources: [{ ...sources[0], query: "别的游戏" }] }), /不匹配/);
});

test("视频相关性过滤剔除推荐流无关视频，保留核心题材并把直命中排前面", () => {
  const queries = ["纵横修仙界 手游 实机", "谢君豪 酒剑仙 纵横修仙界"];
  const filtered = filterRelevantRelatedVideos([
    { id: "opus", title: "能用上 Opus 5.5 的 9 个正规平台 #ClaudeOpus #AI工具" },
    { id: "deepseek", title: "推荐5个新手必装的deepseek harness插件 #AI工具推荐" },
    { id: "gta6", title: "共享自行车？GTA6开发片段展示 #steam游戏" },
    { id: "xiuxian", title: "真特么帅！他满足了我对修仙的所有想象!" },
    { id: "core", title: "【纵横修仙界】一个缝合问剑和鬼谷的新手游（实机测试）" },
    { id: "jiujianxian", title: "十八年后，我才真正看懂酒剑仙！仙侠天花板" }
  ], queries[0], queries);
  assert.deepEqual(filtered.map((v) => v.id), ["core", "jiujianxian", "xiuxian"]);
});

test("单条水军背书、乱码和求三连会被参考池拦截，自然流质疑与吐槽保留", () => {
  assert.equal(isShillOrWaterArmyComment("不错不错，值得玩玩[玫瑰][玫瑰][玫瑰]"), true);
  assert.equal(isShillOrWaterArmyComment("好玩爱玩，特效拉满[赞][赞][赞]"), true);
  assert.equal(isShillOrWaterArmyComment("措辞比我自己写的还专业，太省心"), true);
  assert.equal(isShillOrWaterArmyComment("按截止时间排好序，再也不怕漏事了"), true);
  assert.equal(isNoisyReferenceComment("vznnv:nhvvvuvgzvcdv ,990989.9no bmmn. mnb n..n.m0400990"), true);
  assert.equal(isNoisyReferenceComment("投稿发现不小心点了评论筛选，跪求观众老爷们给点三连"), true);
  assert.equal(isHarshDetractorComment("纯氪金游戏，不氪和氪金的越到后面差距越大，小氪没用[吃瓜]"), true);
  assert.equal(isHarshDetractorComment("纯坑垃圾游戏，千万别下载"), true);

  assert.equal(isShillOrWaterArmyComment("本质充钱踩头吗？"), false);
  assert.equal(isHarshDetractorComment("本质充钱踩头吗？"), false);
  assert.equal(isShillOrWaterArmyComment("画风不错，就是特效拉了，有待优化"), false);
  assert.equal(isHarshDetractorComment("画风不错，就是特效拉了，有待优化"), false);
  assert.equal(isShillOrWaterArmyComment("这价格别急着冲，先观望一下"), false);
  assert.equal(isNoisyReferenceComment("你别说，这比问剑好看多了[吃瓜]"), false);
});
