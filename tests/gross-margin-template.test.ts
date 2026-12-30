import assert from "node:assert/strict";
import test from "node:test";
import { getDefaultGrossMarginReviewTemplate, grossMarginReviewTemplateVariables, renderGrossMarginReviewTemplate, validateGrossMarginReviewTemplate } from "../src/lib/gross-margin-template";

test("日期字段按北京时间取当天日期，跨日自动更新且不使用传入旧值", (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-13T16:00:00.000Z") });
  assert.equal(validateGrossMarginReviewTemplate("申请日期：{{date}}"), "申请日期：{{date}}");
  assert.equal(renderGrossMarginReviewTemplate("申请日期：{{date}}\n日期：{{ date }}", { date: "旧日期" }),
    "申请日期：2026年10月14日\n日期：2026年10月14日");
  context.mock.timers.setTime(new Date("2026-10-14T16:00:00.000Z").getTime());
  assert.equal(renderGrossMarginReviewTemplate("申请日期：{{date}}", {}), "申请日期：2026年10月15日");
  context.mock.timers.setTime(new Date("2026-01-01T00:00:00.000Z").getTime());
  assert.equal(renderGrossMarginReviewTemplate("{{date}}", {}), "2026年1月1日");
});

test("未使用日期字段的已有模板保持原样", () => {
  assert.equal(renderGrossMarginReviewTemplate("申请日期：\n账号：{{accountName}}", { accountName: "测试账号" }),
    "申请日期：\n账号：测试账号");
});

test("B站旧模板的播放单价转为动态字段并保留其他文案", () => {
  const content = "当前播放量（150/万）：{{currentPlayValue}}\n播放量（150/万）：{{playValue}}\n备注：预算按150/万";
  const migrated = content.replace("播放量（150/万）：{{playValue}}", "播放量（{{playUnitPrice}}）：{{playValue}}");
  assert.equal(validateGrossMarginReviewTemplate(content, "bilibili"), migrated);
  assert.equal(validateGrossMarginReviewTemplate(migrated, "bilibili"), migrated);
  assert.equal(validateGrossMarginReviewTemplate(content, "douyin"), content);
  assert.equal(renderGrossMarginReviewTemplate(content, { playUnitPrice: "172.5/万", playValue: "2W" }, "bilibili"),
    "当前播放量（150/万）：\n播放量（172.5/万）：2W\n备注：预算按150/万");
});

test("抖音旧模板的星图/私单标题自动转为动态订单类型字段", () => {
  const legacy = "【抖音-星图/私单】\n账号：{{accountName}}";
  assert.equal(validateGrossMarginReviewTemplate(legacy, "douyin"), "【抖音-{{orderType}}】\n账号：{{accountName}}");
  assert.equal(renderGrossMarginReviewTemplate(legacy, { orderType: "星图单", accountName: "最游话说" }, "douyin"), "【抖音-星图单】\n账号：最游话说");
  assert.equal(renderGrossMarginReviewTemplate(legacy, { orderType: "私单", accountName: "最游话说" }, "douyin"), "【抖音-私单】\n账号：最游话说");
});

test("项目字段可插入、预览，已有空项目行自动填入且固定文案保持原样", () => {
  assert.ok(grossMarginReviewTemplateVariables.some(({ name, label }) => name === "projectName" && label === "项目"));
  for (const platform of ["douyin", "bilibili"] as const) {
    const template = getDefaultGrossMarginReviewTemplate(platform);
    assert.equal(template.split("\n")[1], "项目：{{projectName}}");
    assert.match(renderGrossMarginReviewTemplate(template, { projectName: "手填项目" }), /项目：手填项目/);
  }
  assert.equal(validateGrossMarginReviewTemplate("【自孵化维护申请】\r\n项目： \r\n账号：{{accountName}}"),
    "【自孵化维护申请】\n项目：{{projectName}}\n账号：{{accountName}}");
  assert.equal(renderGrossMarginReviewTemplate("项目：\n账号：{{accountName}}", { projectName: "当月项目", accountName: "测试" }),
    "项目：当月项目\n账号：测试");
  assert.equal(renderGrossMarginReviewTemplate("项目：固定项目", { projectName: "其它项目" }), "项目：固定项目");
});

test("两个平台支持视频标题和当前播放量，旧审核尾巴仍可保存但不再输出", () => {
  assert.ok(grossMarginReviewTemplateVariables.some(({ name }) => name === "videoTitle"));
  assert.ok(grossMarginReviewTemplateVariables.some(({ name }) => name === "currentPlayValue"));
  assert.ok(!grossMarginReviewTemplateVariables.map(({ label }) => String(label)).includes("审核尾巴"));
  for (const platform of ["douyin", "bilibili"] as const) {
    const template = getDefaultGrossMarginReviewTemplate(platform);
    assert.ok(!template.includes("reviewFooter"));
    const text = renderGrossMarginReviewTemplate(`${template}\n{{ reviewFooter }}`, {
      videoTitle: "真实视频标题", currentPlayValue: 12345, playValue: "10万"
    });
    assert.ok(text.includes("视频标题：真实视频标题"));
    assert.ok(text.includes("当前播放量：12345"));
    assert.ok(text.includes("10万"));
    assert.ok(!text.includes("reviewFooter"));
    assert.ok(!text.includes("辛苦审核"));
  }
});
