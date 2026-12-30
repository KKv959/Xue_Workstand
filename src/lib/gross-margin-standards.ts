import { normalizeGrossMarginAccountName } from "./gross-margin-account-names";
import {
  getActiveServiceOptions,
  makeEmptyQuantityInputs
} from "./gross-margin-calculator";
import type {
  GrossMarginMaintenanceOrderType,
  GrossMarginMaintenanceStandard,
  GrossMarginPriceOption,
  GrossMarginPriceTable,
  GrossMarginServiceKind
} from "./types";

const ORDER_TYPE_MAP: Record<string, { type: GrossMarginMaintenanceOrderType; label: string }> = {
  平台单: { type: "platform", label: "平台单" },
  星图单: { type: "platform", label: "星图单" },
  私单: { type: "private", label: "私单" },
  日常: { type: "daily", label: "日常" }
};

export function formatGrossMarginOrderTypeLabel(
  platform: GrossMarginPriceTable["platform"],
  orderType: GrossMarginMaintenanceOrderType
) {
  if (orderType === "private") return "私单";
  if (orderType === "daily") return "日常";
  return platform === "douyin" ? "星图单" : "平台单";
}

const ORDER_TYPE_RANK: Record<GrossMarginMaintenanceOrderType, number> = {
  platform: 0,
  private: 1,
  daily: 2
};

const FIXED_SERVICES = new Set<GrossMarginServiceKind>(["douPlus", "mustFire"]);

const INTERACTION_SERVICES: GrossMarginServiceKind[] = [
  "like",
  "coin",
  "favorite",
  "comment",
  "share",
  "danmaku",
  "blueLink"
];

export const MAINTENANCE_ADJUSTMENT_MIN = -20;
export const MAINTENANCE_ADJUSTMENT_MAX = 20;

export function clampMaintenanceAdjustment(percent: number) {
  if (!Number.isFinite(percent)) return 0;
  return Math.max(MAINTENANCE_ADJUSTMENT_MIN, Math.min(MAINTENANCE_ADJUSTMENT_MAX, Math.round(percent)));
}

export function formatMaintenanceAdjustment(percent: number) {
  const clamped = clampMaintenanceAdjustment(percent);
  return clamped > 0 ? `+${clamped}%` : `${clamped}%`;
}

