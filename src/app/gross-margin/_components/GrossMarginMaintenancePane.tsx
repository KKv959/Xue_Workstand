"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { normalizeGrossMarginAccountName } from "@/lib/gross-margin-account-names";
import { WorkbenchSelect, WorkbenchSelectPopover } from "@/components/WorkbenchSelect";

import { Check, ChevronDown, RefreshCw, RotateCcw, Wand2 } from "lucide-react";
import { Button, ComboBox, Input, ListBox, ListBoxItem } from "react-aria-components";
import {
  getActiveServiceOptions,
  getMinimumQuantityWarning,
  getSelectedOption
} from "@/lib/gross-margin-calculator";
import {
  formatGrossMarginOrderTypeLabel,
  formatMaintenanceAdjustment,
  MAINTENANCE_ADJUSTMENT_MAX,
  MAINTENANCE_ADJUSTMENT_MIN
} from "@/lib/gross-margin-standards";
import type { GrossMarginAccountPrice, GrossMarginMaintenanceOrderType } from "@/lib/types";
import type { GrossMarginWorkbenchController } from "../_hooks/useGrossMarginWorkbench";
import {
  formatMaintenanceOptionName,
  formatMoney,
  formatPlatform,
  getGrossMarginAccountPrice,
  formatUnitPrice
} from "../_lib/gross-margin-workbench-model";

type GrossMarginMaintenancePaneProps = Pick<
  GrossMarginWorkbenchController,
  | "accountName"
  | "accountPriceKind"
  | "activeMaintenanceStandard"
  | "activeServiceConfigs"
  | "calculation"
  | "discountPrice"
  | "handleAccountNameChange"
  | "handleAccountPriceKindChange"
  | "handleApplyOneClickMaintenance"
  | "handleMaintenanceAdjustmentChange"
  | "handleMaintenanceOrderTypeChange"
  | "handleRebateRateChange"
  | "handleRefreshMaintenanceStandards"
  | "handleVideoUrlChange"
  | "maintenanceAdjustment"
  | "maintenanceOrderType"
  | "maintenanceStandardApplied"
  | "matchedAccount"
  | "matchedMaintenanceStandards"
  | "originalPrice"
  | "platform"
  | "platformAccounts"
  | "priceInputs"
  | "quantityInputs"
  | "rebateRate"
  | "selectedOptions"
  | "setDiscountPrice"
  | "setQuantityInput"
  | "setSelectedOption"
  | "standardsSyncing"
  | "table"
  | "updateOriginalPrice"
  | "videoUrl"
  | "videoAccountLookup"
  | "projectName"
  | "setProjectName"
>;

type GrossMarginAccountComboboxProps = {
  accounts: GrossMarginAccountPrice[];
  busy: boolean;
  onChange: (value: string) => void;
  value: string;
};

function GrossMarginAccountCombobox({ accounts, busy, onChange, value }: GrossMarginAccountComboboxProps) {
  return (
    <ComboBox aria-label="账号名" className="gross-account-combobox" allowsCustomValue menuTrigger="focus"
      defaultItems={accounts} defaultFilter={(name, query) => normalizeGrossMarginAccountName(name).includes(normalizeGrossMarginAccountName(query))}
      inputValue={value} onInputChange={onChange}>
      <div className="gross-account-input-row">
        <Input aria-busy={busy} autoComplete="off" id="gross-account-name" name="accountName" placeholder="输入账号名自动带价格…" />
        <Button aria-label="展开账号列表" className="gross-account-toggle"><ChevronDown aria-hidden="true" size={16} /></Button>
      </div>
      <WorkbenchSelectPopover placement="bottom start" offset={6}>
        <ListBox<GrossMarginAccountPrice> aria-label="账号列表" className="workbench-select-options">
          {account => <ListBoxItem id={account.name} textValue={account.name} className="workbench-select-option">
            {({ isSelected }) => <><span>{account.name}</span>{isSelected ? <Check aria-hidden="true" size={15} /> : null}</>}
          </ListBoxItem>}
        </ListBox>
      </WorkbenchSelectPopover>
    </ComboBox>
  );
}

