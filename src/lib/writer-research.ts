// Inspired by Vane's speed mode: focused search, then pass useful material to writing.
// https://github.com/ItzCrazyKns/Vane/tree/master/src/lib/agents/search
export const WRITER_SEARCH_TIMEOUT_MS = 45_000;
export const WRITER_SEARCH_MAX_OUTPUT_TOKENS = 2200;

// Compatibility for saved drafts from the former facts/notes format. New research
// is plain text. Never strip uncertainty from user material or generated copy.
export function writerResearchForWriting(research: string): string {
  return research.replace(/【检索记录，仅供查阅】[\s\S]*?【检索记录结束】/g, "").trim();
}

const GENERIC_STYLE_CLAUSE_PATTERNS = [
  /先理解原文[，,、\s]*/g,
  /提炼核心信息[，,、\s]*/g,
  /再?用(?:账号|博主|各自)?自己的(?:真实)?风格重构(?:文案|稿件)?[，,、。.\s]*/g,
  /按(?:当前|所选)?(?:参考)?风格(?:改写|重构|输出)(?:下面)?(?:文案|素材)?[，,、。.\s]*/g,
  /找一个更好的切入点[，,、。.\s]*/g,
  /不要(?:照搬|沿用)原文(?:的)?(?:思路|结构|顺序)[，,、。.\s]*/g,
  /也?不要只是换个说法[，,、。.\s]*/g,
  /保留素材核心信息和话题角度[，,、。.\s]*/g,
  /语言(?:简短|自然|口语化)[，,、。.\s]*/g
];

const EXPLICIT_SEARCH_INTENT_PATTERN = /查一下|查一查|搜一下|搜一搜|联网|核实|最新|刚刚|进展|后续|评价|口碑|吐槽|反应|价格|多少钱|参数|规格|发布时间|上线时间|开测|日期|哪里买|怎么买|数据|对比|竞品|补充.*(?:资料|信息|案例|例子)/;
const REVISION_ONLY_PATTERN = /(?:开头|结尾|第[一二三四五六七八九十\d]+段|标题|语气|口吻|节奏|字数|篇幅|精简|压缩|改短|改长|删掉|去掉|保留|调整|润色|换个角度|换个切入点|更狠|更损|更直接|更口语|更自然|展开写|写一版|按.*风格)/;

/**
 * Normalize a research prompt for cache-key matching so minor style-instruction tweaks
 * over the exact same source material reuse cached web research cleanly.
 */
export function normalizeResearchPromptForCache(prompt: string, sourceText?: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) return "";
  if ((sourceText?.trim().length || 0) < 120) {
    return trimmed.replace(/\s+/g, " ");
  }
  let stripped = trimmed;
  for (const pattern of GENERIC_STYLE_CLAUSE_PATTERNS) {
    stripped = stripped.replace(pattern, "");
  }
  stripped = stripped.replace(/[，,。.;；、\s]+/g, " ").trim();
  return stripped;
}

/**
 * In multi-turn chat, reuse already-fetched research on follow-up edit turns unless
 * the user attached new materials/links or explicitly asked to look up new facts.
 */
export function shouldReuseExistingChatResearch(input: {
  existingResearch?: string;
  userMessage: string;
  hasNewMaterial: boolean;
}): boolean {
  if (!input.existingResearch?.includes("联网检索资料")) return false;
  if (input.hasNewMaterial) return false;
  const text = input.userMessage.trim();
  if (!text) return true;
  if (EXPLICIT_SEARCH_INTENT_PATTERN.test(text)) return false;
  if (text.length <= 160 && REVISION_ONLY_PATTERN.test(text)) return true;
  return text.length <= 80;
}

export type ParsedResearchBullet = {
  text: string;
  links: Array<{ label: string; url: string }>;
};

export function parseResearchPreview(research: string): ParsedResearchBullet[] {
  const cleaned = writerResearchForWriting(research)
    .replace(/^联网检索资料：\s*/m, "")
    .replace(/^支持文档资料：[\s\S]*?(?=\n---\n|$)/m, "")
    .trim();
  if (!cleaned) return [];

  const lines = cleaned
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^#{1,4}\s/.test(line) && line !== "---");

  return lines.slice(0, 12).map(raw => {
    const links: Array<{ label: string; url: string }> = [];
    let text = raw.replace(/^[-*•\d.]+\s*/, "");
    // Extract markdown links: [label](url)
    text = text.replace(/\(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)\)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, l1, u1, l2, u2) => {
      const label = (l1 || l2 || "").trim();
      const url = (u1 || u2 || "").trim();
      if (url && !links.some(item => item.url === url)) {
        links.push({ label: label || shortHost(url), url });
      }
      return "";
    });
    // Extract bare URLs
    text = text.replace(/(?:来源[：:]\s*)?(https?:\/\/[^\s)）\]>]+)/g, (_, url: string) => {
      const cleanUrl = url.replace(/[.,;，。；]+$/, "");
      if (cleanUrl && !links.some(item => item.url === cleanUrl)) {
        links.push({ label: shortHost(cleanUrl), url: cleanUrl });
      }
      return "";
    });
    text = text.replace(/\*\*/g, "").replace(/\s{2,}/g, " ").trim();
    return { text, links };
  }).filter(item => item.text);
}

function shortHost(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "来源";
  }
}
