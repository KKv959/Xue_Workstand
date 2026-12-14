"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpenText,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileText,
  FileUp,
  Globe2,
  MessageCircle,
  MessageSquarePlus,
  MoreHorizontal,
  PenLine,
  Save
} from "lucide-react";
import { parseResearchPreview } from "@/lib/writer-research";
import type { Draft, WriteStyleReferenceInput } from "@/lib/types";
import { WriterActionMenu } from "./WriterActionMenu";

export type WriterBatchVariantEntry = {
  key: string;
  title: string;
  content: string;
  savedContent: string;
  status: "streaming" | "done" | "error";
  error?: string;
  draftId?: string;
  draft?: Draft;
  sampleCount?: number;
  styleRef?: WriteStyleReferenceInput;
};

export type WriterChatEntry =
  | {
      id: string;
      kind: "user";
      text: string;
      files?: Array<{ title: string; chars: number }>;
      webResearch?: boolean;
      createdAt?: string;
    }
  | {
      id: string;
      kind: "assistant";
      accountName: string;
      content: string;
      savedContent: string;
      streaming?: boolean;
      stageMessage?: string;
      draftId?: string;
      draft?: Draft;
      usedModel?: string;
      research?: string;
      researchWarning?: string;
      reusedResearch?: boolean;
      sampleTitles?: string[];
      lengthProfile?: { count: number; min: number; median: number; max: number } | null;
      error?: string;
    }
  | {
      id: string;
      kind: "batch";
      streaming?: boolean;
      stageMessage?: string;
      activeKey: string;
      research?: string;
      researchWarning?: string;
      variants: WriterBatchVariantEntry[];
    };

type WriterChatMessageProps = {
  entry: WriterChatEntry;
  busy: boolean;
  onCopyText: (text: string, label?: string) => void;
  onEditAssistant: (entryId: string, nextContent: string) => void;
  onSaveAssistant: (entryId: string) => void;
  onSelectBatchTab: (entryId: string, variantKey: string) => void;
  onEditBatchVariant: (entryId: string, variantKey: string, nextContent: string) => void;
  onSaveBatchVariant: (entryId: string, variantKey: string) => void;
  onFocusVariantChat: (variant: WriterBatchVariantEntry) => void;
  onOpenResearch: (research: string) => void;
  onPublishFeishu: (title: string, content: string) => void;
  onOpenAssets: (draft: Draft | undefined, content: string, onSaveFirst?: () => Promise<Draft | null>) => void;
};

