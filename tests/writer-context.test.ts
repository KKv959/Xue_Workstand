import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseStyleEvidence, validateStyleCardCitations,
  type StyleEvidence, type WriterPlan
} from "../src/lib/writer-context";
import { parseStoredRecord } from "../src/lib/storage/schemas";
import { prepareWriteCopyContext, prepareWriteCopyBatchContext, resolveWriteBatchOutcome, completePreparedWriteCopy, prepareAccountStyleContext, completePreparedAccountStyle, generateStyleProfile, chatCompleteStrict } from "../src/lib/ai";
import { upsertAccount, saveStyle, readStyle, saveVideos, saveTranscript, saveDraft, resolveDraft, getDraftSummaries, readAccountStyleMeta, saveAccountStyleMeta, readAccountStyleSampleAnalysis, getLibraryOverview, isPlaceholderStyle } from "../src/lib/storage";
import { addWriterPreference } from "../src/lib/writer-preference";
import { POST as preferenceRoute } from "../src/app/api/write/preference/route";
import { POST as saveDraftRoute } from "../src/app/api/drafts/route";
import { shortHash } from "../src/lib/utils";
import type { Account, Video, Draft } from "../src/lib/types";
import { streamStyleResponseText } from "../src/lib/ai";
import { styleAnalysisInstruction, styleCardInstruction } from "../src/lib/writer-prompts";

const quote = "先看这座景区发生了什么，再说游戏联动的具体规则。";
const evidence: StyleEvidence = {
  summary: "从现场现象进入话题，顺着事件解释规则，口吻自然。",
  quotes: [quote]
};
const task: WriterPlan["task"] = {
  purpose: "活动推广", facts: [{ text: "活动可试驾", quote: "活动可试驾" }],
  mustKeep: [], creativeFreedom: "原框架仅供参考，可以重组", timeContext: "未指定", uncertainties: [],
  forbiddenTerms: [{ text: "联名", quote: "不用联名" }], length: { min: 4, max: 20, quote: "4—20字" }
};
const inputText = "活动可试驾，不用联名，4—20字。原框架仅供参考。";
const styleCard = (sourceId = "event", excerpt = quote) => `# 活动风格卡
## 风格概览
用现场内容引入。
## 跨样本表达倾向
本轮不足以确认
## 场景写法与单篇观察
### C01｜现场承接介绍
支持范围：单篇支持。
触发条件：有真实现场素材与活动关联。
表达动作：从现象引出活动，再解释规则。
停止与例外：解释清楚后停止，没有现场时换切入。
原文证据：[[${sourceId}]]「${excerpt}」
## 使用边界与证据范围
单篇支持，不代表全部作品。`;
const analysisForTranscript = (transcript: string, description = "先进入事件，再顺着信息展开并收尾。") => {
  const excerpt = transcript.match(/[^\n。！？!?]+[。！？!?]?/)?.[0]?.trim() || transcript.slice(0, 20);
  return JSON.stringify({ summary: description, quotes: [excerpt] });
};
const plan = (id = "event"): WriterPlan => ({ task, selected: [{ id, reason: "活动用途相符，借鉴现场切入" }], applicableStyle: ["先讲具体活动，再解释规则"], notes: [] });

test("风格学习保持精炼高辨识度分析，不恢复旧结构化格式", () => {
  const samplePrompt = styleAnalysisInstruction();
  const cardPrompt = styleCardInstruction();
  assert.match(samplePrompt, /紧凑、具体/);
  assert.match(samplePrompt, /从素材里发现角度/);
  assert.match(samplePrompt, /观众已有的认识和情绪/);
  assert.doesNotMatch(samplePrompt, /用一段自然的话概括|purposes|narrative|moves|limitations/);
  assert.match(cardPrompt, /作者的创作方法/);
  assert.match(cardPrompt, /观众的理解和情绪怎么变化/);
  assert.match(cardPrompt, /外部素材与商单重构打法/);
  assert.match(cardPrompt, /开头前 5 秒必杀结构/);
  assert.match(cardPrompt, /1800—2600/);
  assert.match(cardPrompt, /只能逐字复制/);
  assert.doesNotMatch(cardPrompt, /简单标明场景/);
});

test("风格分析引句和风格卡引用必须来自各自原文", () => {
  assert.deepEqual(parseStyleEvidence(JSON.stringify(evidence), quote, "样本"), evidence);
  assert.throws(() => parseStyleEvidence(JSON.stringify(evidence), "另一篇原文", "样本"), /原文定位/);
  validateStyleCardCitations("以自然叙述推进，评价融入细节。", [{ sourceId: "event", quote }]);
  assert.throws(() => validateStyleCardCitations(`[[other]]「${quote}」`, [{ sourceId: "event", quote }]), /引用/);
  validateStyleCardCitations(`[[event]]「${quote}」`, [{ sourceId: "event", quote }]);
});

test("风格卡允许同一证据的连续摘录，但拒绝改字、拼接或错误来源", () => {
  const excerpt = "最后实在受不了了，趁板上出门采购，翻出电话报警，才被解救了出来。";
  const next = "可就在板上被警察摁倒前，还在叮嘱两姐妹，一定要好好学习啊，等我出来就聘用你们当员工。";
  const ending = "果然资本家的 play 没人顶得住啊！";
  const quotes = [{ sourceId: "7518313891584380217", quote: `${excerpt}\n${next}\n${ending}` }];
  const citation = (value: string) => `[[7518313891584380217]]「${value}」`;
  validateStyleCardCitations(citation(excerpt), quotes);
  validateStyleCardCitations(citation(`${next}\n${ending}`), quotes);
  for (const invalid of [excerpt.replace("电话", "手机"), `${excerpt}\n${ending}`, `${excerpt}${next}`]) {
    assert.throws(() => validateStyleCardCitations(citation(invalid), quotes), /引用/);
  }
  assert.throws(() => validateStyleCardCitations(`[[other]]「${excerpt}」`, quotes), /引用/);
});