export function GrossMarginMaintenancePane({
  accountName,
  accountPriceKind,
  activeMaintenanceStandard,
  activeServiceConfigs,
  calculation,
  discountPrice,
  handleAccountNameChange,
  handleAccountPriceKindChange,
  handleApplyOneClickMaintenance,
  handleMaintenanceAdjustmentChange,
  handleMaintenanceOrderTypeChange,
  handleRebateRateChange,
  handleRefreshMaintenanceStandards,
  handleVideoUrlChange,
  maintenanceAdjustment,
  maintenanceOrderType,
  maintenanceStandardApplied,
  matchedAccount,
  matchedMaintenanceStandards,
  originalPrice,
  platform,
  platformAccounts,
  priceInputs,
  quantityInputs,
  rebateRate,
  selectedOptions,
  setDiscountPrice,
  setQuantityInput,
  setSelectedOption,
  standardsSyncing,
  table,
  updateOriginalPrice,
  videoUrl,
  videoAccountLookup,
  projectName,
  setProjectName
}: GrossMarginMaintenancePaneProps) {
  const selectedAccountPrice = matchedAccount
    ? getGrossMarginAccountPrice(matchedAccount, accountPriceKind)
    : null;
  const accountPriceOptions = [
    { kind: "custom" as const, label: "定制" },
    { kind: "implant" as const, label: "植入" }
  ];
  const orderTypeOptions: Array<{ type: GrossMarginMaintenanceOrderType; label: string }> =
    platform === "bilibili"
      ? [
          { type: "platform", label: formatGrossMarginOrderTypeLabel("bilibili", "platform") },
          { type: "private", label: formatGrossMarginOrderTypeLabel("bilibili", "private") },
          { type: "daily", label: formatGrossMarginOrderTypeLabel("bilibili", "daily") }
        ]
      : [
          { type: "platform", label: formatGrossMarginOrderTypeLabel("douyin", "platform") },
          { type: "private", label: formatGrossMarginOrderTypeLabel("douyin", "private") }
        ];
  const availableOrderTypes = new Set(matchedMaintenanceStandards.map((item) => item.orderType));
  const activeOrderType = activeMaintenanceStandard?.orderType || maintenanceOrderType;
  const activeOrderLabel = formatGrossMarginOrderTypeLabel(platform, activeOrderType);
  const [sliderValue, setSliderValue] = useState(maintenanceAdjustment);
  const sliderRafRef = useRef<number | null>(null);
  const pendingSliderRef = useRef(maintenanceAdjustment);

  useEffect(() => {
    setSliderValue(maintenanceAdjustment);
    pendingSliderRef.current = maintenanceAdjustment;
  }, [maintenanceAdjustment]);

  useEffect(() => () => {
    if (sliderRafRef.current !== null) cancelAnimationFrame(sliderRafRef.current);
  }, []);

  function handleSliderInput(nextValue: number) {
    setSliderValue(nextValue);
    pendingSliderRef.current = nextValue;
    if (sliderRafRef.current !== null) return;
    sliderRafRef.current = requestAnimationFrame(() => {
      sliderRafRef.current = null;
      handleMaintenanceAdjustmentChange(pendingSliderRef.current);
    });
  }

  function handleSliderReset() {
    if (sliderRafRef.current !== null) {
      cancelAnimationFrame(sliderRafRef.current);
      sliderRafRef.current = null;
    }
    setSliderValue(0);
    pendingSliderRef.current = 0;
    handleMaintenanceAdjustmentChange(0);
  }

  const sliderSpan = MAINTENANCE_ADJUSTMENT_MAX - MAINTENANCE_ADJUSTMENT_MIN;
  const sliderThumbPct = ((sliderValue - MAINTENANCE_ADJUSTMENT_MIN) / sliderSpan) * 100;
  const sliderFillStart = Math.min(50, sliderThumbPct);
  const sliderFillEnd = Math.max(50, sliderThumbPct);
  const sliderTrackStyle = {
    "--slider-fill-start": `${sliderFillStart}%`,
    "--slider-fill-end": `${sliderFillEnd}%`
  } as CSSProperties;

  return (
    <section className="pane gross-maintenance-pane">
      <div className="pane-header">
        <div>
          <h2>{formatPlatform(platform)}本次维护</h2>
          <p className="pane-subtitle">价格与数量</p>
        </div>
      </div>
      <div className="pane-body">
        <div className="detail-section gross-price-summary-form">
          <div className="gross-account-row">
            <div className="field">
              <label htmlFor="gross-account-name">账号名</label>
              <GrossMarginAccountCombobox
                accounts={platformAccounts}
                busy={videoAccountLookup.status === "loading"}
                onChange={handleAccountNameChange}
                value={accountName}
              />
              <span className={`field-hint${!matchedAccount && accountName.trim() ? " warning" : ""}`}>
                {matchedAccount ? `已匹配${selectedAccountPrice?.label}：${formatMoney(selectedAccountPrice?.value || 0)}` : accountName.trim() ? "未匹配账号，价格可手填" : "\u00a0"}
              </span>
            </div>
            <div className="field gross-project-field">
              <label htmlFor="gross-project">项目</label>
              <input
                id="gross-project"
                name="projectName"
                autoComplete="off"
                maxLength={80}
                placeholder="手动填写项目名称"
                value={projectName}
                onChange={event => setProjectName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="gross-video-url">视频链接</label>
              <input
                autoComplete="off"
                id="gross-video-url"
                name="videoUrl"
                type="url"
                value={videoUrl}
                title={videoUrl || undefined}
                onChange={(event) => handleVideoUrlChange(event.target.value, (event.nativeEvent as InputEvent).inputType === "insertFromPaste")}
                placeholder="粘贴视频链接，导出时会带上…"
              />
              <span
                aria-live="polite"
                className={`field-hint${videoAccountLookup.status === "error" || videoAccountLookup.status === "unmatched" ? " warning" : ""}`}
                title={videoAccountLookup.message}
              >
                {videoAccountLookup.message || "\u00a0"}
              </span>
            </div>
          </div>
          <div className="gross-price-summary-grid">
            <div className="field">
              <label htmlFor="gross-original-price">折前价格</label>
              <div className="gross-original-price-control">
                <span aria-label="折前价格类型" className="gross-account-price-kinds" role="group">
                  {accountPriceOptions.map((option) => (
                    <button
                      aria-pressed={accountPriceKind === option.kind}
                      className={accountPriceKind === option.kind ? "active" : ""}
                      disabled={option.kind === "implant" && matchedAccount?.secondaryPrice === undefined}
                      key={option.kind}
                      onClick={() => handleAccountPriceKindChange(option.kind)}
                      type="button"
                    >
                      {option.label}
                    </button>
                  ))}
                </span>
                <input
                  autoComplete="off"
                  id="gross-original-price"
                  inputMode="decimal"
                  min={0}
                  name="originalPrice"
                  type="number"
                  value={originalPrice}
                  onChange={(event) => updateOriginalPrice(event.target.value)}
                  placeholder="原档位价格…"
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="gross-rebate-rate">返点</label>
              <span className="gross-rate-input">
                <input
                  autoComplete="off"
                  id="gross-rebate-rate"
                  inputMode="decimal"
                  min={0}
                  max={100}
                  name="rebateRate"
                  type="number"
                  value={rebateRate}
                  onChange={(event) => handleRebateRateChange(event.target.value)}
                  placeholder="可不填…"
                />
                <small>%</small>
              </span>
            </div>
            <div className="field">
              <label htmlFor="gross-discount-price">折后价格</label>
              <input
                autoComplete="off"
                id="gross-discount-price"
                inputMode="decimal"
                min={0}
                name="discountPrice"
                type="number"
                value={discountPrice}
                onChange={(event) => setDiscountPrice(event.target.value)}
                placeholder="实际报价…"
              />
            </div>
          </div>
        </div>

        <div className="gross-standard-bar" aria-label="一键维护标准">
          <div className="gross-standard-actions">
            <span aria-label="维护订单类型" className="gross-standard-order-types" role="group">
              {orderTypeOptions.map((option) => {
                const disabled = Boolean(matchedMaintenanceStandards.length) && !availableOrderTypes.has(option.type);
                return (
                  <button
                    aria-pressed={activeOrderType === option.type}
                    className={activeOrderType === option.type ? "active" : ""}
                    disabled={disabled}
                    key={option.type}
                    onClick={() => handleMaintenanceOrderTypeChange(option.type)}
                    type="button"
                  >
                    {option.label}
                  </button>
                );
              })}
            </span>
            <button
              className={`btn compact${maintenanceStandardApplied ? " primary" : ""}`}
              disabled={!activeMaintenanceStandard}
              onClick={() => handleApplyOneClickMaintenance()}
              title={activeMaintenanceStandard
                ? `按「${activeMaintenanceStandard.accountName} · ${activeOrderLabel}」标准一键填入（${platform === "douyin" ? "播放按万，点赞按千，评藏转按十，dou+固定" : "播放按万取整，互动取百位，必火固定"}）`
                : accountName.trim()
                  ? "当前账号在维护标准表中暂无对应配置"
                  : "请先选择账号或粘贴视频链接"}
              type="button"
            >
              <Wand2 aria-hidden="true" size={14} />
              一键维护
            </button>
            <button
              aria-label="同步在线维护标准表"
              className="btn compact icon-only"
              disabled={standardsSyncing}
              onClick={() => void handleRefreshMaintenanceStandards()}
              title={standardsSyncing ? "正在同步在线维护标准表…" : "同步在线维护标准表"}
              type="button"
            >
              <RefreshCw aria-hidden="true" className={standardsSyncing ? "spin" : undefined} size={13} />
            </button>
          </div>

          <div className={`gross-standard-slider${!activeMaintenanceStandard ? " disabled" : ""}`}>
            <label htmlFor="gross-standard-adjustment">浮动幅度</label>
            <span className="gross-standard-bound">-20%</span>
            <input
              aria-label="维护数量浮动百分比"
              className="gross-standard-range"
              disabled={!activeMaintenanceStandard}
              id="gross-standard-adjustment"
              max={MAINTENANCE_ADJUSTMENT_MAX}
              min={MAINTENANCE_ADJUSTMENT_MIN}
              step={1}
              style={sliderTrackStyle}
              type="range"
              value={sliderValue}
              onChange={(event) => handleSliderInput(Number(event.target.value))}
            />
            <span className="gross-standard-bound">+20%</span>
            <strong className={`gross-standard-percent${sliderValue !== 0 ? " active" : ""}`}>
              {formatMaintenanceAdjustment(sliderValue)}
            </strong>
            <button
              aria-hidden={sliderValue === 0}
              aria-label="重置浮动为 0%"
              className={`gross-standard-reset${sliderValue === 0 ? " is-hidden" : ""}`}
              disabled={!activeMaintenanceStandard || sliderValue === 0}
              onClick={handleSliderReset}
              tabIndex={sliderValue === 0 ? -1 : 0}
              title="重置为 0%"
              type="button"
            >
              <RotateCcw aria-hidden="true" size={12} />
            </button>
          </div>

          <span
            className="gross-standard-hint"
            title={activeMaintenanceStandard
              ? `${activeMaintenanceStandard.accountName}（${activeOrderLabel}）· ${platform === "douyin" ? "播放按万，点赞按千，评藏转按十，dou+固定" : "播放按万，互动取百，必火固定"}`
              : undefined}
          >
            {activeMaintenanceStandard
              ? `已匹配：${activeMaintenanceStandard.accountName}（${activeOrderLabel}）`
              : standardsSyncing
                ? "正在同步维护标准表…"
                : accountName.trim()
                  ? "标准表中暂无该账号"
                  : "选账号后可一键维护"}
          </span>
        </div>

        <div className="gross-maintenance-table-wrap">
          <table className="gross-maintenance-table">
            <thead>
              <tr>
                <th>维护项</th>
                <th>类型</th>
                <th>数量</th>
                <th>单价</th>
                <th>小计</th>
              </tr>
            </thead>
            <tbody>
              {activeServiceConfigs.map((config) => {
                const options = table ? getActiveServiceOptions(table, config.service) : [];
                const selectedOption = getSelectedOption(options, selectedOptions[config.service]);
                const line = calculation.lines.find(line => line.service === config.service);
                const minimumWarning = getMinimumQuantityWarning(
                  selectedOption,
                  quantityInputs[config.service],
                  line?.quantity ?? 0
                );
                return (
                  <tr key={config.service}>
                    <td>
                      <strong>{config.label}</strong>
                      {minimumWarning ? <span className="gross-quantity-warning">{minimumWarning}</span> : null}
                    </td>
                    <td>
                      <WorkbenchSelect
                        aria-label={`${config.label}类型`}
                        name={`${config.service}Option`}
                        value={selectedOption?.id || ""}
                        onValueChange={(value) => setSelectedOption(config.service, value)}
                      >
                        {options.map((option) => (
                          <option key={option.id} value={option.id}>
                            {formatMaintenanceOptionName(platform, option, priceInputs[option.id])}
                          </option>
                        ))}
                      </WorkbenchSelect>
                    </td>
                    <td>
                      <div className="gross-quantity-cell">
                        <span className={`gross-quantity-input${minimumWarning ? " gross-input-warning" : ""}`}>
                          <input
                            aria-label={`${config.label}数量`}
                            autoComplete="off"
                            inputMode="decimal"
                            min={0}
                            name={`${config.service}Quantity`}
                            type="number"
                            value={quantityInputs[config.service]}
                            onChange={(event) => setQuantityInput(config.service, event.target.value)}
                          />
                          <small>{selectedOption?.quantityUnit || "个"}</small>
                        </span>
                      </div>
                    </td>
                    <td>{formatUnitPrice(line?.unitPrice ?? 0)}</td>
                    <td>{formatMoney(line?.total ?? 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
