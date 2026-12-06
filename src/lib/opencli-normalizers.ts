import { toNumber } from "./utils";

export function firstNumber(...values: unknown[]) {
  for (const value of values) {
    const number = toNumber(value);
    if (number > 0) return number;
  }
  return 0;
}

export function normalizeCommentText(value: unknown): string {
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    for (const key of ["text", "content", "message", "comment", "reply"]) {
      const text: string = normalizeCommentText(object[key]);
      if (text) return text;
    }
    return JSON.stringify(value);
  }
  return "";
}

export function containsPlatformUserMention(value: string) {
  return /[@＠]/u.test(value);
}

export function normalizeTimestamp(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const milliseconds = value > 10_000_000_000 ? value : value * 1000;
    return new Date(milliseconds).toISOString();
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return normalizeTimestamp(Number(trimmed));
    return trimmed;
  }

  return "";
}

export function uniqueStrings(values: string[]) {
  return [...new Set(values.map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean))];
}

export function isRelatedVideoRelevant(title: string, query: string) {
  const normalizedTitle = normalizeSearchComparableText(title);
  if (!normalizedTitle) return false;
  const terms = extractRelatedSearchTerms(query);
  if (!terms.length) return true;

  const matched = terms.filter((term) => normalizedTitle.includes(normalizeSearchComparableText(term)));
  if (matched.length >= Math.min(2, terms.length)) return true;
  return matched.some((term) => Array.from(term).length >= 4);
}

/** 评估搜索结果视频标题与检索词的相关性：核心词直命中 > 核心词语义干命中 > 纯泛词不放行。 */
export function scoreRelatedVideoRelevance(title: string, query: string, allQueries: string[] = [query]) {
  const normalizedTitle = normalizeSearchComparableText(title);
  if (!normalizedTitle) return 0;
  const primaryTerms = extractRelatedSearchTerms(query);
  const combinedTerms = uniqueStrings([...primaryTerms, ...allQueries.flatMap(extractRelatedSearchTerms)]);
  if (!combinedTerms.length) return 1;

  const primarySet = new Set(primaryTerms.map(normalizeSearchComparableText));
  const coreTerms = combinedTerms.filter((term) => !GENERIC_RELATED_MODIFIERS.has(term.toLowerCase()));
  const modifierTerms = combinedTerms.filter((term) => GENERIC_RELATED_MODIFIERS.has(term.toLowerCase()));

  if (!coreTerms.length) {
    const matchedModifiers = modifierTerms.filter((term) => normalizedTitle.includes(normalizeSearchComparableText(term)));
    return matchedModifiers.length >= Math.min(2, modifierTerms.length) ? matchedModifiers.length * 2 : 0;
  }

  let score = 0;
  for (const term of coreTerms) {
    const comparable = normalizeSearchComparableText(term);
    if (!comparable) continue;
    if (normalizedTitle.includes(comparable)) {
      score += primarySet.has(comparable) ? 12 : 10;
      continue;
    }
    const stems = extractDistinctiveCjkStems(term);
    const stemHits = stems.filter((stem) => normalizedTitle.includes(stem));
    if (stemHits.length) {
      score += Math.min(6, stemHits.length * 3);
    }
  }
  if (score <= 0) return 0;

  for (const term of modifierTerms) {
    const comparable = normalizeSearchComparableText(term);
    if (comparable && normalizedTitle.includes(comparable)) score += 1;
  }
  return score;
}

/** 过滤搜索页混入的推荐流无关视频，并把核心词直命中的视频排在前面。 */
export function filterRelevantRelatedVideos<T extends { title: string }>(
  videos: T[],
  query: string,
  allQueries: string[] = [query]
) {
  return videos
    .map((video, index) => ({
      video,
      index,
      relevance: scoreRelatedVideoRelevance(video.title, query, allQueries)
    }))
    .filter((row) => row.relevance > 0)
    .sort((left, right) => Number(right.relevance >= 10) - Number(left.relevance >= 10) || left.index - right.index)
    .map((row) => row.video);
}

export function isExcludedRelatedVideo(videoId: string, excludedVideoIds: string[] | undefined) {
  const key = videoId.trim().toLowerCase();
  if (!key) return false;
  return (excludedVideoIds || []).some((value) => value.trim().toLowerCase() === key);
}