export const WriterChatMessage = memo(function WriterChatMessage({
  entry,
  busy,
  onCopyText,
  onEditAssistant,
  onSaveAssistant,
  onSelectBatchTab,
  onEditBatchVariant,
  onSaveBatchVariant,
  onFocusVariantChat,
  onOpenResearch,
  onPublishFeishu,
  onOpenAssets
}: WriterChatMessageProps) {
  const [expandedUser, setExpandedUser] = useState(false);
  const [editing, setEditing] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const [researchExpanded, setResearchExpanded] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
  }, []);

  const entryResearch = entry.kind === "user" ? undefined : entry.research;
  const parsedResearchBullets = useMemo(
    () => (entryResearch ? parseResearchPreview(entryResearch) : []),
    [entryResearch]
  );

  const renderInlineResearch = (research?: string, researchWarning?: string, reused?: boolean) => {
    const bullets = research ? parsedResearchBullets : [];
    if (!bullets.length && !researchWarning) return null;
    return (
      <div className="wchat-research-box">
        {researchWarning ? (
          <div className="wchat-research-warning" role="status">
            <Globe2 size={13} aria-hidden="true" />
            <span>{researchWarning}</span>
          </div>
        ) : null}
        {bullets.length ? (
          <div className="wchat-research-disclosure">
            <button
              aria-expanded={researchExpanded}
              className="wchat-research-toggle"
              onClick={() => setResearchExpanded(open => !open)}
              type="button"
            >
              <Globe2 size={13} aria-hidden="true" />
              <span>{reused ? `已复用本对话 ${bullets.length} 条联网资料` : `已联网参考 ${bullets.length} 条资料`}</span>
              {researchExpanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
            </button>
            {researchExpanded ? (
              <ul className="wchat-research-list">
                {bullets.map((bullet, idx) => (
                  <li key={idx}>
                    <span>{bullet.text}</span>
                    {bullet.links.length ? (
                      <span className="wchat-research-links">
                        {bullet.links.map((link, linkIdx) => (
                          <a
                            href={link.url}
                            key={linkIdx}
                            rel="noopener noreferrer"
                            target="_blank"
                          >
                            {link.label}
                            <ExternalLink size={11} aria-hidden="true" />
                          </a>
                        ))}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const flashCopied = (key: string, text: string, label?: string) => {
    onCopyText(text, label);
    setCopiedId(key);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedId(current => (current === key ? "" : current));
    }, 1400);
  };

  if (entry.kind === "user") {
    const isLong = entry.text.length > 360 || entry.text.split("\n").length > 8;
    const display = isLong && !expandedUser ? `${entry.text.slice(0, 320).trimEnd()}…` : entry.text;
    return (
      <article className="wchat-row wchat-row-user">
        <div className="wchat-user-bubble">
          {entry.files?.length || entry.webResearch ? (
            <div className="wchat-user-badges">
              {entry.files?.map((file, idx) => (
                <span className="wchat-meta-chip" key={`${idx}:${file.title}`}>
                  <FileText size={12} aria-hidden="true" />
                  {file.title}
                </span>
              ))}
              {entry.webResearch ? (
                <span className="wchat-meta-chip">
                  <Globe2 size={12} aria-hidden="true" />
                  已联网检索
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="wchat-user-text">{display}</div>
          {isLong ? (
            <button
              className="wchat-expand-toggle"
              onClick={() => setExpandedUser(open => !open)}
              type="button"
            >
              {expandedUser ? <><ChevronUp size={13} aria-hidden="true" />收起 ({entry.text.length} 字)</> : <><ChevronDown size={13} aria-hidden="true" />展开全文 ({entry.text.length} 字)</>}
            </button>
          ) : null}
        </div>
      </article>
    );
  }

  if (entry.kind === "assistant") {
    const charCount = entry.content.replace(/\s/g, "").length;
    const unsaved = Boolean(entry.draft && entry.content !== entry.savedContent);
    return (
      <article className="wchat-row wchat-row-assistant">
        <div className="wchat-assistant-card">
          <header className="wchat-card-head">
            <div className="wchat-card-identity">
              <strong>{entry.accountName}</strong>
              {entry.draft?.version?.revision ? (
                <span className="wchat-version-pill">V{entry.draft.version.revision}</span>
              ) : null}
              {entry.sampleTitles?.length ? (
                <span className="wchat-context-hint" title={`参考原稿：${entry.sampleTitles.join("、")}`}>
                  参考 {entry.sampleTitles.length} 篇原稿
                  {entry.lengthProfile && entry.lengthProfile.count >= 2
                    ? ` · 约 ${entry.lengthProfile.min}—${entry.lengthProfile.max} 字`
                    : ""}
                </span>
              ) : null}
              {unsaved ? <span className="status-pill pending">未保存</span> : null}
            </div>
            {charCount > 0 && !entry.streaming ? (
              <span className="wchat-char-count">{charCount.toLocaleString()} 字</span>
            ) : null}
          </header>

          {renderInlineResearch(entry.research, entry.researchWarning, entry.reusedResearch)}

          {entry.streaming && !entry.content ? (
            <div className="wchat-streaming-state" role="status" aria-live="polite">
              <span className="writer-activity-dot" aria-hidden="true" />
              <span>{entry.stageMessage || "正在思考并生成…"}</span>
            </div>
          ) : null}

          {entry.error ? (
            <p className="wchat-inline-error" role="alert">{entry.error}</p>
          ) : null}

          {entry.content ? (
            editing && !entry.streaming ? (
              <textarea
                aria-label="编辑回复正文"
                className="wchat-inline-editor"
                onChange={event => onEditAssistant(entry.id, event.target.value)}
                rows={Math.min(28, Math.max(8, entry.content.split("\n").length + 2))}
                spellCheck={false}
                value={entry.content}
              />
            ) : (
              <div className="wchat-assistant-body">
                {entry.content}
                {entry.streaming ? <span className="wchat-cursor" aria-hidden="true" /> : null}
              </div>
            )
          ) : null}

          {!entry.streaming && entry.content ? (
            <footer className="wchat-card-actions">
              <div className="wchat-card-actions-left">
                <button
                  className="btn small ghost"
                  onClick={() => flashCopied(entry.id, entry.content, "已复制正文")}
                  type="button"
                >
                  {copiedId === entry.id ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copiedId === entry.id ? "已复制" : "复制"}
                </button>
                <button
                  className="btn small ghost"
                  onClick={() => setEditing(current => !current)}
                  type="button"
                >
                  <PenLine size={14} aria-hidden="true" />
                  {editing ? "完成编辑" : "编辑"}
                </button>
                {unsaved ? (
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={() => onSaveAssistant(entry.id)}
                    type="button"
                  >
                    <Save size={14} aria-hidden="true" />
                    保存版本
                  </button>
                ) : null}
              </div>
              <div className="wchat-card-actions-right">
                <WriterActionMenu label="更多稿件操作" icon={<MoreHorizontal size={16} aria-hidden="true" />}>
                  {entry.research ? (
                    <button onClick={() => onOpenResearch(entry.research!)} type="button">
                      <BookOpenText size={15} aria-hidden="true" />
                      参考资料
                    </button>
                  ) : null}
                  <button disabled={busy} onClick={() => onPublishFeishu(entry.accountName, entry.content)} type="button">
                    <FileUp size={15} aria-hidden="true" />
                    发布到飞书
                  </button>
                  <button
                    disabled={busy || !entry.draft}
                    onClick={() => onOpenAssets(entry.draft, entry.content)}
                    type="button"
                  >
                    <MessageSquarePlus size={15} aria-hidden="true" />
                    生成评论 / 弹幕
                  </button>
                </WriterActionMenu>
              </div>
            </footer>
          ) : null}
        </div>
      </article>
    );
  }

  // Multi-account concurrent batch card
  const activeVariant = entry.variants.find(item => item.key === entry.activeKey) || entry.variants[0];
  const doneVariants = entry.variants.filter(item => item.status === "done" && item.content.trim());
  const activeUnsaved = Boolean(activeVariant?.draft && activeVariant.content !== activeVariant.savedContent);

  const copyAllVariants = () => {
    if (!doneVariants.length) return;
    const merged = doneVariants
      .map(item => `【${item.title}】\n\n${item.content.trim()}`)
      .join("\n\n================\n\n");
    flashCopied(`${entry.id}:all`, merged, `已复制全部 ${doneVariants.length} 篇文案`);
  };

  return (
    <article className="wchat-row wchat-row-assistant">
      <div className="wchat-assistant-card wchat-batch-card">
        <header className="wchat-batch-head">
          <div className="wchat-card-identity">
            <strong>并发出稿 · {entry.variants.length} 个账号</strong>
            {entry.streaming ? (
              <span className="wchat-context-hint">
                <span className="writer-activity-dot inline" aria-hidden="true" />
                {entry.stageMessage || `已完成 ${doneVariants.length}/${entry.variants.length}`}
              </span>
            ) : (
              <span className="wchat-context-hint">
                已完成 {doneVariants.length}/{entry.variants.length} 篇
              </span>
            )}
          </div>
          {doneVariants.length > 1 ? (
            <button
              className="btn small ghost"
              onClick={copyAllVariants}
              type="button"
            >
              {copiedId === `${entry.id}:all` ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copiedId === `${entry.id}:all` ? "已复制全部" : "复制全部"}
            </button>
          ) : null}
        </header>

        {renderInlineResearch(entry.research, entry.researchWarning)}

        {entry.variants.length > 0 ? (
          <div className="wchat-batch-tabs" role="tablist" aria-label="并发生成的账号文案">
            {entry.variants.map(variant => {
              const chars = variant.content.replace(/\s/g, "").length;
              const isSelected = activeVariant?.key === variant.key;
              return (
                <button
                  aria-selected={isSelected}
                  className={`wchat-batch-tab ${isSelected ? "active" : ""} is-${variant.status}`}
                  key={variant.key}
                  onClick={() => {
                    setEditing(false);
                    onSelectBatchTab(entry.id, variant.key);
                  }}
                  role="tab"
                  type="button"
                >
                  <span className="wchat-batch-tab-name">{variant.title}</span>
                  <small>
                    {variant.status === "streaming"
                      ? chars > 0 ? `${chars}字…` : "生成中"
                      : variant.status === "error"
                        ? "失败"
                        : `${chars}字`}
                  </small>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="wchat-streaming-state" role="status" aria-live="polite">
            <span className="writer-activity-dot" aria-hidden="true" />
            <span>{entry.stageMessage || "正在读取各账号风格卡与真实原稿…"}</span>
          </div>
        )}

        {activeVariant ? (
          <div className="wchat-batch-pane">
            {activeVariant.status === "error" ? (
              <p className="wchat-inline-error" role="alert">{activeVariant.error || "该账号生成失败"}</p>
            ) : activeVariant.content ? (
              editing && activeVariant.status === "done" ? (
                <textarea
                  aria-label={`编辑 ${activeVariant.title} 的稿件`}
                  className="wchat-inline-editor"
                  onChange={event => onEditBatchVariant(entry.id, activeVariant.key, event.target.value)}
                  rows={Math.min(28, Math.max(8, activeVariant.content.split("\n").length + 2))}
                  spellCheck={false}
                  value={activeVariant.content}
                />
              ) : (
                <div className="wchat-assistant-body">
                  {activeVariant.content}
                  {activeVariant.status === "streaming" ? <span className="wchat-cursor" aria-hidden="true" /> : null}
                </div>
              )
            ) : (
              <div className="wchat-streaming-state" role="status" aria-live="polite">
                <span className="writer-activity-dot" aria-hidden="true" />
                <span>正在以「{activeVariant.title}」的真实口吻生成…</span>
              </div>
            )}

            {activeVariant.status === "done" && activeVariant.content ? (
              <footer className="wchat-card-actions">
                <div className="wchat-card-actions-left">
                  <button
                    className="btn small ghost"
                    onClick={() => flashCopied(`${entry.id}:${activeVariant.key}`, activeVariant.content, `已复制「${activeVariant.title}」`)}
                    type="button"
                  >
                    {copiedId === `${entry.id}:${activeVariant.key}` ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    {copiedId === `${entry.id}:${activeVariant.key}` ? "已复制" : "复制当前"}
                  </button>
                  <button
                    className="btn small ghost"
                    disabled={busy}
                    onClick={() => onFocusVariantChat(activeVariant)}
                    title={`切换到「${activeVariant.title}」单账号，基于这篇继续多轮对话微调`}
                    type="button"
                  >
                    <MessageCircle size={14} aria-hidden="true" />
                    单独继续聊这篇
                  </button>
                  <button
                    className="btn small ghost"
                    onClick={() => setEditing(current => !current)}
                    type="button"
                  >
                    <PenLine size={14} aria-hidden="true" />
                    {editing ? "完成编辑" : "编辑"}
                  </button>
                  {activeUnsaved ? (
                    <button
                      className="btn small"
                      disabled={busy}
                      onClick={() => onSaveBatchVariant(entry.id, activeVariant.key)}
                      type="button"
                    >
                      <Save size={14} aria-hidden="true" />
                      保存版本
                    </button>
                  ) : null}
                </div>
                <div className="wchat-card-actions-right">
                  <WriterActionMenu label="更多稿件操作" icon={<MoreHorizontal size={16} aria-hidden="true" />}>
                    {entry.research ? (
                      <button onClick={() => onOpenResearch(entry.research!)} type="button">
                        <BookOpenText size={15} aria-hidden="true" />
                        参考资料
                      </button>
                    ) : null}
                    <button disabled={busy} onClick={() => onPublishFeishu(activeVariant.title, activeVariant.content)} type="button">
                      <FileUp size={15} aria-hidden="true" />
                      发布到飞书
                    </button>
                    <button
                      disabled={busy || !activeVariant.draft}
                      onClick={() => onOpenAssets(activeVariant.draft, activeVariant.content)}
                      type="button"
                    >
                      <MessageSquarePlus size={15} aria-hidden="true" />
                      生成评论 / 弹幕
                    </button>
                  </WriterActionMenu>
                </div>
              </footer>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
});