test("风格卡引用允许 Markdown 换行空格但仍拒绝改字", () => {
  const quotes = [{ sourceId: "event", quote: "第一行原文\n第二行原文" }];
  validateStyleCardCitations("[[event]]「第一行原文  \n第二行原文」", quotes);
  assert.throws(() => validateStyleCardCitations("[[event]]「第一行改写  \n第二行原文」", quotes), /引用/);
});

const eventBefore = "当然啊，这个也有怀疑是不是有人故意搞恶作剧，呃，但真相其实很快就被揭开了，永劫无间干的。";
const eventAfter = "而他们之所以这么做呢，原因也很简单，就是给自己的新版本做宣传。";
const eventRule = "就是在地图上线首周内，只要协助游戏内的人物刘邦成功撤离，就有机会触发特殊撤离动画。";
const mixedEventText = `${eventBefore}\n${eventAfter}\n${eventRule}`;
// Manually annotated excerpts from 7669313121198376436; these validate data flow, not model judgement.
const mixedEventEvidence: StyleEvidence = { summary: "先揭晓趣事来源，再自然转入活动规则。", quotes: [eventBefore, eventAfter, eventRule] };

test("逐篇分析只要求讲法概括，少量引句可选但必须来自原文", () => {
  const parsed = parseStyleEvidence(JSON.stringify(mixedEventEvidence), mixedEventText, "吃瓜推广");
  assert.equal(parsed.summary, mixedEventEvidence.summary);
  assert.deepEqual(parseStyleEvidence(JSON.stringify({ summary: "直接概括讲法" }), mixedEventText, "无引句").quotes, []);
  assert.throws(() => parseStyleEvidence(JSON.stringify({ ...mixedEventEvidence, quotes: ["网友纷纷报名"] }), mixedEventText, "虚构"), /原文定位/);
  const legacy = { genre: "活动事件讲述", purposes: ["活动介绍"], unsuitable: [], structure: "现场引入",
    moves: [{ quote, action: "引出活动", when: "有现场素材", avoid: "" }], limitations: [] };
  assert.doesNotThrow(() => parseStoredRecord("旧缓存", { schemaVersion: 1, version: 1, cacheKey: "old", kind: "account-video", sourceId: "old",
    title: "旧分析", inputChars: quote.length, analysis: JSON.stringify(legacy), evidence: legacy, usedModel: "fixture", reasoningEffort: "high", generatedAt: new Date().toISOString() }, "style-analysis"));
  assert.throws(() => parseStyleEvidence(JSON.stringify(legacy), quote, "旧分析"), /讲法概括/);
});

test("旧模板占位风格卡被识别为未生成，且不能出稿", async () => {
  const legacyPlaceholder = `# 风格卡

## 内容定位
- 暂未总结。

## 开头方式
- 暂未总结。

## 句式与节奏
- 暂未总结。

## 常用话术
- 暂未总结。

## 结尾 CTA
- 暂未总结。
`;
  assert.equal(isPlaceholderStyle(legacyPlaceholder), true, "旧模板措辞不同也要识别为占位");
  assert.equal(isPlaceholderStyle(""), true);
  assert.equal(isPlaceholderStyle("# 风格卡\n\n## 内容定位\n- 只做数码测评，先给结论再拆参数。"), false);

  await fixture(async ({ account }) => {
    await saveStyle(account.platform, account.id, legacyPlaceholder);
    const overview = await getLibraryOverview();
    assert.equal(overview.accounts.find((item) => item.id === account.id)?.styleStatus, "not_generated");
    await assert.rejects(
      () => prepareWriteCopyContext({ platform: account.platform, accountId: account.id, mode: "rewrite", prompt: "改写", sourceText: "素材" }),
      /风格卡还没生成/
    );
  });
});

test("逐篇分析后汇总成卡，写稿自动载入代表原稿与风格卡且不额外调用模型", async () => {
  await fixture(async ({ account, requests, setReply }) => {
    await saveVideos(account, [video(account, "mixed", "景区奇怪现象", 10)]);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "mixed", text: mixedEventText, source: "manual" });
    setReply(() => JSON.stringify(mixedEventEvidence));
    const prepared = await prepareWriteCopyContext({ platform: account.platform, accountId: account.id, mode: "rewrite", prompt: inputText, sourceText: inputText });
    assert.equal(requests.length, 0, "直接写作准备不调用模型");
    assert.ok(prepared.messages[1].content.includes(mixedEventText), "写稿以纯文本携带博主真实原稿参考");
    assert.equal(prepared.draftBase?.writerContext?.samples.length, 1);
    assert.equal(prepared.draftBase?.writerContext?.plan, null, "不再把资料拆成规则计划");
    const context = await prepareAccountStyleContext(account.platform, account.id);
    const style = styleCard("mixed", eventBefore).replace("## 使用边界", `[[mixed]]「${eventAfter}」\n## 使用边界`);
    await completePreparedAccountStyle(context, { text: style, model: "fixture", ok: true, fallback: false });
    assert.equal((await readStyle(account.platform, account.id)).trim(), style);
    assert.deepEqual(parseStyleEvidence(JSON.stringify({ summary: "直接评论事件" }), quote, "纯评论").quotes, []);
  });
});