/** 保留平台搜索名次，兼顾检索方向和作者差异；热度只用于同名次的比较。 */
export function selectRelatedCommentVideos<T extends { id: string; title: string; author?: string }>(
  groups: Array<{ query: string; videos: T[] }>, limit: number, compareHeat: (a: T, b: T) => number
): Array<T & { query: string }> {
  const merged = new Map<string, { video: T; rank: number; queries: string[] }>();
  for (const group of groups) group.videos.forEach((video, rank) => {
    const previous = merged.get(video.id);
    if (previous) { previous.rank = Math.min(previous.rank, rank); if (!previous.queries.includes(group.query)) previous.queries.push(group.query); }
    else merged.set(video.id, { video, rank, queries: [group.query] });
  });
  const candidates = [...merged.values()];
  const usedQueries = new Set<string>();
  const authors = new Set<string>();
  const titles = new Set<string>();
  const selected: Array<T & { query: string }> = [];
  while (selected.length < limit && candidates.length) {
    candidates.sort((a, b) =>
      Number(b.queries.some((q) => !usedQueries.has(q))) - Number(a.queries.some((q) => !usedQueries.has(q)))
      || Number(Boolean(a.video.author && authors.has(a.video.author))) - Number(Boolean(b.video.author && authors.has(b.video.author)))
      || Number(titles.has(a.video.title)) - Number(titles.has(b.video.title))
      || a.rank - b.rank || compareHeat(a.video, b.video));
    const next = candidates.shift()!;
    const query = next.queries.find((q) => !usedQueries.has(q)) || next.queries[0];
    selected.push({ ...next.video, query }); usedQueries.add(query);
    if (next.video.author) authors.add(next.video.author); titles.add(next.video.title);
  }
  return selected;
}

function extractRelatedSearchTerms(query: string) {
  return uniqueStrings(
    query
      .split(/[\s，,。.!！?？；;：:、｜|/\\()[\]{}<>《》“”"‘’#]+/)
      .map((term) => term.trim())
      .filter((term) => Array.from(term).length >= 2)
      .filter((term) => !RELATED_SEARCH_TERM_STOP_WORDS.has(term.toLowerCase()))
  ).slice(0, 8);
}

function normalizeSearchComparableText(value: string) {
  return value
    .replace(/\s+/g, "")
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9._-]+/g, "")
    .toLowerCase();
}

function extractDistinctiveCjkStems(term: string) {
  const cleaned = term.replace(/[^\u4e00-\u9fa5]+/g, "");
  const chars = Array.from(cleaned);
  if (chars.length < 4) return [];
  const stems: string[] = [];
  for (let i = 0; i <= chars.length - 2; i += 1) {
    const gram = chars.slice(i, i + 2).join("");
    if (!GENERIC_RELATED_MODIFIERS.has(gram) && !GENERIC_CJK_STEMS.has(gram)) {
      stems.push(gram);
    }
  }
  return uniqueStrings(stems);
}

const RELATED_SEARCH_TERM_STOP_WORDS = new Set([
  "视频",
  "评论",
  "弹幕",
  "文案",
  "素材",
  "热点",
  "话题",
  "生成",
  "douyin",
  "抖音",
  "bilibili",
  "b站"
]);

const GENERIC_RELATED_MODIFIERS = new Set([
  "手游", "游戏", "网游", "新游", "职业", "实机", "上手", "体验", "测评", "评测",
  "攻略", "教程", "指南", "推荐", "盘点", "解析", "对比", "前瞻", "二测", "首测",
  "内测", "公测", "测试", "玩法", "剧情", "漫剧", "短剧", "动漫", "动画", "办公",
  "工作流", "工具", "效率", "插件", "软件", "日常", "分享", "合集", "怀旧", "国服",
  "联机", "多人", "双人", "单人", "开放世界", "上线", "预告", "宣传", "宣传片",
  "代言", "策划", "线下", "实测", "演示", "开箱", "试玩", "入门", "小白", "新手",
  "ai", "agent", "skill"
]);

const GENERIC_CJK_STEMS = new Set([
  "纵横", "世界", "时代", "官方", "全网", "最新", "怎么", "什么", "真的", "一个",
  "没有", "我们", "自己", "可以", "已经", "开始", "这个", "那个", "还是", "就是",
  "直接", "完全", "居然", "其实", "终于", "一下", "起来", "出来", "进去", "之后",
  "以前", "现在", "今天", "昨天", "明天", "第一", "第二", "自动", "一键", "免费",
  "怎么选", "值不值", "好用", "好玩", "传说", "故事", "英雄", "王者", "荣耀",
  "手机", "电脑", "系统", "模式", "版本", "角色", "技能", "装备", "画面", "特效",
  "成了", "他的", "她的", "我的", "你的", "永恒", "守护"
]);
