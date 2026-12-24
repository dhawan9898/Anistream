// offlineStore.ts - IndexedDB storage behind the app's offline support.
//
// Two object stores in one database:
//   cache      key -> { value, savedAt }   site pages, episode lists, title
//                                          details: whatever was viewed, so it
//                                          can be shown again without a network
//   downloads  id  -> DownloadRecord       metadata for downloaded episodes
//
// IndexedDB is async and holds far more than localStorage (which the cache
// used before, capped at ~2M characters). Every call degrades to "nothing
// stored" when IndexedDB is missing or blocked, so callers never need to
// handle storage errors (except idbGetAll, see there).

const DB_NAME = 'anistream-offline';
const DB_VERSION = 1;

export type StoreName = 'cache' | 'downloads';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('cache')) {
          db.createObjectStore('cache', { keyPath: 'key' }).createIndex('savedAt', 'savedAt');
        }
        if (!db.objectStoreNames.contains('downloads')) db.createObjectStore('downloads', { keyPath: 'id' });
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another tab/version asked to upgrade: let go so it can.
        db.onversionchange = () => { db.close(); dbPromise = null; };
        db.onclose = () => { dbPromise = null; };
        resolve(db);
      };
      // Not remembered as "unavailable" for good: a blocked or failed open is tried again next call.
      request.onerror = () => { dbPromise = null; resolve(null); };
      request.onblocked = () => { dbPromise = null; resolve(null); };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

/** The request's result once its transaction is committed; rejects when anything on the way fails. */
function transact<T>(store: StoreName, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    if (!db) return reject(new Error('Storage could not be opened'));
    const tx = db.transaction(store, mode);
    const request = work(tx.objectStore(store));
    // Not on request success: a full disk can still abort the transaction, and nothing is saved then.
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = tx.onerror = () => reject(tx.error ?? request.error ?? new Error('Storage failed'));
  }));
}

const run = <T>(store: StoreName, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> =>
  transact(store, mode, work).catch(() => null);

export function idbGet<T>(store: StoreName, key: string): Promise<T | null> {
  return run<T | undefined>(store, 'readonly', s => s.get(key) as IDBRequest<T | undefined>).then(v => v ?? null);
}

export async function idbPut(store: StoreName, value: object): Promise<boolean> {
  return (await run(store, 'readwrite', s => s.put(value))) !== null;
}

export async function idbDelete(store: StoreName, key: string): Promise<void> {
  await run(store, 'readwrite', s => s.delete(key));
}

/**
 * Everything in a store. Unlike the reads above this rejects when it cannot be read: an empty answer
 * would have the download queue delete every file as one it knows nothing about.
 */
export async function idbGetAll<T>(store: StoreName): Promise<T[]> {
  if (typeof indexedDB === 'undefined') return [];
  return transact<T[]>(store, 'readonly', s => s.getAll() as IDBRequest<T[]>);
}

// ---------------------------------------------------------------- cache store

export interface CachedValue<T> {
  value: T;
  savedAt: number;
}

interface CacheRow<T> extends CachedValue<T> {
  key: string;
}

/** The saved copy of `key` with its age, however old (callers decide how stale is too stale). */
export async function cacheRead<T>(key: string): Promise<CachedValue<T> | null> {
  const row = await idbGet<CacheRow<T>>('cache', key);
  return row ? { value: row.value, savedAt: row.savedAt } : null;
}

export function cacheWrite<T>(key: string, value: T): Promise<boolean> {
  const row: CacheRow<T> = { key, value, savedAt: Date.now() };
  return idbPut('cache', row);
}

export const prunable = (key: IDBValidKey): boolean => !String(key).startsWith('poster:');

/** Drops entries older than maxAgeMs, then the oldest beyond maxEntries. */
export async function cachePrune(maxAgeMs: number, maxEntries: number): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('cache', 'readwrite');
      const store = tx.objectStore('cache');
      const cutoff = Date.now() - maxAgeMs;
      const keys: IDBValidKey[] = [];
      // Keys only: the saved pages themselves are never loaded, so start-up does not pay for them.
      const cursor = store.index('savedAt').openKeyCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) {
          // `keys` is oldest first: drop the overflow from the front.
          for (let i = 0; i < keys.length - maxEntries; i++) store.delete(keys[i]);
          return;
        }
        // Cover art of downloads lives as long as the download does (downloadService removes it).
        if (!prunable(c.primaryKey)) { c.continue(); return; }
        if ((c.key as number) < cutoff) store.delete(c.primaryKey);
        else keys.push(c.primaryKey);
        c.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
