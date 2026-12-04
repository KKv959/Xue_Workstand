"use client";

import { X } from "lucide-react";
import { WriterDialogModal } from "./WriterDialogModal";

export function WriterResearchModal({
  text,
  onClose
}: {
  text: string;
  onClose: () => void;
}) {
  return (
    <WriterDialogModal
      labelledBy="writer-reference-dialog-title"
      onClose={onClose}
      panelClassName="writer-reference-dialog"
    >
      <div className="modal-header">
        <div>
          <h2 id="writer-reference-dialog-title">本稿参考资料</h2>
          <p className="subtle">生成当前稿件时使用的写法、原文与资料</p>
        </div>
        <button className="btn ghost icon-only" aria-label="关闭参考资料" onClick={onClose} type="button">
          <X aria-hidden="true" size={18} />
        </button>
      </div>
      <ResearchReferenceBody text={text} />
    </WriterDialogModal>
  );
}

function ResearchReferenceBody({ id, text }: { id?: string; text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"'）)]+)/g);
  return (
    <pre className="style-reference-body" id={id}>
      {parts.map((part, index) =>
        /^https?:\/\//i.test(part) ? (
          <a href={part} key={`${part}-${index}`} rel="noreferrer" target="_blank">
            {part}
          </a>
        ) : part
      )}
    </pre>
  );
}
