"use client";

import { memo } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  Link2,
  RefreshCw,
  Trash2
} from "lucide-react";
import { getGrossMarginAccountDisplayName } from "@/lib/gross-margin-account-names";
import { getGrossMarginMonitorProjectName } from "@/lib/gross-margin-projects";
import type { GrossMarginMonitorRecord, GrossMarginProjectOrder } from "@/lib/types";
import { getMonitorPlayGrowth } from "../../_lib/monitor-growth";
import {
  formatMetric,
  formatMetricCurrentValue,
  formatMetricPercent,
  formatMonthDay,
  formatOverallGap,
  formatPlayGrowth,
  formatPlayGrowthTitle,
  getGrowthTone,
  getMetricLabel,
  getOverallGap,
  getOverallGapLabel,
  getOverallGapTone,
  partitionDisplayMetrics
} from "../_lib/monitor-format";

const EMPTY_ORDERS: GrossMarginProjectOrder[] = [];

export const MonitorTable = memo(function MonitorTable({
  records,
  projectOrdersByAccount,
  normalizeAccount,
  busy,
  now,
  onCopy,
  onRefresh,
  onDelete
}: {
  records: GrossMarginMonitorRecord[];
  projectOrdersByAccount: Map<string, GrossMarginProjectOrder[]>;
  normalizeAccount: (name: string) => string;
  busy: string;
  now: number;
  onCopy: (record: GrossMarginMonitorRecord) => Promise<void>;
  onRefresh: (recordId: string) => Promise<void>;
  onDelete: (record: GrossMarginMonitorRecord) => void;
}) {
  return (
    <div className="gross-monitor-table-wrap">
      <table className="gross-monitor-table">
        <thead>
          <tr>
            <th>账号 / 项目</th>
            <th>总缺口</th>
            <th>24h 播放增长</th>
            <th>待补量指标</th>
            <th className="gross-monitor-table-actions-col">操作</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => {
            const orderKey = `${record.platform}:${normalizeAccount(record.accountName || "")}`;
            const projectOrders = projectOrdersByAccount.get(orderKey) || EMPTY_ORDERS;
            const projectTitle = getGrossMarginMonitorProjectName(record, projectOrders);
            const videoTitle = record.title || record.videoUrl;
            const title = projectTitle || videoTitle;
            const overallGap = getOverallGap(record);
            const overallGapTone = getOverallGapTone(overallGap.percent, record.status);
            const playGrowth = getMonitorPlayGrowth(record.playSamples, now);
            const { pending, met } = partitionDisplayMetrics(record);
            const rowRefreshing = busy === "refresh-all" || busy === `refresh-${record.id}`;

            return (
              <tr
                className={overallGapTone === "danger" ? "is-high-risk" : overallGapTone === "warning" ? "is-mid-risk" : undefined}
                key={record.id}
              >
                <td className="gross-monitor-table-title-cell">
                  <div className="gross-monitor-table-account">
                    <span>{getGrossMarginAccountDisplayName(record.accountName) || "未命名账号"}</span>
                    <small>{formatMonthDay(record.publishedAt)}</small>
                  </div>
                  <strong title={projectTitle ? `${projectTitle}｜${videoTitle}` : videoTitle}>{title}</strong>
                </td>
                <td className="gross-monitor-table-gap-cell">
                  <span
                    className={`gross-monitor-gap-summary ${overallGapTone}`}
                    title={getOverallGapLabel(overallGap, overallGapTone, record.status)}
                  >
                    {overallGapTone === "danger" || overallGapTone === "warning" ? <AlertTriangle aria-hidden="true" size={12} /> : null}
                    <strong>{overallGap.difference <= 0 && overallGap.target > 0 ? "已达标" : formatOverallGap(overallGap, record.status)}</strong>
                  </span>
                </td>
                <td className="gross-monitor-table-growth-cell" title={formatPlayGrowthTitle(playGrowth.day, record.platform)}>
                  <strong className={playGrowth.stale ? "muted" : getGrowthTone(playGrowth.day)}>
                    {formatPlayGrowth(playGrowth.day, record.platform)}
                  </strong>
                  {playGrowth.recent ? (
                    <small className={playGrowth.stale ? "muted" : getGrowthTone(playGrowth.recent)}>
                      近期 {formatPlayGrowth(playGrowth.recent, record.platform)}
                    </small>
                  ) : null}
                </td>
                <td className="gross-monitor-table-metrics-cell">
                  {pending.length ? (
                    <div className="gross-monitor-table-chips">
                      {pending.map((metric) => (
                        <span
                          className={`gross-monitor-table-chip${metric.highRisk ? " danger" : ""}`}
                          key={metric.service}
                          title={`${getMetricLabel(metric)}：${formatMetricCurrentValue(metric, record.platform)} / ${formatMetric(metric.target, record.platform)}（缺口 ${formatMetricPercent(metric)}）`}
                        >
                          <b>{getMetricLabel(metric)}</b>
                          <span>{formatMetricCurrentValue(metric, record.platform)}/{formatMetric(metric.target, record.platform)}</span>
                        </span>
                      ))}
                      {met.length ? <span className="gross-monitor-table-met-count">已达标 {met.length} 项</span> : null}
                    </div>
                  ) : (
                    <span className="gross-monitor-table-all-met">
                      <CheckCircle2 aria-hidden="true" size={13} />
                      全部 {met.length} 项已达标
                    </span>
                  )}
                </td>
                <td className="gross-monitor-table-actions-cell">
                  <button
                    aria-label="复制差额"
                    className="btn compact gross-monitor-quick-btn"
                    onClick={() => void onCopy(record)}
                    title="复制差额文案"
                    type="button"
                  >
                    <Copy aria-hidden="true" size={12} />
                  </button>
                  <button
                    aria-label="刷新数据"
                    className="btn compact gross-monitor-quick-btn"
                    disabled={rowRefreshing}
                    onClick={() => void onRefresh(record.id)}
                    title="刷新该条记录"
                    type="button"
                  >
                    <RefreshCw aria-hidden="true" className={rowRefreshing ? "gross-monitor-spin" : undefined} size={12} />
                  </button>
                  <MenuTrigger>
                    <Button className="btn compact gross-monitor-action-trigger" aria-label="更多操作">
                      更多<ChevronDown aria-hidden="true" size={12} />
                    </Button>
                    <Popover className="workbench-select-popover gross-monitor-action-popover" placement="bottom end" offset={4}>
                      <Menu className="workbench-select-options" aria-label="更多操作">
                        {record.videoUrl ? (
                          <MenuItem className="workbench-select-option" textValue="打开视频" href={record.videoUrl} target="_blank" rel="noreferrer">
                            <Link2 aria-hidden="true" size={14} /><span>打开视频</span>
                          </MenuItem>
                        ) : null}
                        <MenuItem className="workbench-select-option" textValue="复制差额" onAction={() => void onCopy(record)}>
                          <Copy aria-hidden="true" size={14} /><span>复制差额</span>
                        </MenuItem>
                        <MenuItem className="workbench-select-option" textValue="刷新数据" isDisabled={rowRefreshing} onAction={() => void onRefresh(record.id)}>
                          <RefreshCw aria-hidden="true" size={14} /><span>刷新数据</span>
                        </MenuItem>
                        <MenuItem className="workbench-select-option gross-monitor-delete-action" textValue="删除记录" isDisabled={busy === `delete-${record.id}`} onAction={() => onDelete(record)}>
                          <Trash2 aria-hidden="true" size={14} /><span>删除记录</span>
                        </MenuItem>
                      </Menu>
                    </Popover>
                  </MenuTrigger>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