export function parseWecomMaintenanceStandardSheet(markdown: string): GrossMarginMaintenanceStandard[] {
  const results: GrossMarginMaintenanceStandard[] = [];
  let currentTab: "douyin-copy" | "bilibili" | "other" = "other";
  let douyinSection: "major" | "minor" = "major";
  let headers: Record<string, number> | null = null;
  let currentAccount = "";
  let inheritedDouyinMetrics: Partial<Record<GrossMarginServiceKind, number>> = {};
  let inheritedDouyinTargetPlay: number | undefined;
  let inheritedBilibiliMetrics: Partial<Record<GrossMarginServiceKind, number>> = {};

  const resetTableState = () => {
    headers = null;
    currentAccount = "";
    inheritedDouyinMetrics = {};
    inheritedDouyinTargetPlay = undefined;
    inheritedBilibiliMetrics = {};
  };

  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (!trimmed.startsWith("|")) {
      if (/^抖音\s*[（(]\s*副本\s*[）)]$/.test(trimmed)) {
        currentTab = "douyin-copy";
        douyinSection = "major";
      } else if (/^B站$/i.test(trimmed)) {
        currentTab = "bilibili";
      } else {
        currentTab = "other";
      }
      resetTableState();
      continue;
    }

    if (currentTab === "other") continue;

    const cells = splitMarkdownRow(trimmed);
    if (!cells.length || cells.every((cell) => !cell || /^:?-+:?$/.test(cell))) continue;

    const firstCell = normalizeHeaderText(cells[0] || "");
    if (currentTab === "douyin-copy" && firstCell.includes("抖音小号维护标准")) {
      douyinSection = "minor";
      resetTableState();
      continue;
    }
    if (currentTab === "douyin-copy" && firstCell.includes("抖音游戏号维护标准")) {
      douyinSection = "major";
      resetTableState();
      continue;
    }

    if (firstCell === "账号" && cells.some((cell) => normalizeHeaderText(cell) === "订单类型")) {
      headers = buildFirstOccurrenceHeaderMap(cells);
      currentAccount = "";
      inheritedDouyinMetrics = {};
      inheritedDouyinTargetPlay = undefined;
      inheritedBilibiliMetrics = {};
      continue;
    }

    if (!headers) continue;

    const orderTypeRaw = readCell(cells, headers, ["订单类型"]);
    const orderTypeInfo = ORDER_TYPE_MAP[orderTypeRaw];
    if (!orderTypeInfo) continue;

    const rowAccount = readCell(cells, headers, ["账号"]);
    if (rowAccount) {
      currentAccount = rowAccount;
      inheritedDouyinMetrics = {};
      inheritedDouyinTargetPlay = undefined;
      inheritedBilibiliMetrics = {};
    }
    if (!currentAccount) continue;

    if (currentTab === "douyin-copy") {
      const targetPlay = parseSheetNumber(readCell(cells, headers, ["目标播放量（次）", "目标播放量"]));
      if (targetPlay !== undefined) inheritedDouyinTargetPlay = targetPlay;

      const techPlay = parseSheetNumber(readCell(cells, headers, ["播放量（千川无视版）"]));
      const normalPlay = parseSheetNumber(readCell(cells, headers, ["播放量（普通千川）"]));
      const douPlus = parseSheetNumber(readCell(cells, headers, ["DOU+费用（CPM20）", "DOU+费用"]));
      const qianchuanVersion = readCell(cells, headers, ["千川版本"]);

      const like = parseSheetNumber(readCell(cells, headers, ["点赞（个）", "点赞"]));
      const comment = parseSheetNumber(readCell(cells, headers, ["评论（个）", "评论"]));
      const favorite = parseSheetNumber(readCell(cells, headers, ["收藏（个）", "收藏"]));
      const share = parseSheetNumber(readCell(cells, headers, ["转发（个）", "转发"]));

      if (like !== undefined) inheritedDouyinMetrics.like = like;
      if (comment !== undefined) inheritedDouyinMetrics.comment = comment;
      if (favorite !== undefined) inheritedDouyinMetrics.favorite = favorite;
      if (share !== undefined) inheritedDouyinMetrics.share = share;

      const playOptionHint: "tech" | "normal" =
        qianchuanVersion.includes("普通千川")
          ? "normal"
          : qianchuanVersion.includes("千川无视版")
            ? "tech"
            : orderTypeInfo.type === "private"
              ? "normal"
              : "tech";

      const play =
        douyinSection === "major"
          ? (orderTypeInfo.type === "private"
            ? normalPlay ?? targetPlay ?? inheritedDouyinTargetPlay
            : techPlay ?? targetPlay ?? inheritedDouyinTargetPlay)
          : targetPlay ?? inheritedDouyinTargetPlay;

      const metrics: Partial<Record<GrossMarginServiceKind, number>> = {};
      if (play && play > 0) metrics.play = play;
      if (orderTypeInfo.type === "platform" && douPlus && douPlus > 0) metrics.douPlus = douPlus;
      for (const service of ["like", "comment", "favorite", "share"] as const) {
        const value = inheritedDouyinMetrics[service];
        if (value && value > 0) metrics[service] = value;
      }

      if (!Object.keys(metrics).length) continue;

      upsertStandard(results, {
        id: `douyin:${normalizeGrossMarginAccountName(currentAccount)}:${orderTypeInfo.type}`,
        platform: "douyin",
        accountName: currentAccount,
        tier: douyinSection,
        orderType: orderTypeInfo.type,
        orderTypeLabel: formatGrossMarginOrderTypeLabel("douyin", orderTypeInfo.type),
        playOptionHint,
        metrics
      });
      continue;
    }

    if (currentTab === "bilibili") {
      const playGap = parseSheetNumber(readCell(cells, headers, ["播放量缺口"]));
      const targetPlay = parseSheetNumber(readCell(cells, headers, ["目标播放量（定制CPM200）", "目标播放量"]));
      const mustFire = parseSheetNumber(readCell(cells, headers, ["必火费用（报价*10%）", "必火费用"]));

      const rawLike = parseSheetNumber(readCellByPrefix(cells, headers, "点赞"));
      const rawCoin = parseSheetNumber(readCellByPrefix(cells, headers, "投币"));
      const rawFavorite = parseSheetNumber(readCellByPrefix(cells, headers, "收藏"));
      const rawComment = parseSheetNumber(readCellByPrefix(cells, headers, "自定义评论"));
      const rawShare = parseSheetNumber(readCellByPrefix(cells, headers, "分享"));
      const rawDanmaku = parseSheetNumber(readCellByPrefix(cells, headers, "自定义弹幕"));
      const rawBlueLink = parseSheetNumber(readCellByPrefix(cells, headers, "蓝链点击"));

      const hasOwnInteractions = [rawLike, rawCoin, rawFavorite, rawComment, rawShare, rawDanmaku, rawBlueLink].some(
        (value) => value !== undefined
      );

      const rowInteractions: Partial<Record<GrossMarginServiceKind, number>> = {};
      if (rawLike !== undefined) rowInteractions.like = rawLike;
      if (rawCoin !== undefined) rowInteractions.coin = rawCoin;
      if (rawFavorite !== undefined) rowInteractions.favorite = rawFavorite;
      if (rawComment !== undefined) rowInteractions.comment = rawComment;
      if (rawShare !== undefined) rowInteractions.share = rawShare;
      if (rawDanmaku !== undefined) rowInteractions.danmaku = rawDanmaku;
      if (rawBlueLink !== undefined) rowInteractions.blueLink = rawBlueLink;

      if (orderTypeInfo.type === "platform" && hasOwnInteractions) {
        inheritedBilibiliMetrics = { ...rowInteractions };
      }

      const effectiveInteractions = hasOwnInteractions ? rowInteractions : inheritedBilibiliMetrics;
      const play = playGap ?? targetPlay;

      const metrics: Partial<Record<GrossMarginServiceKind, number>> = {};
      if (play && play > 0) metrics.play = play;
      if (orderTypeInfo.type === "platform" && mustFire && mustFire > 0) metrics.mustFire = mustFire;
      for (const service of INTERACTION_SERVICES) {
        const value = effectiveInteractions[service];
        if (value && value > 0) metrics[service] = value;
      }

      if (!Object.keys(metrics).length) continue;

      upsertStandard(results, {
        id: `bilibili:${normalizeGrossMarginAccountName(currentAccount)}:${orderTypeInfo.type}`,
        platform: "bilibili",
        accountName: currentAccount,
        orderType: orderTypeInfo.type,
        orderTypeLabel: orderTypeInfo.label,
        metrics
      });
    }
  }

  return results.sort((left, right) => {
    if (left.platform !== right.platform) return left.platform.localeCompare(right.platform);
    const nameOrder = left.accountName.localeCompare(right.accountName, "zh-CN");
    if (nameOrder !== 0) return nameOrder;
    return ORDER_TYPE_RANK[left.orderType] - ORDER_TYPE_RANK[right.orderType];
  });
}

