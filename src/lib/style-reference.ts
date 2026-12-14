import { shortHash } from "./utils";

// Learn from complete originals. Exact duplicates add no evidence; ranking or excerpts lose context.
export const STYLE_REFERENCE_VERSION = 3;
type Source = { video: { id: string; title: string; hotScore?: number }; transcript: string };

export type WriterLengthProfile = {
  count: number;
  min: number;
  median: number;
  max: number;
};

export type StyleCorpusStats = {
  sampleCount: number;
  lengthProfile: WriterLengthProfile | null;
  shortFormatProfile: WriterLengthProfile | null;
  longFormatProfile: WriterLengthProfile | null;
  avgSentenceChars: number;
  questionSentenceRatio: number;
  shortLineStyle: boolean;
};

export function computeStyleCorpusStats(texts: string[]): StyleCorpusStats {
  const nonEmpty = texts.map(t => t.trim()).filter(Boolean);
  const lengthProfile = computeWriterLengthProfile(nonEmpty);
  const shortTexts = nonEmpty.filter(t => {
    const len = t.replace(/\s+/gu, "").length;
    return len >= 80 && len <= 1600;
  });
  const longTexts = nonEmpty.filter(t => t.replace(/\s+/gu, "").length >= 2400);
  const isBimodal = shortTexts.length >= 2 && longTexts.length >= 2;
  const shortFormatProfile = isBimodal ? computeWriterLengthProfile(shortTexts) : null;
  const longFormatProfile = isBimodal ? computeWriterLengthProfile(longTexts) : null;

  const sentenceLengths: number[] = [];
  let questionCount = 0;
  let newlineLines = 0;
  let totalChars = 0;

  for (const text of nonEmpty) {
    totalChars += text.replace(/\s+/gu, "").length;
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    newlineLines += lines.length;
    const sentences = text
      .split(/[。！？!?；;\n]+/)
      .map(s => s.replace(/\s+/gu, ""))
      .filter(s => s.length >= 2);
    for (const s of sentences) sentenceLengths.push(s.length);
    questionCount += (text.match(/[？?]/g) || []).length;
  }

  const avgSentenceChars = sentenceLengths.length
    ? Math.round(sentenceLengths.reduce((sum, n) => sum + n, 0) / sentenceLengths.length)
    : 0;
  const questionSentenceRatio = sentenceLengths.length
    ? Math.round((questionCount / sentenceLengths.length) * 100)
    : 0;
  const avgCharsPerLine = newlineLines ? totalChars / newlineLines : 0;

  return {
    sampleCount: nonEmpty.length,
    lengthProfile,
    shortFormatProfile,
    longFormatProfile,
    avgSentenceChars,
    questionSentenceRatio,
    shortLineStyle: avgCharsPerLine > 0 && avgCharsPerLine <= 24
  };
}

export function extractTranscriptOpening(transcript: string, maxChars = 220): string {
  const trimmed = transcript.trim();
  if (!trimmed) return "";
  if (trimmed.length <= maxChars) return trimmed;
  const slice = trimmed.slice(0, maxChars);
  const boundary = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf("。"), slice.lastIndexOf("！"), slice.lastIndexOf("？"));
  return (boundary >= maxChars * 0.55 ? slice.slice(0, boundary + 1) : slice).trim();
}

export type SelectedVoiceSample = {
  id: string;
  title: string;
  text: string;
  hash: string;
  reason: string;
};

