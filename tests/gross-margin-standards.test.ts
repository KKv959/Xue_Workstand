import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOneClickMaintenanceState,
  clampMaintenanceAdjustment,
  findGrossMarginMaintenanceStandards,
  formatMaintenanceAdjustment,
  parseWecomMaintenanceStandardSheet,
  roundMaintenanceMetric
} from "../src/lib/gross-margin-standards";
import type { GrossMarginPriceOption, GrossMarginPriceTable } from "../src/lib/types";

const updatedAt = "2026-12-29T00:00:00.000Z";

const sampleMarkdown = `
抖音(副本)
|【MCN事业部】抖音游戏号维护标准||||||||||||||
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|账号|负责人|订单类型|目标播放量;（次）|播放量;（DOU+）|DOU+费用;（CPM20）|播放量;（千川无视版）|播放量;（普通千川）|点赞;（个）|评论;（个）|收藏;（个）|转发;（个）|
|花无缺|叶进生|平台单|747000|170000|3400|576666.6667|/|70000|500|700|1000|
|||私单||/|/|/|747000|||||
|最游话说|薛荐轩|平台单|700000|160000|3200|540000|/|66000|350|500|700|
|||私单||/|/|/|700000|||||
|【MCN事业部】抖音小号维护标准||||||||||||||
|账号|负责人|订单;类型|目标播放量;（次）|千川版本|点赞|评论|收藏|转发|
|薛定谔的机|薛荐轩|私单|367500|普通千川|26000|200|200|290|
|||平台单||千川无视版|||||

抖音
|【MCN事业部】抖音游戏号维护标准||||||||||||||
|账号|负责人|订单类型|目标播放量;（次）|DOU+费用;（CPM20）|播放量;（千川无视版）|播放量;（普通千川）|点赞;（个）|评论;（个）|收藏;（个）|转发;（个）|
|花无缺|叶进生|平台单|653000|2500|528333|/|62000|250|800|300|

B站
|【MCN事业部】B站数码号维护标准||||||||||||||||||||||||||
|账号|负责人|植入报价|定制报价|平台CPM|订单类型|成交价|目标播放量;（定制CPM200）|必火费用;（报价*10%）|必火预估播放量|播放量缺口|点赞（3%）|投币（0.5%）|收藏（1%）|自定义评论（0.1%）|分享（0.5%）|自定义弹幕（0.2%）|蓝链点击（0.1%）|HKJ播放费用|点赞（3%）|投币（0.5%）|收藏（1%）|自定义评论（0.15%）|分享（0.5%）|自定义弹幕（0.2%）|蓝链点击（0.1%）|
|痞仔伯爵|傅思敏|33200|50000|272.28|平台单|37500|187500|3000|20000|167500|5625|937.5|1875|187.5|937.5|375|187.5|3015|196.875|187.5|37.5|70.3125|18.75|56.25|131.25|
||||||私单||187500|0|0|187500||||||||3375|196.875|187.5|37.5|70.3125|18.75|56.25|131.25|
||||||日常||110666.67|0|0|110666.67|3320|553.33|1106.67|110.67|553.33|221.33|0|1992|116.2|110.67|22.13|41.5|11.07|33.2|77.47|
|暴走星号键|赵良杰|19000|23000|407.82|平台单|17250|86250|1000|6666.67|79583.33|2587.5|431.25|862.5|150|431.25|172.5|86.25|1432.5|90.56|86.25|17.25|32.34|8.63|25.88|60.38|
`;