export function findGrossMarginMaintenanceStandards(
  standards: GrossMarginMaintenanceStandard[],
  platform: GrossMarginPriceTable["platform"],
  rawAccountName: string
): GrossMarginMaintenanceStandard[] {
  const query = normalizeGrossMarginAccountName(rawAccountName);
  if (!query) return [];
  const platformStandards = standards.filter((item) => item.platform === platform);
  const exact = platformStandards.filter((item) => normalizeGrossMarginAccountName(item.accountName) === query);
  if (exact.length) return sortByOrderType(exact);

  const partial = platformStandards.filter((item) => {
    const candidate = normalizeGrossMarginAccountName(item.accountName);
    return Boolean(candidate) && (candidate.includes(query) || query.includes(candidate));
  });
  if (!partial.length) return [];
  const firstAccountKey = normalizeGrossMarginAccountName(partial[0].accountName);
  return sortByOrderType(partial.filter((item) => normalizeGrossMarginAccountName(item.accountName) === firstAccountKey));
}

export function roundMaintenanceMetric(
  service: GrossMarginServiceKind,
  baseValue: number,
  adjustmentPercent: number,
  platform: GrossMarginPriceTable["platform"] = "bilibili"
): number {
  if (!Number.isFinite(baseValue) || baseValue <= 0) return 0;
  if (FIXED_SERVICES.has(service)) {
    return Number(baseValue.toFixed(2));
  }
  const factor = 1 + clampMaintenanceAdjustment(adjustmentPercent) / 100;
  const scaled = baseValue * factor;
  if (service === "play") {
    return Math.max(10_000, Math.round(scaled / 10_000) * 10_000);
  }
  if (platform === "douyin") {
    if (service === "like") {
      return Math.max(1_000, Math.round(scaled / 1_000) * 1_000);
    }
    if (service === "favorite" || service === "share" || service === "comment") {
      return Math.max(10, Math.round(scaled / 10) * 10);
    }
  }
  return Math.max(100, Math.round(scaled / 100) * 100);
}

