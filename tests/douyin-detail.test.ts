import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { resolveGrossMarginVideoAccount } from "../src/lib/gross-margin-refresh";
import { resolveLinkSourceMedia } from "../src/lib/transcription";
import { refreshDouyinVideoDownloadUrl } from "../src/lib/opencli";
import { formatJobErrorMessage } from "../src/lib/job-messages";
import type { Account } from "../src/lib/types";

const id = "7697942603035168042";
const url = `https://www.douyin.com/video/${id}`;
const mediaUrl = "https://video.example.test/source.mp4";
const payload = { aweme_id: id, desc: "真实发布文案", author: "测试作者", author_sec_uid: "author-id",
  cover: "https://image.example.test/cover.jpg", play_url: mediaUrl, images: [], duration_s: 32, created: "2026-10-18 09:49:00" };
const account: Account = { id: "fixture", slug: "fixture", uid: "author-id", platform: "douyin", name: "测试作者", createdAt: "", updatedAt: "" };

async function fixture(run: (events: () => Promise<string[][]>) => Promise<void>) {
  const original = { ...process.env };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("unexpected external network in offline test"); };
  const root = await mkdtemp(path.join(tmpdir(), "douyin-detail-test-"));
  const script = path.join(root, "opencli.mjs"), events = path.join(root, "events.jsonl");
  await writeFile(script, `import fs from 'node:fs';
const args=process.argv.slice(2); fs.appendFileSync(process.env.DETAIL_EVENTS, JSON.stringify(args.slice(0,3))+'\\n');
if(args[0]==='douyin' && args[1]==='detail') {
 if(process.env.DETAIL_ERROR) { console.log(JSON.stringify({ok:false,error:{code:'AUTH',message:'HTTP 403 登录失效'}})); process.exit(1); }
 if(process.env.DETAIL_EMPTY_ONCE && fs.readFileSync(process.env.DETAIL_EVENTS,'utf8').trim().split('\\n').length===1) { console.log(JSON.stringify({ok:false,error:{code:'EMPTY_RESULT',message:'douyin detail returned no data'}})); process.exit(1); }
 if(process.env.DETAIL_EMPTY) { console.log(JSON.stringify({ok:false,error:{code:'EMPTY_RESULT',message:'douyin detail returned no data',hint:'视频未返回详情'}})); process.exit(1); }
 if(process.env.DETAIL_DELAY) await new Promise(r=>setTimeout(r,10000));
 console.log(JSON.stringify({ok:true,data:JSON.parse(process.env.DETAIL_PAYLOAD)}));
} else if(args[0]==='browser' && process.env.DETAIL_BROWSER_MODE) {
 console.log(JSON.stringify({ok:true,data:args.includes('open')?{page:'fixture'}:['https://video.example.test/alternate.mp4']}));
} else { console.error('legacy list/browser path must not run'); process.exit(2); }
`);
  for (const key of Object.keys(process.env)) if (/^OPENCLI_/.test(key)) delete process.env[key];
  Object.assign(process.env, { STYLE_LIBRARY_DIR: root, OPENCLI_SCRIPT: script, OPENCLI_NODE_BIN: process.execPath,
    DETAIL_EVENTS: events, DETAIL_PAYLOAD: JSON.stringify([payload]) });
  try { await run(async () => (await readFile(events,"utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line))); }
  finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    globalThis.fetch = originalFetch;
    Object.assign(process.env, original); await rm(root,{recursive:true,force:true});
  }
}

test("单链接用 detail 一次读取标题、作者、封面和媒体，不再额外浏览器补全", async () => fixture(async events => {
  let pageFetches = 0;
  globalThis.fetch = async () => { pageFetches++; throw new Error("完整链接不应额外请求页面"); };
  const result = await resolveLinkSourceMedia({url,platform:"douyin"});
  assert.equal(pageFetches,0);
  assert.equal(result.title, "真实发布文案"); assert.equal(result.sourceAccountName,"测试作者");
  assert.equal(result.coverUrl,payload.cover); assert.deepEqual(result.mediaUrls,[mediaUrl]);
  assert.equal((await events()).length,1);
}));

test("维护页从搜索结果链接一次识别作者，无需视频媒体和互动指标", async () => fixture(async events => {
  process.env.DETAIL_PAYLOAD = JSON.stringify([{ aweme_id: id, desc: "标题", author: "作者" }]);
  const result = await resolveGrossMarginVideoAccount(`https://www.douyin.com/root/search/example?modal_id=${id}`);
  assert.deepEqual(result, { platform: "douyin", accountName: "作者", videoTitle: "标题", currentPlayCount: null, videoUrl: url });
  assert.deepEqual(await events(), [["douyin", "detail", id]]);
}));

test("维护页识别抖音短链和完整链接优先走分享页直查，不启动 OpenCLI 浏览器", async () => fixture(async events => {
  const shareUrl = "https://v.douyin.com/fastShare/";
  const iesUrl = `https://www.iesdouyin.com/share/video/${id}/?from_ssr=1`;
  const fetched: string[] = [];
  const shareHtml = `<html><body><script>window._ROUTER_DATA = ${JSON.stringify({
    loaderData: {
      "video_(id)/page": {
        videoInfoRes: {
          item_list: [{ aweme_id: id, desc: "决赛见分晓！\n#王者荣耀", author: { nickname: "最游话说" } }]
        }
      }
    }
  })}</script></body></html>`;
  globalThis.fetch = async (input) => {
    const href = String(input);
    fetched.push(href);
    if (href === shareUrl) {
      return new Response("", { status: 302, headers: { location: iesUrl } });
    }
    if (href === iesUrl || href === `https://www.iesdouyin.com/share/video/${id}/`) {
      return new Response(shareHtml, { status: 200, headers: { "content-type": "text/html" } });
    }
    throw new Error(`unexpected url: ${href}`);
  };

  const fromShort = await resolveGrossMarginVideoAccount(shareUrl);
  assert.deepEqual(fromShort, {
    platform: "douyin",
    accountName: "最游话说",
    videoTitle: "决赛见分晓！ #王者荣耀",
    currentPlayCount: null,
    videoUrl: url
  });
  const fromModal = await resolveGrossMarginVideoAccount(`https://www.douyin.com/root/search/example?modal_id=${id}`);
  assert.deepEqual(fromModal, fromShort);
  assert.deepEqual(fetched, [shareUrl, iesUrl, `https://www.iesdouyin.com/share/video/${id}/`]);
  assert.deepEqual(await events(), []);
}));

test("抖音分享页直查拒绝非可信跳转、ID 错配和空作者并回退 OpenCLI，取消时直接停止", async () => fixture(async events => {
  process.env.DETAIL_PAYLOAD = JSON.stringify([{ aweme_id: id, desc: "回退标题", author: "回退作者" }]);

  // 1. 跳转非抖音域名时拒绝请求目标域名并回退
  const visited: string[] = [];
  globalThis.fetch = async (input) => {
    const href = String(input);
    visited.push(href);
    return new Response("", { status: 302, headers: { location: "https://evil.example/video/1" } });
  };
  const untrusted = await resolveGrossMarginVideoAccount("https://v.douyin.com/untrusted/");
  assert.equal(untrusted.accountName, "回退作者");
  assert.deepEqual(visited, ["https://v.douyin.com/untrusted/"]);

  // 2. 短链解析出 ID 但分享页无可见作品时，将已解析的 ID 传给 OpenCLI 回退
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href === "https://v.douyin.com/private/") {
      return new Response("", { status: 302, headers: { location: `https://www.iesdouyin.com/share/video/${id}/` } });
    }
    return new Response(
      `<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { "video_(id)/page": { videoInfoRes: { item_list: [] } } } })}</script>`,
      { status: 200 }
    );
  };
  const fallbackWithId = await resolveGrossMarginVideoAccount("https://v.douyin.com/private/");
  assert.equal(fallbackWithId.accountName, "回退作者");
  assert.deepEqual((await events()).at(-1), ["douyin", "detail", id]);

  // 3. 分享页返回错配 ID 时拒绝采用并回退
  globalThis.fetch = async () => new Response(
    `<script>window._ROUTER_DATA = ${JSON.stringify({
      loaderData: { "video_(id)/page": { videoInfoRes: { item_list: [{ aweme_id: "7698583792730000674", desc: "错配", author: { nickname: "错误作者" } }] } } }
    })}</script>`,
    { status: 200 }
  );
  const mismatched = await resolveGrossMarginVideoAccount(url);
  assert.equal(mismatched.accountName, "回退作者");

  // 4. 调用方取消时立即中止，不回退 OpenCLI
  const eventsBeforeAbort = (await events()).length;
  globalThis.fetch = async (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
  });
  await assert.rejects(
    resolveGrossMarginVideoAccount(url, { signal: AbortSignal.timeout(50) }),
    error => error instanceof Error && error.name === "AbortError"
  );
  assert.equal((await events()).length, eventsBeforeAbort);
}));

