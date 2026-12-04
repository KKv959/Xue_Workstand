"use client";

import { Suspense } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Newspaper, Sparkles } from "lucide-react";
import { WorkbenchListSkeleton } from "@/components/WorkbenchSkeleton";
import { WorkbenchTabs } from "@/components/WorkbenchTabs";
import { NewsNowDiscovery } from "./NewsNowDiscovery";

const RadarAnalysis = dynamic(() => import("./TrendRadarReport"), {
  loading: () => <WorkbenchListSkeleton rows={4} label="正在读取 TrendRadar 报告…" />,
});

export default function HotspotsPage() {
  return (
    <Suspense fallback={<div className="page"><WorkbenchListSkeleton rows={4} label="正在打开热点雷达…" /></div>}>
      <RadarWorkspace />
    </Suspense>
  );
}

function RadarWorkspace() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  // 保留既有报告深链接；直接打开热点雷达时进入资讯发现。
  const analysis = ["topics", "news"].includes(params.get("view") || "");
  function select(view: "discover" | "topics") {
    const next = new URLSearchParams(params.toString());
    next.set("view", view);
    next.delete("item");
    next.delete("page");
    router.replace(`${pathname}?${next}`, { scroll: false });
  }
  const navigation = (
    <nav className="radar-view-toolbar radar-compact-nav" aria-label="热点雷达内容">
      <WorkbenchTabs
        ariaLabel="热点雷达视图"
        variant="underline"
        value={analysis ? "topics" : "discover"}
        onChange={select}
        items={[
          { value: "discover", label: "资讯发现", icon: <Newspaper size={16} /> },
          { value: "topics", label: "TrendRadar 报告", icon: <Sparkles size={16} /> }
        ]}
      />
    </nav>
  );
  return <div className={`page radar-page${analysis ? "" : " radar-discovery-page"}`}>
    {analysis ? <>{navigation}<RadarAnalysis /></> : <NewsNowDiscovery navigation={navigation} />}
  </div>;
}