test("风格学习完整读取全部转写，保留长原文与长卡，低热度原文变化也使缓存失效", async () => {
  await fixture(async ({ account, requests, setReply }) => {
    const originals = Array.from({ length: 12 }, (_, index) => ({
      id: `original-${index}`,
      text: `第${index}篇的观察角度。` + (index === 11 ? "铺垫中的关键细节。".repeat(800) : "接住上一句的话头。") + `第${index}篇的完整结尾。`
    }));
    await saveVideos(account, originals.map((item, index) => video(account, item.id, `作品${index}`, 1000 - index)));
    for (const item of originals) await saveTranscript({ platform: account.platform, accountId: account.id, videoId: item.id, text: item.text, source: "manual" });
    setReply(messages => {
      const source = originals.find(item => messages[1].includes(item.text));
      return analysisForTranscript(source?.text || "缺少原文");
    });
    const context = await prepareAccountStyleContext(account.platform, account.id);
    assert.equal(context.sampleVideoIds.length, originals.length, "不能只读前 8 篇再抽 3 篇");
    for (const item of originals) assert.ok(requests.some(messages => messages[1].includes(item.text)), `${item.id} 应完整输入，不截取头中尾`);
    const detailedStyle = "# 具体写法\n" + "从具体细节建立观众预期，再通过后续行动改变理解。\n".repeat(300);
    await completePreparedAccountStyle(context, { text: detailedStyle, model: "fixture", ok: true, fallback: false });
    assert.equal((await readStyle(account.platform, account.id)).trim(), detailedStyle.trim(), "详细风格卡不截短");
    const writing = await prepareWriteCopyContext({ platform: account.platform, accountId: account.id, mode: "topic", prompt: "写新素材" });
    assert.ok(writing.messages[1].content.includes(detailedStyle.trim()), "详细风格卡以干净 Markdown 完整传给写作模型");
    assert.ok((await prepareAccountStyleContext(account.platform, account.id)).cachedStyle);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: originals[11].id, text: originals[11].text + "新的收尾。", source: "manual" });
    assert.equal((await prepareAccountStyleContext(account.platform, account.id)).cachedStyle, undefined);
    assert.equal(requests.length, originals.length + 1, "只有变化的原稿重新分析");
  });
});

test("风格快照保存与续改保持原风格，初稿自动载入代表原稿且续改复用快照", async () => {
  await fixture(async ({ account, requests, setReply, root }) => {
    const samples = [
      { id: "hot", title: "争议周报", transcript: "本周争议发生反转，这类说法必须先核实。", views: 100000 },
      { id: "event", title: "低热度活动", transcript: quote, views: 10 }
    ];
    for (const sample of samples) {
      await saveVideos(account, [video(account, sample.id, sample.title, sample.views)]);
      await saveTranscript({ platform: account.platform, accountId: account.id, videoId: sample.id, text: sample.transcript, source: "manual" });
    }
    setReply(messages => {
      if (messages[0].includes("完整阅读这一篇")) {
        const source = samples.find(s => messages[1].includes(s.transcript))!;
        return JSON.stringify({ summary: source.id === "hot" ? "先讲争议，再给判断。" : evidence.summary, quotes: [source.transcript] });
      }
      return JSON.stringify(plan(`douyin:${account.id}:event`));
    });
    const input = { platform: account.platform, accountId: account.id, mode: "rewrite" as const, prompt: inputText, sourceText: inputText };
    const prepared = await prepareWriteCopyContext(input);
    assert.equal(requests.length, 0);
    assert.ok(prepared.messages[1].content.includes(quote), "本地按需选出代表原稿，不额外调用模型");
    assert.doesNotMatch(prepared.messages[1].content, /未启用联网|未提供支持文档|交付前只做/);
    const reference = prepared.draftBase?.styleRefs?.[0];
    assert.ok(reference?.targetType === "account");
    assert.ok(reference.videoIds && reference.videoIds.length > 0, "记录本次参考的真实原稿ID");
    assert.ok((prepared.writerContext?.samples.length || 0) > 0);
    await prepareWriteCopyContext(input);
    assert.equal(requests.length, 0, "重复写作准备也不调用模型");
    const shortResult = await completePreparedWriteCopy({ prepared, save: false, result: { text: "联名", model: "test", ok: true, fallback: false } });
    assert.doesNotMatch(shortResult.research || "", /成稿检查/);
    assert.equal(shortResult.content, "联名", "检查不篡改或隐藏原始输出");
    const result = await completePreparedWriteCopy({ prepared, save: true, result: { text: "活动联动可试驾", model: "test", ok: true, fallback: false } });
    assert.ok(result.draft?.writerContext);
    const before = result.draft.writerContext;
    const response = await saveDraftRoute(new Request("http://localhost/api/drafts", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...prepared.draftBase, content: "手动编辑的活动稿" }) }));
    assert.equal(response.status, 200);
    const manual = await response.json() as Draft;
    assert.deepEqual((await resolveDraft(manual.id)).draft.writerContext, before);
    assert.ok((await getDraftSummaries()).every(d => !("writerContext" in d)));
    await saveStyle(account.platform, account.id, "新风格：严肃技术报告");
    const revised = await prepareWriteCopyContext({ ...input, action: "revise", parentDraftId: manual.id, currentContent: manual.content,
      revisionInstruction: "换个切入点", revisionMode: "recalibrate" });
    assert.equal(requests.length, 0, "续改不重新调用模型选样、抓资料或重学");
    assert.match(revised.messages[1].content, /旧风格：现场乐子/);
    assert.doesNotMatch(revised.messages[1].content, /严肃技术报告/);
    assert.match(revised.messages[0].content, /重新校准/);
    assert.deepEqual(revised.draftBase?.writerContext, before);
    assert.ok((await fs.readdir(path.join(root, "douyin", account.slug, ".style-history"))).length > 0);
    const invalid = { ...manual, writerContext: { ...before, samples: "损坏" } };
    assert.throws(() => parseStoredRecord("draft", invalid, "draft"), /结构无效/);
  });
});

