"use client";

import { useSyncExternalStore } from "react";
import type { AppMode } from "@/lib/app-mode";
import { AppNav } from "./AppNav";
import { MobileAppChrome } from "./MobileAppChrome";

const MOBILE_QUERY = "(max-width: 900px)";

function subscribeMobile(callback: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(MOBILE_QUERY);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function getMobileSnapshot() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(MOBILE_QUERY).matches;
}

export function AppChrome({ appMode }: { appMode: AppMode }) {
  const isMobile = useSyncExternalStore(subscribeMobile, getMobileSnapshot, () => false);
  if (isMobile && appMode !== "gross-margin") {
    return <MobileAppChrome appMode={appMode} />;
  }
  return <AppNav appMode={appMode} />;
}
