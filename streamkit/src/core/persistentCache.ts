// persistentCache.ts - Tiered, budgeted cache shared by both apps:
//
//   L1  in-memory Map            synchronous, fastest
//   L2  localStorage             synchronous, survives restarts, size-budgeted
//   L3  IndexedDB (optional)     async, used when localStorage is full or evicted
//
// Entries carry their own TTL. `get` serves fresh entries only; `getEntry`
// also returns stale ones so callers can fall back to an old copy when the
// network is down. localStorage use is capped by `maxChars` with
// least-recently-written eviction, so the cache can never fill the WebView's
// storage quota. Every storage access is wrapped: storage can be missing,
// full or blocked.

export const DEFAULT_TTL_MS = 60 * 60 * 1000;

/** Entries kept in memory; the least recently used go first (the other tiers still have them). */
const MEMORY_MAX_ENTRIES = 250;
/** The IndexedDB clean-up waits for the app to have started. */
const IDB_PRUNE_DELAY_MS = 20_000;

interface CacheRecord<T> {
  data: T;
  savedAt: number;
  ttlMs: number;
}

export interface CacheEntry<T> {
  data: T;
  savedAt: number;
  fresh: boolean;
}

export interface PersistentCacheOptions {
  /** localStorage key prefix for this cache, e.g. 'cinestream_cache_v5_'. */
  prefix: string;
  /** Total characters this cache may occupy in localStorage. */
  maxChars: number;
  defaultTtlMs?: number;
  /** Keys starting with this (but not with `prefix`) are older versions and are pruned. */
  legacyPrefix?: string;
  /** Enables the IndexedDB tier. */
  idb?: { dbName: string; storeName: string };
  /** Injected for tests; defaults to globalThis.localStorage. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { readonly length: number; key(i: number): string | null };
  now?: () => number;
}

/**
 * When a stored record was saved and for how long, read from the end of its JSON. Records are written
 * as {data, savedAt, ttlMs}, so the data (most of the text) need not be parsed to budget or prune.
 */
function recordTimes(raw: string): { savedAt: number; ttlMs: number } {
  const tail = raw.slice(-80).match(/,"savedAt":(\d+),"ttlMs":(\d+)\}$/);
  if (tail) return { savedAt: Number(tail[1]), ttlMs: Number(tail[2]) };
  const r = JSON.parse(raw) as Partial<CacheRecord<unknown>>;
  return { savedAt: Number(r.savedAt) || 0, ttlMs: Number(r.ttlMs) || 0 };
}

export interface PersistentCache {
  /** Fresh entry or null (expired entries are dropped). L1 then L2. */
  get<T>(key: string): T | null;
  /** Like get, then falls back to IndexedDB. */
  getAsync<T>(key: string): Promise<T | null>;
  /** Entry even when expired, for stale-on-error fallbacks. L1 then L2. */
  getEntry<T>(key: string): CacheEntry<T> | null;
  set<T>(key: string, data: T, ttlMs?: number): void;
  /** Removes this cache's entries from every tier. */
  clear(): void;
  /** Removes expired entries and entries left by older cache versions. */
  prune(): void;
}