test("普通续改与显式校准均复用已保存的原作，不读取最新素材", async () => {
  await fixture(async ({ account, requests }) => {
    const prepared = await prepareWriteCopyContext({ platform: account.platform, accountId: account.id, mode: "topic", prompt: "介绍活动", sourceText: "周六可免费试驾。" });
    assert.ok(prepared.messages[1].content.includes("周六可免费试驾。"), "主题写作也传入实际素材");
    const snapshot = prepared.writerContext!;
    const original = "旧稿保存的独特原作段落，仅供显式校准。";
    snapshot.samples = [{ id: `douyin:${account.id}:legacy`, title: "历史参考", text: original, hash: shortHash(original), reason: "历史选样" }];
    const result = await completePreparedWriteCopy({ prepared, save: true, result: { text: "活动正文", model: "fixture", ok: true, fallback: false } });
    const draft = result.draft!;
    for (const revisionMode of ["edit", "recalibrate"] as const) {
      const revised = await prepareWriteCopyContext({ action: "revise", mode: "topic", prompt: draft.prompt, parentDraftId: draft.id,
        currentContent: draft.content, revisionInstruction: "开头更自然", revisionMode, revisionScope: "selection", selectedText: "活动正文" });
      assert.ok(revised.messages[1].content.includes(original));
      assert.match(revised.messages[1].content, /其他段落保持不变/);
      assert.deepEqual(revised.draftBase?.writerContext, draft.writerContext, "参考输入变化不重写历史快照");
    }
    assert.equal(requests.length, 0, "准备与校准不额外调用模型读取或筛选原作");
  });
});

test("学习失败不覆盖旧卡；旧稿无快照时明确记录兼容行为", async () => {
  await fixture(async ({ account, setReply, requests }) => {
    await saveVideos(account, [video(account, "event", "活动", 1)]);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "event", text: quote, source: "manual" });
    setReply(() => analysisForTranscript(quote));
    const context = await prepareAccountStyleContext(account.platform, account.id);
    await assert.rejects(() => completePreparedAccountStyle(context, { text: "错误模板", model: "bad", ok: false, fallback: true }), /原卡已保留/);
    await assert.rejects(() => completePreparedAccountStyle(context, {
      text: "[[event]]「改写了原文的证据」", model: "fixture", ok: true, fallback: false
    }), /原卡已保留/);
    assert.equal(await readStyle(account.platform, account.id), "旧风格：现场乐子\n");
    const draft = await saveDraft({ platform: account.platform, accountId: account.id, accountName: account.name,
      title: "旧稿", mode: "topic", prompt: "活动", content: "旧版正文", styleRef: { platform: account.platform, accountId: account.id, accountName: account.name } });
    const count = requests.length;
    const prepared = await prepareWriteCopyContext({ action: "revise", mode: "topic", prompt: "活动", parentDraftId: draft.id,
      currentContent: draft.content, revisionInstruction: "微调结尾" });
    assert.equal(requests.length, count);
    assert.match(prepared.research || "", /旧稿未保存原始风格快照/);
    assert.equal(prepared.draftBase?.writerContext?.compatibility, "legacy-current-style");
    await saveStyle(account.platform, account.id, "用户并发编辑的新卡");
    await assert.rejects(() => completePreparedAccountStyle(context, { text: styleCard(), model: "fixture", ok: true, fallback: false }), /生成期间已被修改/);
    assert.equal((await readStyle(account.platform, account.id)).trim(), "用户并发编辑的新卡");
  });
});

test("多风格准备失败单独返回，不阻断其他风格；取消后不新增模型请求", async () => {
  await fixture(async ({ account, requests }) => {
    const batch = await prepareWriteCopyBatchContext({ mode: "topic", prompt: "活动",
      styleRefs: [{ targetType: "account", platform: account.platform, accountId: "douyin:missing" },
        { targetType: "account", platform: account.platform, accountId: account.id }] });
    assert.equal(batch.variants.length, 1);
    const preparedBase = batch.variants[0].prepared.draftBase!;
    assert.ok(preparedBase.version?.batchId, "部分风格失败仍保存本次并发批次标识");
    const saved = await saveDraft({ ...preparedBase, content: "批次恢复测试" });
    assert.equal((await resolveDraft(saved.id)).draft.version?.batchId, preparedBase.version.batchId);
    const revision = await prepareWriteCopyContext({ action: "revise", mode: "topic", prompt: "活动",
      parentDraftId: saved.id, currentContent: saved.content, revisionInstruction: "精简" });
    assert.equal(revision.draftBase?.version?.batchId, preparedBase.version.batchId, "续改保留批次关系");
    assert.equal(batch.preparationFailures?.length, 1);
    assert.equal(batch.variants[0].prepared.draftBase?.styleRefs?.[0].targetType === "account" && batch.variants[0].prepared.draftBase.styleRefs[0].accountId, account.id);
    const result = resolveWriteBatchOutcome(batch, [{ result: { content: "可用稿", usedModel: "fixture", fallback: false,
      styleKey: batch.variants[0].styleKey, styleTitle: account.name, styleReference: batch.variants[0].styleReference } }]);
    assert.ok("kind" in result && result.failures.length === 1);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(() => prepareWriteCopyContext({ mode: "topic", prompt: "活动", platform: account.platform, accountId: account.id }, { signal: controller.signal }));
    assert.equal(requests.length, 0);
  });
});

