import assert from "node:assert/strict";
import test from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { selectWriterVoiceSamples, computeWriterLengthProfile } from "../src/lib/style-reference";
import { prepareWriteChatContext, prepareWriteCopyContext } from "../src/lib/ai";
import { upsertAccount, saveStyle, saveVideos, saveTranscript, saveDraft, resolveDraft } from "../src/lib/storage";
import type { Account, Video } from "../src/lib/types";

function makeVideo(account: Account, id: string, title: string, hotScore: number): Video {
  return {
    id,
    title,
    platform: account.platform,
    accountId: account.id,
    url: `https://www.douyin.com/video/${id}`,
    stats: { views: hotScore, likes: 0, comments: 0, favorites: 0 },
    hotScore,
    relativeViewRate: 1,
    transcriptStatus: "completed",
    updatedAt: new Date().toISOString()
  };
}

test("selectWriterVoiceSamples 统计典型篇幅、优先匹配相关原稿并保留首尾边界", () => {
  const makeText = (seed: string, repeats: number) => `${seed}开头第一句。\n` + "中间展开的具体细节与例子。\n".repeat(repeats) + `${seed}干净结尾。`;
  const sources = [
    { video: { id: "v1", title: "常规高热", hotScore: 900 }, transcript: makeText("常规一", 18) },
    { video: { id: "v2", title: "仙境传说南门怀旧", hotScore: 300 }, transcript: makeText("仙境传说南门", 20) },
    { video: { id: "v3", title: "超长合集", hotScore: 2000 }, transcript: makeText("合集", 300) },
    { video: { id: "v4", title: "常规二", hotScore: 700 }, transcript: makeText("常规二", 19) }
  ];

  const profile = computeWriterLengthProfile(sources.map(s => s.transcript));
  assert.ok(profile);
  assert.equal(profile.count, 4);
  assert.ok(profile.median < 600);

  const selected = selectWriterVoiceSamples(sources, {
    query: "仙境传说RO南门6V6夺旗新玩法",
    maxSamples: 3,
    maxTotalChars: 4200,
    maxPerSampleChars: 1400
  });
  assert.equal(selected.samples.length, 3);
  assert.equal(selected.samples[0].id, "v2", "题材相近原稿优先入选");
  assert.equal(selected.samples[0].reason, "题材相近原稿");
  assert.ok(selected.samples.some(s => s.id === "v1"), "优先代表性典型篇幅的高热原稿");
  assert.ok(selected.samples.every(s => s.text.length <= 1400));
});

test("prepareWriteChatContext 保留多轮对话历史、载入真实原稿、无 JSON 转义并持久化对话记录", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "writer-chat-test-"));
  const prevDir = process.env.STYLE_LIBRARY_DIR;
  process.env.STYLE_LIBRARY_DIR = root;
  try {
    const account = await upsertAccount({ platform: "douyin", name: "报告老师", uid: "chat-tester" });
    const card = "# 报告老师风格\n\n短平快冷面吐槽，不说废话。\n禁止强行升华。";
    await saveStyle(account.platform, account.id, card);
    const t1 = "麦当劳假吃事件。\n说的是前几天日本麦当劳拍新品广告，请偶像吃模型。\n由于太假了不到一天破四千万播放。\n大伙看笑话之后官方又补拍了真吃。";
    const t2 = "显卡涨价离谱事件。\n本来大家等降价，结果渠道商直接加价出货。\n玩家骂了一周，最后发现还是抢不到。\n总之就是离谱。";
    await saveVideos(account, [makeVideo(account, "t1", "麦当劳假吃", 500), makeVideo(account, "t2", "显卡涨价", 400)]);
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "t1", text: t1, source: "manual" });
    await saveTranscript({ platform: account.platform, accountId: account.id, videoId: "t2", text: t2, source: "manual" });

    const single = await prepareWriteCopyContext({
      platform: account.platform,
      accountId: account.id,
      mode: "topic",
      prompt: "写一个游戏更新吐槽"
    });
    assert.ok(single.messages[1].content.includes(card), "风格卡以干净 Markdown 注入，不经 JSON.stringify 转义");
    assert.ok(!single.messages[1].content.includes("\\n# 报告老师风格"), "不能出现 JSON 转义换行");
    assert.ok(single.messages[1].content.includes(t1), "携带真实原稿样本");

    const chatPrepared = await prepareWriteChatContext({
      styleRef: { targetType: "account", platform: account.platform, accountId: account.id },
      messages: [
        { role: "user", content: "先基于RO南门6V6给我3个切入点" },
        { role: "assistant", content: "1. 南门从聊天房变排位场\n2. 老玩家回去发现要打夺旗\n3. 官方先打了波利vs疯兔" },
        { role: "user", content: "第1个角度展开，写250字口播稿" }
      ]
    });

    assert.equal(chatPrepared.messages.length, 4, "system + 3 轮真实多轮消息");
    assert.equal(chatPrepared.messages[0].role, "system");
    assert.ok(chatPrepared.messages[0].content.includes(card));
    assert.ok(chatPrepared.messages[0].content.includes(t1));
    assert.equal(chatPrepared.messages[1].role, "user");
    assert.equal(chatPrepared.messages[2].role, "assistant");
    assert.equal(chatPrepared.messages[3].role, "user");
    assert.match(chatPrepared.messages[3].content, /第1个角度展开/);
    assert.equal(chatPrepared.sampleTitles.length, 2);

    const saved = await saveDraft({
      ...chatPrepared.draftBase,
      chatMessages: [
        { role: "user", content: "先基于RO南门6V6给我3个切入点" },
        { role: "assistant", content: "南门排位事件。说的是……" }
      ],
      content: "南门排位事件。说的是……"
    });
    const loaded = await resolveDraft(saved.id);
    assert.equal(loaded.draft.chatMessages?.length, 2, "保存并重开草稿时保留完整对话历史");
  } finally {
    if (prevDir === undefined) delete process.env.STYLE_LIBRARY_DIR;
    else process.env.STYLE_LIBRARY_DIR = prevDir;
    await fs.rm(root, { recursive: true, force: true });
  }
});