export function createPersistentCache(opts: PersistentCacheOptions): PersistentCache {
  const now = opts.now ?? Date.now;
  const defaultTtl = opts.defaultTtlMs ?? DEFAULT_TTL_MS;
  const memory = new Map<string, CacheRecord<unknown>>();
  const remember = (key: string, record: CacheRecord<unknown>) => {
    memory.delete(key);
    memory.set(key, record);
    while (memory.size > MEMORY_MAX_ENTRIES) memory.delete(memory.keys().next().value as string);
  };
  const maxEntryChars = Math.floor(opts.maxChars / 3);

  const ls = (): NonNullable<PersistentCacheOptions['storage']> | undefined => {
    try { return opts.storage ?? globalThis.localStorage; } catch { return undefined; }
  };
  const isFresh = (r: CacheRecord<unknown>) => now() - r.savedAt <= r.ttlMs;

  // Lazily built view of what this cache holds in localStorage, kept in step
  // with writes so the budget check never rescans storage.
  let index: Map<string, { savedAt: number; size: number }> | null = null;
  let storedChars = 0;
  const track = (storageKey: string, entry: { savedAt: number; size: number } | null) => {
    if (!index) return;
    storedChars -= index.get(storageKey)?.size ?? 0;
    if (entry) { index.set(storageKey, entry); storedChars += entry.size; } else index.delete(storageKey);
  };
  const keys = (): string[] => {
    const s = ls();
    if (!s) return [];
    const out: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.startsWith(opts.prefix)) out.push(k);
    }
    return out;
  };
  const getIndex = () => {
    if (index) return index;
    index = new Map();
    storedChars = 0;
    const s = ls();
    for (const k of keys()) {
      try {
        const raw = s?.getItem(k);
        if (raw) track(k, { savedAt: recordTimes(raw).savedAt, size: raw.length });
      } catch { s?.removeItem(k); }
    }
    return index;
  };

  const removeStored = (storageKey: string) => {
    try { ls()?.removeItem(storageKey); } catch { /* ignore */ }
    track(storageKey, null);
  };

  const readRecord = <T,>(key: string): CacheRecord<T> | null => {
    const m = memory.get(key) as CacheRecord<T> | undefined;
    if (m) { remember(key, m); return m; }
    try {
      const raw = ls()?.getItem(opts.prefix + key);
      if (!raw) return null;
      const record = JSON.parse(raw) as CacheRecord<T>;
      if (typeof record.savedAt !== 'number') return null;
      remember(key, record);
      return record;
    } catch {
      return null;
    }
  };

  // IndexedDB tier ------------------------------------------------------
  let dbPromise: Promise<IDBDatabase | null> | null = null;
  const getIDB = (): Promise<IDBDatabase | null> => {
    const cfg = opts.idb;
    if (!cfg || typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(resolve => {
      // A failed or closed connection is not remembered: the next call opens it again.
      const forget = () => { dbPromise = null; };
      const req = indexedDB.open(cfg.dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(cfg.storeName)) req.result.createObjectStore(cfg.storeName);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = forget;
        db.onversionchange = () => { db.close(); forget(); };
        resolve(db);
      };
      req.onerror = () => { forget(); resolve(null); };
      req.onblocked = () => { forget(); resolve(null); };
    });
    return dbPromise;
  };

  function persistToLocalStorage(storageKey: string, record: CacheRecord<unknown>): boolean {
    const s = ls();
    if (!s) return false;
    const raw = JSON.stringify(record);
    if (raw.length > maxEntryChars) return false; // one huge entry isn't worth the budget
    const idx = getIndex();
    const needed = raw.length - (idx.get(storageKey)?.size ?? 0);
    if (storedChars + needed > opts.maxChars) {
      const oldestFirst = Array.from(idx.entries())
        .filter(([k]) => k !== storageKey)
        .sort((a, b) => a[1].savedAt - b[1].savedAt);
      for (const [k] of oldestFirst) {
        if (storedChars + needed <= opts.maxChars) break;
        removeStored(k);
      }
    }
    const tryWrite = () => { s.setItem(storageKey, raw); track(storageKey, { savedAt: record.savedAt, size: raw.length }); };
    try {
      tryWrite();
      return true;
    } catch {
      // Quota exceeded: drop expired entries, then the older half, and retry once.
      prune();
      const older = Array.from(idx.entries()).filter(([k]) => k !== storageKey).sort((a, b) => a[1].savedAt - b[1].savedAt);
      older.slice(0, Math.ceil(older.length / 2)).forEach(([k]) => removeStored(k));
      try { tryWrite(); return true; } catch { return false; }
    }
  }

  // Expired rows used to stay in IndexedDB until the same key was asked for again, so titles opened
  // once were kept forever.
  let idbPruneScheduled = false;
  function pruneIDB(): void {
    const cfg = opts.idb;
    if (!cfg || typeof indexedDB === 'undefined' || idbPruneScheduled) return;
    idbPruneScheduled = true;
    setTimeout(() => {
      void getIDB().then(db => {
        if (!db) return;
        const cursor = db.transaction(cfg.storeName, 'readwrite').objectStore(cfg.storeName).openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c) return;
          const r = c.value as Partial<CacheRecord<unknown>> | null;
          if (!r || typeof r.savedAt !== 'number' || typeof r.ttlMs !== 'number' || now() - r.savedAt > r.ttlMs) c.delete();
          c.continue();
        };
      }).catch(() => undefined);
    }, IDB_PRUNE_DELAY_MS);
  }

  function prune(): void {
    pruneIDB();
    const s = ls();
    if (!s) return;
    const t = now();
    const legacy = opts.legacyPrefix;
    const all: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && (k.startsWith(opts.prefix) || (legacy && k.startsWith(legacy)))) all.push(k);
    }
    for (const k of all) {
      if (!k.startsWith(opts.prefix)) { removeStored(k); continue; } // older cache version
      try {
        const raw = s.getItem(k);
        if (!raw) continue;
        const r = recordTimes(raw);
        if (t - r.savedAt > r.ttlMs) removeStored(k);
      } catch { removeStored(k); }
    }
  }

  // Methods never use `this`, so apps can destructure them (const { get } = cache).
  const api: PersistentCache = {
    get<T>(key: string): T | null {
      const r = readRecord<T>(key);
      if (!r) return null;
      if (isFresh(r)) return r.data;
      memory.delete(key);
      removeStored(opts.prefix + key);
      return null;
    },

    getEntry<T>(key: string): CacheEntry<T> | null {
      const r = readRecord<T>(key);
      return r ? { data: r.data, savedAt: r.savedAt, fresh: isFresh(r) } : null;
    },

    async getAsync<T>(key: string): Promise<T | null> {
      const sync = api.get<T>(key);
      if (sync !== null) return sync;
      try {
        const db = await getIDB();
        const cfg = opts.idb;
        if (!db || !cfg) return null;
        return await new Promise<T | null>(resolve => {
          const req = db.transaction(cfg.storeName, 'readonly').objectStore(cfg.storeName).get(key);
          req.onerror = () => resolve(null);
          req.onsuccess = () => {
            const record = req.result as CacheRecord<T> | undefined;
            if (!record) return resolve(null);
            if (!isFresh(record)) {
              try { db.transaction(cfg.storeName, 'readwrite').objectStore(cfg.storeName).delete(key); } catch { /* ignore */ }
              return resolve(null);
            }
            remember(key, record);
            persistToLocalStorage(opts.prefix + key, record);
            resolve(record.data);
          };
        });
      } catch {
        return null;
      }
    },

    set<T>(key: string, data: T, ttlMs: number = defaultTtl): void {
      const record: CacheRecord<T> = { data, savedAt: now(), ttlMs };
      remember(key, record);
      persistToLocalStorage(opts.prefix + key, record);
      const cfg = opts.idb;
      if (cfg) {
        getIDB().then(db => {
          try { db?.transaction(cfg.storeName, 'readwrite').objectStore(cfg.storeName).put(record, key); } catch { /* ignore */ }
        }).catch(() => undefined);
      }
    },

    clear(): void {
      memory.clear();
      index = null;
      const s = ls();
      const legacy = opts.legacyPrefix;
      if (s) {
        const all: string[] = [];
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (k && (k.startsWith(opts.prefix) || (legacy && k.startsWith(legacy)))) all.push(k);
        }
        all.forEach(k => { try { s.removeItem(k); } catch { /* ignore */ } });
      }
      const cfg = opts.idb;
      if (cfg) {
        getIDB().then(db => {
          try { db?.transaction(cfg.storeName, 'readwrite').objectStore(cfg.storeName).clear(); } catch { /* ignore */ }
        }).catch(() => undefined);
      }
    },

    prune
  };
  return api;
}
