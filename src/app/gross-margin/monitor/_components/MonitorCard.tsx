"use client";

import { memo, useEffect, useRef, useState } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  Clock3,
  Copy,
  Eye,
  Forward,
  Gauge,
  Link2,
  MessageCircle,
  MousePointerClick,
  RefreshCw,
  Star,
  ThumbsUp,
  Trash2,
  UserRound,
  Video,
  XCircle
} from "lucide-react";
import { getGrossMarginAccountDisplayName } from "@/lib/gross-margin-account-names";
import { parseGrossMarginAmount } from "@/lib/gross-margin-calculator";
import { getGrossMarginMonitorProjectName } from "@/lib/gross-margin-projects";
import type { GrossMarginMonitorMetric, GrossMarginMonitorRecord, GrossMarginProjectOrder } from "@/lib/types";
import { formatPlaySampleCoverage, formatSampleDuration, getMonitorPlayGrowth } from "../../_lib/monitor-growth";
import {
  formatDateTime,
  formatEditableMetricValue,
  formatMetric,
  formatMetricCurrentValue,
  formatMetricPercent,
  formatMetricRefreshDelta,
  formatMonthDay,
  formatOverallGap,
  formatPlayGrowth,
  formatPlayGrowthTitle,
  formatStatus,
  formatTargetSummary,
  getDisplayMetrics,
  getGrowthTone,
  getMetricLabel,
  getMetricProgress,
  getMetricRefreshDelta,
  getOverallGap,
  getOverallGapLabel,
  getOverallGapTone,
  getPlayActivity,
  isBlueLinkFetchWarning,
  isMetricMet,
  parseMetricInput
} from "../_lib/monitor-format";

function shouldFocusInlineEdit() {
  return typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches;
}

function MonitorAccountAvatar({ recordId }: { recordId: string }) {
  const src = `/api/gross-margin/avatar?recordId=${encodeURIComponent(recordId)}`;
  const [failedSrc, setFailedSrc] = useState("");
  const failed = failedSrc === src;
  return (
    <span className="gross-monitor-avatar" title={failed ? "头像加载失败，请刷新页面重试" : undefined} aria-hidden="true">
      <UserRound size={17} />
      {!failed ? (
        // Local binary cache, with fixed dimensions to avoid shifting card content.
        // eslint-disable-next-line @next/next/no-img-element
        <img alt="" src={src} width={34} height={34} loading="lazy" decoding="async" onError={() => setFailedSrc(src)} />
      ) : null}
    </span>
  );
}