test("仅解析「抖音(副本)」和「B站」工作表，正确继承合并单元格且忽略B站右侧重名费用列", () => {
  const standards = parseWecomMaintenanceStandardSheet(sampleMarkdown);

  // 花无缺应来自「抖音(副本)」（DOU+ 3400、点赞 70000），不被「抖音」旧口径（2500 / 62000）覆盖
  const huawuque = findGrossMarginMaintenanceStandards(standards, "douyin", "花无缺");
  assert.equal(huawuque.length, 2);
  assert.equal(huawuque[0].orderType, "platform");
  assert.equal(huawuque[0].playOptionHint, "tech");
  assert.deepEqual(huawuque[0].metrics, {
    play: 576666.6667,
    douPlus: 3400,
    like: 70000,
    comment: 500,
    favorite: 700,
    share: 1000
  });
  assert.equal(huawuque[1].orderType, "private");
  assert.equal(huawuque[1].playOptionHint, "normal");
  assert.deepEqual(huawuque[1].metrics, {
    play: 747000,
    like: 70000,
    comment: 500,
    favorite: 700,
    share: 1000
  });

  // 抖音小号：先私单后平台单，平台单继承目标播放量与互动项
  const minor = findGrossMarginMaintenanceStandards(standards, "douyin", "薛定谔的机");
  assert.equal(minor.length, 2);
  assert.equal(minor[0].orderType, "platform");
  assert.equal(minor[0].tier, "minor");
  assert.equal(minor[0].playOptionHint, "tech");
  assert.equal(minor[0].metrics.play, 367500);
  assert.equal(minor[0].metrics.douPlus, undefined);
  assert.equal(minor[1].orderType, "private");
  assert.equal(minor[1].playOptionHint, "normal");
  assert.equal(minor[1].metrics.share, 290);

  // B站：读取数量列（5625/937.5/1875），不读取右侧重名费用列（196.875/187.5/37.5）
  const bilibili = findGrossMarginMaintenanceStandards(standards, "bilibili", "痞仔伯爵");
  assert.equal(bilibili.length, 3);
  assert.equal(bilibili[0].orderType, "platform");
  assert.deepEqual(bilibili[0].metrics, {
    play: 167500,
    mustFire: 3000,
    like: 5625,
    coin: 937.5,
    favorite: 1875,
    comment: 187.5,
    share: 937.5,
    danmaku: 375,
    blueLink: 187.5
  });
  assert.equal(bilibili[1].orderType, "private");
  assert.equal(bilibili[1].metrics.mustFire, undefined);
  assert.equal(bilibili[1].metrics.play, 187500);
  assert.equal(bilibili[1].metrics.like, 5625);
  assert.equal(bilibili[2].orderType, "daily");
  assert.equal(bilibili[2].metrics.blueLink, undefined);
  assert.equal(bilibili[2].metrics.like, 3320);
});

test("浮动取整规则：抖音点赞按千、评藏转按十、播放按万；B站互动取百；DOU+与必火固定", () => {
  assert.equal(clampMaintenanceAdjustment(35), 20);
  assert.equal(clampMaintenanceAdjustment(-50), -20);
  assert.equal(formatMaintenanceAdjustment(12), "+12%");
  assert.equal(formatMaintenanceAdjustment(0), "0%");
  assert.equal(formatMaintenanceAdjustment(-15), "-15%");

  // 播放量双平台均按万取整
  assert.equal(roundMaintenanceMetric("play", 576666.6667, 0, "douyin"), 580000);
  assert.equal(roundMaintenanceMetric("play", 576666.6667, -20, "douyin"), 460000);
  assert.equal(roundMaintenanceMetric("play", 576666.6667, 20, "bilibili"), 690000);
  assert.equal(roundMaintenanceMetric("play", 4200, -20, "bilibili"), 10000);

  // 抖音：点赞按千位，收藏/转发/评论按十位
  assert.equal(roundMaintenanceMetric("like", 66000, 10, "douyin"), 73000);
  assert.equal(roundMaintenanceMetric("like", 66000, 3, "douyin"), 68000);
  assert.equal(roundMaintenanceMetric("like", 400, -20, "douyin"), 1000);
  assert.equal(roundMaintenanceMetric("comment", 350, 0, "douyin"), 350);
  assert.equal(roundMaintenanceMetric("comment", 350, 10, "douyin"), 390);
  assert.equal(roundMaintenanceMetric("favorite", 500, 3, "douyin"), 520);
  assert.equal(roundMaintenanceMetric("share", 290, -10, "douyin"), 260);
  assert.equal(roundMaintenanceMetric("comment", 4, -20, "douyin"), 10);

  // B站：互动项保持按百位取整
  assert.equal(roundMaintenanceMetric("comment", 350, 0, "bilibili"), 400);
  assert.equal(roundMaintenanceMetric("comment", 350, -20, "bilibili"), 300);
  assert.equal(roundMaintenanceMetric("blueLink", 86.25, -20, "bilibili"), 100);
  assert.equal(roundMaintenanceMetric("like", 5625, 0, "bilibili"), 5600);
  assert.equal(roundMaintenanceMetric("like", 5625, 20, "bilibili"), 6800);

  // DOU+ 和必火固定不浮动
  assert.equal(roundMaintenanceMetric("douPlus", 3400, -20, "douyin"), 3400);
  assert.equal(roundMaintenanceMetric("douPlus", 3400, 20, "douyin"), 3400);
  assert.equal(roundMaintenanceMetric("mustFire", 3000, -20, "bilibili"), 3000);
  assert.equal(roundMaintenanceMetric("mustFire", 3000, 20, "bilibili"), 3000);
});

