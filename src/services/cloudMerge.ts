// cloudMerge.ts - How one synced collection is merged (pure; cloudSync.ts does the talking).
//
// Merging is three-way: `base` is what this device and the cloud agreed on last. That is what tells
// "removed on the other device" from "added here", and "changed there" from "changed here".
//
// The same file is used by AniStream and CineStream.

export type Json = unknown;
type Item = Record<string, Json>;

interface Capped {
  /** Entries kept: the newest ones, on every device alike. Needs `stamp`. */
  max?: number;
  /** How many the app versions before this one kept. What they dropped for space was not removed by anyone. */
  oldCap?: number;
}

export type CollectionSpec =
  /** An array of records. `key` identifies one; `stamp` (ms) says which copy is newer. */
  | ({ type: 'list'; key: (item: Item) => string; stamp?: (item: Item) => number } & Capped)
  /** An object used as a map of records; `stamp` as above. */
  | ({ type: 'map'; stamp?: (value: Json) => number } & Capped)
  /** An object of settings, merged one by one. `json`: it is stored as JSON text. */
  | { type: 'settings'; json?: boolean };

export interface MergeHints {
  /** The cloud copy was written by an app version that keeps only `oldCap` entries. */
  remoteCapped?: boolean;
  /** So was this device's copy (the app was just updated). */
  localCapped?: boolean;
  /** Values this device replaced earlier. An old app version may push one again: it is not a change. */
  superseded?: Record<string, string>;
}

/** JSON text that does not depend on the order of the keys: the database stores them in its own. */
export function canonical(value: Json): string {
  return JSON.stringify(value, (_key, v: Json) => (
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v
  )) ?? 'undefined';
}

export const sameJson = (a: Json, b: Json): boolean => a === b || canonical(a) === canonical(b);

const isObject = (v: Json): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Settings as an object; null when the stored text is not one. */
function settingsOf(spec: { json?: boolean }, v: Json): Record<string, Json> | null {
  if (!spec.json) return isObject(v) ? v : null;
  if (typeof v !== 'string') return null;
  try {
    const parsed: Json = JSON.parse(v);
    return isObject(parsed) ? parsed : null;
  } catch { return null; }
}

function entriesOf(spec: CollectionSpec, v: Json): Map<string, Json> {
  if (spec.type === 'list') return new Map((Array.isArray(v) ? v : []).filter(isObject).map(item => [spec.key(item), item]));
  const object = spec.type === 'map' ? (isObject(v) ? v : {}) : settingsOf(spec, v) ?? {};
  // An undefined value is not stored, so it is not there.
  return new Map(Object.entries(object).filter(([, value]) => value !== undefined));
}

function stampOf(spec: CollectionSpec): ((v: Json) => number) | null {
  if (spec.type === 'settings' || !spec.stamp) return null;
  const stamp = spec.stamp as (v: Json) => number;
  return v => Number(stamp(v)) || 0;
}

/** Whether two copies hold the same content, whatever order it is stored in. */
export function sameCollection(spec: CollectionSpec, a: Json, b: Json): boolean {
  if (a === undefined || a === null || b === undefined || b === null) return (a ?? null) === (b ?? null);
  if (spec.type === 'settings' && (!settingsOf(spec, a) || !settingsOf(spec, b))) return sameJson(a, b);
  const left = entriesOf(spec, a);
  const right = entriesOf(spec, b);
  if (left.size !== right.size) return false;
  const at = stampOf(spec);
  for (const [key, l] of left) {
    if (!right.has(key)) return false;
    const r = right.get(key);
    // Every save moves the stamp, so equal stamps mean the same save (and a long history compares fast).
    if (at && at(l) > 0 && at(r) > 0 ? at(l) !== at(r) : !sameJson(l, r)) return false;
  }
  return true;
}

/**
 * Whether the merged copy has to be written here. A setting that only the cloud has, and had at the
 * last sync too, is one this app version does not know: writing it again would change nothing.
 */
export function needsWriting(spec: CollectionSpec, merged: Json, local: Json, base: Json): boolean {
  if (sameCollection(spec, merged, local)) return false;
  const here = spec.type === 'settings' ? settingsOf(spec, local) : null;
  if (!here) return true;
  const known = entriesOf(spec, base);
  return [...entriesOf(spec, merged)].some(([key, v]) => (here[key] === undefined ? !known.has(key) || !sameJson(known.get(key), v) : !sameJson(here[key], v)));
}