test("单条媒体补全直接按作品 ID 查详情，不拉作者作品列表", async () => fixture(async events => {
  assert.equal(await refreshDouyinVideoDownloadUrl(account,{id,url,raw:{index:500}}),mediaUrl);
  assert.equal((await events()).length,1);
  assert.equal(await refreshDouyinVideoDownloadUrl(account,{id,url,raw:{}},{excludeUrls:[mediaUrl]}),"");
}));

test("详情 ID 错配、无效返回、非媒体地址和图文作品显式失败", async () => fixture(async () => {
  const cases: Array<[unknown, RegExp]> = [
    [[{...payload,aweme_id:"7698583792730000674"}], /ID.*不匹配/],
    [{}, /无效结果/],
    [[], /ID.*缺失/],
    [[{...payload,play_url:"javascript:alert(1)"}], /有效视频媒体地址/],
    [[{...payload,play_url:"",images:["https://image.example.test/photo.jpg"]}], /图文图集/]
  ];
  for(const [invalid,expected] of cases) {
    process.env.DETAIL_PAYLOAD=JSON.stringify(invalid);
    await assert.rejects(resolveLinkSourceMedia({url,resolvedUrl:url,platform:"douyin"}),expected);
  }
}));

test("读取失败保留中文可操作原因，取消不回退拉列表", async () => fixture(async () => {
  process.env.DETAIL_ERROR="1";
  await assert.rejects(refreshDouyinVideoDownloadUrl(account,{id,url,raw:{}}),/403.*登录|登录.*403/);
  delete process.env.DETAIL_ERROR; process.env.DETAIL_DELAY="1";
  await assert.rejects(refreshDouyinVideoDownloadUrl(account,{id,url,raw:{}},{signal:AbortSignal.timeout(150)}), error=>error instanceof Error && /Abort|停止|取消/.test(error.name+error.message));
}));

