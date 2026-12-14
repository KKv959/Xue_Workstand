/**
 * 按输入顺序返回结果，并限制同时执行的任务数。
 * 默认保留原有 Promise.all 语义（单项失败立即传播，其他 worker 继续执行）；
 * 传入 { signal } 或 { stopOnError: true } 时可提前停止后续派发。
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  run: (item: T, index: number) => Promise<R>,
  options: { signal?: AbortSignal; stopOnError?: boolean } = {}
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  const workerCount = Math.min(Math.max(concurrency, 1), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!(options.stopOnError && failed) && nextIndex < items.length) {
        if (options.signal?.aborted) {
          options.signal.throwIfAborted();
        }
        const currentIndex = nextIndex;
        nextIndex += 1;
        try {
          results[currentIndex] = await run(items[currentIndex], currentIndex);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    })
  );
  return results;
}