export const MonitorCard = memo(function MonitorCard({
  busy,
  record,
  projectOrders,
  onUpdateProject,
  now,
  onDelete,
  onCopy,
  onRefresh,
  onUpdateMustFireCurrent,
  onUpdatePlayCurrent,
  onUpdatePlayTarget
}: {
  busy: string;
  record: GrossMarginMonitorRecord;
  projectOrders: GrossMarginProjectOrder[];
  onUpdateProject: (recordId: string, orderId: string | undefined, revision: number, projectName?: string) => Promise<boolean>;
  now: number;
  onDelete: (record: GrossMarginMonitorRecord) => void;
  onCopy: (record: GrossMarginMonitorRecord) => Promise<void>;
  onRefresh: (recordId: string) => Promise<void>;
  onUpdateMustFireCurrent: (recordId: string, current: number, revision: number) => Promise<void>;
  onUpdatePlayCurrent: (recordId: string, current: number) => Promise<void>;
  onUpdatePlayTarget: (recordId: string, target: number) => Promise<void>;
}) {
  const videoTitle = record.title || record.videoUrl;
  const projectTitle = getGrossMarginMonitorProjectName(record, projectOrders);
  const title = projectTitle || videoTitle;
  const [editingProject, setEditingProject] = useState(false);
  const metrics = getDisplayMetrics(record);
  const overallGap = getOverallGap(record);
  const overallGapTone = getOverallGapTone(overallGap.percent, record.status);
  const playGrowth = getMonitorPlayGrowth(record.playSamples, now);
  const hasPlay = metrics.some((metric) => metric.service === "play");
  const activity = getPlayActivity(playGrowth);
  const visibleWarnings = record.warnings.filter((warning) => !isBlueLinkFetchWarning(warning));
  const [editingPlay, setEditingPlay] = useState(false);
  const playMetric = metrics.find((metric) => metric.service === "play");
  const canEditPlayCurrent = record.platform === "douyin";
  const [playTargetDraft, setPlayTargetDraft] = useState(playMetric ? formatEditableMetricValue(playMetric.target) : "");
  const [playCurrentDraft, setPlayCurrentDraft] = useState(
    playMetric && typeof playMetric.current === "number" ? formatEditableMetricValue(playMetric.current) : ""
  );
  const [playEditError, setPlayEditError] = useState("");
  const playCurrentInputRef = useRef<HTMLInputElement>(null);
  const playTargetInputRef = useRef<HTMLInputElement>(null);
  const playEditSubmittedRef = useRef(false);

  useEffect(() => {
    if (!editingPlay && playMetric) {
      setPlayTargetDraft(formatEditableMetricValue(playMetric.target));
      setPlayCurrentDraft(
        typeof playMetric.current === "number" ? formatEditableMetricValue(playMetric.current) : ""
      );
      setPlayEditError("");
    }
  }, [editingPlay, playMetric, record.platform]);

  useEffect(() => {
    if (!editingPlay || !shouldFocusInlineEdit()) return;
    const input = canEditPlayCurrent ? playCurrentInputRef.current : playTargetInputRef.current;
    input?.focus();
    input?.select();
  }, [canEditPlayCurrent, editingPlay]);

  async function submitPlayEdit() {
    if (!playMetric) return;
    setPlayEditError("");
    const nextTarget = parseMetricInput(playTargetDraft);
    if (!nextTarget || nextTarget <= 0) {
      throw new Error("请输入有效的播放目标");
    }

    const nextCurrent =
      canEditPlayCurrent && playCurrentDraft.trim()
        ? parseMetricInput(playCurrentDraft)
        : typeof playMetric.current === "number"
          ? playMetric.current
          : null;
    if (canEditPlayCurrent && (nextCurrent === null || nextCurrent < 0)) {
      throw new Error("请输入有效的当前播放量");
    }

    if (nextTarget !== playMetric.target) {
      await onUpdatePlayTarget(record.id, nextTarget);
    }
    // 手动确认相同数值也是一次有效采样，用于判断采样间没有增长。
    if (canEditPlayCurrent && nextCurrent !== null) {
      await onUpdatePlayCurrent(record.id, nextCurrent);
    }
    if (nextTarget === playMetric.target && !canEditPlayCurrent) {
      setEditingPlay(false);
      return;
    }
    setEditingPlay(false);
  }

  async function handleSubmitPlayEdit() {
    // Enter 提交后收起输入框也会触发 blur，同一轮编辑只提交一次。
    if (playEditSubmittedRef.current) return;
    playEditSubmittedRef.current = true;
    try {
      await submitPlayEdit();
    } catch (error) {
      playEditSubmittedRef.current = false;
      setPlayEditError(error instanceof Error ? error.message : "播放量保存失败");
    }
  }

  function startPlayEdit() {
    playEditSubmittedRef.current = false;
    setEditingPlay(true);
  }

  function resetPlayEdit(metric: GrossMarginMonitorMetric) {
    setPlayTargetDraft(formatEditableMetricValue(metric.target));
    setPlayCurrentDraft(typeof metric.current === "number" ? formatEditableMetricValue(metric.current) : "");
    setPlayEditError("");
    setEditingPlay(false);
  }

  return (
    <article className={`gross-monitor-card ${overallGapTone === "danger" ? "high-risk" : overallGapTone === "warning" ? "mid-risk" : ""}`} aria-busy={busy === `refresh-${record.id}` || busy === "refresh-all"}>
      <div className="gross-monitor-card-main">
        <div className="gross-monitor-card-title">
          {record.platform === "bilibili" ? <MonitorAccountAvatar recordId={record.id} /> : null}
          <span className="gross-monitor-card-copy">
            <span className="gross-monitor-eyebrow">
              {record.platform !== "bilibili" ? <UserRound aria-hidden="true" size={13} /> : null}
              <span className="gross-monitor-account-name">{getGrossMarginAccountDisplayName(record.accountName) || "未命名账号"}</span>
              <em className="gross-monitor-publish-date">{formatMonthDay(record.publishedAt)}</em>
              <button
                aria-label="复制差额"
                className="btn compact gross-monitor-quick-btn"
                onClick={() => void onCopy(record)}
                title="复制差额文案"
                type="button"
              >
                <Copy aria-hidden="true" size={12} />
              </button>
              <MenuTrigger>
                <Button className="btn compact gross-monitor-action-trigger" aria-label="监控操作">操作<ChevronDown aria-hidden="true" size={12} /></Button>
                <Popover className="workbench-select-popover gross-monitor-action-popover" placement="bottom end" offset={4}>
                  <Menu className="workbench-select-options" aria-label="监控操作">
                    {record.videoUrl ? <MenuItem className="workbench-select-option" textValue="打开视频" href={record.videoUrl} target="_blank" rel="noreferrer"><Link2 aria-hidden="true" size={14} /><span>打开视频</span></MenuItem> : null}
                    <MenuItem className="workbench-select-option" textValue="复制差额" onAction={() => void onCopy(record)}><Copy aria-hidden="true" size={14} /><span>复制差额</span></MenuItem>
                    <MenuItem className="workbench-select-option" textValue="刷新数据" isDisabled={busy === `refresh-${record.id}` || busy === "refresh-all"} onAction={() => void onRefresh(record.id)}><RefreshCw aria-hidden="true" size={14} /><span>刷新数据</span></MenuItem>
                    <MenuItem className="workbench-select-option" textValue="修改维护项目" onAction={() => setEditingProject(true)}><Video aria-hidden="true" size={14} /><span>修改维护项目</span></MenuItem>
                    {canEditPlayCurrent && playMetric ? <MenuItem className="workbench-select-option" textValue="录入播放量" onAction={startPlayEdit}><Eye aria-hidden="true" size={14} /><span>录入播放量</span></MenuItem> : null}
                    <MenuItem className="workbench-select-option gross-monitor-delete-action" textValue="删除记录" isDisabled={busy === `delete-${record.id}`} onAction={() => onDelete(record)}><Trash2 aria-hidden="true" size={14} /><span>删除记录</span></MenuItem>
                  </Menu>
                </Popover>
              </MenuTrigger>
            </span>
            <span className="gross-monitor-project-picker" title={`原视频：${videoTitle}`} onDoubleClick={() => setEditingProject(true)}>
              {editingProject ? <input aria-label="维护项目名称" autoFocus maxLength={80} placeholder="输入项目名称" defaultValue={projectTitle} onBlur={event => { const value = event.target.value.trim(); if (value && value !== projectTitle) void onUpdateProject(record.id, undefined, record.revision || 0, value).then(saved => { if (saved) setEditingProject(false); }); else setEditingProject(false); }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setEditingProject(false); }} /> : <strong title={projectTitle ? `${projectTitle}｜${videoTitle}` : videoTitle}>{title}</strong>}
            </span>
          </span>
        </div>
      </div>

      <div className="gross-monitor-summary-line">
        <span className={`gross-monitor-gap-summary ${overallGapTone}`} title={getOverallGapLabel(overallGap, overallGapTone, record.status)}>
          {overallGapTone === "danger" || overallGapTone === "warning" ? <AlertTriangle aria-hidden="true" size={13} /> : null}
          {overallGapTone === "danger" ? "高缺口" : "目标缺口"} <strong>{formatOverallGap(overallGap, record.status)}</strong>
        </span>
        {record.status === "failed" || record.status === "partial" ? (
          <span className={`gross-monitor-refresh-state ${record.status}`}>{renderStatusIcon(record.status)}{formatStatus(record.status)}</span>
        ) : hasPlay ? (
          <span className={`gross-monitor-activity ${activity.tone}`} aria-live="polite" title={playGrowth.latest ? `播放采样：${formatDateTime(playGrowth.latest.capturedAt)}` : "暂无播放采样"}>
            <span aria-hidden="true" />{activity.label}
          </span>
        ) : null}
      </div>

      {hasPlay ? (
        <section className="gross-monitor-growth" aria-label="播放增长监测">
          <div className="gross-monitor-growth-values">
            <div title={formatPlayGrowthTitle(playGrowth.recent, record.platform)}>
              <span>最近变化</span>
              <strong className={playGrowth.stale ? "muted" : getGrowthTone(playGrowth.recent)}>{formatPlayGrowth(playGrowth.recent, record.platform)}</strong>
              <small>{playGrowth.recent ? `间隔${formatSampleDuration(playGrowth.recent.durationMs)}` : "待对比"}</small>
            </div>
            <div title={formatPlayGrowthTitle(playGrowth.day, record.platform)}>
              <span>24h采样增长</span>
              <strong className={playGrowth.stale ? "muted" : getGrowthTone(playGrowth.day)}>{formatPlayGrowth(playGrowth.day, record.platform)}</strong>
              <small className="gross-monitor-coverage">{playGrowth.day ? formatPlaySampleCoverage(playGrowth.day) : "待采样"}</small>
            </div>
          </div>
        </section>
      ) : null}

      <div className="gross-monitor-metric-list" aria-label={formatTargetSummary(record)}>
        {metrics.map((metric) => {
          const refreshDelta = getMetricRefreshDelta(record, metric.service);
          const hasVisibleDelta = refreshDelta !== null && refreshDelta !== 0;
          const deltaTone = refreshDelta === null ? "" : refreshDelta > 0 ? "positive" : refreshDelta < 0 ? "negative" : "neutral";
          const deltaLabel = hasVisibleDelta ? `，本次刷新 ${formatMetricRefreshDelta(refreshDelta, metric.service, record.platform)}` : "";
          const met = isMetricMet(metric);

          return (
            <span
              aria-label={`${getMetricLabel(metric)}，目标 ${formatMetric(metric.target, record.platform)}，当前 ${formatMetricCurrentValue(metric, record.platform)}，缺口比例 ${formatMetricPercent(metric)}${deltaLabel}`}
              className={`gross-monitor-metric-cell ${metric.highRisk ? "danger" : met ? "met" : ""}`}
              key={metric.service}
              title={`${getMetricLabel(metric)} | 目标 ${formatMetric(metric.target, record.platform)} | 当前 ${formatMetricCurrentValue(metric, record.platform)} | ${formatMetricPercent(metric)}${hasVisibleDelta ? ` | 本次刷新 ${formatMetricRefreshDelta(refreshDelta, metric.service, record.platform)}` : ""}`}
            >
              <span className="gross-monitor-metric-cell-head">
                {renderMetricIcon(metric.service)}
                <strong>{getMetricLabel(metric)}</strong>
                <b className={metric.highRisk ? "risk-text" : met ? "met-text" : ""}>{formatMetricPercent(metric)}</b>
              </span>
              <span className="gross-monitor-metric-bar" aria-hidden="true">
                <span style={{ transform: `scaleX(${getMetricProgress(metric) / 100})` }} />
              </span>
              <span className="gross-monitor-metric-cell-values">
                <span className="gross-monitor-metric-cell-value-main">
                  {metric.service === "mustFire" ? (
                    <MustFireCurrentEditor metric={metric} record={record} onSave={onUpdateMustFireCurrent} />
                  ) : metric.service === "play" ? (
                    <em
                      className={`gross-monitor-play-edit ${editingPlay ? "editing" : ""}`}
                      onDoubleClick={startPlayEdit}
                      title="双击修改播放目标"
                    >
                      {editingPlay ? (
                        <span className="gross-monitor-play-edit-fields">
                          {canEditPlayCurrent ? (
                            <input
                              aria-label="当前播放量"
                              autoComplete="off"
                              className="gross-monitor-play-input"
                              disabled={busy === `play-current-${record.id}` || busy === `play-target-${record.id}`}
                              name={`playCurrent-${record.id}`}
                              ref={playCurrentInputRef}
                              onBlur={(event) => {
                                if (event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)) return;
                                void handleSubmitPlayEdit();
                              }}
                              onChange={(event) => {
                                setPlayCurrentDraft(event.target.value);
                                setPlayEditError("");
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  void handleSubmitPlayEdit();
                                }
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  resetPlayEdit(metric);
                                }
                              }}
                              placeholder="当前…"
                              type="text"
                              value={playCurrentDraft}
                            />
                          ) : null}
                          <input
                            aria-label="播放目标"
                            autoComplete="off"
                            className="gross-monitor-play-input"
                            disabled={busy === `play-current-${record.id}` || busy === `play-target-${record.id}`}
                            name={`playTarget-${record.id}`}
                            ref={playTargetInputRef}
                            onBlur={(event) => {
                              if (event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)) return;
                              void handleSubmitPlayEdit();
                            }}
                            onChange={(event) => {
                              setPlayTargetDraft(event.target.value);
                              setPlayEditError("");
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void handleSubmitPlayEdit();
                              }
                              if (event.key === "Escape") {
                                event.preventDefault();
                                resetPlayEdit(metric);
                              }
                            }}
                            placeholder="目标…"
                            type="text"
                            value={playTargetDraft}
                          />
                          {playEditError ? (
                            <span className="gross-monitor-play-error" role="alert">
                              {playEditError}
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        <>
                          {formatMetricCurrentValue(metric, record.platform)} / {formatMetric(metric.target, record.platform)}
                        </>
                      )}
                    </em>
                  ) : (
                    <em>{formatMetricCurrentValue(metric, record.platform)} / {formatMetric(metric.target, record.platform)}</em>
                  )}
                </span>
                {hasVisibleDelta ? (
                  <span className={`gross-monitor-metric-delta ${deltaTone}`}>
                    {formatMetricRefreshDelta(refreshDelta, metric.service, record.platform)}
                  </span>
                ) : null}
              </span>
            </span>
          );
        })}
        {!record.metrics.length ? <span className="gross-monitor-more-metrics muted">无可监控目标</span> : null}
      </div>

      {visibleWarnings.length ? (
        <p className="gross-monitor-warning">
          <AlertTriangle aria-hidden="true" size={13} />
          {visibleWarnings[0]}
        </p>
      ) : null}

    </article>
  );
});