test("详情接口空结果时从播放页提取媒体地址", async () => fixture(async events => {
  process.env.DETAIL_EMPTY="1"; process.env.DETAIL_BROWSER_MODE="1";
  const result=await resolveLinkSourceMedia({url,resolvedUrl:url,platform:"douyin"});
  assert.equal(result.resolvedUrl,url);
  assert.deepEqual(result.mediaUrls,["https://video.example.test/alternate.mp4"]);
  assert.deepEqual((await events()).map(args=>args[0]),["douyin","douyin","browser","browser"]);
}));

test("详情接口瞬时空结果时在原路径重试成功", async () => fixture(async events => {
  process.env.DETAIL_EMPTY_ONCE="1";
  const result=await resolveLinkSourceMedia({url,resolvedUrl:url,platform:"douyin"});
  assert.deepEqual(result.mediaUrls,[mediaUrl]);
  assert.deepEqual((await events()).map(args=>args[0]),["douyin","douyin"]);
}));

test("详情和播放页均无结果时隐藏 OpenCLI JSON 并说明作品不可用", () => {
  const raw = '抖音单条作品读取失败：OpenCLI 执行失败：{"code":"EMPTY_RESULT","message":"douyin detail returned no data","hint":"视频未返回详情（可能已删除或受限）"}';
  const message = formatJobErrorMessage(raw);
  assert.match(message, /可能已删除、设为不可见，或当前账号无权观看/);
  assert.doesNotMatch(message, /EMPTY_RESULT|\{"code"/);
});


test("短链详情返回标准作品 URL，避免把分享地址作为媒体地址", async () => fixture(async events => {
  const share = "https://v.douyin.com/example/";
  const result = await resolveLinkSourceMedia({url:share,resolvedUrl:share,platform:"douyin"});
  assert.equal(result.resolvedUrl,url);
  assert.deepEqual(result.mediaUrls,[mediaUrl]);
  assert.deepEqual((await events())[0],["douyin","detail",share]);
}));

test("音轨失败时显式请求浏览器可获得另一地址，不会重拉作者列表", async () => fixture(async () => {
  process.env.DETAIL_BROWSER_MODE="1";
  const result=await refreshDouyinVideoDownloadUrl(account,{id,url,raw:{}},{preferBrowser:true,excludeUrls:[mediaUrl]});
  assert.equal(result,"https://video.example.test/alternate.mp4");
}));
