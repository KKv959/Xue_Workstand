"use client";

import type { Dispatch, DragEvent, RefObject, SetStateAction } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  CircleStop,
  Eye,
  FileText,
  Globe2,
  History,
  Paperclip,
  Plus,
  X
} from "lucide-react";
import { WRITER_SOURCE_FILE_ACCEPT } from "@/lib/source-file-import";
import type { AccountListItem, Draft, WriteStyleReferenceInput } from "@/lib/types";
import { splitWriterSourceItems } from "../_lib/source-items";
import { WriterPreference } from "./WriterPreference";
import { WriterPromptField } from "./WriterPromptField";
import { WriterReferencePicker } from "./WriterReferencePicker";

type WriterTaskPaneProps = {
  accounts: AccountListItem[];
  loading: boolean;
  busy: string;
  navigationBusy: boolean;
  sourceImporting: boolean;
  selectedStyleRefs: WriteStyleReferenceInput[];
  onChangeStyleRefs: (next: WriteStyleReferenceInput[]) => void;
  styleCardsCount: number;
  activeTitle: string;
  activeStyleLoading: boolean;
  activeStyleError: boolean;
  onOpenStyle: () => void;
  onOpenHistory: () => void;
  onStartNewTask: () => void;
  prompt: string;
  onChangePrompt: (value: string) => void;
  sourceText: string;
  sourceEditorText: string;
  setSourceText: Dispatch<SetStateAction<string>>;
  sourceFiles: Array<{ title: string; content: string }>;
  sourceFileCount: number;
  nonFileTextMaterialCount: number;
  supportDocumentCount: number;
  pendingLinkCount: number;
  reusedTextLinkCount: number;
  onlyLinkCount: number;
  sourceDragActive: boolean;
  sourceFileInputRef: RefObject<HTMLInputElement | null>;
  onSourceFiles: (files: File[]) => void;
  onSourceDragEnter: (event: DragEvent<HTMLDivElement>) => void;
  onSourceDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  onSourceDrop: (event: DragEvent<HTMLDivElement>) => void;
  lastDraftId: string;
  lastDraftTargetType?: Draft["targetType"];
  onRefreshLibrary: () => Promise<void>;
  sessionDraftHydrated: boolean;
  hasTaskInput: boolean;
  useWebResearch: boolean;
  onToggleWebResearch: () => void;
  webResearchAvailable: boolean;
  webResearchCapability?: { available: boolean; model?: string; reason?: string } | null;
  canGenerate: boolean;
  canStopGenerate: boolean;
  hasLastContent: boolean;
  onGenerate: () => void;
  onStopGenerate: () => void;
};

