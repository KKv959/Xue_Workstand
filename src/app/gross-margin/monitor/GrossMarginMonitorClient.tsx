"use client";

import dynamic from "next/dynamic";
import { WorkbenchSelect } from "@/components/WorkbenchSelect";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Clock3,
  LayoutGrid,
  List,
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
import { getAutomaticMonitorRefreshRecordIds, MONITOR_AUTO_REFRESH_TITLE } from "../_lib/monitor-refresh-policy";
import { useGrossMarginProjects } from "../_hooks/useGrossMarginProjects";

const MonitorDateFilter = dynamic(
  () => import("../_components/MonitorDateFilter").then((module) => module.MonitorDateFilter),
  { ssr: false }
);
import { MonitorCard } from "./_components/MonitorCard";
import { MonitorTable } from "./_components/MonitorTable";
import {
  buildMonitorDifferenceText,
  compareMonitorRecords,
  formatDateTime,
  formatRefreshAge,
  getDayBoundaryTime,
  getOverallGap,
  getOverallGapTone,
  getSortTime,
  parseMonitorSortMode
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

const MOBILE_MONITOR_MEDIA_QUERY = "(max-width: 900px)";

function subscribeMobileMonitorLayout(callback: () => void) {
  if (typeof window === "undefined") return () => {};
  const media = window.matchMedia(MOBILE_MONITOR_MEDIA_QUERY);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function getMobileMonitorLayoutSnapshot() {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_MONITOR_MEDIA_QUERY).matches;
}

function getMobileMonitorLayoutServerSnapshot() {
  return false;
}

function GrossMarginMonitorPageContent({
  initialLibrary,
  initialProjectSource
}: {
  initialLibrary?: GrossMarginLibrary | null;
  initialProjectSource?: GrossMarginProjectSource | null;
}) {
  const isCompactViewport = useSyncExternalStore(
    subscribeMobileMonitorLayout,
    getMobileMonitorLayoutSnapshot,
    getMobileMonitorLayoutServerSnapshot
  );
  useEffect(() => {
    seedGrossMarginLibrary(initialLibrary);
    seedGrossMarginProjectSource(initialProjectSource);
  }, [initialLibrary, initialProjectSource]);
  const { notify } = useFeedback();
  const { activeJobs, recentJobs, startTask, loading: tasksLoading } = useScopedTasks({
    href: "/gross-margin/monitor",
    kinds: ["gross-margin-refresh"]
  });
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const cachedOrInitialLibrary = getCachedGrossMarginLibrary() ?? initialLibrary ?? null;
  const [library, setLibrary] = useState<GrossMarginLibrary | null>(cachedOrInitialLibrary);
  const [loading, setLoading] = useState(!cachedOrInitialLibrary);
  const projects = useGrossMarginProjects();
  const [busy, setBusy] = useState("");
  const busyRef = useRef("");
  busyRef.current = busy;
  const activeJobsLengthRef = useRef(0);
  activeJobsLengthRef.current = activeJobs.length;
  const activeRefreshJobIdRef = useRef("");
  const [now, setNow] = useState(() => Date.now());
  const mountedAtRef = useRef(Date.now());
  const mountedRef = useRef(true);
  const librarySyncSeqRef = useRef(0);
  const seenCompletedRefreshIdsRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyLibrarySnapshot = useCallback((nextLibrary: GrossMarginLibrary) => {
    librarySyncSeqRef.current += 1;
    setLibrary(nextLibrary);
    setNow(Date.now());
  }, []);

  const syncLatestMonitorLibrary = useCallback(async (errorMessage: string) => {
    const seq = ++librarySyncSeqRef.current;
    try {
      const latest = await refreshGrossMarginLibraryCache({ cachedAccountsOnly: true });
      if (mountedRef.current && seq === librarySyncSeqRef.current) {
        setLibrary(latest);
        setNow(Date.now());
      }
    } catch (error) {
      if (mountedRef.current) {
        notify({ tone: "error", message: error instanceof Error ? error.message : errorMessage });
      }
    }
  }, [notify]);

  useEffect(() => {
    // 只更新数据时效的展示，不触发采集；所有卡片共用一个时钟，且切后台时暂停。
    const updateNow = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
    };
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
  const sortMode = parseMonitorSortMode(searchParams.get("sort"));
  const riskFilter = parseRiskFilter(searchParams.get("risk"));
  const viewMode = parseViewMode(searchParams.get("view"));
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
  const baseFilteredRecords = useMemo(() => {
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
  const filteredRecords = useMemo(() => {
    if (riskFilter === "all") return baseFilteredRecords;
    return baseFilteredRecords.filter((record) => {
      if (riskFilter === "gap") {
        return getOverallGap(record).difference > 0;
      }
      if (riskFilter === "danger") {
        const gap = getOverallGap(record);
        return getOverallGapTone(gap.percent, record.status) === "danger";
      }
      return record.status === "failed" || record.status === "partial";
    });
  }, [baseFilteredRecords, riskFilter]);
  const sortedRecords = useMemo(
    () =>
      [...filteredRecords].sort((left, right) =>
        compareMonitorRecords(left, right, sortMode, normalizeGrossMarginAccountName)
      ),
    [filteredRecords, sortMode]
  );
  const monitorProjects = useMemo(() => library?.monitorProjects || [], [library]);
  const showProjectFilter = monitorProjects.length > 0 || projectFilter !== "all";
  const hasActiveFilters = Boolean(accountFilter.trim() || selectedAccount !== "all" || projectFilter !== "all" || dateFromFilter || dateToFilter || riskFilter !== "all");
  const overview = useMemo(() => {
    let unmetCount = 0;
    let highGapCount = 0;
    let refreshIssueCount = 0;
    let latestRefreshedAt = "";
    let latestRefreshedTime = 0;

    baseFilteredRecords.forEach((record) => {
      const gap = getOverallGap(record);
      if (gap.difference > 0) unmetCount += 1;
      if (getOverallGapTone(gap.percent, record.status) === "danger") highGapCount += 1;
      if (record.status === "failed" || record.status === "partial") refreshIssueCount += 1;
      if (record.lastRefreshedAt) {
        const refreshedTime = +new Date(record.lastRefreshedAt);
        if (Number.isFinite(refreshedTime) && refreshedTime > latestRefreshedTime) {
          latestRefreshedTime = refreshedTime;
          latestRefreshedAt = record.lastRefreshedAt;
        }
      }
    });

    return { unmetCount, highGapCount, refreshIssueCount, latestRefreshedAt };
  }, [baseFilteredRecords]);

  useEffect(() => {
    if (cachedOrInitialLibrary) return;
    const seq = ++librarySyncSeqRef.current;
    getGrossMarginLibrary({ revalidate: true })
      .then((result) => {
        if (mountedRef.current && seq === librarySyncSeqRef.current) {
          setLibrary(result);
          setNow(Date.now());
        }
      })
      .catch((error) => {
        if (mountedRef.current) notify({ tone: "error", message: error instanceof Error ? error.message : "读取维护监控失败" });
      })
      .finally(() => {
        if (mountedRef.current) setLoading(false);
      });
  }, [cachedOrInitialLibrary, notify]);

  function updateFilters(updates: Partial<Record<"q" | "account" | "project" | "from" | "to" | "sort" | "risk" | "view", string>>) {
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
    if (!trackedRefreshJob || !["queued", "running"].includes(trackedRefreshJob.status)) return;
    if (trackedRefreshJob.dataChange?.resource !== "gross-margin") return;
    const dataRevision = trackedRefreshJob.dataRevision || 0;
    if (dataRevision <= (syncedRefreshDataRevisionsRef.current.get(trackedRefreshJob.id) || 0)) return;
    syncedRefreshDataRevisionsRef.current.set(trackedRefreshJob.id, dataRevision);
    void syncLatestMonitorLibrary("刷新进度同步失败");
  }, [syncLatestMonitorLibrary, trackedRefreshJob]);

  useEffect(() => {
    if (tasksLoading) return;
    const completedJobs = recentJobs.filter((job) => job.kind === "gross-margin-refresh" && job.status === "completed");
    if (seenCompletedRefreshIdsRef.current === null) {
      const baseline = new Set<string>();
      let needsSync = false;
      for (const job of completedJobs) {
        const finishedAt = Date.parse(job.completedAt || job.updatedAt) || 0;
        if (finishedAt >= mountedAtRef.current) needsSync = true;
        baseline.add(job.id);
      }
      seenCompletedRefreshIdsRef.current = baseline;
      if (needsSync) void syncLatestMonitorLibrary("刷新结果读取失败");
      return;
    }
    let hasNewlyCompleted = false;
    for (const job of completedJobs) {
      if (!seenCompletedRefreshIdsRef.current.has(job.id)) {
        seenCompletedRefreshIdsRef.current.add(job.id);
        hasNewlyCompleted = true;
      }
    }
    if (hasNewlyCompleted) {
      void syncLatestMonitorLibrary("刷新结果读取失败");
    }
  }, [recentJobs, syncLatestMonitorLibrary, tasksLoading]);

  useEffect(() => {
    if (document.visibilityState !== "visible") return;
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
      // 终态一律拉取一次最新快照，避免进行中旧请求或相同 dataRevision 跳过导致界面停留在刷新前。
      if (seenCompletedRefreshIdsRef.current) seenCompletedRefreshIdsRef.current.add(job.id);
      void syncLatestMonitorLibrary("刷新结果读取失败");
      return;
    }
    notify({ tone: "error", message: job.error || job.message || "批量刷新未完成" });
  }, [activeJobs, activeRefreshJobId, notify, recentJobs, syncLatestMonitorLibrary]);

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
      applyLibrarySnapshot(result.library);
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
  }, [applyLibrarySnapshot, notify]);

  const handleDelete = useCallback(async (recordId: string) => {
    setBusy(`delete-${recordId}`);
    try {
      const result = await deleteGrossMarginMonitorRecord(recordId);
      applyLibrarySnapshot(result.library);
      setDeleteTarget((current) => (current?.id === recordId ? null : current));
      notify({ tone: "success", message: "监控记录已删除" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "删除监控记录失败" });
    } finally {
      setBusy("");
    }
  }, [applyLibrarySnapshot, notify]);

  const handleUpdatePlayTarget = useCallback(async (recordId: string, target: number) => {
    setBusy(`play-target-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorPlayTarget(recordId, target);
      applyLibrarySnapshot(result.library);
      notify({ tone: "success", message: "播放目标已更新" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "更新播放目标失败" });
      throw error;
    } finally {
      setBusy("");
    }
  }, [applyLibrarySnapshot, notify]);

  const handleUpdatePlayCurrent = useCallback(async (recordId: string, current: number) => {
    setBusy(`play-current-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorPlayCurrent(recordId, current);
      applyLibrarySnapshot(result.library);
      notify({ tone: "success", message: "当前播放量已更新" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "更新当前播放量失败" });
      throw error;
    } finally {
      setBusy("");
    }
  }, [applyLibrarySnapshot, notify]);

  const handleUpdateMustFireCurrent = useCallback(async (recordId: string, current: number, revision: number) => {
    setBusy(`must-fire-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorMustFireCurrent(recordId, current, revision);
      applyLibrarySnapshot(result.library);
      notify({ tone: "success", message: "必火已投金额已保存" });
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "保存必火金额失败" });
      throw error;
    } finally {
      setBusy("");
    }
  }, [applyLibrarySnapshot, notify]);

  const handleUpdateProject = useCallback(async (recordId: string, orderId: string | undefined, revision: number, projectName?: string) => {
    setBusy(`project-${recordId}`);
    try {
      const result = await updateGrossMarginMonitorProject(recordId, orderId, revision, projectName);
      applyLibrarySnapshot(result.library);
      notify({ tone: "success", message: "维护项目已保存" });
      return true;
    } catch (error) {
      notify({ tone: "error", message: error instanceof Error ? error.message : "保存维护项目失败，请重试" });
      return false;
    } finally { setBusy(""); }
  }, [applyLibrarySnapshot, notify]);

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

  const isRefreshingAll = busy === "refresh-all" || activeJobs.length > 0;
  const activeRefreshStatusText = isRefreshingAll
    ? (trackedRefreshJob && ["queued", "running"].includes(trackedRefreshJob.status) && trackedRefreshJob.progress > 0
      ? `刷新中 ${trackedRefreshJob.progress}%`
      : "刷新中…")
    : "";

  return (
    <div className="page gross-margin-page gross-monitor-page">
      <h1 className="sr-only">数据监控</h1>
      <div className="gross-monitor-topbar">
        <div className="page-header-meta gross-monitor-overview" aria-label="监控概览">
          <span className="gross-monitor-count">
            <strong>{sortedRecords.length}</strong>{hasActiveFilters ? `/${records.length}` : ""}条
          </span>
          {overview.unmetCount > 0 || riskFilter === "gap" ? (
            <button
              aria-pressed={riskFilter === "gap"}
              className={`stat-pill gross-monitor-stat gross-monitor-stat-btn neutral${riskFilter === "gap" ? " is-active" : ""}`}
              onClick={() => updateFilters({ risk: riskFilter === "gap" ? "" : "gap" })}
              title={riskFilter === "gap" ? "点击取消待补量筛选" : "只看仍有缺口（未全部达标）的记录"}
              type="button"
            >
              待补量 <strong>{overview.unmetCount}</strong>
            </button>
          ) : null}
          {overview.highGapCount > 0 || riskFilter === "danger" ? (
            <button
              aria-pressed={riskFilter === "danger"}
              className={`stat-pill gross-monitor-stat gross-monitor-stat-btn danger${riskFilter === "danger" ? " is-active" : ""}`}
              onClick={() => updateFilters({ risk: riskFilter === "danger" ? "" : "danger" })}
              title={riskFilter === "danger" ? "点击取消高缺口筛选" : "只看高缺口记录"}
              type="button"
            >
              <AlertTriangle aria-hidden="true" size={12} />高缺口 <strong>{overview.highGapCount}</strong>
            </button>
          ) : null}
          {overview.refreshIssueCount > 0 || riskFilter === "issue" ? (
            <button
              aria-pressed={riskFilter === "issue"}
              className={`stat-pill gross-monitor-stat gross-monitor-stat-btn warning${riskFilter === "issue" ? " is-active" : ""}`}
              onClick={() => updateFilters({ risk: riskFilter === "issue" ? "" : "issue" })}
              title={riskFilter === "issue" ? "点击取消异常筛选" : "只看刷新失败或部分刷新的记录"}
              type="button"
            >
              <AlertTriangle aria-hidden="true" size={12} />异常 <strong>{overview.refreshIssueCount}</strong>
            </button>
          ) : null}
          {isRefreshingAll ? (
            <span className="gross-monitor-updated-at is-live" role="status" aria-live="polite">
              <RefreshCw aria-hidden="true" className="gross-monitor-spin" size={12} />
              {activeRefreshStatusText}
            </span>
          ) : overview.latestRefreshedAt ? (
            <span className="gross-monitor-updated-at" title={`最近刷新：${formatDateTime(overview.latestRefreshedAt)}`}>
              <Clock3 aria-hidden="true" size={12} />
              {formatRefreshAge(overview.latestRefreshedAt, now)}
            </span>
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
              {showProjectFilter ? (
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
              ) : null}
            </span>
            <MonitorDateFilter from={dateFromFilter} to={dateToFilter} onChange={(from, to) => updateFilters({ from, to })} />
            <label className="gross-monitor-filter-control">
              <span className="sr-only">排序方式</span>
              <WorkbenchSelect
                aria-label="排序方式"
                className="gross-monitor-inline-select gross-monitor-sort-select"
                id="gross-monitor-sort-select"
                onValueChange={(value) => updateFilters({ sort: value === "recent" ? "" : value })}
                value={sortMode}
              >
                <option value="recent">最新优先</option>
                <option value="gap">缺口最高</option>
                <option value="account">按账号排序</option>
              </WorkbenchSelect>
            </label>
            {hasActiveFilters ? (
              <button
                className="btn subtle compact"
                onClick={() => {
                  if (searchSyncTimerRef.current !== null) {
                    window.clearTimeout(searchSyncTimerRef.current);
                    searchSyncTimerRef.current = null;
                  }
                  setAccountFilter("");
                  updateFilters({ q: "", account: "", project: "", from: "", to: "", risk: "" });
                }}
                type="button"
              >
                清空
              </button>
            ) : null}
          </div>
          <div className="button-row gross-monitor-primary-action">
            <div className="gross-monitor-view-switch" role="group" aria-label="展示视图">
              <button
                aria-label="卡片视图"
                aria-pressed={viewMode === "cards"}
                className={`btn compact gross-monitor-view-btn${viewMode === "cards" ? " is-active" : ""}`}
                onClick={() => updateFilters({ view: "" })}
                title="卡片视图"
                type="button"
              >
                <LayoutGrid aria-hidden="true" size={14} />
              </button>
              <button
                aria-label="列表视图"
                aria-pressed={viewMode === "table"}
                className={`btn compact gross-monitor-view-btn${viewMode === "table" ? " is-active" : ""}`}
                onClick={() => updateFilters({ view: "table" })}
                title="紧凑列表视图（桌面端）"
                type="button"
              >
                <List aria-hidden="true" size={14} />
              </button>
            </div>
            <button className="btn compact" type="button" disabled={Boolean(busy) || activeJobs.length > 0} onClick={() => void handleSyncMustFire()} title="手动同步必火投放金额，平时使用成功缓存">同步必火</button>
            <button className="btn primary compact" aria-busy={isRefreshingAll} title="自动每小时抓取；点击立即刷新当前范围" aria-label={hasActiveFilters ? "立即刷新筛选记录" : "立即刷新全部记录"} disabled={isRefreshingAll || !sortedRecords.length} onClick={() => void handleRefreshAll()} type="button">
              <RefreshCw aria-hidden="true" className={isRefreshingAll ? "gross-monitor-spin" : undefined} size={15} />
              {isRefreshingAll ? "刷新中" : "刷新"}
            </button>
          </div>
        </div>
      </div>

      <section className="gross-monitor-board">
        {loading ? (
          <div className="gross-monitor-empty">
            <RefreshCw aria-hidden="true" className="gross-monitor-spin" size={18} />
            <p>正在读取监控记录。</p>
          </div>
        ) : hasActiveFilters && !sortedRecords.length ? (
          <div className="gross-monitor-empty">
            <p>没有符合当前筛选条件的监控记录，请调整账号、链接、项目、风险或日期范围。</p>
          </div>
        ) : records.length ? (
          viewMode === "table" && !isCompactViewport ? (
            <div className="gross-monitor-desktop-table">
              <MonitorTable
                busy={busy}
                normalizeAccount={normalizeGrossMarginAccountName}
                now={now}
                onCopy={handleCopyDifference}
                onDelete={setDeleteTarget}
                onRefresh={handleRefreshOne}
                projectOrdersByAccount={projectOrdersByAccount}
                records={sortedRecords}
              />
            </div>
          ) : (
            <div className="gross-monitor-card-grid">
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
          )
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

function parseRiskFilter(value: string | null): "all" | "gap" | "danger" | "issue" {
  if (value === "gap" || value === "danger" || value === "issue") return value;
  return "all";
}

function parseViewMode(value: string | null): "cards" | "table" {
  return value === "table" ? "table" : "cards";
}

function parseDateFilter(value: string | null) {
  if (!value) return "";
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() + 1 !== month
    || date.getUTCDate() !== day
  ) {
    return "";
  }
  return value;
}

function setOptionalQueryParam(params: URLSearchParams, key: string, value: string) {
  if (value) {
    params.set(key, value);
  } else {
    params.delete(key);
  }
}

