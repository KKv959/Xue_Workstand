"use client";

import { Suspense, type DragEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowUp,
  CircleStop,
  Eye,
  FileText,
  Globe2,
  History,
  Paperclip,
  Plus,
  Sparkles,
  X
} from "lucide-react";
import { FeishuResultModal } from "./_components/FeishuResultModal";
import {
  WriterChatMessage,
  type WriterBatchVariantEntry,
  type WriterChatEntry
} from "./_components/WriterChatMessage";
import { WriterHistoryPanel } from "./_components/WriterHistoryPanel";
import { WriterReferencePicker } from "./_components/WriterReferencePicker";
import { WriterResearchModal } from "./_components/WriterResearchModal";
import { WriterStyleModal } from "./_components/WriterStyleModal";
import { useWriterHistory, useWriterHistoryActions } from "./_hooks/useWriterHistory";
import { useWriterReferenceDetails } from "./_hooks/useWriterReferenceDetails";
import { EmptyState } from "@/components/EmptyState";
import { useFeedback } from "@/components/FeedbackProvider";
import { invalidateLibraryOverviewCache, useLibrary } from "@/components/LibraryProvider";
import { PageHeader } from "@/components/PageHeader";
import { useRemoteStatus } from "@/components/RemoteStatusProvider";
import { WorkbenchListSkeleton } from "@/components/WorkbenchSkeleton";
import {
  getWriterHistoryDraft,
  publishFeishuDocument,
  saveDraft,
  streamWriteChat,
  streamWriteCopy,
  uploadWriterSourceFiles
} from "@/lib/client";
import { copyText } from "@/lib/copy-text";
import { buildWriterDraftHref } from "@/lib/draft-links";
import {
  DEFAULT_REWRITE_PROMPT,
  extractRewriteSourceMaterial,
  restoreWriterSourceInput,
  splitWriterSourceInput
} from "@/lib/source-extraction";
import {
  appendWriterSourceFiles,
  WRITER_SOURCE_FILE_ACCEPT
} from "@/lib/source-file-import";
import {
  draftWriteStyleReferenceInputs,
  parseWriteStyleReferenceKey,
  writeStyleReferenceKey
} from "@/lib/write-references";
import type {
  AccountDraftInput,
  AccountListItem,
  Draft,
  DraftChatMessage,
  DraftSummary,
  WriterSourceFileImport,
  WriteStyleReferenceInput
} from "@/lib/types";

const WRITER_CHAT_SESSION_KEY = "writer-chat-composer-v2";
const EMPTY_ACCOUNTS: AccountListItem[] = [];

const SINGLE_STARTERS = [
  "先基于下面素材给我 3 个最适合这个账号的切入点",
  "按这个账号的真实风格重构下面素材，不要照搬原结构",
  "先给我写 3 个不同风格的开头钩子，我挑完再展开"
];

const BATCH_STARTERS = [
  "先理解原文提炼核心信息，再用各自账号的真实风格重构文案",
  "各自找最贴合本账号受众的切入点，不要照搬原文顺序"
];

function makeId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function WriterPage() {
  return (
    <Suspense fallback={<WriterFallback />}>
      <WriterPageContent />
    </Suspense>
  );
}

function WriterPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { library, loading, refresh } = useLibrary();
  const { notify, confirm } = useFeedback();
  const remoteStatus = useRemoteStatus();

  const [styleRefs, setStyleRefs] = useState<WriteStyleReferenceInput[]>([]);
  const [entries, setEntries] = useState<WriterChatEntry[]>([]);
  const [composerText, setComposerText] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<WriterSourceFileImport[]>([]);
  const [useWebResearch, setUseWebResearch] = useState(false);
  const [batchReplyMode, setBatchReplyMode] = useState<"revise" | "new">("revise");
  const [streaming, setStreaming] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [sourceImporting, setSourceImporting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [researchModalText, setResearchModalText] = useState("");
  const [feishuResult, setFeishuResult] = useState<Awaited<ReturnType<typeof publishFeishuDocument>> | null>(null);
  const [notice, setNotice] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const entriesRef = useRef<WriterChatEntry[]>(entries);
  entriesRef.current = entries;
  const deltaFrameRef = useRef<number | null>(null);
  const pendingSingleDeltaRef = useRef<{ entryId: string; text: string } | null>(null);
  const pendingBatchDeltaRef = useRef<{ entryId: string; variants: Map<string, string> } | null>(null);
  const loadedDraftParamRef = useRef("");
  const appliedSearchParamRef = useRef("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const pinnedBottomRef = useRef(true);
  const [sessionHydrated, setSessionHydrated] = useState(false);

  const webResearchCapability = remoteStatus.status?.capabilities.webResearch;
  const webResearchAvailable = webResearchCapability?.available === true;

  useEffect(() => {
    if (webResearchCapability && !webResearchCapability.available) {
      setUseWebResearch(false);
    }
  }, [webResearchCapability]);

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(WRITER_CHAT_SESSION_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<{
          styleRefs: WriteStyleReferenceInput[];
          composerText: string;
          useWebResearch: boolean;
        }>;
        if (Array.isArray(parsed.styleRefs) && parsed.styleRefs.length) {
          setStyleRefs(parsed.styleRefs.filter(ref => ref.targetType === "account"));
        }
        if (typeof parsed.composerText === "string") setComposerText(parsed.composerText);
        if (typeof parsed.useWebResearch === "boolean") setUseWebResearch(parsed.useWebResearch);
      }
    } catch {
      window.sessionStorage.removeItem(WRITER_CHAT_SESSION_KEY);
    } finally {
      setSessionHydrated(true);
    }
  }, []);

  useEffect(() => () => {
    abortRef.current?.abort();
    if (deltaFrameRef.current !== null) cancelAnimationFrame(deltaFrameRef.current);
  }, []);

  const flushPendingStreamDeltas = useCallback(() => {
    if (deltaFrameRef.current !== null) {
      cancelAnimationFrame(deltaFrameRef.current);
      deltaFrameRef.current = null;
    }
    const single = pendingSingleDeltaRef.current;
    const batch = pendingBatchDeltaRef.current;
    pendingSingleDeltaRef.current = null;
    pendingBatchDeltaRef.current = null;
    if (!single && !batch) return;
    setEntries(current =>
      current.map(item => {
        if (single && item.id === single.entryId && item.kind === "assistant") {
          return { ...item, content: item.content + single.text };
        }
        if (batch && item.id === batch.entryId && item.kind === "batch") {
          return {
            ...item,
            variants: item.variants.map(v => {
              const delta = batch.variants.get(v.key);
              return delta ? { ...v, content: v.content + delta } : v;
            })
          };
        }
        return item;
      })
    );
  }, []);

  const scheduleStreamDeltaFlush = useCallback(() => {
    if (deltaFrameRef.current !== null) return;
    deltaFrameRef.current = requestAnimationFrame(() => {
      deltaFrameRef.current = null;
      flushPendingStreamDeltas();
    });
  }, [flushPendingStreamDeltas]);

  const queueSingleDelta = useCallback(
    (entryId: string, delta: string) => {
      const existing = pendingSingleDeltaRef.current;
      if (existing && existing.entryId === entryId) {
        existing.text += delta;
      } else {
        if (existing) flushPendingStreamDeltas();
        pendingSingleDeltaRef.current = { entryId, text: delta };
      }
      scheduleStreamDeltaFlush();
    },
    [flushPendingStreamDeltas, scheduleStreamDeltaFlush]
  );

  const queueBatchDelta = useCallback(
    (entryId: string, styleKey: string, delta: string) => {
      const existing = pendingBatchDeltaRef.current;
      if (existing && existing.entryId === entryId) {
        existing.variants.set(styleKey, (existing.variants.get(styleKey) || "") + delta);
      } else {
        if (existing) flushPendingStreamDeltas();
        pendingBatchDeltaRef.current = { entryId, variants: new Map([[styleKey, delta]]) };
      }
      scheduleStreamDeltaFlush();
    },
    [flushPendingStreamDeltas, scheduleStreamDeltaFlush]
  );

  useEffect(() => {
    if (!sessionHydrated) return;
    const timer = window.setTimeout(() => {
      try {
        window.sessionStorage.setItem(
          WRITER_CHAT_SESSION_KEY,
          JSON.stringify({ styleRefs, composerText, useWebResearch })
        );
      } catch {
        // Ignore storage quota errors silently.
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [composerText, sessionHydrated, styleRefs, useWebResearch]);

  useEffect(() => {
    if (!notice) return;
    const isError = /失败|未配置|错误|中断|不能为空/.test(notice);
    notify({ tone: isError ? "error" : "success", message: notice });
    setNotice("");
  }, [notice, notify]);

  const accounts = library?.accounts || EMPTY_ACCOUNTS;

  const selectedStyleRefs = useMemo(() => {
    const availableKeys = new Set(
      accounts.map(account =>
        writeStyleReferenceKey({ targetType: "account", platform: account.platform, accountId: account.id })
      )
    );
    const valid = styleRefs.filter(
      (ref): ref is Extract<WriteStyleReferenceInput, { targetType: "account" }> =>
        ref.targetType === "account" && availableKeys.has(writeStyleReferenceKey(ref))
    );
    if (valid.length) return valid;
    const preferred = accounts.find(account => account.styleStatus !== "not_generated") || accounts[0];
    if (preferred) {
      return [{ targetType: "account" as const, platform: preferred.platform, accountId: preferred.id }];
    }
    return [];
  }, [accounts, styleRefs]);

  const primaryStyleRef = selectedStyleRefs[0];
  const selectedAccount = useMemo(
    () =>
      primaryStyleRef
        ? accounts.find(acc => acc.id === primaryStyleRef.accountId && acc.platform === primaryStyleRef.platform) || null
        : null,
    [accounts, primaryStyleRef]
  );

  const isMultiStyle = selectedStyleRefs.length > 1;
  const { historyDrafts, historyLoading, handleDraftSaved, setDraftSummaries } = useWriterHistory(setNotice);
  const { activeStyleLoading, activeStyleError, activeTitle, styleCards } = useWriterReferenceDetails({
    accounts,
    enabled: styleOpen,
    references: selectedStyleRefs,
    setNotice
  });

  const latestDraft = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const item = entries[i];
      if (item.kind === "assistant" && item.draft) return item.draft;
      if (item.kind === "batch") {
        const active = item.variants.find(v => v.key === item.activeKey) || item.variants[0];
        if (active?.draft) return active.draft;
      }
    }
    return undefined;
  }, [entries]);

  const latestBatchEntry = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const item = entries[i];
      if (item.kind === "batch") return item;
      if (item.kind === "assistant") return undefined;
    }
    return undefined;
  }, [entries]);

  const hasUnsavedEdits = useMemo(
    () =>
      entries.some(entry => {
        if (entry.kind === "assistant") return Boolean(entry.draft && entry.content !== entry.savedContent);
        if (entry.kind === "batch") return entry.variants.some(v => Boolean(v.draft && v.content !== v.savedContent));
        return false;
      }),
    [entries]
  );

  const deferredComposerText = useDeferredValue(composerText);
  const composerDetected = useMemo(() => {
    const separated = splitWriterSourceInput(deferredComposerText);
    const extracted = extractRewriteSourceMaterial(separated.sourceText);
    return {
      supportDocumentCount: separated.supportDocumentCount,
      pendingLinkCount: extracted.pendingLinkCount
    };
  }, [deferredComposerText]);

  const scrollToBottom = useCallback((force = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (force || pinnedBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    if (streaming) scrollToBottom(false);
  }, [entries, scrollToBottom, streaming]);

  // Auto-resize composer textarea cleanly
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(220, Math.max(46, el.scrollHeight))}px`;
  }, [composerText]);

  const applyLoadedDraft = useCallback(
    (draft: Draft, batch?: Draft[]) => {
      abortRef.current?.abort();
      setStreaming(false);
      const refs = draftWriteStyleReferenceInputs(draft).filter(
        (ref): ref is Extract<WriteStyleReferenceInput, { targetType: "account" }> => ref.targetType === "account"
      );

      if (batch && batch.length > 1) {
        const batchRefs = batch.flatMap(item =>
          draftWriteStyleReferenceInputs(item).filter(
            (ref): ref is Extract<WriteStyleReferenceInput, { targetType: "account" }> => ref.targetType === "account"
          )
        );
        if (batchRefs.length) setStyleRefs(batchRefs);
        const userText = [
          draft.prompt,
          restoreWriterSourceInput({
            originalSourceInput: draft.originalSourceInput,
            sourceText: draft.input,
            supportDocLinks: draft.supportDocLinks
          })
        ]
          .filter(Boolean)
          .join("\n\n");
        const variants: WriterBatchVariantEntry[] = batch.map(item => {
          const itemRef = draftWriteStyleReferenceInputs(item).find(
            (ref): ref is Extract<WriteStyleReferenceInput, { targetType: "account" }> => ref.targetType === "account"
          );
          return {
            key: item.id,
            title: item.targetType === "project" ? item.projectName : item.accountName,
            content: item.content,
            savedContent: item.content,
            status: "done",
            draftId: item.id,
            draft: item,
            sampleCount: item.writerContext?.samples.length || 0,
            styleRef: itemRef
          };
        });
        setEntries([
          ...(userText ? [{ id: makeId("u"), kind: "user" as const, text: userText, createdAt: draft.createdAt }] : []),
          {
            id: makeId("b"),
            kind: "batch",
            activeKey: draft.id,
            research: draft.research,
            variants
          }
        ]);
        setBatchReplyMode("revise");
        return;
      }

      if (refs.length) setStyleRefs(refs);
      const accountName = draft.targetType === "project" ? draft.projectName : draft.accountName;
      if (draft.chatMessages?.length) {
        const restored: WriterChatEntry[] = draft.chatMessages.map((msg, index, arr) => {
          const isLastAssistant = msg.role === "assistant" && index === arr.length - 1;
          if (msg.role === "user") {
            return { id: makeId("u"), kind: "user", text: msg.content, createdAt: msg.createdAt };
          }
          return {
            id: makeId("a"),
            kind: "assistant",
            accountName,
            content: isLastAssistant ? draft.content : msg.content,
            savedContent: isLastAssistant ? draft.content : msg.content,
            draftId: isLastAssistant ? draft.id : undefined,
            draft: isLastAssistant ? draft : undefined,
            research: isLastAssistant ? draft.research : undefined,
            sampleTitles: isLastAssistant ? draft.writerContext?.samples.map(s => s.title) : undefined
          };
        });
        setEntries(restored);
        return;
      }

      const reconstructedUser = [
        draft.prompt,
        restoreWriterSourceInput({
          originalSourceInput: draft.originalSourceInput,
          sourceText: draft.input,
          supportDocLinks: draft.supportDocLinks
        })
      ]
        .filter(Boolean)
        .join("\n\n");
      setEntries([
        ...(reconstructedUser ? [{ id: makeId("u"), kind: "user" as const, text: reconstructedUser, createdAt: draft.createdAt }] : []),
        {
          id: makeId("a"),
          kind: "assistant",
          accountName,
          content: draft.content,
          savedContent: draft.content,
          draftId: draft.id,
          draft,
          research: draft.research,
          sampleTitles: draft.writerContext?.samples.map(s => s.title)
        }
      ]);
    },
    []
  );

  // URL hydration (?draftId=... or ?accountId=...&prompt=...&sourceText=...)
  useEffect(() => {
    let ignore = false;
    const searchKey = searchParams.toString();
    const draftId = searchParams.get("draftId");
    const nextPrompt = searchParams.get("prompt");
    const nextSourceText = searchParams.get("sourceText");
    const nextAccountId = searchParams.get("accountId");
    const nextStyleRefs = searchParams.getAll("styleRef").flatMap(value => {
      const ref = parseWriteStyleReferenceKey(value);
      return ref?.targetType === "account" ? [ref] : [];
    });

    if (draftId) {
      if (loadedDraftParamRef.current === draftId || loadedDraftParamRef.current === `loading:${draftId}`) return;
      loadedDraftParamRef.current = `loading:${draftId}`;
      getWriterHistoryDraft(draftId)
        .then(({ draft, batch }) => {
          if (ignore) return;
          loadedDraftParamRef.current = draft.id;
          applyLoadedDraft(draft, batch);
          if (draft.targetType === "project") {
            setNotice("项目写作已移除，历史稿件可查看和手动保存。");
          }
        })
        .catch(error => {
          if (ignore) return;
          loadedDraftParamRef.current = "";
          setNotice(error instanceof Error ? error.message : "读取历史稿件失败");
        });
      return () => {
        ignore = true;
        if (loadedDraftParamRef.current === `loading:${draftId}`) loadedDraftParamRef.current = "";
      };
    }

    if (!draftId) loadedDraftParamRef.current = "";
    if (appliedSearchParamRef.current === searchKey) return;
    if (!nextStyleRefs.length && !nextAccountId && nextPrompt === null && nextSourceText === null) {
      appliedSearchParamRef.current = searchKey;
      return;
    }

    if (nextStyleRefs.length) {
      setStyleRefs(nextStyleRefs);
    } else if (nextAccountId) {
      const platform = nextAccountId.split(":")[0];
      if (platform === "bilibili" || platform === "douyin") {
        setStyleRefs([{ targetType: "account", platform, accountId: nextAccountId }]);
      }
    }
    const mergedComposer = [nextPrompt?.trim(), nextSourceText?.trim()].filter(Boolean).join("\n\n");
    if (mergedComposer) setComposerText(mergedComposer);
    appliedSearchParamRef.current = searchKey;
  }, [applyLoadedDraft, searchParams]);

  const handleStartNewChat = useCallback(async () => {
    if (streaming) {
      abortRef.current?.abort();
      setStreaming(false);
    }
    if (hasUnsavedEdits) {
      const accepted = await confirm({
        title: "开启新对话",
        body: "当前有尚未保存的手动修改。开启新对话会放弃未保存的改动（已生成的历史版本不受影响），继续吗？",
        confirmLabel: "开启新对话",
        tone: "primary"
      });
      if (!accepted) return;
    }
    loadedDraftParamRef.current = "";
    appliedSearchParamRef.current = "";
    setEntries([]);
    setComposerText("");
    setAttachedFiles([]);
    setBatchReplyMode("revise");
    setHistoryOpen(false);
    router.replace("/writer", { scroll: false });
    composerRef.current?.focus();
  }, [confirm, hasUnsavedEdits, router, streaming]);

  const { handleSelectHistoryDraft, handleDeleteHistoryDraft, handleDeleteHistoryDrafts } = useWriterHistoryActions({
    historyDrafts,
    setDraftSummaries,
    lastDraftId: latestDraft?.id || "",
    loadedDraftParamRef,
    applyLoadedDraft,
    onClearCurrent: () => {
      loadedDraftParamRef.current = "";
      setEntries([]);
      router.replace("/writer", { scroll: false });
    },
    setNotice,
    refresh
  });

  const handleOpenHistoryDraft = useCallback(
    async (draft: DraftSummary) => {
      if (streaming) return false;
      await handleSelectHistoryDraft(draft);
      return true;
    },
    [handleSelectHistoryDraft, streaming]
  );

  const handleImportFiles = useCallback(
    async (files: File[]) => {
      if (!files.length || sourceImporting) return;
      setSourceImporting(true);
      try {
        const result = await uploadWriterSourceFiles(files);
        setAttachedFiles(current => [...current, ...result.files]);
        const truncatedCount = result.files.filter(f => f.truncated).length;
        notify({
          tone: "success",
          message: `已添加 ${result.files.length} 个文件${truncatedCount ? `（${truncatedCount} 个过长已截取）` : ""}`
        });
      } catch (error) {
        notify({ tone: "error", message: error instanceof Error ? error.message : "导入文件失败" });
      } finally {
        setSourceImporting(false);
        setDragActive(false);
        dragDepthRef.current = 0;
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [notify, sourceImporting]
  );

  const handleDragEnter = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (sourceImporting || !event.dataTransfer.types.includes("Files")) return;
      dragDepthRef.current += 1;
      setDragActive(true);
    },
    [sourceImporting]
  );

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (!dragDepthRef.current) setDragActive(false);
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragActive(false);
      if (sourceImporting) return;
      void handleImportFiles(Array.from(event.dataTransfer.files));
    },
    [handleImportFiles, sourceImporting]
  );

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setEntries(current =>
      current.map(entry => {
        if (entry.kind === "assistant" && entry.streaming) {
          return { ...entry, streaming: false, stageMessage: undefined, error: entry.content ? undefined : "已停止生成" };
        }
        if (entry.kind === "batch" && entry.streaming) {
          return {
            ...entry,
            streaming: false,
            stageMessage: undefined,
            variants: entry.variants.map(v =>
              v.status === "streaming" ? { ...v, status: v.content ? "done" : "error", error: v.content ? undefined : "已停止" } : v
            )
          };
        }
        return entry;
      })
    );
  }, []);

  const handleSend = useCallback(
    async (overrideText?: string) => {
      const rawText = (overrideText ?? composerText).trim();
      const filesForTurn = attachedFiles;
      if ((!rawText && !filesForTurn.length) || streaming || !selectedStyleRefs.length) return;

      const userDisplayText = rawText || `请基于附件（${filesForTurn.map(f => f.name).join("、")}）按当前账号风格创作文案。`;
      const filesSourceBlock = filesForTurn.length ? appendWriterSourceFiles("", filesForTurn) : "";
      const webForTurn = useWebResearch && webResearchAvailable;

      const userEntry: WriterChatEntry = {
        id: makeId("u"),
        kind: "user",
        text: userDisplayText,
        files: filesForTurn.length ? filesForTurn.map(f => ({ title: f.name, chars: f.text.length })) : undefined,
        webResearch: webForTurn || undefined,
        createdAt: new Date().toISOString()
      };

      const controller = new AbortController();
      abortRef.current = controller;
      setStreaming(true);
      setComposerText("");
      setAttachedFiles([]);
      pinnedBottomRef.current = true;

      // Case 1: Single-account true multi-turn chat
      if (!isMultiStyle) {
        const accountRef = selectedStyleRefs[0];
        const accountLabel = selectedAccount?.name || accountRef.accountId;
        const assistantId = makeId("a");
        const assistantPlaceholder: WriterChatEntry = {
          id: assistantId,
          kind: "assistant",
          accountName: accountLabel,
          content: "",
          savedContent: "",
          streaming: true,
          stageMessage: "正在载入风格卡与博主原稿…"
        };

        const priorTurns: DraftChatMessage[] = entries.flatMap<DraftChatMessage>(item => {
          if (item.kind === "user") return [{ role: "user" as const, content: item.text }];
          if (item.kind === "assistant" && item.content.trim()) return [{ role: "assistant" as const, content: item.content }];
          if (item.kind === "batch") {
            const active = item.variants.find(v => v.key === item.activeKey) || item.variants[0];
            if (active?.content.trim()) return [{ role: "assistant" as const, content: active.content }];
          }
          return [];
        });

        const nextMessages = [...priorTurns, { role: "user" as const, content: userDisplayText }];
        const parentDraftId = latestDraft?.targetType !== "project" && latestDraft?.accountId === accountRef.accountId
          ? latestDraft.id
          : undefined;

        setEntries(current => [...current, userEntry, assistantPlaceholder]);
        requestAnimationFrame(() => scrollToBottom(true));

        try {
          await streamWriteChat(
            {
              styleRef: accountRef,
              messages: nextMessages,
              useWebResearch: webForTurn,
              parentDraftId,
              sourceText: filesSourceBlock || undefined,
              save: true
            },
            {
              signal: controller.signal,
              onStage(stage) {
                setEntries(current =>
                  current.map(item =>
                    item.id === assistantId && item.kind === "assistant"
                      ? { ...item, stageMessage: stage.message }
                      : item
                  )
                );
              },
              onContext(context) {
                setEntries(current =>
                  current.map(item =>
                    item.id === assistantId && item.kind === "assistant"
                      ? {
                          ...item,
                          accountName: context.accountName || item.accountName,
                          sampleTitles: context.sampleTitles,
                          lengthProfile: context.lengthProfile,
                          research: context.research || item.research,
                          researchWarning: context.researchWarning || item.researchWarning,
                          reusedResearch: context.reusedResearch ?? item.reusedResearch
                        }
                      : item
                  )
                );
              },
              onDelta(delta) {
                queueSingleDelta(assistantId, delta);
              },
              onResult(result) {
                flushPendingStreamDeltas();
                setEntries(current =>
                  current.map(item =>
                    item.id === assistantId && item.kind === "assistant"
                      ? {
                          ...item,
                          content: result.content,
                          savedContent: result.draft ? result.content : item.savedContent,
                          streaming: false,
                          stageMessage: undefined,
                          draftId: result.draft?.id,
                          draft: result.draft,
                          usedModel: result.usedModel,
                          research: result.research || item.research,
                          researchWarning: result.researchWarning || item.researchWarning,
                          reusedResearch: result.reusedResearch ?? item.reusedResearch,
                          sampleTitles: result.sampleTitles || item.sampleTitles,
                          lengthProfile: result.lengthProfile ?? item.lengthProfile
                        }
                      : item
                  )
                );
                if (result.draft) {
                  loadedDraftParamRef.current = result.draft.id;
                  handleDraftSaved(result.draft);
                  router.replace(buildWriterDraftHref(result.draft), { scroll: false });
                  invalidateLibraryOverviewCache();
                }
              }
            }
          );
        } catch (error) {
          if (!controller.signal.aborted) {
            const msg = error instanceof Error ? error.message : "生成失败，请重试。";
            setEntries(current =>
              current.map(item =>
                item.id === assistantId && item.kind === "assistant"
                  ? { ...item, streaming: false, stageMessage: undefined, error: msg }
                  : item
              )
            );
          }
        } finally {
          if (abortRef.current === controller) abortRef.current = null;
          setStreaming(false);
        }
        return;
      }

      // Case 2: Multi-account concurrent generation OR concurrent batch revision
      const batchId = makeId("b");
      const canBatchRevise =
        batchReplyMode === "revise" &&
        !filesForTurn.length &&
        Boolean(latestBatchEntry?.variants.some(v => v.status === "done" && v.draftId && v.content.trim()));

      if (canBatchRevise && latestBatchEntry) {
        const targets = latestBatchEntry.variants
          .filter(v => v.status === "done" && v.draftId && v.content.trim())
          .map(v => ({ parentDraftId: v.draftId!, currentContent: v.content, title: v.title, styleRef: v.styleRef }));

        const batchPlaceholder: WriterChatEntry = {
          id: batchId,
          kind: "batch",
          streaming: true,
          stageMessage: `正在并发修改 ${targets.length} 篇稿件…`,
          activeKey: targets[0]?.parentDraftId || "",
          variants: targets.map(t => ({
            key: t.parentDraftId,
            title: t.title,
            content: "",
            savedContent: "",
            status: "streaming",
            styleRef: t.styleRef
          }))
        };

        setEntries(current => [...current, userEntry, batchPlaceholder]);
        requestAnimationFrame(() => scrollToBottom(true));

        try {
          await streamWriteCopy(
            {
              action: "revise",
              targetType: "account",
              mode: "rewrite",
              prompt: userDisplayText,
              save: true,
              parentDraftId: targets[0].parentDraftId,
              currentContent: targets[0].currentContent,
              revisionInstruction: userDisplayText,
              revisionScope: "full",
              revisionTargets: targets.map(t => ({ parentDraftId: t.parentDraftId, currentContent: t.currentContent }))
            },
            {
              signal: controller.signal,
              onStage(stage) {
                setEntries(current =>
                  current.map(item =>
                    item.id === batchId && item.kind === "batch" ? { ...item, stageMessage: stage.message } : item
                  )
                );
              },
              onVariantDelta(styleKey, delta) {
                queueBatchDelta(batchId, styleKey, delta);
              },
              onVariantDone(styleKey, variantResult) {
                flushPendingStreamDeltas();
                if (variantResult.draft) handleDraftSaved(variantResult.draft);
                setEntries(current =>
                  current.map(item =>
                    item.id === batchId && item.kind === "batch"
                      ? {
                          ...item,
                          variants: item.variants.map(v =>
                            v.key === styleKey
                              ? {
                                  ...v,
                                  content: variantResult.content,
                                  savedContent: variantResult.draft ? variantResult.content : v.savedContent,
                                  status: "done",
                                  draftId: variantResult.draft?.id,
                                  draft: variantResult.draft
                                }
                              : v
                          )
                        }
                      : item
                  )
                );
              },
              onVariantError(styleKey, failure) {
                setEntries(current =>
                  current.map(item =>
                    item.id === batchId && item.kind === "batch"
                      ? {
                          ...item,
                          variants: item.variants.map(v =>
                            v.key === styleKey ? { ...v, status: "error", error: failure.error } : v
                          )
                        }
                      : item
                  )
                );
              },
              onResult() {
                flushPendingStreamDeltas();
                setEntries(current =>
                  current.map(item =>
                    item.id === batchId && item.kind === "batch"
                      ? { ...item, streaming: false, stageMessage: undefined }
                      : item
                  )
                );
                invalidateLibraryOverviewCache();
              }
            }
          );
        } catch (error) {
          if (!controller.signal.aborted) {
            setNotice(error instanceof Error ? error.message : "批量修改失败，请重试。");
            setEntries(current =>
              current.map(item =>
                item.id === batchId && item.kind === "batch"
                  ? { ...item, streaming: false, stageMessage: undefined }
                  : item
              )
            );
          }
        } finally {
          if (abortRef.current === controller) abortRef.current = null;
          setStreaming(false);
        }
        return;
      }

      // Fresh multi-account concurrent generation
      const combinedSource = [filesSourceBlock, rawText].filter(Boolean).join("\n\n");
      const separated = splitWriterSourceInput(combinedSource);
      const extraction = extractRewriteSourceMaterial(separated.sourceText);
      const looksLikeRewrite =
        filesForTurn.length > 0 ||
        Boolean(separated.supportDocLinks) ||
        extraction.linkCount > 0 ||
        rawText.length >= 160;
      const effectiveMode = looksLikeRewrite ? "rewrite" : "topic";

      const initialVariants: WriterBatchVariantEntry[] = selectedStyleRefs.map(ref => {
        const key = writeStyleReferenceKey(ref);
        const acc = accounts.find(item => item.id === ref.accountId && item.platform === ref.platform);
        return {
          key,
          title: acc?.name || ref.accountId,
          content: "",
          savedContent: "",
          status: "streaming",
          styleRef: ref
        };
      });

      const batchPlaceholder: WriterChatEntry = {
        id: batchId,
        kind: "batch",
        streaming: true,
        stageMessage: `正在为 ${selectedStyleRefs.length} 个账号载入风格卡与真实原稿…`,
        activeKey: initialVariants[0]?.key || "",
        variants: initialVariants
      };

      setEntries(current => [...current, userEntry, batchPlaceholder]);
      requestAnimationFrame(() => scrollToBottom(true));

      try {
        await streamWriteCopy(
          {
            action: "create",
            targetType: "account",
            platform: selectedStyleRefs[0].platform,
            accountId: selectedStyleRefs[0].accountId,
            styleRefs: selectedStyleRefs,
            mode: effectiveMode,
            prompt: effectiveMode === "rewrite" ? DEFAULT_REWRITE_PROMPT : rawText,
            originalSourceInput: effectiveMode === "rewrite" ? combinedSource : undefined,
            sourceText: effectiveMode === "rewrite" ? separated.sourceText : undefined,
            supportDocLinks: separated.supportDocLinks || undefined,
            save: true,
            useWebResearch: webForTurn
          },
          {
            signal: controller.signal,
            onStage(stage) {
              setEntries(current =>
                current.map(item =>
                  item.id === batchId && item.kind === "batch" ? { ...item, stageMessage: stage.message } : item
                )
              );
            },
            onResearch(research, warning) {
              setEntries(current =>
                current.map(item =>
                  item.id === batchId && item.kind === "batch"
                    ? { ...item, research: research || item.research, researchWarning: warning || item.researchWarning }
                    : item
                )
              );
            },
            onBatchStart({ variants, preparationFailures }) {
              setEntries(current =>
                current.map(item => {
                  if (item.id !== batchId || item.kind !== "batch") return item;
                  const nextVariants: WriterBatchVariantEntry[] = [
                    ...variants.map(v => {
                      const existing = item.variants.find(e => e.key === v.styleKey);
                      return {
                        key: v.styleKey,
                        title: v.styleTitle,
                        content: existing?.content || "",
                        savedContent: existing?.savedContent || "",
                        status: "streaming" as const,
                        sampleCount: v.sampleCount,
                        styleRef: existing?.styleRef
                      };
                    }),
                    ...preparationFailures.map(f => ({
                      key: f.styleKey,
                      title: f.styleTitle,
                      content: "",
                      savedContent: "",
                      status: "error" as const,
                      error: f.error
                    }))
                  ];
                  return {
                    ...item,
                    activeKey: nextVariants.some(v => v.key === item.activeKey) ? item.activeKey : nextVariants[0]?.key || "",
                    variants: nextVariants
                  };
                })
              );
            },
            onVariantDelta(styleKey, delta) {
              queueBatchDelta(batchId, styleKey, delta);
            },
            onVariantDone(styleKey, variantResult) {
              flushPendingStreamDeltas();
              if (variantResult.draft) handleDraftSaved(variantResult.draft);
              setEntries(current =>
                current.map(item =>
                  item.id === batchId && item.kind === "batch"
                    ? {
                        ...item,
                        research: variantResult.research || item.research,
                        variants: item.variants.map(v =>
                          v.key === styleKey
                            ? {
                                ...v,
                                content: variantResult.content,
                                savedContent: variantResult.draft ? variantResult.content : v.savedContent,
                                status: "done",
                                draftId: variantResult.draft?.id,
                                draft: variantResult.draft,
                                styleRef:
                                  variantResult.styleReference.targetType === "account"
                                    ? {
                                        targetType: "account",
                                        platform: variantResult.styleReference.platform,
                                        accountId: variantResult.styleReference.accountId
                                      }
                                    : v.styleRef
                              }
                            : v
                        )
                      }
                    : item
                )
              );
            },
            onVariantError(styleKey, failure) {
              setEntries(current =>
                current.map(item =>
                  item.id === batchId && item.kind === "batch"
                    ? {
                        ...item,
                        variants: item.variants.map(v =>
                          v.key === styleKey ? { ...v, status: "error", error: failure.error } : v
                        )
                      }
                    : item
                )
              );
            },
            onResult(finalResult) {
              flushPendingStreamDeltas();
              setEntries(current =>
                current.map(item =>
                  item.id === batchId && item.kind === "batch"
                    ? { ...item, streaming: false, stageMessage: undefined, research: finalResult.research || item.research }
                    : item
                )
              );
              setBatchReplyMode("revise");
              invalidateLibraryOverviewCache();
            }
          }
        );
      } catch (error) {
        if (!controller.signal.aborted) {
          setNotice(error instanceof Error ? error.message : "并发出稿失败，请重试。");
          setEntries(current =>
            current.map(item =>
              item.id === batchId && item.kind === "batch"
                ? {
                    ...item,
                    streaming: false,
                    stageMessage: undefined,
                    variants: item.variants.map(v =>
                      v.status === "streaming" ? { ...v, status: "error", error: error instanceof Error ? error.message : "生成失败" } : v
                    )
                  }
                : item
            )
          );
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setStreaming(false);
      }
    },
    [
      accounts,
      attachedFiles,
      batchReplyMode,
      composerText,
      entries,
      flushPendingStreamDeltas,
      handleDraftSaved,
      isMultiStyle,
      latestBatchEntry,
      latestDraft,
      queueBatchDelta,
      queueSingleDelta,
      router,
      scrollToBottom,
      selectedAccount,
      selectedStyleRefs,
      streaming,
      useWebResearch,
      webResearchAvailable
    ]
  );

  const handleCopyText = useCallback(
    async (text: string, label = "已复制到剪贴板") => {
      try {
        await copyText(text);
        notify({ tone: "success", message: label });
      } catch {
        notify({ tone: "error", message: "复制失败，请手动选中复制。" });
      }
    },
    [notify]
  );

  const saveEditedDraft = useCallback(
    async (draft: Draft, content: string): Promise<Draft | null> => {
      if (draft.targetType === "project") return null;
      setBusyAction("save");
      try {
        const saved = await saveDraft({
          targetType: "account",
          platform: draft.platform,
          accountId: draft.accountId,
          accountName: draft.accountName,
          title: draft.title,
          mode: draft.mode,
          prompt: draft.prompt,
          originalSourceInput: draft.originalSourceInput,
          input: draft.input,
          supportDocLinks: draft.supportDocLinks,
          brief: draft.brief,
          research: draft.research,
          sourceDigest: draft.sourceDigest,
          writerContext: draft.writerContext,
          chatMessages: draft.chatMessages,
          styleRefs: draft.styleRefs,
          styleRef: draft.styleRef,
          content,
          version: {
            sessionId: draft.version?.sessionId || draft.id,
            batchId: draft.version?.batchId,
            parentDraftId: draft.id,
            revision: (draft.version?.revision || 1) + 1,
            instruction: "手动编辑",
            contextFingerprint: draft.version?.contextFingerprint || `manual-${draft.id}`,
            promptVersion: draft.version?.promptVersion || "writer-chat-v1",
            origin: "manual_edit"
          }
        } as AccountDraftInput);
        handleDraftSaved(saved);
        invalidateLibraryOverviewCache();
        notify({ tone: "success", message: `已保存为 V${saved.version?.revision || 1}` });
        return saved;
      } catch (error) {
        notify({ tone: "error", message: error instanceof Error ? error.message : "保存失败，请重试。" });
        return null;
      } finally {
        setBusyAction("");
      }
    },
    [handleDraftSaved, notify]
  );

  const handleEditAssistant = useCallback((entryId: string, nextContent: string) => {
    setEntries(current =>
      current.map(item => (item.id === entryId && item.kind === "assistant" ? { ...item, content: nextContent } : item))
    );
  }, []);

  const handleSaveAssistant = useCallback(
    async (entryId: string) => {
      const target = entriesRef.current.find(item => item.id === entryId && item.kind === "assistant");
      if (!target || target.kind !== "assistant" || !target.draft) return;
      const saved = await saveEditedDraft(target.draft, target.content);
      if (!saved) return;
      setEntries(current =>
        current.map(item =>
          item.id === entryId && item.kind === "assistant"
            ? { ...item, draft: saved, draftId: saved.id, savedContent: saved.content }
            : item
        )
      );
    },
    [saveEditedDraft]
  );

  const handleSelectBatchTab = useCallback((entryId: string, variantKey: string) => {
    setEntries(current =>
      current.map(item => (item.id === entryId && item.kind === "batch" ? { ...item, activeKey: variantKey } : item))
    );
  }, []);

  const handleEditBatchVariant = useCallback((entryId: string, variantKey: string, nextContent: string) => {
    setEntries(current =>
      current.map(item =>
        item.id === entryId && item.kind === "batch"
          ? {
              ...item,
              variants: item.variants.map(v => (v.key === variantKey ? { ...v, content: nextContent } : v))
            }
          : item
      )
    );
  }, []);

  const handleSaveBatchVariant = useCallback(
    async (entryId: string, variantKey: string) => {
      const target = entriesRef.current.find(item => item.id === entryId && item.kind === "batch");
      if (!target || target.kind !== "batch") return;
      const variant = target.variants.find(v => v.key === variantKey);
      if (!variant?.draft) return;
      const saved = await saveEditedDraft(variant.draft, variant.content);
      if (!saved) return;
      setEntries(current =>
        current.map(item =>
          item.id === entryId && item.kind === "batch"
            ? {
                ...item,
                variants: item.variants.map(v =>
                  v.key === variantKey ? { ...v, draft: saved, draftId: saved.id, savedContent: saved.content } : v
                )
              }
            : item
        )
      );
    },
    [saveEditedDraft]
  );

  const handleFocusVariantChat = useCallback(
    (variant: WriterBatchVariantEntry) => {
      if (variant.styleRef && variant.styleRef.targetType === "account") {
        setStyleRefs([variant.styleRef]);
      } else if (variant.draft && variant.draft.targetType !== "project") {
        setStyleRefs([
          { targetType: "account", platform: variant.draft.platform, accountId: variant.draft.accountId }
        ]);
      }
      if (variant.draft) {
        loadedDraftParamRef.current = variant.draft.id;
        router.replace(buildWriterDraftHref(variant.draft), { scroll: false });
      }
      notify({ tone: "success", message: `已切到「${variant.title}」单账号对话，直接输入修改意见即可继续聊。` });
      composerRef.current?.focus();
    },
    [notify, router]
  );

  const handlePublishFeishu = useCallback(
    async (title: string, content: string) => {
      if (!content.trim() || busyAction) return;
      setBusyAction("feishu");
      try {
        const result = await publishFeishuDocument({
          title: `${title || "文案"} - 对话写作`,
          content
        });
        setFeishuResult(result);
        notify({ tone: "success", message: "已发布到飞书文档" });
      } catch (error) {
        notify({ tone: "error", message: error instanceof Error ? error.message : "发布到飞书失败" });
      } finally {
        setBusyAction("");
      }
    },
    [busyAction, notify]
  );

  const handleOpenAssets = useCallback(
    async (draft: Draft | undefined, content: string) => {
      if (!draft) return;
      let targetId = draft.id;
      if (content !== draft.content && draft.targetType !== "project") {
        const saved = await saveEditedDraft(draft, content);
        if (saved) targetId = saved.id;
      }
      router.push(`/assets?draftId=${encodeURIComponent(targetId)}`);
    },
    [router, saveEditedDraft]
  );

  if (!loading && !historyLoading && !accounts.length && !historyDrafts.length && !searchParams.get("draftId")) {
    return (
      <div className="page writer-page">
        <PageHeader title="对话写作" subtitle="需要至少一个账号风格作为引用。" />
        <EmptyState
          title="还没有可参考的账号风格"
          body="先在账号库采集一个账号并生成风格卡，再来这里对话写作。"
          action={{ href: "/library", label: "去账号库" }}
        />
      </div>
    );
  }

  const canSend = Boolean((composerText.trim() || attachedFiles.length) && selectedStyleRefs.length && !streaming && !sourceImporting);
  const starters = isMultiStyle ? BATCH_STARTERS : SINGLE_STARTERS;

  return (
    <div
      className="page writer-page writer-chat-shell"
      data-unsaved-changes={hasUnsavedEdits ? "true" : undefined}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={event => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={handleDrop}
    >
      <h1 className="sr-only">对话写作</h1>

      {dragActive ? (
        <div className="wchat-drop-overlay" aria-hidden="true">
          <Paperclip size={24} />
          <strong>松开即可添加到当前对话</strong>
          <span>支持 TXT、Markdown、DOCX、PDF、字幕、CSV、JSON</span>
        </div>
      ) : null}

      <header className="wchat-topbar">
        <div className="wchat-topbar-left">
          <WriterReferencePicker
            accounts={accounts}
            disabled={loading || streaming}
            onChange={refs => {
              setStyleRefs(refs);
              if (refs.length > 1 && latestBatchEntry) setBatchReplyMode("new");
            }}
            references={selectedStyleRefs}
          />
          <button
            aria-label={`查看${activeTitle || "当前账号"}风格卡`}
            className="btn ghost icon-only writer-style-trigger"
            aria-busy={activeStyleLoading}
            disabled={!selectedStyleRefs.length}
            onClick={() => setStyleOpen(true)}
            title="查看风格卡与长期偏好"
            type="button"
          >
            <Eye size={16} aria-hidden="true" />
          </button>
          {!isMultiStyle && selectedAccount ? (
            <span className="wchat-account-meta">
              {selectedAccount.transcriptCount > 0 ? `自动参考 ${Math.min(3, selectedAccount.transcriptCount)} 篇原稿` : "仅使用风格卡"}
            </span>
          ) : isMultiStyle ? (
            <span className="wchat-account-meta">并发独立生成 {selectedStyleRefs.length} 篇</span>
          ) : null}
          {activeStyleError ? <span className="wchat-topbar-error">风格卡读取异常</span> : null}
        </div>

        <div className="wchat-topbar-right">
          <button
            className="btn ghost compact"
            disabled={streaming}
            onClick={() => setHistoryOpen(true)}
            type="button"
            aria-haspopup="dialog"
          >
            <History size={15} aria-hidden="true" />
            历史
          </button>
          <button
            className="btn compact"
            onClick={() => void handleStartNewChat()}
            type="button"
          >
            <Plus size={15} aria-hidden="true" />
            新对话
          </button>
        </div>
      </header>

      <div
        className="wchat-stream"
        ref={scrollRef}
        onScroll={event => {
          const el = event.currentTarget;
          pinnedBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
        }}
      >
        <div className="wchat-stream-inner">
          {!entries.length ? (
            <section className="wchat-empty">
              <div className="wchat-empty-icon" aria-hidden="true">
                <Sparkles size={20} />
              </div>
              <h2>
                {isMultiStyle
                  ? `并发按 ${selectedStyleRefs.length} 个账号风格出稿`
                  : `与「${selectedAccount?.name || "所选账号"}」对话写作`}
              </h2>
              <p>
                {isMultiStyle
                  ? "每个账号都会独立载入自己的风格卡、典型篇幅与真实原稿样本。谁先写完谁先可看可复制，之后可点任一篇继续单聊。"
                  : "已载入该账号的风格卡与真实原稿样本。可以像普通 AI 对话一样先聊切入点、要几个开头，也可以直接贴素材/链接出稿并多轮连续改。"}
              </p>
              <div className="wchat-starters">
                {starters.map(starter => (
                  <button
                    className="wchat-starter-chip"
                    key={starter}
                    onClick={() => {
                      setComposerText(current => (current.trim() ? `${starter}\n\n${current}` : `${starter}\n\n`));
                      composerRef.current?.focus();
                    }}
                    type="button"
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </section>
          ) : (
            entries.map(entry => (
              <WriterChatMessage
                busy={streaming || Boolean(busyAction)}
                entry={entry}
                key={entry.id}
                onCopyText={handleCopyText}
                onEditAssistant={handleEditAssistant}
                onEditBatchVariant={handleEditBatchVariant}
                onFocusVariantChat={handleFocusVariantChat}
                onOpenAssets={handleOpenAssets}
                onOpenResearch={setResearchModalText}
                onPublishFeishu={handlePublishFeishu}
                onSaveAssistant={handleSaveAssistant}
                onSaveBatchVariant={handleSaveBatchVariant}
                onSelectBatchTab={handleSelectBatchTab}
              />
            ))
          )}
        </div>
      </div>

      <footer className="wchat-composer-wrap">
        <div className="wchat-composer">
          {attachedFiles.length || composerDetected.pendingLinkCount || composerDetected.supportDocumentCount ? (
            <div className="wchat-composer-attachments" aria-live="polite">
              {attachedFiles.map((file, index) => (
                <span className="wchat-file-chip" key={`${index}:${file.name}`}>
                  <FileText size={13} aria-hidden="true" />
                  <span>{file.name}</span>
                  <small>{file.text.length.toLocaleString()}字</small>
                  <button
                    aria-label={`移除 ${file.name}`}
                    onClick={() => setAttachedFiles(current => current.filter((_, i) => i !== index))}
                    type="button"
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              ))}
              {composerDetected.pendingLinkCount ? (
                <span className="status-pill pending">{composerDetected.pendingLinkCount} 个视频链接（发送时自动转写）</span>
              ) : null}
              {composerDetected.supportDocumentCount ? (
                <span className="status-pill done">{composerDetected.supportDocumentCount} 份支持文档</span>
              ) : null}
            </div>
          ) : null}

          <textarea
            aria-label="输入写作要求、素材或对话内容"
            className="wchat-composer-input"
            disabled={streaming}
            onChange={event => setComposerText(event.target.value)}
            onKeyDown={event => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && canSend) {
                event.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              isMultiStyle
                ? latestBatchEntry && batchReplyMode === "revise"
                  ? "输入本轮批量修改意见（例如：开头更直接，去掉结尾总结）…  ⌘/Ctrl + Enter 发送"
                  : `贴入素材、视频链接或写作要求，并发生成 ${selectedStyleRefs.length} 篇独立文案…  ⌘/Ctrl + Enter 发送`
                : entries.length
                  ? "继续对话或提修改意见（例如：第2个角度展开写 / 开头再狠一点 / 删掉第三段）…  ⌘/Ctrl + Enter"
                  : "直接聊选题、贴素材/视频/飞书链接，或拖入文件…  ⌘/Ctrl + Enter 发送"
            }
            ref={composerRef}
            rows={2}
            value={composerText}
          />

          <div className="wchat-composer-bar">
            <div className="wchat-composer-tools">
              <button
                aria-busy={sourceImporting}
                className="btn small ghost"
                disabled={streaming || sourceImporting}
                onClick={() => fileInputRef.current?.click()}
                title="添加素材文件（TXT / MD / DOCX / PDF / 字幕 / CSV / JSON）"
                type="button"
              >
                <Paperclip size={14} aria-hidden="true" />
                {sourceImporting ? "导入中…" : "文件"}
              </button>
              <input
                accept={WRITER_SOURCE_FILE_ACCEPT}
                aria-label="选择素材文件"
                className="writer-source-file-input"
                disabled={streaming || sourceImporting}
                multiple
                onChange={event => void handleImportFiles(Array.from(event.target.files || []))}
                ref={fileInputRef}
                type="file"
              />
              <button
                aria-pressed={useWebResearch}
                className={`btn small icon-toggle ${useWebResearch ? "active" : ""}`}
                disabled={!webResearchAvailable || streaming}
                onClick={() => setUseWebResearch(v => !v)}
                title={
                  webResearchCapability
                    ? webResearchCapability.available
                      ? `本轮联网补充资料${webResearchCapability.model ? ` · ${webResearchCapability.model}` : ""}`
                      : webResearchCapability.reason
                    : "正在检查联网能力"
                }
                type="button"
              >
                <Globe2 size={14} aria-hidden="true" />
                {useWebResearch ? "已联网" : "联网"}
              </button>

              {isMultiStyle && latestBatchEntry ? (
                <div className="wchat-batch-mode-toggle" role="group" aria-label="多账号回复方式">
                  <button
                    className={batchReplyMode === "revise" ? "active" : ""}
                    onClick={() => setBatchReplyMode("revise")}
                    type="button"
                  >
                    修改本批
                  </button>
                  <button
                    className={batchReplyMode === "new" ? "active" : ""}
                    onClick={() => setBatchReplyMode("new")}
                    type="button"
                  >
                    新素材重生成
                  </button>
                </div>
              ) : null}
            </div>

            <div className="wchat-composer-submit">
              {streaming ? (
                <button className="btn small" onClick={handleStop} type="button">
                  <CircleStop size={15} aria-hidden="true" />
                  停止
                </button>
              ) : (
                <button
                  aria-label="发送"
                  className="btn primary wchat-send-btn"
                  disabled={!canSend}
                  onClick={() => void handleSend()}
                  title="⌘ / Ctrl + Enter 发送"
                  type="button"
                >
                  <span>{isMultiStyle ? (latestBatchEntry && batchReplyMode === "revise" ? "批量修改" : `并发生成 ${selectedStyleRefs.length} 篇`) : "发送"}</span>
                  <ArrowUp size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>
      </footer>

      {historyOpen ? (
        <WriterHistoryPanel
          drafts={historyDrafts}
          loading={historyLoading}
          onClose={() => setHistoryOpen(false)}
          onDeleteDraft={handleDeleteHistoryDraft}
          onDeleteDrafts={handleDeleteHistoryDrafts}
          onSelectDraft={handleOpenHistoryDraft}
          selectedDraftId={latestDraft?.id || ""}
        />
      ) : null}

      {styleOpen ? (
        <WriterStyleModal
          activeDraftId={latestDraft?.targetType !== "project" ? latestDraft?.id : undefined}
          activeTitle={activeTitle}
          onClose={() => setStyleOpen(false)}
          onPreferenceSaved={refresh}
          styleCards={styleCards}
        />
      ) : null}

      {researchModalText ? (
        <WriterResearchModal onClose={() => setResearchModalText("")} text={researchModalText} />
      ) : null}

      {feishuResult ? (
        <FeishuResultModal onClose={() => setFeishuResult(null)} result={feishuResult} />
      ) : null}
    </div>
  );
}

function WriterFallback() {
  return (
    <div className="page writer-page">
      <WorkbenchListSkeleton rows={4} />
    </div>
  );
}
