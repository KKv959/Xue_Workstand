"use client";

export function WorkbenchListSkeleton({
  rows = 5,
  label = "正在加载内容…",
  className = ""
}: {
  rows?: number;
  label?: string;
  className?: string;
}) {
  return (
    <div className={`workbench-skeleton-list ${className}`.trim()} role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div className="workbench-skeleton-row" key={index} aria-hidden="true">
          <span className="workbench-skeleton-bar wide" />
          <span className="workbench-skeleton-bar medium" />
          <span className="workbench-skeleton-bar short" />
        </div>
      ))}
    </div>
  );
}

export function WorkbenchGridSkeleton({
  cards = 6,
  label = "正在加载卡片…",
  className = ""
}: {
  cards?: number;
  label?: string;
  className?: string;
}) {
  return (
    <div className={`workbench-skeleton-grid ${className}`.trim()} role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: cards }, (_, index) => (
        <div className="workbench-skeleton-card" key={index} aria-hidden="true">
          <span className="workbench-skeleton-bar short" />
          <span className="workbench-skeleton-bar wide" />
          <span className="workbench-skeleton-bar medium" />
          <span className="workbench-skeleton-bar wide" />
        </div>
      ))}
    </div>
  );
}
