"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import { hasUnsavedChanges } from "./UnsavedChangesGuard";

export type FeedbackTone = "success" | "info" | "warning" | "error";

type FeedbackAction = {
  label: string;
  href?: string;
  onClick?: () => void;
};

export type FeedbackInput = {
  tone?: FeedbackTone;
  title?: string;
  message: string;
  action?: FeedbackAction;
  durationMs?: number;
};

type FeedbackToast = Required<Pick<FeedbackInput, "tone" | "message" | "durationMs">> &
  Omit<FeedbackInput, "tone" | "message" | "durationMs"> & {
    id: string;
  };

export type ConfirmInput = {
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
};

type PendingConfirm = ConfirmInput & {
  resolve: (accepted: boolean) => void;
};

type FeedbackContextValue = {
  notify: (input: FeedbackInput) => void;
  dismiss: (id: string) => void;
  confirm: (input: ConfirmInput) => Promise<boolean>;
  confirmDiscardUnsaved: (message: string, options?: Partial<Omit<ConfirmInput, "body">>) => Promise<boolean>;
};

const FeedbackContext = createContext<FeedbackContextValue | null>(null);
const DEFAULT_TOAST_DURATION_MS = 5000;

export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<FeedbackToast[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const pendingConfirmRef = useRef<PendingConfirm | null>(null);
  const lastToastRef = useRef<{ key: string; at: number } | null>(null);

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const settleConfirm = useCallback((accepted: boolean) => {
    const active = pendingConfirmRef.current;
    if (!active) return;
    pendingConfirmRef.current = null;
    setPendingConfirm(null);
    active.resolve(accepted);
  }, []);

  const confirm = useCallback((input: ConfirmInput) => {
    if (pendingConfirmRef.current) {
      pendingConfirmRef.current.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const next: PendingConfirm = { ...input, resolve };
      pendingConfirmRef.current = next;
      setPendingConfirm(next);
    });
  }, []);

  const confirmDiscardUnsaved = useCallback(
    (message: string, options: Partial<Omit<ConfirmInput, "body">> = {}) => {
      if (!hasUnsavedChanges()) return Promise.resolve(true);
      return confirm({
        title: options.title ?? "有未保存修改",
        body: message,
        confirmLabel: options.confirmLabel ?? "继续",
        cancelLabel: options.cancelLabel ?? "取消",
        tone: options.tone ?? "danger"
      });
    },
    [confirm]
  );

  useEffect(() => () => {
    pendingConfirmRef.current?.resolve(false);
    pendingConfirmRef.current = null;
  }, []);

  const notify = useCallback((input: FeedbackInput) => {
    const message = input.message.trim();
    if (!message) return;

    const tone = input.tone || "info";
    const key = `${tone}:${input.title || ""}:${message}`;
    const now = Date.now();
    if (lastToastRef.current?.key === key && now - lastToastRef.current.at < 350) return;
    lastToastRef.current = { key, at: now };

    const toast: FeedbackToast = {
      id: `${now}-${Math.random().toString(36).slice(2)}`,
      tone,
      title: input.title,
      message,
      action: input.action,
      durationMs: input.durationMs || DEFAULT_TOAST_DURATION_MS
    };
    setToasts((current) => [toast, ...current].slice(0, 3));
  }, []);

  const value = useMemo(
    () => ({ notify, dismiss, confirm, confirmDiscardUnsaved }),
    [confirm, confirmDiscardUnsaved, dismiss, notify]
  );

  return (
    <FeedbackContext.Provider value={value}>
      {children}
      <FeedbackToasts toasts={toasts} onDismiss={dismiss} />
      {pendingConfirm ? (
        <ConfirmDialog
          backdropClassName="modal-backdrop confirm-modal-backdrop"
          title={pendingConfirm.title}
          body={pendingConfirm.body}
          confirmLabel={pendingConfirm.confirmLabel}
          cancelLabel={pendingConfirm.cancelLabel}
          tone={pendingConfirm.tone}
          onCancel={() => settleConfirm(false)}
          onConfirm={() => settleConfirm(true)}
        />
      ) : null}
    </FeedbackContext.Provider>
  );
}

export function useFeedback() {
  const context = useContext(FeedbackContext);
  if (!context) throw new Error("useFeedback must be used inside FeedbackProvider");
  return context;
}

function FeedbackToasts({
  toasts,
  onDismiss
}: {
  toasts: FeedbackToast[];
  onDismiss: (id: string) => void;
}) {
  if (!toasts.length) return null;

  return (
    <div className="toast-stack feedback-toast-stack" aria-live="polite" aria-label="状态提醒">
      {toasts.map((toast) => (
        <FeedbackToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function FeedbackToastCard({ toast, onDismiss }: { toast: FeedbackToast; onDismiss: (id: string) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const [closing, setClosing] = useState(false);
  const remainingMsRef = useRef(toast.durationMs);
  const startedAtRef = useRef(Date.now());
  const Icon = getToastIcon(toast.tone);

  const close = useCallback(() => {
    setClosing(true);
    window.setTimeout(() => onDismiss(toast.id), 180);
  }, [onDismiss, toast.id]);

  useEffect(() => {
    if (paused) return;
    startedAtRef.current = Date.now();
    const timeout = window.setTimeout(close, remainingMsRef.current);
    return () => {
      window.clearTimeout(timeout);
      remainingMsRef.current = Math.max(0, remainingMsRef.current - (Date.now() - startedAtRef.current));
    };
  }, [close, paused]);

  return (
    <section
      className={`workbench-toast ${toast.tone} ${closing ? "closing" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      data-paused={paused || undefined}
      role={toast.tone === "error" ? "alert" : "status"}
      style={{ "--toast-duration": `${toast.durationMs}ms` } as CSSProperties}
    >
      <Icon aria-hidden="true" size={18} />
      <div className="workbench-toast-copy">
        <strong>{toast.title || getToastTitle(toast.tone)}</strong>
        <span>{toast.message}</span>
        {toast.action ? (
          toast.action.href ? (
            <Link className="workbench-toast-link" href={toast.action.href} onClick={close}>
              {toast.action.label}
            </Link>
          ) : (
            <button
              className="workbench-toast-link as-button"
              onClick={() => {
                toast.action?.onClick?.();
                close();
              }}
              type="button"
            >
              {toast.action.label}
            </button>
          )
        ) : null}
      </div>
      <button className="workbench-toast-close" aria-label="关闭状态提醒" onClick={close} type="button">
        <X aria-hidden="true" size={14} />
      </button>
      <span className="workbench-toast-progress" aria-hidden="true" />
    </section>
  );
}

function getToastIcon(tone: FeedbackTone) {
  if (tone === "success") return CheckCircle2;
  if (tone === "warning") return AlertTriangle;
  if (tone === "error") return XCircle;
  return Info;
}

function getToastTitle(tone: FeedbackTone) {
  if (tone === "success") return "已完成";
  if (tone === "warning") return "需要注意";
  if (tone === "error") return "操作失败";
  return "状态更新";
}
