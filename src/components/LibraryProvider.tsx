"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { getLibraryOverview, getLibraryBootstrap } from "@/lib/client";
import { rememberAccountDetail } from "@/lib/detail-cache";
import { rememberTranscript } from "@/lib/transcript-cache";
import type { LibraryOverview, LibraryOverviewResponse } from "@/lib/types";

type LibraryContextValue = {
  library: LibraryOverview | null;
  loading: boolean;
  error: string;
  refresh: (options?: { force?: boolean }) => Promise<void>;
};

const LibraryContext = createContext<LibraryContextValue | null>(null);
let libraryOverviewCache: LibraryOverviewResponse | null = null;
let libraryOverviewRequest: { force: boolean; promise: Promise<LibraryOverviewResponse> } | null = null;
let libraryOverviewRequestSeq = 0;

export function invalidateLibraryOverviewCache() {
  libraryOverviewCache = null;
  libraryOverviewRequest = null;
  libraryOverviewRequestSeq += 1;
}

export function LibraryProvider({
  children,
  enabled = true,
  bootstrap = false
}: {
  children: React.ReactNode;
  enabled?: boolean;
  bootstrap?: boolean;
}) {
  const [library, setLibrary] = useState<LibraryOverview | null>(() =>
    libraryOverviewCache ? buildLibraryOverview(libraryOverviewCache) : null
  );
  const [loading, setLoading] = useState(() => enabled && !libraryOverviewCache);
  const [error, setError] = useState("");
  const hasLibraryRef = useRef(Boolean(libraryOverviewCache));
  const lastOverviewRef = useRef<LibraryOverviewResponse | null>(libraryOverviewCache);
  const enabledRef = useRef(enabled);
  const bootstrapRef = useRef(bootstrap);
  enabledRef.current = enabled;
  bootstrapRef.current = bootstrap;
  const refreshSeqRef = useRef(0);

  const refresh = useCallback(async (options: { force?: boolean } = {}) => {
    if (!enabledRef.current && !options.force) return;
    const refreshSeq = refreshSeqRef.current + 1;
    refreshSeqRef.current = refreshSeq;
    if (!hasLibraryRef.current) setLoading(true);
    setError("");
    try {
      const overview = await loadLibraryOverview(options.force ?? true, bootstrapRef.current, window.location.search.slice(1));
      if (refreshSeq !== refreshSeqRef.current) return;
      hasLibraryRef.current = true;
      if (lastOverviewRef.current !== overview) {
        lastOverviewRef.current = overview;
        setLibrary(buildLibraryOverview(overview));
      }
    } catch (err) {
      if (refreshSeq !== refreshSeqRef.current) return;
      setError(err instanceof Error ? err.message : "读取本地风格库失败，请确认 style-library 目录可访问。");
    } finally {
      if (refreshSeq === refreshSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    void refresh({ force: false });
  }, [enabled, refresh]);

  const effectiveLoading = enabled && !hasLibraryRef.current && !error ? true : loading;
  const value = useMemo(
    () => ({ library, loading: effectiveLoading, error, refresh }),
    [library, effectiveLoading, error, refresh]
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary() {
  const context = useContext(LibraryContext);
  if (!context) throw new Error("useLibrary must be used inside LibraryProvider");
  return context;
}

function buildLibraryOverview(library: LibraryOverviewResponse): LibraryOverview {
  return {
    ...library,
    recentAccounts: library.accounts.slice(0, 4),
    recentProjects: library.projects.slice(0, 4),
    recentCopySources: [...library.copySources].sort(compareCreatedAtDesc).slice(0, 8),
    recentEngagementRecords: [...library.engagementRecords].sort(compareCreatedAtDesc).slice(0, 8),
    recentDrafts: [...library.drafts].sort(compareCreatedAtDesc).slice(0, 8)
  };
}

export function preloadLibraryOverview(bootstrap: boolean, query = "") {
  return loadLibraryOverview(false, bootstrap, query);
}

function loadLibraryOverview(force: boolean, bootstrap: boolean, query: string) {
  if (force) {
    if (libraryOverviewRequest?.force) return libraryOverviewRequest.promise;
  } else {
    if (libraryOverviewRequest) return libraryOverviewRequest.promise;
    if (libraryOverviewCache) return Promise.resolve(libraryOverviewCache);
  }

  const requestSeq = libraryOverviewRequestSeq + 1;
  libraryOverviewRequestSeq = requestSeq;
  const load = async () => {
    if (!bootstrap || force) return getLibraryOverview();
    const result = await getLibraryBootstrap(query);
    if (requestSeq === libraryOverviewRequestSeq && result.account) {
      const version = result.overview.accounts.find(account => account.id === result.account!.id)?.updatedAt || result.account.updatedAt;
      rememberAccountDetail(result.account, version);
      if (result.transcript) rememberTranscript({ platform: result.account.platform, accountId: result.account.id, videoId: result.transcript.videoId }, {
        transcript: result.transcript.preview, revision: result.transcript.revision, versions: [], complete: false, error: result.transcript.error
      });
    }
    return result.overview;
  };
  const request = load()
    .then((library) => {
      if (requestSeq === libraryOverviewRequestSeq) libraryOverviewCache = library;
      return library;
    })
    .finally(() => {
      if (libraryOverviewRequest?.promise === request) libraryOverviewRequest = null;
    });
  libraryOverviewRequest = { force, promise: request };
  return request;
}

function compareCreatedAtDesc(left: { createdAt: string }, right: { createdAt: string }) {
  return +new Date(right.createdAt) - +new Date(left.createdAt);
}
