import { z } from "zod";
import {
  prepareWriteChatContext,
  streamResponseTextWithFallback,
  WRITE_COPY_REASONING_EFFORT
} from "@/lib/ai";
import { apiError, parseJsonBody } from "@/lib/api-route";
import { withActiveRequestAdmission } from "@/lib/service-transition";
import { saveDraft } from "@/lib/storage";
import { createNdjsonStream } from "@/lib/streaming";
import { platforms, type AccountDraftInput, type DraftChatMessage } from "@/lib/types";
import { nowIso } from "@/lib/utils";

export const runtime = "nodejs";

const writeChatRequestSchema = z.object({
  styleRef: z.object({
    targetType: z.literal("account"),
    platform: z.enum(platforms),
    accountId: z.string().min(1)
  }),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(60_000)
  })).min(1, "请输入对话内容").max(40),
  useWebResearch: z.boolean().optional().default(false),
  parentDraftId: z.string().min(1).optional(),
  sourceText: z.string().max(120_000).optional(),
  supportDocLinks: z.string().max(20_000).optional(),
  save: z.boolean().optional().default(true)
});

export async function POST(request: Request) {
  try {
    const input = await parseJsonBody(request, writeChatRequestSchema);

    const stream = createNdjsonStream(async (emit, signal) => withActiveRequestAdmission(async () => {
      emit({
        type: "stage",
        stage: "prepare",
        message: "正在载入风格卡与博主原稿",
        progress: 12
      });

      const prepared = await prepareWriteChatContext(input, {
        signal,
        onProgress(message) {
          emit({ type: "stage", stage: "prepare", message, progress: 30 });
        }
      });

      emit({
        type: "context",
        data: {
          accountName: prepared.styleContext.title,
          sampleTitles: prepared.sampleTitles,
          lengthProfile: prepared.lengthProfile ?? null,
          research: prepared.research,
          researchWarning: prepared.researchWarning,
          reusedResearch: prepared.reusedResearch
        }
      });

      emit({
        type: "stage",
        stage: "generate",
        message: `正在以「${prepared.styleContext.title}」的视角回复`,
        progress: 50
      });

      const result = await streamResponseTextWithFallback({
        policy: input.parentDraftId ? "writer_revise" : "writer_generate",
        messages: prepared.messages,
        reasoningEffort: WRITE_COPY_REASONING_EFFORT,
        signal,
        onRetry(message) {
          emit({ type: "stage", stage: "generate", message });
        },
        onDelta(delta) {
          emit({ type: "delta", delta });
        }
      });

      if (!result.ok || !result.text.trim()) {
        throw new Error(result.userMessage || result.fallbackReason || "模型没有返回有效内容，请重试。");
      }

      const content = result.text.trim();
      const chatMessages: DraftChatMessage[] = [
        ...input.messages.map(turn => ({ role: turn.role, content: turn.content })),
        { role: "assistant", content, createdAt: nowIso() }
      ];

      let draft = undefined;
      if (input.save && !signal.aborted) {
        emit({ type: "stage", stage: "save-draft", message: "正在保存对话版本", progress: 90 });
        draft = await saveDraft({
          ...prepared.draftBase,
          chatMessages,
          content
        } as AccountDraftInput);
      }

      emit({
        type: "result",
        data: {
          content,
          research: prepared.research,
          researchWarning: prepared.researchWarning,
          reusedResearch: prepared.reusedResearch,
          contextFingerprint: prepared.contextFingerprint,
          sourceDigest: prepared.sourceDigest,
          draft,
          usedModel: result.model,
          fallback: result.fallback,
          fallbackReason: result.fallbackReason,
          sampleTitles: prepared.sampleTitles,
          lengthProfile: prepared.lengthProfile ?? null
        }
      });
    }), { signal: request.signal });

    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive"
      }
    });
  } catch (error) {
    return apiError(error, {
      fallbackMessage: "对话写作失败"
    });
  }
}
