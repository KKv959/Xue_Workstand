"use client";

import type { ReactNode } from "react";

export type PageHeaderProps = {
  title: string;
  srOnlyTitle?: boolean;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
};

export function PageHeader({
  title,
  srOnlyTitle = false,
  subtitle,
  meta,
  actions,
  className = ""
}: PageHeaderProps) {
  return (
    <header className={`page-header ${className}`.trim()}>
      <div className="page-title-group">
        <div className="page-title-row">
          <div className="page-title-copy">
            <h1 className={srOnlyTitle ? "sr-only" : undefined}>{title}</h1>
            {subtitle ? <p className="subtle">{subtitle}</p> : null}
          </div>
        </div>
        {meta ? <div className="page-header-meta">{meta}</div> : null}
      </div>
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </header>
  );
}
