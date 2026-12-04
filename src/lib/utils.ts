import crypto from "crypto";

export {
  buildDouyinVideoUrl,
  extractBilibiliUid,
  extractBvid,
  extractDouyinAwemeId,
  extractDouyinSecUid,
  isLikelyDirectMediaUrl
} from "./platform-links";

export function nowIso() {
  return new Date().toISOString();
}

export function createAbortError(message = "任务已停止") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function isAbortError(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return true;
  if (!(error instanceof Error)) return false;
  return error.name === "AbortError" || /AbortError|aborted|任务已停止/i.test(error.message);
}

export function throwIfAborted(signal?: AbortSignal, message = "任务已停止") {
  if (signal?.aborted) {
    throw createAbortError(message);
  }
}

export function safeSegment(input: string, fallback = "untitled") {
  const cleaned = input
    .trim()
    .replace(/[\\/:*?"<>|#%{}[\]^~`]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  return cleaned || fallback;
}

export function shortHash(input: string) {
  return crypto.createHash("sha1").update(input).digest("hex").slice(0, 10);
}

export function toNumber(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string") return 0;

  const normalized = value.trim().replace(/,/g, "");
  if (!normalized) return 0;

  const unit = normalized.match(/^([\d.]+)\s*([万億亿wWkKmM]?)$/);
  if (!unit) {
    const parsed = Number(normalized.replace(/[^\d.]/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  const base = Number(unit[1]);
  if (!Number.isFinite(base)) return 0;

  const suffix = unit[2].toLowerCase();
  if (suffix === "w") return Math.round(base * 10_000);
  if (suffix === "万") return Math.round(base * 10_000);
  if (suffix === "亿" || suffix === "億") return Math.round(base * 100_000_000);
  if (suffix === "k") return Math.round(base * 1_000);
  if (suffix === "m") return Math.round(base * 1_000_000);
  return Math.round(base);
}

export function clampText(input: string, maxLength: number) {
  if (input.length <= maxLength) return input;
  return `${input.slice(0, maxLength)}…`;
}

export function makeTitleFromPrompt(prompt: string) {
  return makeDraftTitleFromContent(prompt, "draft");
}

export function makeDraftTitleFromContent(content: string, fallback = "未命名草稿") {
  const candidates = collectDraftTitleCandidates(content, fallback);
  const best = candidates
    .map((candidate, index) => ({ ...candidate, title: cleanDraftTitleCandidate(candidate.text), index }))
    .filter((candidate) => candidate.title && !DRAFT_TITLE_STOP_WORDS.has(candidate.title))
    .sort((a, b) => scoreDraftTitle(b.title, b.index, b.weight) - scoreDraftTitle(a.title, a.index, a.weight))[0]?.title;

  return clampDraftTitle(explicitDraftTitle(content) || inferDraftKeywordTitle(content) || best || cleanDraftTitleCandidate(fallback) || "未命名草稿", 20);
}

function explicitDraftTitle(content: string) {
  const inline = content.match(/(?:^|\n)\s*(?:#{1,4}\s*)?(?:标题|题目|名称)\s*[：:]\s*([^\n]+)/);
  return inline ? cleanDraftTitleCandidate(inline[1]) : "";
}

function inferDraftKeywordTitle(content: string) {
  const match = content.match(/[《“"]([^》”"\n]{2,20})[》”"]/);
  if (!match) return "";
  const entity = cleanDraftTitleCandidate(match[1]);
  if (!entity) return "";
  const start = Math.max(0, (match.index || 0) - 20);
  const context = content.slice(start, start + match[0].length + 60);
  const topic = DRAFT_TITLE_TOPIC_WORDS.find((word) => context.includes(word));
  return topic && !entity.includes(topic) ? `${entity}${topic}` : entity;
}

type DraftTitleCandidate = {
  text: string;
  weight: number;
};

function collectDraftTitleCandidates(content: string, fallback: string) {
  const normalized = content.replace(/\r/g, "").trim();
  const candidates: DraftTitleCandidate[] = [];
  const rawLines = normalized
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  rawLines.slice(0, 16).forEach((line, index) => {
    const titleLine = line.match(/^(?:#{1,4}\s*)?(?:标题|题目|名称)(?:\s*[：:]\s*(.+)|\s+(.+))?$/);
    const inlineTitle = titleLine?.[1] || titleLine?.[2];
    if (inlineTitle) {
      candidates.push({ text: inlineTitle, weight: 500 });
      return;
    }

    if (titleLine && rawLines[index + 1]) {
      candidates.push({ text: rawLines[index + 1], weight: 500 });
    }
  });

  for (const match of normalized.matchAll(/(?:^|\n)\s*(?:#{1,4}\s*)?(?:标题|题目|名称)\s*[：:]\s*([^\n]+)/g)) {
    candidates.push({ text: match[1], weight: 500 });
  }

  for (const match of normalized.matchAll(/[《“"]([^》”"\n]{2,30})[》”"]/g)) {
    candidates.push({ text: match[1], weight: 180 });
  }

  const lines = rawLines.slice(0, 12);
  candidates.push(...lines.map((line) => ({ text: line, weight: 80 })));

  const chunks = normalized
    .replace(/[，,、]/g, "。")
    .split(/[。！？!?；;\n]+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .slice(0, 24);
  candidates.push(...chunks.map((chunk) => ({ text: chunk, weight: 0 })));

  if (fallback) candidates.push({ text: fallback, weight: -20 });
  return candidates;
}

function cleanDraftTitleCandidate(candidate: string) {
  return candidate
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/#[\u4e00-\u9fa5A-Za-z0-9_-]+/g, " ")
    .replace(/^[\s#>*_`-]+/, "")
    .replace(/^\d+[.、]\s*/, "")
    .replace(/^(标题|题目|名称|正文|文案|口播稿|开头|结尾|互动|节奏)\s*[：:]?/i, "")
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, "")
    .trim();
}

function scoreDraftTitle(title: string, index: number, weight: number) {
  const length = Array.from(title).length;
  const hasChinese = /[\u4e00-\u9fa5]/.test(title);
  const idealLength = length >= 4 && length <= 20 ? 100 : 0;
  const lengthPenalty = Math.abs(Math.min(length, 28) - 12) * 2;
  return weight + idealLength + (hasChinese ? 30 : 0) - lengthPenalty - index;
}

function clampDraftTitle(title: string, maxLength: number) {
  return Array.from(title).slice(0, maxLength).join("");
}

const DRAFT_TITLE_STOP_WORDS = new Set([
  "标题",
  "题目",
  "名称",
  "正文",
  "文案",
  "口播稿",
  "开头",
  "结尾",
  "互动",
  "节奏",
  "未命名草稿",
  "draft"
]);

const DRAFT_TITLE_TOPIC_WORDS = [
  "联动", "更新", "评测", "测评", "对比", "实测", "体验", "推荐", "攻略", "教程",
  "上线", "发布", "官宣", "预告", "活动", "福利", "升级", "改版", "涨价", "降价", "复盘"
];