export function buildOneClickMaintenanceState({
  standard,
  table,
  adjustmentPercent,
  currentSelectedOptions
}: {
  standard: GrossMarginMaintenanceStandard;
  table: GrossMarginPriceTable;
  adjustmentPercent: number;
  currentSelectedOptions: Partial<Record<GrossMarginServiceKind, string>>;
}): {
  selectedOptions: Partial<Record<GrossMarginServiceKind, string>>;
  quantityInputs: Record<GrossMarginServiceKind, string>;
} {
  const selectedOptions: Partial<Record<GrossMarginServiceKind, string>> = { ...currentSelectedOptions };
  const quantityInputs = makeEmptyQuantityInputs();

  if (standard.platform === "douyin" && standard.playOptionHint) {
    const playOptions = getActiveServiceOptions(table, "play");
    const matchedPlay = pickDouyinPlayOption(playOptions, standard.playOptionHint);
    if (matchedPlay) selectedOptions.play = matchedPlay.id;
  }

  for (const [rawService, baseValue] of Object.entries(standard.metrics)) {
    const service = rawService as GrossMarginServiceKind;
    if (typeof baseValue !== "number" || !Number.isFinite(baseValue) || baseValue <= 0) continue;
    const options = getActiveServiceOptions(table, service);
    if (!options.length) continue;
    const selectedOption = options.find((option) => option.id === selectedOptions[service]) || options[0];
    if (!selectedOption) continue;
    selectedOptions[service] = selectedOption.id;

    const absoluteValue = roundMaintenanceMetric(service, baseValue, adjustmentPercent, standard.platform);
    if (absoluteValue <= 0) continue;
    quantityInputs[service] = formatQuantityForUnit(absoluteValue, selectedOption.quantityUnit);
  }

  return { selectedOptions, quantityInputs };
}

function pickDouyinPlayOption(options: GrossMarginPriceOption[], hint: "tech" | "normal") {
  if (hint === "tech") {
    return (
      options.find((option) => option.id.includes("play-tech")) ||
      options.find((option) => /无视版/.test(option.name)) ||
      options[0] ||
      null
    );
  }
  return (
    options.find((option) => option.id.includes("play-qianchuan-10w")) ||
    options.find((option) => /普通千川/.test(option.name)) ||
    options[0] ||
    null
  );
}

function formatQuantityForUnit(absoluteValue: number, quantityUnit: string) {
  const divisor = quantityUnit === "万" ? 10_000 : quantityUnit === "千" ? 1_000 : 1;
  const converted = absoluteValue / divisor;
  return String(Number(converted.toFixed(6)));
}

function sortByOrderType(items: GrossMarginMaintenanceStandard[]) {
  return [...items].sort((left, right) => ORDER_TYPE_RANK[left.orderType] - ORDER_TYPE_RANK[right.orderType]);
}

function upsertStandard(list: GrossMarginMaintenanceStandard[], entry: GrossMarginMaintenanceStandard) {
  const existingIndex = list.findIndex((item) => item.id === entry.id);
  if (existingIndex >= 0) {
    list[existingIndex] = entry;
  } else {
    list.push(entry);
  }
}

function splitMarkdownRow(line: string) {
  return line
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function normalizeHeaderText(value: string) {
  return value.replace(/;/g, "").replace(/\s+/g, "").trim();
}

function buildFirstOccurrenceHeaderMap(cells: string[]) {
  const map: Record<string, number> = {};
  cells.forEach((raw, index) => {
    const key = normalizeHeaderText(raw);
    if (!key) return;
    // B站表右侧费用列与左侧数量列重名，只保留首次出现（数量列）。
    if (!(key in map)) map[key] = index;
  });
  return map;
}

function readCell(cells: string[], headers: Record<string, number>, names: string[]) {
  for (const name of names) {
    const index = headers[normalizeHeaderText(name)];
    if (index !== undefined && cells[index]) return cells[index].trim();
  }
  return "";
}

function readCellByPrefix(cells: string[], headers: Record<string, number>, prefix: string) {
  const normalizedPrefix = normalizeHeaderText(prefix);
  for (const [header, index] of Object.entries(headers)) {
    if (header === normalizedPrefix || header.startsWith(`${normalizedPrefix}（`) || header.startsWith(`${normalizedPrefix}(`)) {
      return (cells[index] || "").trim();
    }
  }
  return "";
}

function parseSheetNumber(raw: string): number | undefined {
  const cleaned = raw.replace(/[,，\s]/g, "").trim();
  if (!cleaned || cleaned === "/" || cleaned === "-" || cleaned === "—") return undefined;
  const value = Number(cleaned);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}