test("归纳成功后缓存可复用，手动重新总结会重做逐篇分析", async () => {
  await fixture(async ({ account, setReply, requests }) => {
    await saveVideos(account, [video(account, "event", "活动", 1)]);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "event", text: quote, source: "manual" });
    setReply(() => analysisForTranscript(quote));
    const context = await prepareAccountStyleContext(account.platform, account.id);
    await completePreparedAccountStyle(context, { text: styleCard(), model: "fixture", ok: true, fallback: false });
    const cached = await prepareAccountStyleContext(account.platform, account.id);
    assert.ok(cached.cachedStyle);
    const forced = await prepareAccountStyleContext(account.platform, account.id, { force: true });
    assert.equal(forced.cachedStyle, undefined);
    assert.equal(forced.analysisStats.analysisGeneratedCount, 1);
    assert.equal(forced.analysisStats.analysisCachedCount, 0);
    assert.equal(requests.length, 2);
    process.env.CHAT_MODEL = "fixture-next";
    const changed = await prepareAccountStyleContext(account.platform, account.id);
    assert.equal(changed.cachedStyle, undefined);
    assert.equal(requests.length, 3);
  });
});

test("精简首稿仍按每张有效风格卡独立准备，不混卡、不附选样或规则计划", async () => {
  await fixture(async ({ account, requests }) => {
    const second = await upsertAccount({ platform: "bilibili", name: "另一种讲法", uid: "simple-second" });
    await saveStyle(second.platform, second.id, "先说判断，再用例子解释；语言平实。");
    const batch = await prepareWriteCopyBatchContext({ mode: "topic", prompt: "介绍新活动", sourceText: "活动在周六举行。",
      styleRefs: [account, second].map(a => ({ targetType: "account", platform: a.platform, accountId: a.id })) });
    assert.equal(batch.variants.length, 2);
    for (const variant of batch.variants) {
      assert.equal(variant.prepared.writerContext?.plan, null);
      assert.deepEqual(variant.prepared.writerContext?.samples, []);
      assert.equal(variant.prepared.draftBase?.styleRefs?.length, 1);
      assert.doesNotMatch(variant.prepared.messages[1].content, /代表样本|禁用清单|成稿检查/);
      assert.match(variant.prepared.messages[1].content, /活动在周六举行/);
    }
    assert.match(batch.variants[0].prepared.messages[1].content, /现场乐子/);
    assert.doesNotMatch(batch.variants[0].prepared.messages[1].content, /先说判断/);
    assert.match(batch.variants[1].prepared.messages[1].content, /先说判断/);
    assert.doesNotMatch(batch.variants[1].prepared.messages[1].content, /现场乐子/);
    assert.equal(requests.length, 0);
  });
});

test("历史兼容归纳结果仍可缓存，并保留原始兼容原因", async () => {
  await fixture(async ({ account, setReply }) => {
    await saveVideos(account, [video(account, "event", "活动", 1)]);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "event", text: quote, source: "manual" });
    setReply(() => analysisForTranscript(quote));
    const context = await prepareAccountStyleContext(account.platform, account.id);
    await completePreparedAccountStyle(context, { text: styleCard(), model: "backup", ok: true, fallback: true, fallbackReason: "主节点暂时不可用" });
    const cached = await prepareAccountStyleContext(account.platform, account.id);
    assert.ok(cached.cachedStyle);
    assert.equal(cached.cachedFallback, true);
    assert.equal(cached.cachedFallbackReason, "主节点暂时不可用");
  });
});

