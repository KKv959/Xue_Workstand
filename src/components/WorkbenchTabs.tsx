"use client";

import type { ReactNode } from "react";

export type WorkbenchTabItem<T extends string = string> = {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
};

export type WorkbenchTabsProps<T extends string = string> = {
  items: ReadonlyArray<WorkbenchTabItem<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  variant?: "underline" | "segmented";
  className?: string;
};

export function WorkbenchTabs<T extends string = string>({
  items,
  value,
  onChange,
  ariaLabel,
  variant = "segmented",
  className = ""
}: WorkbenchTabsProps<T>) {
  return (
    <div
      className={`workbench-tabs workbench-tabs-${variant} ${className}`.trim()}
      role="group"
      aria-label={ariaLabel}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            className={`workbench-tab-btn${active ? " is-active" : ""}`}
            aria-pressed={active}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
          >
            {item.icon ? <span className="workbench-tab-icon" aria-hidden="true">{item.icon}</span> : null}
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== null ? (
              <small className="workbench-tab-badge">{item.badge}</small>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
