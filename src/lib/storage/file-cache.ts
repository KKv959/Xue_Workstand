import { storageFs as fs } from "./fs";

type FileStatCacheEntry<T> = {
  ino?: number;
  mtimeMs: number;
  ctimeMs?: number;
  size: number;
  value: T;
};

export type FileStatCache<T> = {
  read: (target: string, load: () => Promise<T | null>) => Promise<T | null>;
  pruneWithin: (dirPrefix: string, activeTargets: Set<string>) => void;
};

export function createFileStatCache<T>(maxEntries = 2000): FileStatCache<T> {
  const entries = new Map<string, FileStatCacheEntry<T>>();

  return {
    async read(target, load) {
      let stat;
      try {
        stat = await fs.stat(target);
      } catch {
        entries.delete(target);
        return null;
      }

      const cached = entries.get(target);
      if (
        cached
        && cached.ino === stat.ino
        && cached.mtimeMs === stat.mtimeMs
        && cached.ctimeMs === stat.ctimeMs
        && cached.size === stat.size
      ) {
        // Refresh key recency so eviction follows LRU rather than FIFO.
        entries.delete(target);
        entries.set(target, cached);
        return cached.value;
      }

      const value = await load();
      if (value === null) {
        entries.delete(target);
        return null;
      }

      if (entries.size >= maxEntries && !entries.has(target)) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) entries.delete(oldestKey);
      }
      entries.set(target, {
        ino: stat.ino,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        size: stat.size,
        value
      });
      return value;
    },

    pruneWithin(dirPrefix, activeTargets) {
      for (const key of entries.keys()) {
        if (key.startsWith(dirPrefix) && !activeTargets.has(key)) {
          entries.delete(key);
        }
      }
    }
  };
}
