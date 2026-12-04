"use client";

import { WorkbenchSelect } from "@/components/WorkbenchSelect";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowDownAZ,
  RefreshCw,
  Search
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useFeedback } from "@/components/FeedbackProvider";
import { useScopedTasks } from "@/components/TaskProvider";
import { WorkbenchGridSkeleton } from "@/components/WorkbenchSkeleton";
import {
  deleteGrossMarginMonitorRecord,
  getCachedGrossMarginLibrary,
  getGrossMarginLibrary,
  refreshGrossMarginLibraryCache,
  refreshGrossMarginMonitorRecord,
  seedGrossMarginLibrary,
  seedGrossMarginProjectSource,
  updateGrossMarginMonitorMustFireCurrent,
  updateGrossMarginMonitorProject,
  updateGrossMarginMonitorPlayCurrent,
  updateGrossMarginMonitorPlayTarget
} from "@/lib/client";
import type { GrossMarginLibrary, GrossMarginMonitorRecord, GrossMarginProjectOrder, GrossMarginProjectSource } from "@/lib/types";
import { findGrossMarginProjectOrders } from "@/lib/gross-margin-projects";
import { getGrossMarginAccountNameOptions, normalizeGrossMarginAccountName } from "@/lib/gross-margin-account-names";
import { parseDate } from "@internationalized/date";
import { getAutomaticMonitorRefreshRecordIds, MONITOR_AUTO_REFRESH_TITLE } from "../_lib/monitor-refresh-policy";
import { MonitorDateFilter } from "../_components/MonitorDateFilter";
import { useGrossMarginAccountRefresh } from "../_hooks/useGrossMarginAccountRefresh";
import { useGrossMarginProjects } from "../_hooks/useGrossMarginProjects";
import { MonitorCard } from "./_components/MonitorCard";
import {
  buildMonitorDifferenceText,
  getDayBoundaryTime,
  getOverallGap,
  getOverallGapTone,
  getSortTime
} from "./_lib/monitor-format";

export function GrossMarginMonitorClient({
  initialLibrary,
  initialProjectSource
}: {
  initialLibrary?: GrossMarginLibrary | null;
  initialProjectSource?: GrossMarginProjectSource | null;
}) {
  return (
    <Suspense fallback={<GrossMarginMonitorFallback />}>
      <GrossMarginMonitorPageContent
        initialLibrary={initialLibrary}
        initialProjectSource={initialProjectSource}
      />
    </Suspense>
  );
}

