"use client";

import type { ReactNode, RefObject } from "react";
import { X } from "lucide-react";
import { ModalBackdrop } from "./ModalBackdrop";

export type WorkbenchDrawerProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  ariaLabelledBy: string;
  onClose: () => void;
  disabled?: boolean;
  width?: "sm" | "md" | "lg";
  headerActions?: ReactNode;
  footer?: ReactNode;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
};

export function WorkbenchDrawer({
  title,
  subtitle,
  ariaLabelledBy,
  onClose,
  disabled = false,
  width = "md",
  headerActions,
  footer,
  initialFocusRef,
  className = "",
  children
}: WorkbenchDrawerProps) {
  return (
    <ModalBackdrop
      backdropClassName="modal-backdrop workbench-drawer-backdrop"
      className={`workbench-drawer workbench-drawer-${width} ${className}`.trim()}
      aria-labelledby={ariaLabelledBy}
      disabled={disabled}
      initialFocusRef={initialFocusRef}
      onClose={onClose}
    >
      <header className="workbench-drawer-header">
        <div className="workbench-drawer-heading">
          <h2 id={ariaLabelledBy}>{title}</h2>
          {subtitle ? <p className="subtle">{subtitle}</p> : null}
        </div>
        <div className="workbench-drawer-header-actions">
          {headerActions}
          <button
            className="btn compact icon-btn"
            type="button"
            aria-label="关闭抽屉"
            disabled={disabled}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="workbench-drawer-body">{children}</div>
      {footer ? <footer className="workbench-drawer-footer">{footer}</footer> : null}
    </ModalBackdrop>
  );
}
