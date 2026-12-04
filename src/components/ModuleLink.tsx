"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { getDouyinHotlist, getDrafts, getEngagementRecords, getGrossMarginLibrary, getImageRecords } from "@/lib/client";
import { preloadLibraryOverview } from "./LibraryProvider";

// Start only the read the destination will reuse. A rejected preload leaves the
// page's normal retry and error handling in charge.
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
    case "/images": return getImageRecords();
    case "/douyin-hotlist": return getDouyinHotlist();
    case "/gross-margin":
    case "/gross-margin/monitor": return getGrossMarginLibrary();
  }
}

type Props = Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & { href: string };

export function ModuleLink({ href, ...props }: Props) {
  return <Link {...props} href={href} onNavigate={() => {
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== href) void loadModuleData(href).catch(() => {});
  }} />;
}
