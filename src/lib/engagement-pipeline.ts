import { z } from "zod";
import { commentPipelineCheckpointSchema } from "./storage/schemas";

export type CommentPipelineCheckpoint = z.infer<typeof commentPipelineCheckpointSchema>;
type Batch = CommentPipelineCheckpoint["batches"][number];
type Review = NonNullable<Batch["review"]>;

export type CommentPipelineBatchMeta = {
  roundIndex: number;
  slotInRound: number;
  totalInRound: number;
};

function batchKeptTexts(batch: Batch | undefined) {
  return batch?.review?.filter((row) => row.keep).map((row) => row.text) || [];
}

/** 同一轮拆多批时按槽位轮流穿插，避免所有人设/来源堆成整块。 */
export function pipelineKept(state: CommentPipelineCheckpoint, count: number) {
  if (!state.rounds.length) {
    return state.batches.flatMap(batchKeptTexts).slice(0, count);
  }
  const output: string[] = [];
  for (const round of state.rounds) {
    if (round.batchIds.length <= 1) {
      for (const id of round.batchIds) output.push(...batchKeptTexts(state.batches[id]));
      continue;
    }
    const lists = round.batchIds.map((id) => batchKeptTexts(state.batches[id]));
    const maxLength = Math.max(0, ...lists.map((list) => list.length));
    for (let row = 0; row < maxLength; row += 1) {
      for (const list of lists) {
        if (row < list.length) output.push(list[row]);
      }
    }
  }
  return output.slice(0, count);
}

function splitBatchCounts(total: number, batchSize: number) {
  if (!Number.isFinite(batchSize) || batchSize <= 0 || total <= batchSize) return [total];
  const batchCount = Math.ceil(total / batchSize);
  const base = Math.floor(total / batchCount);
  const remainder = total % batchCount;
  return Array.from({ length: batchCount }, (_, index) => base + (index < remainder ? 1 : 0));
}

function findBatchRoundMeta(state: CommentPipelineCheckpoint, batchIndex: number): CommentPipelineBatchMeta {
  for (let roundIndex = 0; roundIndex < state.rounds.length; roundIndex += 1) {
    const ids = state.rounds[roundIndex].batchIds;
    const slotInRound = ids.indexOf(batchIndex);
    if (slotInRound >= 0) return { roundIndex, slotInRound, totalInRound: ids.length };
  }
  return { roundIndex: Math.max(0, state.rounds.length - 1), slotInRound: 0, totalInRound: 1 };
}

/** 分批或整组生成、基础筛选并保存；可选审核供历史恢复和离线诊断使用。 */
export async function runCommentPipeline(input: {
  state: CommentPipelineCheckpoint; count: number; signal?: AbortSignal;
  batchSize?: number;
  concurrency?: number;
  save: () => Promise<void>;
  generate: (batch: Batch, signal: AbortSignal, meta: CommentPipelineBatchMeta) => Promise<{ candidates: string[]; model: string; attempts: number }>;
  review?: (comments: string[], kept: string[], signal: AbortSignal) => Promise<Review>;
  select?: (comments: string[], reviewed: string[]) => string[];
  onProgress?: (kept: string[], message: string) => void | Promise<void>;
}) {
  const { state, count, signal = new AbortController().signal } = input;
  const batchSize = input.batchSize ?? Number.POSITIVE_INFINITY;
  const concurrency = Math.max(1, Math.min(input.concurrency ?? 1, 3));
  // 耗尽后用户主动重试再开放一轮；服务中断恢复沿用已落盘的轮次上限。
  state.roundLimit ??= 2;
  if (state.exhausted) state.roundLimit = state.rounds.length + 1;
  state.exhausted = false;
  if (input.select) {
    const reviewed: string[] = [];
    for (const batch of state.batches) {
      if (!batch.review) continue;
      const selected = input.select(batch.review.filter((row) => row.keep).map((row) => row.text), reviewed);
      batch.reviewCandidates = selected;
      batch.review = selected.map((text) => ({ text, keep: true }));
      reviewed.push(...selected);
    }
  }
  const kept = () => pipelineKept(state, count);
  await input.save();
  while (kept().length < count) {
    signal.throwIfAborted();
    let pendingBatches = state.batches.filter((row) => row.review === undefined);
    if (!pendingBatches.length) {
      if (state.rounds.length >= state.roundLimit) {
        state.exhausted = true;
        await input.save();
        break;
      }
      const missing = count - kept().length;
      const counts = splitBatchCounts(missing, batchSize);
      const batchIds: number[] = [];
      for (const requestedCount of counts) {
        const batch: Batch = { index: state.batches.length, requestedCount, model: "", attempts: 0 };
        state.batches.push(batch);
        batchIds.push(batch.index);
      }
      state.rounds.push({ requestedCount: missing, batchIds });
      await input.save();
      await input.onProgress?.(
        kept(),
        state.rounds.length === 1
          ? (counts.length > 1 ? `正在分 ${counts.length} 批生成 ${missing} 条评论` : `正在整组生成 ${missing} 条评论`)
          : `仅补写缺少的 ${missing} 条评论`
      );
      pendingBatches = batchIds.map((id) => state.batches[id]);
    }
    for (let start = 0; start < pendingBatches.length; start += concurrency) {
      signal.throwIfAborted();
      const wave = pendingBatches.slice(start, start + concurrency);
      const needGenerate = wave.filter((batch) => !batch.candidates);
      if (needGenerate.length) {
        const settled = await Promise.allSettled(needGenerate.map(async (batch) => {
          delete batch.error;
          const meta = findBatchRoundMeta(state, batch.index);
          return { batch, generated: await input.generate(batch, signal, meta) };
        }));
        let firstError: unknown;
        for (let i = 0; i < settled.length; i += 1) {
          const item = settled[i];
          const batch = needGenerate[i];
          if (item.status === "fulfilled") {
            Object.assign(batch, item.value.generated);
          } else {
            batch.error = item.reason instanceof Error ? item.reason.message : "评论生成或保存失败";
            firstError ??= item.reason;
          }
        }
        await input.save();
        if (firstError) throw firstError;
      }
      for (const batch of wave) {
        signal.throwIfAborted();
        try {
          delete batch.error;
          const reviewed = state.batches.flatMap((row) => row.review?.filter((item) => item.keep).map((item) => item.text) || []);
          batch.reviewCandidates = input.select ? input.select(batch.candidates!, reviewed) : batch.reviewCandidates ?? [...batch.candidates!];
          if (input.review) {
            await input.save();
            await input.onProgress?.(kept(), `候选已保存，正在整组质检 ${batch.reviewCandidates.length} 条`);
            batch.review = batch.reviewCandidates.length
              ? await input.review(batch.reviewCandidates, kept(), signal)
              : [];
          } else {
            batch.review = batch.reviewCandidates.map((text) => ({ text, keep: true }));
          }
          await input.save();
          await input.onProgress?.(kept(), input.review ? `已通过质检 ${kept().length}/${count} 条，成功阶段已保存` : `已保存 ${kept().length}/${count} 条生成评论`);
        } catch (error) {
          batch.error = error instanceof Error ? error.message : "评论生成或保存失败";
          await input.save();
          throw error;
        }
      }
    }
  }
  signal.throwIfAborted();
  return kept();
}
