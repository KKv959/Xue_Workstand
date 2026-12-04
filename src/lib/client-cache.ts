export type SingletonCacheOptions = {
  /** Cache entry TTL in milliseconds; omit or pass 0/Infinity for session-lifetime caching. */
  ttlMs?: number;
};

export type LoadCacheOptions = {
  force?: boolean;
  signal?: AbortSignal;
};

export type SingletonResourceCache<T> = {
  peek: () => T | null;
  set: (value: T, options?: { invalidatePending?: boolean }) => T;
  seed: (value: T | null | undefined) => void;
  invalidate: () => void;
  load: (fetcher: () => Promise<T>, options?: LoadCacheOptions) => Promise<T>;
  getRevision: () => number;
};

export function createSingletonCache<T>(options: SingletonCacheOptions = {}): SingletonResourceCache<T> {
  const ttlMs = options.ttlMs && options.ttlMs > 0 ? options.ttlMs : 0;
  let entry: { value: T; expiresAt: number } | null = null;
  let inFlight: Promise<T> | null = null;
  let revision = 0;

  function peek(): T | null {
    if (!entry) return null;
    if (ttlMs > 0 && Date.now() >= entry.expiresAt) {
      entry = null;
      return null;
    }
    return entry.value;
  }

  function set(value: T, setOptions: { invalidatePending?: boolean } = {}): T {
    if (setOptions.invalidatePending !== false) {
      revision += 1;
      inFlight = null;
    }
    entry = {
      value,
      expiresAt: ttlMs > 0 ? Date.now() + ttlMs : Number.POSITIVE_INFINITY
    };
    return value;
  }

  function seed(value: T | null | undefined) {
    if (value == null) return;
    if (peek() !== null) return;
    set(value, { invalidatePending: false });
  }

  function invalidate() {
    revision += 1;
    entry = null;
    inFlight = null;
  }

  function load(fetcher: () => Promise<T>, loadOptions: LoadCacheOptions = {}): Promise<T> {
    if (!loadOptions.force) {
      const cached = peek();
      if (cached !== null) return Promise.resolve(cached);
      if (inFlight && !loadOptions.signal) return inFlight;
    }
    const capturedRevision = revision;
    const request = fetcher()
      .then((result) => {
        if (capturedRevision === revision) {
          set(result, { invalidatePending: false });
        }
        return result;
      })
      .finally(() => {
        if (inFlight === request) inFlight = null;
      });
    if (!loadOptions.signal && !loadOptions.force) {
      inFlight = request;
    }
    return request;
  }

  return {
    peek,
    set,
    seed,
    invalidate,
    load,
    getRevision: () => revision
  };
}

export type KeyedCacheOptions = {
  ttlMs?: number;
  maxEntries?: number;
};

export type KeyedResourceCache<T> = {
  peek: (key: string) => T | null;
  set: (key: string, value: T) => T;
  seed: (key: string, value: T | null | undefined) => void;
  invalidate: (key?: string) => void;
  load: (key: string, fetcher: () => Promise<T>, options?: LoadCacheOptions) => Promise<T>;
  getRevision: () => number;
};

export function createKeyedCache<T>(options: KeyedCacheOptions = {}): KeyedResourceCache<T> {
  const ttlMs = options.ttlMs && options.ttlMs > 0 ? options.ttlMs : 0;
  const maxEntries = options.maxEntries && options.maxEntries > 0 ? options.maxEntries : 0;
  const entries = new Map<string, { value: T; expiresAt: number }>();
  const inFlight = new Map<string, { force: boolean; promise: Promise<T> }>();
  let revision = 0;

  function peek(key: string): T | null {
    const cached = entries.get(key);
    if (!cached) return null;
    if (ttlMs > 0 && Date.now() >= cached.expiresAt) {
      entries.delete(key);
      return null;
    }
    if (maxEntries > 0) {
      entries.delete(key);
      entries.set(key, cached);
    }
    return cached.value;
  }

  function set(key: string, value: T): T {
    entries.delete(key);
    entries.set(key, {
      value,
      expiresAt: ttlMs > 0 ? Date.now() + ttlMs : Number.POSITIVE_INFINITY
    });
    if (maxEntries > 0) {
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    }
    return value;
  }

  function seed(key: string, value: T | null | undefined) {
    if (value == null) return;
    if (peek(key) !== null) return;
    set(key, value);
  }

  function invalidate(key?: string) {
    revision += 1;
    if (key === undefined) {
      entries.clear();
      inFlight.clear();
      return;
    }
    entries.delete(key);
    inFlight.delete(key);
  }

  function load(key: string, fetcher: () => Promise<T>, loadOptions: LoadCacheOptions = {}): Promise<T> {
    const existing = inFlight.get(key);
    if (loadOptions.force && existing?.force && !loadOptions.signal) return existing.promise;
    if (!loadOptions.force) {
      const cached = peek(key);
      if (cached !== null) return Promise.resolve(cached);
      if (existing && !loadOptions.signal) return existing.promise;
    }
    const capturedRevision = revision;
    const request = fetcher()
      .then((result) => {
        if (capturedRevision === revision) {
          set(key, result);
        }
        return result;
      })
      .finally(() => {
        if (inFlight.get(key)?.promise === request) {
          inFlight.delete(key);
        }
      });
    if (!loadOptions.signal) {
      inFlight.set(key, { force: Boolean(loadOptions.force), promise: request });
    }
    return request;
  }

  return {
    peek,
    set,
    seed,
    invalidate,
    load,
    getRevision: () => revision
  };
}