const oldest = (entries: Map<string, Json>, at: (v: Json) => number) => {
  let min = Infinity;
  for (const v of entries.values()) min = Math.min(min, at(v));
  return min;
};

function mergeEntries(spec: CollectionSpec, base: Map<string, Json>, local: Map<string, Json>, remote: Map<string, Json>, hints: MergeHints): Map<string, Json> {
  const out = new Map<string, Json>();
  const at = stampOf(spec);
  const oldCap = spec.type === 'settings' ? undefined : spec.oldCap;
  // Entries older than everything in a full copy of an old app version: it ran out of room for them.
  // A copy that had more before and is a little short of full was cut first and tidied up after.
  const droppedBefore = (side: Map<string, Json>, capped?: boolean) => {
    if (!capped || !at || !oldCap) return -Infinity;
    return side.size >= oldCap || (base.size > oldCap && side.size >= oldCap / 2) ? oldest(side, at) : -Infinity;
  };
  const remoteFrom = droppedBefore(remote, hints.remoteCapped);
  const localFrom = droppedBefore(local, hints.localCapped);

  for (const key of new Set([...local.keys(), ...remote.keys()])) {
    const l = local.get(key);
    const r = remote.get(key);
    const known = base.get(key);
    if (l !== undefined && r !== undefined) {
      if (at) out.set(key, at(r) > at(l) ? r : l);
      // New to this device's account: its settings follow the cloud, its lists keep their own copy.
      else if (known === undefined) out.set(key, spec.type === 'settings' ? r : l);
      // Changed here: this device wins, also over a change made there. Not changed here: the cloud's.
      else out.set(key, sameJson(l, known) && hints.superseded?.[key] !== canonical(r) ? r : l);
      continue;
    }
    const only = (l ?? r) as Json;
    if (known === undefined || spec.type === 'settings') { out.set(key, only); continue; }
    // One side removed it, and the removal wins - except over a copy that was changed since.
    const changedSince = at ? at(only) > at(known) : !sameJson(only, known);
    const droppedForSpace = !!at && at(only) <= (l !== undefined ? remoteFrom : localFrom);
    if (changedSince || droppedForSpace) out.set(key, only);
  }
  return out;
}

/** The merged value of one collection. `remote === undefined` means the cloud has nothing yet. */
export function mergeCollection(spec: CollectionSpec, base: Json, local: Json, remote: Json, hints: MergeHints = {}): Json {
  if (remote === undefined || remote === null) return local;
  if (local === undefined || local === null) return remote;
  if (spec.type === 'settings') {
    // Unreadable on one side: the readable one is used.
    if (!settingsOf(spec, remote)) return local;
    if (!settingsOf(spec, local)) return remote;
  }
  const merged = mergeEntries(spec, entriesOf(spec, base), entriesOf(spec, local), entriesOf(spec, remote), hints);
  if (spec.type === 'settings') {
    const settings = Object.fromEntries(merged);
    return spec.json ? canonical(settings) : settings;
  }
  const at = stampOf(spec);
  let entries = [...merged];
  if (at && (spec.type === 'list' || (spec.max && entries.length > spec.max))) entries.sort(([, a], [, b]) => at(b) - at(a));
  if (at && spec.max) entries = entries.slice(0, spec.max);
  return spec.type === 'list' ? entries.map(([, v]) => v) : Object.fromEntries(entries);
}

/**
 * The values in `remote` that `merged` replaces, added to the ones known from before (see
 * MergeHints.superseded). Only for entries without a stamp: the others carry their own proof.
 */
export function supersededValues(spec: CollectionSpec, merged: Json, remote: Json, before: Record<string, string> = {}): Record<string, string> | undefined {
  if (spec.type === 'list' || stampOf(spec)) return undefined;
  const now = entriesOf(spec, merged);
  const out = { ...before };
  for (const [key, r] of entriesOf(spec, remote)) if (now.has(key) && !sameJson(now.get(key), r)) out[key] = canonical(r);
  for (const key of Object.keys(out)) if (!now.has(key) || canonical(now.get(key)) === out[key]) delete out[key];
  return Object.keys(out).length ? out : undefined;
}