export function collectStyleOriginals(sources: Source[]) {
  const seen = new Set<string>();
  return sources.filter(source => {
    const fingerprint = shortHash(source.transcript.replace(/\s+/gu, ""));
    if (!source.transcript.trim() || seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  }).map(source => ({ id: source.video.id, title: source.video.title, text: source.transcript }));
}

export function computeWriterLengthProfile(texts: string[]): WriterLengthProfile | null {
  const lengths = texts
    .map(text => text.replace(/\s+/gu, "").length)
    .filter(length => length > 0)
    .sort((a, b) => a - b);
  if (!lengths.length) return null;
  const meaningful = lengths.filter(length => length >= 40);
  const pool = meaningful.length >= 2 ? meaningful : lengths;
  const pick = (ratio: number) => pool[Math.min(pool.length - 1, Math.max(0, Math.floor((pool.length - 1) * ratio)))];
  return {
    count: pool.length,
    min: pick(0.25),
    median: pick(0.5),
    max: pick(0.75)
  };
}

export function selectWriterVoiceSamples(
  sources: Source[],
  options: {
    query?: string;
    maxSamples?: number;
    maxTotalChars?: number;
    maxPerSampleChars?: number;
  } = {}
): { samples: SelectedVoiceSample[]; lengthProfile: WriterLengthProfile | null } {
  const maxSamples = options.maxSamples ?? 3;
  const maxTotalChars = options.maxTotalChars ?? 4800;
  const maxPerSampleChars = options.maxPerSampleChars ?? 1800;

  const scoreById = new Map(sources.map(source => [source.video.id, source.video.hotScore ?? 0]));
  const originals = collectStyleOriginals(sources);
  if (!originals.length) return { samples: [], lengthProfile: null };

  const lengthProfile = computeWriterLengthProfile(originals.map(item => item.text));
  const meaningful = originals.filter(item => item.text.replace(/\s+/gu, "").length >= 30);
  const pool = meaningful.length ? meaningful : originals;
  const queryText = options.query || "";
  const wantsLongCompilation = /周报|盘点|合集|一口气|十大|多事件|多个瓜/.test(queryText);
  const shortCompletePool = pool.filter(item => {
    const len = item.text.replace(/\s+/gu, "").length;
    return len >= 200 && len <= maxPerSampleChars;
  });
  const longPool = pool.filter(item => item.text.replace(/\s+/gu, "").length >= 2400);
  const isBimodal = shortCompletePool.length >= 2 && longPool.length >= 2;
  const effectiveLengthProfile = isBimodal && !wantsLongCompilation
    ? computeWriterLengthProfile(shortCompletePool.map(item => item.text))
    : lengthProfile;
  const targetMedian = effectiveLengthProfile?.median || lengthProfile?.median || 600;
  const queryTokens = extractMatchTokens(queryText);

  const scored = pool.map((item, index) => {
    const cleanLen = item.text.replace(/\s+/gu, "").length;
    const hotScore = scoreById.get(item.id) ?? 0;
    const relevance = queryTokens.length ? tokenOverlapScore(`${item.title}\n${item.text.slice(0, 600)}`, queryTokens) : 0;
    const lengthRatio = Math.max(cleanLen, targetMedian) / Math.max(1, Math.min(cleanLen, targetMedian));
    // For bimodal creators (e.g. single-topic clips + 4000-word weekly compilations),
    // prefer complete single-topic originals unless the user explicitly asks for a compilation.
    const formatPenalty = isBimodal && !wantsLongCompilation && cleanLen > maxPerSampleChars ? 2 : 0;
    const typicalityPenalty = formatPenalty + (lengthRatio > 2.5 ? 2 : lengthRatio > 1.8 ? 1 : 0);
    return { item, index, hotScore, relevance, typicalityPenalty };
  });

  const picked: Array<{ item: typeof originals[number]; reason: string }> = [];
  const pickedIds = new Set<string>();

  if (queryTokens.length) {
    const bestRelevant = [...scored]
      .filter(entry => entry.relevance >= 2)
      .sort((a, b) => a.typicalityPenalty - b.typicalityPenalty || b.relevance - a.relevance || b.hotScore - a.hotScore || a.index - b.index)[0];
    if (bestRelevant) {
      picked.push({ item: bestRelevant.item, reason: "题材相近原稿" });
      pickedIds.add(bestRelevant.item.id);
    }
  }

  const representativeOrder = [...scored]
    .filter(entry => !pickedIds.has(entry.item.id))
    .sort((a, b) => a.typicalityPenalty - b.typicalityPenalty || b.hotScore - a.hotScore || a.index - b.index);

  for (const entry of representativeOrder) {
    if (picked.length >= maxSamples) break;
    picked.push({ item: entry.item, reason: "代表原稿" });
    pickedIds.add(entry.item.id);
  }

  const samples: SelectedVoiceSample[] = [];
  let remainingBudget = maxTotalChars;
  for (let i = 0; i < picked.length; i += 1) {
    const slotsLeft = picked.length - i;
    const allowance = Math.min(maxPerSampleChars, Math.max(400, Math.floor(remainingBudget / slotsLeft)));
    const trimmed = trimSamplePreservingEdges(picked[i].item.text.trim(), allowance);
    if (!trimmed) continue;
    samples.push({
      id: picked[i].item.id,
      title: picked[i].item.title,
      text: trimmed,
      hash: shortHash(trimmed),
      reason: picked[i].reason
    });
    remainingBudget = Math.max(0, remainingBudget - trimmed.length);
  }

  return { samples, lengthProfile: effectiveLengthProfile };
}

function extractMatchTokens(query: string): string[] {
  const cleaned = query
    .slice(0, 1200)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ");
  const tokens = new Set<string>();
  for (const word of cleaned.match(/[a-z0-9]{2,16}/g) || []) {
    tokens.add(word);
  }
  const cjkSegments = cleaned.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const segment of cjkSegments) {
    for (let i = 0; i < segment.length - 1 && tokens.size < 60; i += 1) {
      const gram = segment.slice(i, i + 2);
      if (!STOP_BIGRAMS.has(gram)) tokens.add(gram);
    }
  }
  return [...tokens].slice(0, 60);
}

function tokenOverlapScore(text: string, tokens: string[]) {
  const lower = text.toLowerCase();
  let hits = 0;
  for (const token of tokens) {
    if (lower.includes(token)) hits += 1;
  }
  return hits;
}

function trimSamplePreservingEdges(text: string, maxChars: number) {
  if (text.length <= maxChars) return text;
  const separator = "\n……（中段略）……\n";
  const bodyBudget = Math.max(200, maxChars - separator.length);
  const headBudget = Math.floor(bodyBudget * 0.65);
  const tailBudget = bodyBudget - headBudget;
  const head = sliceAtBoundary(text, 0, headBudget, "end");
  const tail = sliceAtBoundary(text, Math.max(head.length, text.length - tailBudget), text.length, "start");
  return `${head.trimEnd()}${separator}${tail.trimStart()}`;
}

function sliceAtBoundary(text: string, start: number, end: number, edge: "start" | "end") {
  const slice = text.slice(start, end);
  if (edge === "end") {
    const boundary = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf("。"), slice.lastIndexOf("！"), slice.lastIndexOf("？"));
    return boundary >= slice.length * 0.65 ? slice.slice(0, boundary + 1) : slice;
  }
  const boundaryCandidates = [slice.indexOf("\n"), slice.indexOf("。"), slice.indexOf("！"), slice.indexOf("？")].filter(idx => idx >= 0);
  const first = boundaryCandidates.length ? Math.min(...boundaryCandidates) : -1;
  return first >= 0 && first <= slice.length * 0.35 ? slice.slice(first + 1) : slice;
}

const STOP_BIGRAMS = new Set([
  "这个", "那个", "什么", "怎么", "就是", "还是", "但是", "因为", "所以", "如果",
  "可以", "没有", "不是", "已经", "我们", "你们", "他们", "自己", "一下", "一个",
  "账号", "风格", "文案", "改写", "素材", "原文", "内容", "核心", "信息", "重构"
]);