test("一键维护自动切换抖音播放档位并按单位换算填入数量", () => {
  const standards = parseWecomMaintenanceStandardSheet(sampleMarkdown);
  const douyinTable = makeTable("douyin", [
    makeOption("douyin-play-tech", "play", "千川无视版", 55, "万"),
    makeOption("douyin-play-qianchuan-10w", "play", "普通千川", 16, "万"),
    makeOption("douyin-like-qianchuan-1000", "like", "35/千", 35, "千"),
    makeOption("douyin-comment-custom", "comment", "自定义", 0.8, "个"),
    makeOption("douyin-favorite-standard", "favorite", "默认", 0.1, "个"),
    makeOption("douyin-share-standard", "share", "默认", 0.2, "个"),
    makeOption("douyin-douplus-default", "douPlus", "默认", 1, "元")
  ]);

  const [platformStd, privateStd] = findGrossMarginMaintenanceStandards(standards, "douyin", "最游话说");
  const appliedPlatform = buildOneClickMaintenanceState({
    standard: platformStd,
    table: douyinTable,
    adjustmentPercent: 10,
    currentSelectedOptions: { play: "douyin-play-qianchuan-10w" }
  });
  assert.equal(appliedPlatform.selectedOptions.play, "douyin-play-tech");
  assert.equal(appliedPlatform.quantityInputs.play, "59"); // 54万 * 1.1 = 59.4万 -> 59万
  assert.equal(appliedPlatform.quantityInputs.like, "73"); // 66000 * 1.1 = 72600 -> 73000 (73千)
  assert.equal(appliedPlatform.quantityInputs.comment, "390"); // 350 * 1.1 = 385 -> 390
  assert.equal(appliedPlatform.quantityInputs.favorite, "550"); // 500 * 1.1 = 550 -> 550
  assert.equal(appliedPlatform.quantityInputs.share, "770"); // 700 * 1.1 = 770 -> 770
  assert.equal(appliedPlatform.quantityInputs.douPlus, "3200"); // 固定

  const appliedPrivate = buildOneClickMaintenanceState({
    standard: privateStd,
    table: douyinTable,
    adjustmentPercent: -20,
    currentSelectedOptions: appliedPlatform.selectedOptions
  });
  assert.equal(appliedPrivate.selectedOptions.play, "douyin-play-qianchuan-10w");
  assert.equal(appliedPrivate.quantityInputs.play, "56"); // 70万 * 0.8 = 56万
  assert.equal(appliedPrivate.quantityInputs.like, "53"); // 66000 * 0.8 = 52800 -> 53000 (53千)
  assert.equal(appliedPrivate.quantityInputs.douPlus, ""); // 私单清空 DOU+
});

function makeOption(
  id: string,
  service: GrossMarginPriceOption["service"],
  name: string,
  unitPrice: number,
  quantityUnit: string
): GrossMarginPriceOption {
  return { id, service, name, unitPrice, quantityUnit, updatedAt };
}

function makeTable(platform: GrossMarginPriceTable["platform"], items: GrossMarginPriceOption[]): GrossMarginPriceTable {
  return { platform, items, updatedAt };
}