export function WriterTaskPane({
  accounts,
  loading,
  busy,
  navigationBusy,
  sourceImporting,
  selectedStyleRefs,
  onChangeStyleRefs,
  styleCardsCount,
  activeTitle,
  activeStyleLoading,
  activeStyleError,
  onOpenStyle,
  onOpenHistory,
  onStartNewTask,
  prompt,
  onChangePrompt,
  sourceText,
  sourceEditorText,
  setSourceText,
  sourceFiles,
  sourceFileCount,
  nonFileTextMaterialCount,
  supportDocumentCount,
  pendingLinkCount,
  reusedTextLinkCount,
  onlyLinkCount,
  sourceDragActive,
  sourceFileInputRef,
  onSourceFiles,
  onSourceDragEnter,
  onSourceDragLeave,
  onSourceDrop,
  lastDraftId,
  lastDraftTargetType,
  onRefreshLibrary,
  sessionDraftHydrated,
  hasTaskInput,
  useWebResearch,
  onToggleWebResearch,
  webResearchAvailable,
  webResearchCapability,
  canGenerate,
  canStopGenerate,
  hasLastContent,
  onGenerate,
  onStopGenerate
}: WriterTaskPaneProps) {
  return (
    <div className="writer-task" id="writer-task-panel">
      <div className="section-title-row writer-setup-toolbar">
        <h2>写作设定</h2>
        <div className="writer-session-tools" role="group" aria-label="稿件管理">
          <button
            className="btn ghost writer-history-modal-trigger"
            disabled={navigationBusy || sourceImporting}
            onClick={onOpenHistory}
            type="button"
            aria-haspopup="dialog"
          >
            <History aria-hidden="true" size={16} />历史
          </button>
          <button
            className="btn"
            disabled={navigationBusy || sourceImporting}
            onClick={onStartNewTask}
            type="button"
          >
            <Plus aria-hidden="true" size={16} />新建
          </button>
        </div>
      </div>

      <div className="writer-refbar">
        <div className="writer-reference-control">
          <span>参考风格</span>
          <WriterReferencePicker
            accounts={accounts}
            disabled={loading}
            onChange={onChangeStyleRefs}
            references={selectedStyleRefs}
          />
        </div>

        <button
          aria-label={styleCardsCount > 1 ? `查看${activeTitle}` : `查看${activeTitle || "当前参考"}风格卡`}
          className="btn ghost icon-only writer-style-trigger"
          aria-busy={activeStyleLoading}
          disabled={!styleCardsCount}
          onClick={onOpenStyle}
          title="查看风格卡"
          type="button"
        >
          <Eye aria-hidden="true" size={16} />
        </button>
      </div>
      {activeStyleError ? <p className="error" role="alert">风格卡读取失败，请点击眼睛查看详情。</p> : null}

      <WriterPromptField prompt={prompt} onChange={onChangePrompt} />

      <section className="writer-source-section">
        <div id="writer-source-content" className="writer-source-content">
          <div className="writer-field writer-source-field">
            <div className="writer-source-label-row">
              <label htmlFor="writer-source-text">素材与原文</label>
              <button
                aria-busy={sourceImporting}
                className="btn small ghost writer-source-file-button"
                disabled={sourceImporting}
                onClick={() => sourceFileInputRef.current?.click()}
                title="支持 TXT、Markdown、CSV、JSON、HTML、字幕、DOCX 和 PDF"
                type="button"
              >
                <Paperclip aria-hidden="true" size={14} />
                {sourceImporting ? "导入中" : "添加文件"}
              </button>
              <input
                accept={WRITER_SOURCE_FILE_ACCEPT}
                aria-label="选择素材文件"
                className="writer-source-file-input"
                disabled={sourceImporting}
                multiple
                onChange={(event) => onSourceFiles(Array.from(event.target.files || []))}
                ref={sourceFileInputRef}
                type="file"
              />
            </div>
            <div
              className={`writer-source-dropzone ${sourceDragActive ? "drag-active" : ""}`}
              onDragEnter={onSourceDragEnter}
              onDragLeave={onSourceDragLeave}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }}
              onDrop={onSourceDrop}
            >
              <textarea
                aria-label="素材、原文、视频链接或支持文档"
                autoComplete="off"
                className="writer-textarea source"
                id="writer-source-text"
                name="sourceText"
                placeholder="粘贴原文或视频、文档链接，也可拖入文件。多条素材换行即可。"
                value={sourceEditorText}
                onChange={(event) => {
                  const text = event.target.value;
                  setSourceText((current) => {
                    const files = splitWriterSourceItems(current).filter((item) => item.kind === "file");
                    return [text, ...files.map((file) => file.raw)].filter(Boolean).join("\n\n");
                  });
                }}
              />
              {sourceDragActive ? (
                <div className="writer-source-drop-overlay" aria-hidden="true">
                  <Paperclip size={20} />
                  <strong>松开即可导入</strong>
                </div>
              ) : null}
            </div>
          </div>
          {sourceFiles.length ? (
            <div className="writer-attachments" aria-label="参考附件" aria-live="polite">
              {sourceFiles.map((file, index) => (
                <div className="source-detect-row" key={`${index}:${file.title}`}>
                  <FileText size={14} aria-hidden="true" />
                  <span>{file.title}</span>
                  <small>{file.content.length.toLocaleString()} 字</small>
                  <button
                    className="btn small ghost icon-only"
                    type="button"
                    aria-label={`移除附件 ${file.title}`}
                    disabled={Boolean(busy) || sourceImporting}
                    onClick={() => setSourceText((current) => {
                      const target = splitWriterSourceItems(current).filter((item) => item.kind === "file")[index];
                      return target ? current.slice(0, target.start) + current.slice(target.end) : current;
                    })}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {sourceText.trim() ? (
            <div className="source-detect-row" aria-live="polite">
              {sourceFileCount ? <span className="status-pill done">{sourceFileCount} 个本地文件</span> : null}
              {supportDocumentCount ? <span className="status-pill done">{supportDocumentCount} 份支持文档</span> : null}
              {pendingLinkCount ? <span className="status-pill pending">{pendingLinkCount} 个视频链接待转写</span> : null}
              {reusedTextLinkCount ? <span className="status-pill done">{reusedTextLinkCount} 个链接复用已有文案</span> : null}
              {nonFileTextMaterialCount ? <span className="status-pill">{nonFileTextMaterialCount} 条文案</span> : null}
              {onlyLinkCount ? <span className="status-pill pending">{onlyLinkCount} 条仅链接</span> : null}
            </div>
          ) : null}
        </div>
      </section>

      {lastDraftId ? (
        <section className="writer-preference-section" key={lastDraftId} aria-label="长期写作偏好">
          <WriterPreference
            draftId={lastDraftId}
            disabled={Boolean(busy) || lastDraftTargetType === "project"}
            onSaved={onRefreshLibrary}
          />
        </section>
      ) : null}

      <div className="writer-actionbar">
        {sessionDraftHydrated && hasTaskInput ? (
          <span className="writer-autosave-status" role="status" title="输入已暂存">
            <CheckCircle2 aria-hidden="true" size={13} />
            <span className="sr-only">输入已暂存</span>
          </span>
        ) : null}
        <div className="writer-action-controls">
          <button
            aria-label={useWebResearch ? "关闭联网补充资料" : "开启联网补充资料"}
            aria-pressed={useWebResearch}
            className={`btn icon-toggle writer-web-toggle ${useWebResearch ? "active" : ""}`}
            disabled={!webResearchAvailable}
            onClick={onToggleWebResearch}
            title={webResearchCapability
              ? webResearchCapability.available
                ? `联网补充资料${webResearchCapability.model ? ` · ${webResearchCapability.model}` : ""}`
                : webResearchCapability.reason
              : "正在检查联网能力"}
            type="button"
          >
            <Globe2 aria-hidden="true" size={16} />
            {useWebResearch ? "已联网" : webResearchAvailable ? "联网" : "联网不可用"}
          </button>
          <button
            className="btn primary writer-generate-button"
            disabled={!canGenerate}
            onClick={onGenerate}
            title={canGenerate
              ? selectedStyleRefs.length > 1 ? `并发生成 ${selectedStyleRefs.length} 篇独立文案` : "生成文案"
              : "先填写素材或写作要求"}
            type="button"
          >
            <span>{busy === "generate"
              ? "生成中"
              : selectedStyleRefs.length > 1 ? `生成 ${selectedStyleRefs.length} 篇` : hasLastContent ? "重新生成" : "生成文案"}</span>
            <span className="writer-submit-arrow" aria-hidden="true"><ArrowUpRight size={17} /></span>
          </button>
          {canStopGenerate ? (
            <button className="btn ghost" onClick={onStopGenerate} type="button">
              <CircleStop aria-hidden="true" size={16} />
              停止
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