test("偏好接口仅修改当前稿件风格、可撤销，旧稿快照保持不变", async () => {
  await fixture(async ({ account }) => {
    const prepared = await prepareWriteCopyContext({ platform: account.platform, accountId: account.id, mode: "rewrite", prompt: "写一段", sourceText: "素材" });
    const result = await completePreparedWriteCopy({ prepared, save: true, result: { text: "测试正文", model: "fixture", ok: true, fallback: false } });
    const draft = result.draft!;
    const before = await readStyle(account.platform, account.id);
    const send = (body: object) => preferenceRoute(new Request("http://local/api/write/preference", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const saved = await send({ action: "remember", draftId: draft.id, text: "先讲具体事件" });
    assert.equal(saved.status, 200);
    const { preferenceId } = await saved.json() as { preferenceId: string };
    assert.match(await readStyle(account.platform, account.id), /先讲具体事件/);
    assert.deepEqual((await resolveDraft(draft.id)).draft.writerContext, draft.writerContext);
    const next = await prepareWriteCopyContext({ platform: account.platform, accountId: account.id, mode: "rewrite", prompt: "再写", sourceText: "素材" });
    assert.match(next.messages[1].content, /先讲具体事件/);
    const undone = await send({ action: "undo", draftId: draft.id, preferenceId });
    assert.equal(undone.status, 200);
    assert.equal((await readStyle(account.platform, account.id)).trim(), before.trim());
    assert.equal((await send({ action: "undo", draftId: draft.id, preferenceId })).status, 409);
    assert.equal((await send({ action: "remember", draftId: draft.id, text: "" })).status, 400);
  });
});

test("归纳直接输入原文，不继承旧卡规则，缓存失效不增加分析调用且保留偏好", async () => {
  await fixture(async ({ account, setReply, requests }) => {
    const previous = addWriterPreference("旧卡公式：每段都要硬加吐槽。", "abc-123", "不要重复解释结尾");
    await saveStyle(account.platform, account.id, previous);
    await saveVideos(account, [video(account, "event", "活动", 1)]);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "event", text: quote, source: "manual" });
    setReply(() => JSON.stringify(evidence));
    const context = await prepareAccountStyleContext(account.platform, account.id);
    assert.ok(context.messages.every(message => !message.content.includes("每段都要硬加吐槽") && !message.content.includes("不要重复解释结尾")));
    const valid = "# 表达特点\n先交代现场，再顺着事情表达看法。";
    const invalid = "[[不存在的来源]]「伪造引用」";
    await assert.rejects(() => completePreparedAccountStyle(context, { text: invalid, model: "fixture", ok: true, fallback: false }), /引用/);
    assert.equal((await readStyle(account.platform, account.id)).trim(), previous);
    assert.equal(await readAccountStyleMeta(account.platform, account.id), null);
    await completePreparedAccountStyle(context, { text: valid, model: "fixture", ok: true, fallback: false });
    assert.match(await readStyle(account.platform, account.id), /不要重复解释结尾/);
    const meta = (await readAccountStyleMeta(account.platform, account.id))!;
    await saveAccountStyleMeta(account.platform, account.id, { ...meta, sampleHash: "previous-card-version" });
    const cardChanged = await prepareAccountStyleContext(account.platform, account.id);
    assert.equal(cardChanged.cachedStyle, undefined);
    assert.equal(cardChanged.analysisStats.analysisGeneratedCount, 0);
    assert.equal(requests.length, 1, "缓存失效时复用已有逐篇分析");
    assert.ok(await readAccountStyleSampleAnalysis(account.platform, account.id, "event"));

    assert.match(await readStyle(account.platform, account.id), /不要重复解释结尾/);
  });
});

test("逐篇分析加汇总完成风格归纳；相同原文复用卡片，失败与无效引用保留原卡", async () => {
  await fixture(async ({ account, requests, setReply }) => {
    await saveVideos(account, [video(account, "event", "活动", 1)]);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "event", text: quote, source: "manual" });
    setReply((messages) => messages[0].includes("完整阅读这一篇") ? analysisForTranscript(quote) : styleCard());
    const result = await generateStyleProfile(account.platform, account.id);
    assert.equal(requests.length, 2);
    assert.equal(result.analysisGeneratedCount, 1);
    assert.ok(requests.some(message => message[1].includes(quote)));
    assert.equal((await generateStyleProfile(account.platform, account.id)).cached, true);
    assert.equal(requests.length, 2);
    const previous = await readStyle(account.platform, account.id);
    setReply((messages) => messages[0].includes("完整阅读这一篇") ? analysisForTranscript(quote) : "[[event]]「伪造的引句」");
    await assert.rejects(() => generateStyleProfile(account.platform, account.id, { force: true }), /引用/);
    assert.equal(await readStyle(account.platform, account.id), previous);
    setReply(() => ({ status: 401, body: "unauthorized" }));
    await assert.rejects(() => generateStyleProfile(account.platform, account.id, { force: true }));
    assert.equal(await readStyle(account.platform, account.id), previous);
  });
});

function video(account: Account, id: string, title: string, views: number): Video {
  return { id, title, platform: account.platform, accountId: account.id, url: `https://www.douyin.com/video/${id}`,
    stats: { views, likes: 0, comments: 0, favorites: 0 }, hotScore: views, relativeViewRate: 1,
    transcriptStatus: "not_started", updatedAt: new Date().toISOString() };
}

type ModelReply = string | { status: number; body: string; contentType?: string } | { disconnect: true } | { hold: true };
test("多稿续改任务分别保存版本，部分失败保留原稿与已完成结果", async () => {
  await fixture(async ({ account, setReply }) => {
    const { createJob, getJob } = await import("../src/lib/jobs");
    const base = { platform: account.platform, accountId: account.id, accountName: account.name,
      title: "批量续改测试", mode: "topic" as const, prompt: "活动", content: "原始正文",
      styleRef: { platform: account.platform, accountId: account.id, accountName: account.name } };
    const first = await saveDraft(base);
    const second = await saveDraft(base);
    setReply(messages => messages.join("\n").includes("第二篇失败的正文") ? { status: 401, body: JSON.stringify({ error: { message: "测试第二篇失败" } }) } : "新增片段后的第一篇正文");
    const job = await createJob({ kind: "write-copy", input: { action: "revise", mode: "topic", prompt: "活动", save: true,
      parentDraftId: first.id, currentContent: first.content, revisionInstruction: "新增片段", revisionScope: "full",
      revisionTargets: [{ parentDraftId: first.id, currentContent: "第一篇的手动修改" }, { parentDraftId: second.id, currentContent: "第二篇失败的正文" }] } });
    let finished = await getJob(job.id);
    for (let attempt = 0; attempt < 200 && (finished.status === "queued" || finished.status === "running"); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      finished = await getJob(job.id);
    }
    assert.equal(finished.status, "completed", finished.error);
    const result = finished.result as import("../src/lib/types").WriteBatchResult;
    assert.equal(result.results.length, 1);
    assert.equal(result.failures.length, 1);
    assert.equal(result.results[0].draft?.version?.parentDraftId, first.id);
    assert.equal((await resolveDraft(first.id)).draft.content, "原始正文");
    assert.equal((await resolveDraft(second.id)).draft.content, "原始正文");
    assert.equal(finished.dataRevision, 1);
    assert.equal(finished.dataChange?.resource, "drafts");
  });
});