function MustFireCurrentEditor({ metric, record, onSave }: {
  metric: GrossMarginMonitorMetric;
  record: GrossMarginMonitorRecord;
  onSave: (recordId: string, current: number, revision: number) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);
  const submitted = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing && shouldFocusInlineEdit()) { input.current?.focus(); input.current?.select(); }
  }, [editing]);
  function start() {
    revision.current = record.revision ?? 0;
    submitted.current = false;
    setDraft(typeof metric.current === "number" ? String(metric.current) : "");
    setError("");
    setEditing(true);
  }
  async function save() {
    if (submitted.current) return;
    const current = parseGrossMarginAmount(draft);
    if (!draft.trim() || current === null || !Number.isInteger(current)) { setError("请填写非负整元金额"); return; }
    submitted.current = true;
    setSaving(true);
    try {
      await onSave(record.id, current, revision.current);
      setEditing(false);
    } catch (cause) {
      submitted.current = false;
      setError(cause instanceof Error ? cause.message : "保存必火金额失败");
    } finally { setSaving(false); }
  }
  return editing ? (
    <span className="gross-monitor-manual-edit">
      <input aria-label="必火已投金额（元）" aria-busy={saving} autoComplete="off" inputMode="numeric" className="gross-monitor-play-input" ref={input} value={draft} disabled={saving}
        onChange={event => { setDraft(event.target.value); setError(""); }} onBlur={() => void save()}
        onKeyDown={event => {
          if (event.key === "Enter") { event.preventDefault(); void save(); }
          if (event.key === "Escape") { event.preventDefault(); submitted.current = true; setEditing(false); }
        }} />
      {error ? <span className="gross-monitor-play-error" role="alert">{error}</span> : null}
    </span>
  ) : (
    <em className="gross-monitor-play-edit" role="button" tabIndex={0} aria-label="填写必火已投金额" title="双击填写累计已投金额（元）" onDoubleClick={start}
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); start(); } }}>
      {typeof metric.current === "number" ? `${metric.current.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}元` : "双击填写"} / {metric.target.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}元
    </em>
  );
}

function renderStatusIcon(status: GrossMarginMonitorRecord["status"]) {
  if (status === "completed") return <CheckCircle2 aria-hidden="true" size={13} />;
  if (status === "partial") return <AlertTriangle aria-hidden="true" size={13} />;
  if (status === "failed") return <XCircle aria-hidden="true" size={13} />;
  return <Clock3 aria-hidden="true" size={13} />;
}

function renderMetricIcon(service: GrossMarginMonitorMetric["service"]) {
  if (service === "play") return <Eye aria-hidden="true" size={13} />;
  if (service === "like") return <ThumbsUp aria-hidden="true" size={13} />;
  if (service === "coin" || service === "douPlus" || service === "mustFire") return <CircleDollarSign aria-hidden="true" size={13} />;
  if (service === "favorite") return <Star aria-hidden="true" size={13} />;
  if (service === "comment") return <MessageCircle aria-hidden="true" size={13} />;
  if (service === "share") return <Forward aria-hidden="true" size={13} />;
  if (service === "danmaku") return <Video aria-hidden="true" size={13} />;
  if (service === "blueLink") return <MousePointerClick aria-hidden="true" size={13} />;
  return <Gauge aria-hidden="true" size={13} />;
}

