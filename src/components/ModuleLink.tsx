"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { ComponentProps, FocusEvent, PointerEvent } from "react";
import { getDrafts, getEngagementRecords } from "@/lib/client";
import { preloadLibraryOverview } from "./LibraryProvider";

const DATA_PREWARM_DELAY_MS = 60;

// Start only the read the destination will reuse. SSR force-dynamic pages
// (/douyin-hotlist, /images, /gross-margin*) already stream fresh initial data
// in the RSC payload, so avoid duplicate API fetches on navigation.
async function loadModuleData(href: string) {
  let pathname = href;
  let query = "";
  try {
    const parsed = new URL(href, window.location.origin);
    pathname = parsed.pathname;
    query = parsed.search.slice(1);
  } catch {
    // Keep raw href fallback when URL parsing fails.
  }
  switch (pathname) {
    case "/library": return preloadLibraryOverview(true, query);
    case "/mobile": return preloadLibraryOverview(false);
    case "/writer": return Promise.all([preloadLibraryOverview(false), getDrafts()]);
    case "/assets": return getEngagementRecords();
  }
}

type Props = Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & { href: string };

export function ModuleLink({
  href,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  onBlur,
  ...props
}: Props) {
  const prewarmTimerRef = useRef<number | null>(null);

  const cancelPrewarm = () => {
    if (prewarmTimerRef.current !== null) {
      window.clearTimeout(prewarmTimerRef.current);
      prewarmTimerRef.current = null;
    }
  };

  useEffect(() => cancelPrewarm, []);

  const startDataLoad = () => {
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== href) void loadModuleData(href).catch(() => {});
  };

  const scheduleDataPrewarm = () => {
    cancelPrewarm();
    const current = `${window.location.pathname}${window.location.search}`;
    if (current === href) return;
    prewarmTimerRef.current = window.setTimeout(() => {
      prewarmTimerRef.current = null;
      startDataLoad();
    }, DATA_PREWARM_DELAY_MS);
  };

  return (
    <Link
      {...props}
      href={href}
      onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(event);
        scheduleDataPrewarm();
      }}
      onPointerLeave={(event: PointerEvent<HTMLAnchorElement>) => {
        cancelPrewarm();
        onPointerLeave?.(event);
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(event);
        scheduleDataPrewarm();
      }}
      onBlur={(event: FocusEvent<HTMLAnchorElement>) => {
        cancelPrewarm();
        onBlur?.(event);
      }}
      onPointerDown={(event: PointerEvent<HTMLAnchorElement>) => {
        cancelPrewarm();
        if (event.button === 0) startDataLoad();
        onPointerDown?.(event);
      }}
      onNavigate={() => {
        cancelPrewarm();
        startDataLoad();
      }}
    />
  );
}
