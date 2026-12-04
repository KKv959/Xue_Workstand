"use client";

import { useEffect, useState } from "react";
import { getCachedGrossMarginProjectSource, getGrossMarginProjectSource } from "@/lib/client";
import type { GrossMarginProjectSource } from "@/lib/types";

export function useGrossMarginProjects() {
  const [source, setSource] = useState<GrossMarginProjectSource | null>(() => getCachedGrossMarginProjectSource());
  const [error, setError] = useState("");

  useEffect(() => {
    const cached = getCachedGrossMarginProjectSource();
    if (cached) {
      setSource((current) => (current === cached ? current : cached));
      return;
    }
    const controller = new AbortController();
    getGrossMarginProjectSource(controller.signal).then(setSource).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取项目报价失败");
    });
    return () => controller.abort();
  }, []);

  return { source, error, loading: false };
}