test("多卡首稿取消保留已保存结果，落盘期间取消也能登记且不重开任务", async (t) => {
  const { cancelJob, createJob, getJob } = await import("../src/lib/jobs");
  for (const cancelDuringSave of [false, true]) await fixture(async ({ account, setReply }) => {
    const second = await upsertAccount({ platform: "douyin", name: "等待取消的风格", uid: "cancel-style" });
    await saveStyle(second.platform, second.id, "第二张风格等待取消");
    setReply(messages => messages.join("\n").includes("第二张风格等待取消") ? { hold: true } : "第一张独立稿件");
    let jobId = "";
    let cancelled = false;
    const rename = fs.rename.bind(fs);
    const renameMock = cancelDuringSave ? t.mock.method(fs, "rename", async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
      if (!cancelled && String(to).includes(`${path.sep}drafts${path.sep}`)) {
        cancelled = true;
        await cancelJob(jobId);
      }
      await rename(from, to);
    }) : null;
    try {
      const job = await createJob({ kind: "write-copy", input: { mode: "topic", prompt: "活动", save: true,
        styleRefs: [account, second].map(item => ({ targetType: "account", platform: item.platform, accountId: item.id })) } });
      jobId = job.id;
      let current = await getJob(jobId);
      for (let attempt = 0; attempt < 200 && !current.dataRevision; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 25));
        current = await getJob(jobId);
      }
      assert.equal(current.dataRevision, 1, current.error);
      if (!cancelDuringSave) current = await cancelJob(jobId);
      assert.equal(current.status, "cancelled");
      assert.equal(current.stage, "cancelled");
      assert.equal(current.dataChange?.resource, "drafts");
      const result = current.result as import("../src/lib/types").WriteBatchResult;
      assert.equal(result.results.length, 1);
      const draft = result.results[0].draft!;
      assert.equal((await resolveDraft(draft.id)).draft.content, "第一张独立稿件");
      assert.ok(current.resultRef?.href.includes(encodeURIComponent(draft.id)));
    } finally { renameMock?.mock.restore(); }
  });
});

test("单篇续改落盘期间取消仍登记新版本，保留父稿与取消状态", async (t) => {
  await fixture(async ({ account, setReply }) => {
    const { cancelJob, createJob, getJob } = await import("../src/lib/jobs");
    const parent = await saveDraft({ platform: account.platform, accountId: account.id, accountName: account.name,
      title: "取消测试", mode: "topic", prompt: "活动", content: "原正文",
      styleRef: { platform: account.platform, accountId: account.id, accountName: account.name } });
    setReply(() => "已完成的新正文");
    let jobId = "", cancelled = false;
    const rename = fs.rename.bind(fs);
    const mock = t.mock.method(fs, "rename", async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
      if (!cancelled && String(to).includes(`${path.sep}drafts${path.sep}`)) {
        cancelled = true;
        await cancelJob(jobId);
      }
      await rename(from, to);
    });
    try {
      const job = await createJob({ kind: "write-copy", input: { action: "revise", mode: "topic", prompt: "活动", save: true,
        parentDraftId: parent.id, currentContent: parent.content, revisionInstruction: "精简" } });
      jobId = job.id;
      let current = await getJob(jobId);
      for (let attempt = 0; attempt < 200 && !current.dataRevision; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 25));
        current = await getJob(jobId);
      }
      assert.equal(current.status, "cancelled");
      assert.equal(current.stage, "cancelled");
      assert.equal(current.dataRevision, 1, current.error);
      assert.equal(current.dataChange?.resource, "drafts");
      const draft = (current.result as import("../src/lib/types").WriteResult).draft!;
      assert.equal(draft.version?.parentDraftId, parent.id);
      assert.equal((await resolveDraft(draft.id)).draft.content, "已完成的新正文");
      assert.equal((await resolveDraft(parent.id)).draft.content, "原正文");
      assert.ok(current.resultRef?.href.includes(encodeURIComponent(draft.id)));
    } finally { mock.mock.restore(); }
  });
});

