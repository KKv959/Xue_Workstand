"use client";

import { useRef } from "react";
import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { ModalBackdrop } from "@/components/ModalBackdrop";

export function ConfirmDialog({
  backdropClassName,
  body,
  busy = false,
  busyLabel,
  cancelLabel = "取消",
  confirmLabel = "确认",
  title,
  tone = "danger",
  onCancel,
  onConfirm
}: {
  backdropClassName?: string;
  body: ReactNode;
  busy?: boolean;
  busyLabel?: string;
  cancelLabel?: string;
  confirmLabel?: string;
  title: string;
  tone?: "danger" | "primary";
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const resolvedBusyLabel = busyLabel ?? (tone === "danger" ? "删除中…" : "处理中…");

  return (
    <ModalBackdrop
      backdropClassName={backdropClassName}
      disabled={busy}
      onClose={onCancel}
      initialFocusRef={confirmButtonRef}
      aria-labelledby="confirm-dialog-title"
      className="modal-panel confirm-panel"
    >
        <div className="confirm-dialog-body">
          <div className="confirm-dialog-icon" aria-hidden="true">
            <AlertTriangle aria-hidden="true" size={20} />
          </div>
          <div>
            <h2 id="confirm-dialog-title">{title}</h2>
            <div className="confirm-dialog-content">{body}</div>
          </div>
        </div>
        <div className="confirm-dialog-actions">
          <button className="btn" disabled={busy} onClick={onCancel} type="button">
            {cancelLabel}
          </button>
          <button className={`btn ${tone}`} disabled={busy} onClick={onConfirm} ref={confirmButtonRef} type="button">
            {busy ? resolvedBusyLabel : confirmLabel}
          </button>
        </div>
    </ModalBackdrop>
  );
}
