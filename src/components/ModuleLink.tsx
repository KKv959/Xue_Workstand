"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { getDouyinHotlist, getDrafts, getEngagementRecords, getGrossMarginLibrary, getImageRecords } from "@/lib/client";
import { preloadLibraryOverview } from "./LibraryProvider";

// Start only the read the destination will reuse. A rejected preload leaves the
// page's normal retry and error handling in charge.
async function loadModuleData(href: string) {
  switch (href) {
    case "/library": return preloadLibraryOverview(true);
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
    if (window.location.pathname !== href) void loadModuleData(href).catch(() => {});
  }} />;
}