function GrossMarginMonitorPageContent({
  initialLibrary,
  initialProjectSource
}: {
  initialLibrary?: GrossMarginLibrary | null;
  initialProjectSource?: GrossMarginProjectSource | null;
}) {
  seedGrossMarginLibrary(initialLibrary);
  seedGrossMarginProjectSource(initialProjectSource);
  const { notify } = useFeedback();
  const { activeJobs, recentJobs, startTask, loading: tasksLoading } = useScopedTasks({
    href: "/gross-margin/monitor",
    kinds: ["gross-margin-refresh"]
  });
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const cachedOrInitialLibrary = getCachedGrossMarginLibrary() ?? initialLibrary ?? null;
  const [library, setLibrary] = useState<GrossMarginLibrary | null>(cachedOrInitialLibrary);
  useGrossMarginAccountRefresh(library, setLibrary);
  const [loading, setLoading] = useState(!cachedOrInitialLibrary);
  const projects = useGrossMarginProjects();
  const [busy, setBusy] = useState("");
  const busyRef = useRef("");
  busyRef.current = busy;
  const activeJobsLengthRef = useRef(0);
  activeJobsLengthRef.current = activeJobs.length;
  const activeRefreshJobIdRef = useRef("");
  const [now, setNow] = useState(() => Date.now());
  const cardGridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // 只更新数据时效的展示，不触发采集；所有卡片共用一个时钟。
    const updateNow = () => setNow(Date.now());
    updateNow();
    const timer = window.setInterval(updateNow, 60_000);
    document.addEventListener("visibilitychange", updateNow);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", updateNow);
    };
  }, []);
  const urlAccountFilter = searchParams.get("q") || "";
  const [accountFilter, setAccountFilter] = useState(urlAccountFilter);
  const searchSyncTimerRef = useRef<number | null>(null);
  useEffect(() => {
    setAccountFilter(urlAccountFilter);
  }, [urlAccountFilter]);
  useEffect(() => () => {
    if (searchSyncTimerRef.current !== null) window.clearTimeout(searchSyncTimerRef.current);
  }, []);
  const sortByAccount = searchParams.get("sort") === "account";
  const rawSelectedAccount = searchParams.get("account") || "all";
  const selectedAccount = rawSelectedAccount === "all" ? "all" : normalizeGrossMarginAccountName(rawSelectedAccount);
  const projectFilter = searchParams.get("project") || "all";
  const dateFromFilter = parseDateFilter(searchParams.get("from"));
  const dateToFilter = parseDateFilter(searchParams.get("to"));
  const [deleteTarget, setDeleteTarget] = useState<GrossMarginMonitorRecord | null>(null);
  const [activeRefreshJobId, setActiveRefreshJobId] = useState("");
  activeRefreshJobIdRef.current = activeRefreshJobId;
  const startingRefreshRef = useRef(false);
  const lastAutomaticAttemptRef = useRef(0);
  const syncedRefreshDataRevisionsRef = useRef<Map<string, number>>(new Map());
  const trackedRefreshJob = useMemo(
    () =>
      (activeRefreshJobId
        ? [...activeJobs, ...recentJobs].find((job) => job.id === activeRefreshJobId)
        : null) || activeJobs.find((job) => job.kind === "gross-margin-refresh") || null,
    [activeJobs, activeRefreshJobId, recentJobs]
  );

  const records = useMemo(() => library?.monitorRecords || [], [library]);
  const accountOptions = useMemo(() => getGrossMarginAccountNameOptions(records.map(record => record.accountName)), [records]);
  const filteredRecords = useMemo(() => {
    const keyword = accountFilter.trim().toLowerCase();
    const accountKeyword = normalizeGrossMarginAccountName(accountFilter);
    const fromTime = getDayBoundaryTime(dateFromFilter, "start");
    const toTime = getDayBoundaryTime(dateToFilter, "end");

    return records.filter((record) => {
      if (selectedAccount !== "all" && normalizeGrossMarginAccountName(record.accountName) !== selectedAccount) return false;
      if (projectFilter !== "all" && record.projectId !== projectFilter) return false;
      if (keyword) {
        const haystack = `${record.accountName || ""} ${record.title || ""} ${record.videoUrl || ""} ${record.videoKey || ""}`.toLowerCase();
        if (!haystack.includes(keyword) && (!accountKeyword || !normalizeGrossMarginAccountName(record.accountName).includes(accountKeyword))) return false;
      }

      if (fromTime !== null || toTime !== null) {
        const publishedTime = getSortTime(record.publishedAt);
        if (!Number.isFinite(publishedTime)) return false;
        if (fromTime !== null && publishedTime < fromTime) return false;
        if (toTime !== null && publishedTime > toTime) return false;
      }

      return true;
    });
  }, [accountFilter, dateFromFilter, dateToFilter, selectedAccount, projectFilter, records]);
  const sortedRecords = useMemo(
    () =>
      [...filteredRecords].sort((left, right) => {
        if (sortByAccount) {
          const leftAccount = normalizeGrossMarginAccountName(left.accountName);
          const rightAccount = normalizeGrossMarginAccountName(right.accountName);
          if (!leftAccount && rightAccount) return 1;
          if (leftAccount && !rightAccount) return -1;
          const accountDiff = leftAccount.localeCompare(rightAccount, "zh-CN", { numeric: true });
          if (accountDiff !== 0) return accountDiff;
        }
        const publishedTimeDiff = getSortTime(right.publishedAt) - getSortTime(left.publishedAt);
        if (publishedTimeDiff !== 0) return publishedTimeDiff;
        return getSortTime(right.updatedAt) - getSortTime(left.updatedAt);
      }),
    [filteredRecords, sortByAccount]
  );
  const monitorProjects = useMemo(() => library?.monitorProjects || [], [library]);
  const hasActiveFilters = Boolean(accountFilter.trim() || selectedAccount !== "all" || projectFilter !== "all" || dateFromFilter || dateToFilter);
  const overview = useMemo(() => {
    let highGapCount = 0;
    let refreshIssueCount = 0;

    sortedRecords.forEach((record) => {
      const gap = getOverallGap(record);
      if (getOverallGapTone(gap.percent, record.status) === "danger") highGapCount += 1;
      if (record.status === "failed" || record.status === "partial") refreshIssueCount += 1;
    });

    return { highGapCount, refreshIssueCount };
  }, [sortedRecords]);

  useEffect(() => {
    let ignore = false;
    getGrossMarginLibrary()
      .then((result) => {
        if (!ignore) setLibrary(result);
      })
      .catch((error) => {
        if (!ignore) notify({ tone: "error", message: error instanceof Error ? error.message : "读取维护监控失败" });
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [notify]);

  function updateFilters(updates: Partial<Record<"q" | "account" | "project" | "from" | "to" | "sort", string>>) {
    const params = new URLSearchParams(window.location.search);
    params.delete("platform");
    for (const [key, value] of Object.entries(updates)) setOptionalQueryParam(params, key, value);
    const queryString = params.toString();
    const nextHref = queryString ? `${pathname}?${queryString}` : pathname;
    if (`${window.location.pathname}${window.location.search}` !== nextHref) {
      window.history.replaceState(null, "", nextHref);
    }
  }
  const updateFiltersRef = useRef(updateFilters);
  updateFiltersRef.current = updateFilters;

  const handleAccountFilterChange = useCallback((value: string) => {
    setAccountFilter(value);
    if (searchSyncTimerRef.current !== null) window.clearTimeout(searchSyncTimerRef.current);
    searchSyncTimerRef.current = window.setTimeout(() => {
      searchSyncTimerRef.current = null;
      updateFiltersRef.current({ q: value });
    }, 250);
  }, []);

  useEffect(() => {
    const grid = cardGridRef.current;
    if (!grid) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (grid.scrollWidth <= grid.clientWidth) return;
      grid.scrollLeft += event.deltaY;
      event.preventDefault();
    };
    grid.addEventListener("wheel", onWheel, { passive: false });
    return () => grid.removeEventListener("wheel", onWheel);
  }, [records.length, loading]);

  const projectOrdersByAccount = useMemo(() => {
    const orders = projects.source?.orders || [];
    const map = new Map<string, GrossMarginProjectOrder[]>();
    for (const record of sortedRecords) {
      const key = `${record.platform}:${normalizeGrossMarginAccountName(record.accountName)}`;
      if (!map.has(key)) {
        map.set(key, findGrossMarginProjectOrders(orders, record.platform, record.accountName));
      }
    }
    return map;
  }, [projects.source?.orders, sortedRecords]);

  useEffect(() => {
    if (!trackedRefreshJob || !["queued", "running"].includes(trackedRefreshJob.status)) return;
    if (!activeRefreshJobId) setActiveRefreshJobId(trackedRefreshJob.id);
    if (!busy) setBusy("refresh-all");
  }, [activeRefreshJobId, busy, trackedRefreshJob]);

  useEffect(() => {
    if (!trackedRefreshJob || trackedRefreshJob.dataChange?.resource !== "gross-margin") return;
    const dataRevision = trackedRefreshJob.dataRevision || 0;
    if (dataRevision <= (syncedRefreshDataRevisionsRef.current.get(trackedRefreshJob.id) || 0)) return;
    syncedRefreshDataRevisionsRef.current.set(trackedRefreshJob.id, dataRevision);
    void refreshGrossMarginLibraryCache()
      .then(setLibrary)
      .catch((error) => notify({ tone: "error", message: error instanceof Error ? error.message : "刷新进度同步失败" }));
  }, [notify, trackedRefreshJob]);

  useEffect(() => {
    if (loading || tasksLoading || busy || startingRefreshRef.current || activeRefreshJobId || activeJobs.length) return;
    const attemptAt = Date.now();
    const lastAutomaticAttempt = recentJobs.reduce((latest, job) => job.title === MONITOR_AUTO_REFRESH_TITLE
      ? Math.max(latest, Date.parse(job.createdAt) || 0) : latest, lastAutomaticAttemptRef.current);
    // 自动抓取覆盖全部到期记录，不随临时的账号、项目筛选缩小范围。
    const recordIds = getAutomaticMonitorRefreshRecordIds(records, attemptAt, lastAutomaticAttempt);
    if (!recordIds.length) return;
    lastAutomaticAttemptRef.current = attemptAt;
    startingRefreshRef.current = true;
    setBusy("refresh-all");
    async function startAutomaticRefresh() {
      try {
        const job = await startTask({
          kind: "gross-margin-refresh", title: MONITOR_AUTO_REFRESH_TITLE,
          href: "/gross-margin/monitor", input: { recordIds }
        });
        setActiveRefreshJobId(job.id);
      } catch (error) {
        notify({ tone: "error", message: error instanceof Error ? `自动抓取启动失败：${error.message}` : "自动抓取启动失败，请手动刷新或稍后重试" });
        setBusy("");
      } finally { startingRefreshRef.current = false; }
    }
    void startAutomaticRefresh();
  }, [activeJobs.length, activeRefreshJobId, busy, loading, now, notify, recentJobs, records, startTask, tasksLoading]);

  async function handleRefreshAll() {
    if (busy || startingRefreshRef.current || activeRefreshJobId || activeJobs.length) return;
    const targetRecordIds = sortedRecords.map((record) => record.id);
    if (!targetRecordIds.length) {
      notify({ tone: "warning", message: "当前筛选下没有可刷新的监控记录" });
      return;
    }
    startingRefreshRef.current = true;
    setBusy("refresh-all");
    try {
      const job = await startTask({
        kind: "gross-margin-refresh",
        href: "/gross-margin/monitor",
        input: { recordIds: targetRecordIds }
      });
      setActiveRefreshJobId(job.id);
      notify({ tone: "info", message: "批量刷新已加入任务中心，可离开页面继续处理" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "刷新全部失败" });
      setBusy("");
    } finally { startingRefreshRef.current = false; }
  }

  useEffect(() => {
    if (!activeRefreshJobId) return;
    const job = [...activeJobs, ...recentJobs].find((item) => item.id === activeRefreshJobId);
    if (!job || job.status === "queued" || job.status === "running") return;
    setActiveRefreshJobId("");
    setBusy("");
    if (job.status === "completed") {
      const dataRevision = job.dataRevision || 0;
      const syncedRevision = syncedRefreshDataRevisionsRef.current.get(job.id) || 0;
      if (dataRevision > 0 && syncedRevision >= dataRevision) return;
      if (dataRevision > 0) syncedRefreshDataRevisionsRef.current.set(job.id, dataRevision);
      void refreshGrossMarginLibraryCache()
        .then(setLibrary)
        .catch((error) => notify({ tone: "error", message: error instanceof Error ? error.message : "刷新结果读取失败" }));
      return;
    }
    notify({ tone: "error", message: job.error || job.message || "批量刷新未完成" });
  }, [activeJobs, activeRefreshJobId, notify, recentJobs]);

  async function handleSyncMustFire() {
    if (busy || activeJobs.length || startingRefreshRef.current) return;
    startingRefreshRef.current = true;
    setBusy("refresh-all");
    try {
      const job = await startTask({ kind: "gross-margin-refresh", href: "/gross-margin/monitor", input: { syncMustFire: true } });
      setActiveRefreshJobId(job.id);
      notify({ tone: "info", message: "必火同步已加入任务中心，失败时保留上次成功缓存" });
    } catch (cause) {
      setBusy("");
      notify({ tone: "error", message: cause instanceof Error ? cause.message : "必火同步失败" });
    } finally { startingRefreshRef.current = false; }
  }

  const handleRefreshOne = useCallback(async (recordId: string) => {
    if (busyRef.current || startingRefreshRef.current || activeRefreshJobIdRef.current || activeJobsLengthRef.current) return;
    startingRefreshRef.current = true;
    setBusy(`refresh-${recordId}`);
    try {
      const result = await refreshGrossMarginMonitorRecord(recordId);
      setLibrary(result.library);
      notify({
        tone: result.record.status === "failed" || result.record.status === "partial" ? "warning" : "success",
        message:
          result.record.status === "failed"
            ? "该记录刷新失败，请查看行内提示"
            : result.record.status === "partial"
              ? "监控记录已部分刷新，请查看行内提示"
              : "监控记录已刷新"
      });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "刷新监控记录失败" });
    } finally {
      startingRefreshRef.current = false;
      setBusy("");
    }
  }, [notify]);

  const handleDelete = useCallback(async (recordId: string) => {
    setBusy(`delete-${recordId}`);
    try {
      const result = await deleteGrossMarginMonitorRecord(recordId);
      setLibrary(result.library);
      setDeleteTarget((current) => (current?.id === recordId ? null : current));
      notify({ tone: "success", message: "监控记录已删除" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "删除监控记录失败" });
    } finally {
      setBusy("");
    }
  }, [notify]);

  const handleUpdatePlayTarget = useCallback(async (recordId: string, target: number) => {
    setBusy(`play-target-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorPlayTarget(recordId, target);
      setLibrary(result.library);
      notify({ tone: "success", message: "播放目标已更新" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "更新播放目标失败" });
      throw error;
    } finally {
      setBusy("");
    }
  }, [notify]);

  const handleUpdatePlayCurrent = useCallback(async (recordId: string, current: number) => {
    setBusy(`play-current-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorPlayCurrent(recordId, current);
      setLibrary(result.library);
      notify({ tone: "success", message: "当前播放量已更新" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "更新当前播放量失败" });
      throw error;
    } finally {
      setBusy("");
    }
  }, [notify]);

  const handleUpdateMustFireCurrent = useCallback(async (recordId: string, current: number, revision: number) => {
    setBusy(`must-fire-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorMustFireCurrent(recordId, current, revision);
      setLibrary(result.library);
      notify({ tone: "success", message: "必火已投金额已保存" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "保存必火金额失败" });
      throw error;
    } finally {
      setBusy("");
    }
  }, [notify]);

  const handleUpdateProject = useCallback(async (recordId: string, orderId: string | undefined, revision: number, projectName?: string) => {
    setBusy(`project-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorProject(recordId, orderId, revision, projectName);
      setLibrary(result.library);
      notify({ tone: "success", message: "维护项目已保存" });
      return true;
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "保存维护项目失败，请重试" });
      return false;
    } finally { setBusy(""); }
  }, [notify]);

  useEffect(() => {
    if (projects.error) notify({ tone: "error", message: projects.error });
  }, [notify, projects.error]);

  const handleCopyDifference = useCallback(async (record: GrossMarginMonitorRecord) => {
    try {
      await navigator.clipboard.writeText(buildMonitorDifferenceText(record));
      notify({ tone: "success", message: "差额文案已复制" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "复制失败" });
    }
  }, [notify]);

  return (
    <div className="page gross-margin-page gross-monitor-page">
      <h1 className="sr-only">数据监控</h1>
      <div className="gross-monitor-topbar">
        <div className="page-header-meta gross-monitor-overview" aria-label="监控概览">
          <span className="gross-monitor-count">
            <strong>{sortedRecords.length}</strong>{hasActiveFilters ? `/${records.length}` : ""}条
          </span>
          {overview.highGapCount > 0 ? (
            <span className="stat-pill gross-monitor-stat danger"><AlertTriangle aria-hidden="true" size={12} />高缺口 <strong>{overview.highGapCount}</strong></span>
          ) : null}
          {overview.refreshIssueCount > 0 ? (
            <span className="stat-pill gross-monitor-stat warning"><AlertTriangle aria-hidden="true" size={12} />异常 <strong>{overview.refreshIssueCount}</strong></span>
          ) : null}
        </div>
        <div className="gross-monitor-toolbar">
          <div className="gross-monitor-inline-filters" role="group" aria-label="监控筛选">
            <span className="gross-monitor-search-field">
              <Search aria-hidden="true" size={14} />
              <input
                aria-label="按账号、标题或链接筛选"
                autoComplete="off"
                className="gross-monitor-inline-input"
                id="gross-monitor-account-filter"
                name="grossMonitorAccountFilter"
                onChange={(event) => handleAccountFilterChange(event.target.value)}
                placeholder="搜索账号或视频"
                type="search"
                value={accountFilter}
              />
            </span>
            <span className="gross-monitor-filter-group" aria-label="范围筛选">
              <label className="gross-monitor-filter-control">
                <span className="sr-only">账号</span>
                <WorkbenchSelect
                  aria-label="按账号筛选"
                  className="gross-monitor-inline-select"
                  id="gross-monitor-account-select"
                  onValueChange={(value) => updateFilters({ account: value === "all" ? "" : value })}
                  value={selectedAccount}
                >
                  <option value="all">全部账号</option>
                  {accountOptions.map(account => <option key={account.value} value={account.value}>{account.label}</option>)}
                </WorkbenchSelect>
              </label>
              <label className="gross-monitor-filter-control gross-monitor-project-control">
                <span className="sr-only">项目</span>
                <WorkbenchSelect
                  aria-label="按项目筛选"
                  className="gross-monitor-inline-select gross-monitor-project-select"
                  id="gross-monitor-project-filter"
                  onValueChange={(value) => updateFilters({ project: value === "all" ? "" : value })}
                  value={projectFilter}
                >
                  <option value="all">全部项目</option>
                  {monitorProjects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}（{project.count}）
                    </option>
                  ))}
                </WorkbenchSelect>
              </label>
            </span>
            <MonitorDateFilter from={dateFromFilter} to={dateToFilter} onChange={(from, to) => updateFilters({ from, to })} />
            <button
              className={`btn compact ${sortByAccount ? "secondary" : "ghost"}`}
              aria-pressed={sortByAccount}
              title={sortByAccount ? "点击恢复按发布时间排序" : "按账号名称排序，同账号内最新视频在前"}
              onClick={() => updateFilters({ sort: sortByAccount ? "" : "account" })}
              type="button"
            >
              <ArrowDownAZ aria-hidden="true" size={15} />
              按账号排序
            </button>
            {hasActiveFilters ? (
              <button
                className="btn subtle compact"
                onClick={() => {
                  if (searchSyncTimerRef.current !== null) {
                    window.clearTimeout(searchSyncTimerRef.current);
                    searchSyncTimerRef.current = null;
                  }
                  setAccountFilter("");
                  updateFilters({ q: "", account: "", project: "", from: "", to: "" });
                }}
                type="button"
              >
                清空
              </button>
            ) : null}
          </div>
          <div className="button-row gross-monitor-primary-action">
            <button className="btn compact" type="button" disabled={Boolean(busy) || activeJobs.length > 0} onClick={() => void handleSyncMustFire()} title="手动同步必火投放金额，平时使用成功缓存">同步必火</button>
            <button className="btn primary compact" title="自动每小时抓取；点击立即刷新当前范围" aria-label={hasActiveFilters ? "立即刷新筛选记录" : "立即刷新全部记录"} disabled={busy === "refresh-all" || !sortedRecords.length} onClick={() => void handleRefreshAll()} type="button">
              <RefreshCw aria-hidden="true" size={15} />
              {busy === "refresh-all" ? "刷新中" : "刷新"}
            </button>
          </div>
        </div>
      </div>

      <section className="gross-monitor-board">
        {loading ? (
          <div className="gross-monitor-empty">
            <RefreshCw aria-hidden="true" size={18} />
            <p>正在读取监控记录。</p>
          </div>
        ) : hasActiveFilters && !sortedRecords.length ? (
          <div className="gross-monitor-empty">
            <p>没有符合当前筛选条件的监控记录，请调整账号、链接、项目或日期范围。</p>
          </div>
        ) : records.length ? (
          <div className="gross-monitor-card-grid" ref={cardGridRef}>
            {sortedRecords.map((record) => {
              const orderKey = `${record.platform}:${normalizeGrossMarginAccountName(record.accountName)}`;
              const cardBusy = busy === "refresh-all" || busy === `refresh-${record.id}` || busy === `delete-${record.id}` ? busy : "";
              return (
                <MonitorCard
                  busy={cardBusy}
                  key={record.id}
                  record={record}
                  projectOrders={projectOrdersByAccount.get(orderKey) || EMPTY_PROJECT_ORDERS}
                  onUpdateProject={handleUpdateProject}
                  now={now}
                  onDelete={setDeleteTarget}
                  onCopy={handleCopyDifference}
                  onRefresh={handleRefreshOne}
                  onUpdateMustFireCurrent={handleUpdateMustFireCurrent}
                  onUpdatePlayCurrent={handleUpdatePlayCurrent}
                  onUpdatePlayTarget={handleUpdatePlayTarget}
                />
              );
            })}
          </div>
        ) : (
          <div className="gross-monitor-empty">
            <p>还没有监控记录。先在数据维护里导出文案，系统会自动保存维护目标。</p>
          </div>
        )}
      </section>
      {deleteTarget ? (
        <ConfirmDialog
          body={`会删除监控记录“${deleteTarget.title || deleteTarget.videoUrl}”，删除后无法恢复。`}
          busy={busy === `delete-${deleteTarget.id}`}
          confirmLabel="删除记录"
          title="确认删除监控记录？"
          onCancel={() => {
            if (busy !== `delete-${deleteTarget.id}`) setDeleteTarget(null);
          }}
          onConfirm={() => void handleDelete(deleteTarget.id)}
        />
      ) : null}
    </div>
  );
}

function GrossMarginMonitorFallback() {
  return (
    <div className="page gross-margin-page gross-monitor-page">
      <section className="gross-monitor-board">
        <WorkbenchGridSkeleton cards={6} label="正在读取监控记录…" />
      </section>
    </div>
  );
}

const EMPTY_PROJECT_ORDERS: GrossMarginProjectOrder[] = [];

function parseDateFilter(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  try { return parseDate(value).toString(); }
  catch { return ""; } // URL 中非法日期忽略，避免日历解析异常。
}

function setOptionalQueryParam(params: URLSearchParams, key: string, value: string) {
  if (value) {
    params.set(key, value);
  } else {
    params.delete(key);
  }
}

