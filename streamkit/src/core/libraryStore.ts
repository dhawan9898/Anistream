// libraryStore.ts - Watch history and episode progress in the phone's database
// (streamkit/android/java/LibraryStorePlugin.java). Each app keeps its lists in memory and hands every
// new version to a record collection, which writes only the rows that changed.
//
// In a browser there is no such database: `libraryDb()` is null and the apps use their usual storage.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { isStorageFull, setSaveFailing } from './storageAlert.ts';

export interface LibraryOp {
  collection: string;
  remove?: string[];
  put?: { id: string; at: number; data: string }[];
}

export interface LibraryDb {
  /** The rows of a collection, newest first. */
  load(collection: string): Promise<string[]>;
  /** All of the changes or none of them. */
  apply(ops: LibraryOp[]): Promise<void>;
}

interface LibraryStorePlugin {
  load(options: { collection: string }): Promise<{ rows: string[] }>;
  apply(options: { ops: LibraryOp[] }): Promise<void>;
  space(): Promise<{ full: boolean }>;
}

const plugin = registerPlugin<LibraryStorePlugin>('LibraryStore');
const available = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LibraryStore');

export function libraryDb(): LibraryDb | null {
  if (!available()) return null;
  return {
    load: async collection => (await plugin.load({ collection })).rows,
    apply: ops => plugin.apply({ ops })
  };
}

/** Whether the phone has no room left. Its key-value storage does not say so when a save fails. */
export async function phoneIsFull(): Promise<boolean> {
  if (!available()) return false;
  const full = await plugin.space().then(r => r.full, () => false);
  setSaveFailing('space', full);
  return full;
}

let spaceTimer: ReturnType<typeof setTimeout> | null = null;
/** After a save outside the database: those fail silently when the phone is full, so look. */
export function checkSpace(): void {
  if (spaceTimer || !available()) return;
  spaceTimer = setTimeout(() => {
    spaceTimer = null;
    void phoneIsFull();
  }, 1000);
}

export interface RecordCollection<T> {
  /** What is stored, or null when the database cannot be used (nothing is written to it then). */
  load(): Promise<T[] | null>;
  /** Stores this list in place of the one before. */
  save(items: T[]): Promise<void>;
  /** Resolves once the newest list is stored; tries a failed save again, and rejects if it fails. */
  stored(): Promise<void>;
}

export interface RecordOptions<T> {
  collection: string;
  key: (item: T) => string;
  /** When the item was saved: every save of an item has a new time. */
  at: (item: T) => number;
  isValid: (item: unknown) => boolean;
}

// Goes up when the database fails for another reason than a full phone. Android then may have replaced
// a damaged file with an empty one, so what was stored before cannot be counted on any more.
let failures = 0;

export function createRecordCollection<T>(db: LibraryDb | null, options: RecordOptions<T>): RecordCollection<T> {
  // Key -> time of what the database holds; null until it has been read.
  let held: Map<string, number> | null = null;
  let latest: T[] | null = null;
  let failed = false;
  let trusted = 0; // `failures` when `held` was last known to be right
  let tail: Promise<unknown> = Promise.resolve();

  async function write(): Promise<void> {
    if (!db || !held || !latest) return;
    const items = new Map(latest.map(item => [options.key(item), item]));
    const sure = trusted === failures;
    const seen = failures;
    const put = [...items].filter(([id, item]) => !sure || !held!.has(id) || held!.get(id) !== options.at(item) || !(options.at(item) > 0));
    const remove = [...held.keys()].filter(id => !items.has(id));
    if (put.length > 0 || remove.length > 0) {
      try {
        await db.apply([{ collection: options.collection, remove, put: put.map(([id, item]) => ({ id, at: Math.round(options.at(item)) || 0, data: JSON.stringify(item) })) }]);
      } catch (e) {
        failed = true;
        if (isStorageFull(e)) setSaveFailing(options.collection, true); else failures++;
        throw e;
      }
      held = new Map([...items].map(([id, item]) => [id, options.at(item)]));
    }
    trusted = seen;
    failed = false;
    setSaveFailing(options.collection, false);
  }

  const enqueue = () => {
    const run = tail.then(write);
    tail = run.catch(() => undefined);
    return run;
  };

  return {
    async load() {
      if (!db) return null;
      let rows: string[];
      try { rows = await db.load(options.collection); } catch (e) {
        console.error(`Could not read ${options.collection}:`, e);
        return null;
      }
      const items: T[] = [];
      trusted = failures;
      held = new Map();
      for (const row of rows) {
        let item: unknown = null;
        try { item = JSON.parse(row); } catch { /* skipped like any other unusable row */ }
        if (!options.isValid(item)) continue;
        items.push(item as T);
        held.set(options.key(item as T), options.at(item as T));
      }
      return items;
    },
    save(items) {
      latest = items;
      return enqueue();
    },
    async stored() {
      await tail;
      if (failed || trusted !== failures) await enqueue();
    }
  };
}

/** Both lists as one, newest first, with the newer copy of an item that is in both. */
export function newestOf<T>(options: Pick<RecordOptions<T>, 'key' | 'at'>, ...lists: T[][]): T[] {
  const newest = new Map<string, T>();
  for (const item of lists.flat()) {
    const known = newest.get(options.key(item));
    if (known === undefined || options.at(item) > options.at(known)) newest.set(options.key(item), item);
  }
  return [...newest.values()].sort((a, b) => options.at(b) - options.at(a));
}

// The database reads a row in one piece of at most 2 MB.
const CHUNK = 400_000;

/** One long text per key, for data that must be stored together with the records. */
export function createTextStore(db: LibraryDb | null, prefix: string) {
  return {
    async load(name: string): Promise<string | null> {
      if (!db) return null;
      const parts = (await db.load(prefix + name)).map(row => JSON.parse(row) as { i: number; of: number; text: string }).sort((a, b) => a.i - b.i);
      return parts.length > 0 && parts.length === parts[0].of ? parts.map(p => p.text).join('') : null;
    },
    async save(name: string, text: string | null): Promise<void> {
      if (!db) return;
      const parts: string[] = [];
      for (let i = 0; i < (text?.length ?? 0); i += CHUNK) parts.push(text!.slice(i, i + CHUNK));
      const kept = new Set(parts.map((_, i) => String(i)));
      const old = (await db.load(prefix + name).catch(e => { failures++; throw e; })).map(row => String((JSON.parse(row) as { i: number }).i));
      await db.apply([{
        collection: prefix + name,
        remove: old.filter(id => !kept.has(id)),
        put: parts.map((part, i) => ({ id: String(i), at: 0, data: JSON.stringify({ i, of: parts.length, text: part }) }))
      }]).catch(e => { if (!isStorageFull(e)) failures++; throw e; });
    }
  };
}