async function fixture(run: (context: { account: Account; root: string; requests: string[][]; requestBodies: Record<string, unknown>[]; setReply: (fn: (messages: string[]) => ModelReply) => void }) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "writer-context-test-"));
  const original = { ...process.env };
  const requests: string[][] = [];
  const requestBodies: Record<string, unknown>[] = [];
  let respond: (messages: string[]) => ModelReply = () => "{}";
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    requestBodies.push(payload);
    const messages = (payload.messages || payload.input).map((m: { content: string }) => m.content);
    requests.push(messages);
    const reply = respond(messages);
    if (typeof reply !== "string") {
      if ("hold" in reply) return;
      if ("disconnect" in reply) req.socket.destroy();
      else { res.writeHead(reply.status, { "Content-Type": reply.contentType || "application/json" }); res.end(reply.body); }
      return;
    }
    if (payload.stream) {
      res.setHeader("Content-Type", "text/event-stream");
      if (req.url?.endsWith("responses")) {
        res.end(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: reply })}\n\ndata: ${JSON.stringify({ type: "response.completed", response: { status: "completed" } })}\n\n`);
        return;
      }
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    } else {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: reply } }] }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  for (const key of Object.keys(process.env)) if (/^(CHAT_|OPENAI_|FHL_|WEB_RESEARCH_)/.test(key)) delete process.env[key];
  Object.assign(process.env, { STYLE_LIBRARY_DIR: root, CHAT_API_KEY: "test-key", CHAT_BASE_URL: `http://127.0.0.1:${address.port}`,
    CHAT_MODEL: "fixture", CHAT_WIRE_API: "chat_completions", CHAT_FALLBACK_ENABLED: "0" });
  try {
    const account = await upsertAccount({ platform: "douyin", name: "测试风格", uid: "writer-fixture" });
    await saveStyle(account.platform, account.id, "旧风格：现场乐子");
    await run({ account, root, requests, requestBodies, setReply(fn) { respond = fn; } });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("严格模型请求保留有界重试、完整结束校验及取消，不落盘失败卡片", async () => {
  await fixture(async ({ account, requests, requestBodies, setReply }) => {
    const run = (signal?: AbortSignal, onRetry?: () => void) => chatCompleteStrict(
      [{ role: "user", content: "归纳风格" }], "medium", { stream: true, retryTransientFailure: true, signal, onRetry });
    setReply(() => requests.length === 1 ? { disconnect: true } : styleCard());
    assert.equal((await run()).text, styleCard());
    assert.equal(requests.length, 2);
    process.env.CHAT_WIRE_API = "responses";
    let before = requests.length;
    setReply(() => ({ status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify({ type: "response.output_text.delta", delta: styleCard() })}\n\n` }));
    await assert.rejects(() => run(), /连接异常/);
    assert.equal(requests.length - before, 2);
    assert.ok(Array.isArray(requestBodies.at(-1)?.input));
    assert.equal(await readStyle(account.platform, account.id), "旧风格：现场乐子\n");
    for (const [status, body, count, message] of [
      [401, "unauthorized", 1, /鉴权异常/], [429, "insufficient_quota", 1, /额度不足/],
      [429, "rate limit", 2, /限流/], [503, "service unavailable", 2, /服务暂时异常/]
    ] as const) {
      before = requests.length;
      setReply(() => ({ status, body }));
      await assert.rejects(() => run(), message);
      assert.equal(requests.length - before, count);
    }
    const controller = new AbortController();
    before = requests.length;
    await assert.rejects(() => run(controller.signal, () => { controller.abort(); }), { name: "AbortError" });
    assert.equal(requests.length - before, 1);
  });
});

test("风格卡只在当前中转站模型重试，不切备用节点或本地模板", async () => {
  await fixture(async ({ requests, requestBodies, setReply }) => {
    setReply(() => requests.length === 1 ? { status: 503, body: "service unavailable" } : styleCard());
    const result = await streamStyleResponseText({ messages: [{ role: "user", content: "归纳风格" }], onDelta() {} });
    assert.equal(result.ok, true);
    assert.equal(result.text, styleCard());
    assert.equal(requests.length, 2);
    assert.equal(requestBodies[0].stream, true);
    assert.equal(requestBodies[1].stream, true);
    for (const payload of requestBodies) assert.equal(payload.max_tokens, undefined);
    setReply(() => ({ status: 403, body: "forbidden" }));
    await assert.rejects(
      () => streamStyleResponseText({ messages: [{ role: "user", content: "归纳风格" }], onDelta() {} }),
      error => error instanceof Error && /中转站/.test(error.message) && !/本地模板|CHAT_FALLBACK/.test(error.message)
    );
  });
});


test("逐篇分析概括和引句不沿用旧条数与字符上限，仍核验原文", () => {
  const longQuote = "连续原文".repeat(180);
  const transcript = Array.from({ length: 10 }, (_, i) => `段落${i}：${longQuote}`).join("\n");
  const expanded = { summary: "全文讲法".repeat(250), quotes: Array.from({ length: 10 }, (_, i) => `段落${i}：${longQuote}`) };
  assert.equal(parseStyleEvidence(JSON.stringify(expanded), transcript, "长文").quotes.length, 10);
  assert.throws(() => parseStyleEvidence(JSON.stringify(expanded), "无相关原文", "长文"), /原文定位/);
});


test("续改完整传入超过七万字符的当前稿件", async () => {
  await fixture(async ({ account }) => {
    const draft = await saveDraft({ platform: account.platform, accountId: account.id, mode: "topic", prompt: "测试", title: "长稿检查", accountName: account.name, content: "旧稿", styleRef: { platform: account.platform, accountId: account.id, accountName: account.name } });
    const content = "完整原文".repeat(18000) + "结尾必须保留";
    const prepared = await prepareWriteCopyContext({ action: "revise", mode: "topic", prompt: "测试", parentDraftId: draft.id,
      currentContent: content, revisionInstruction: "只修改开头" });
    assert.ok(prepared.messages[1].content.includes(content));
  });
});

test("模型报告输出长度截断时不能作为成功风格卡", async () => {
  await fixture(async ({ setReply }) => {
    setReply(() => ({ status: 200, contentType: "text/event-stream", body:
      'data: {"choices":[{"delta":{"content":"未完成正文"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n' }));
    await assert.rejects(
      () => streamStyleResponseText({ messages: [{ role: "user", content: "生成" }], onDelta() {} }),
      /长度上限|截断|未完成/
    );
  });
});
