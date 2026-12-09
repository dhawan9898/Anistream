// dismissed.ts - "Not interested": titles the viewer never wants suggested again. Kept on the device;
// suggestion rails filter them out and re-render when the list changes.

const MAX = 400;
const listeners = new Set<() => void>();
let cache: { key: string; set: Set<string> } | null = null;

function load(storageKey: string): Set<string> {
  if (cache?.key === storageKey) return cache.set;
  let set = new Set<string>();
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(parsed)) set = new Set(parsed.filter((k): k is string => typeof k === 'string').slice(-MAX));
  } catch { /* none */ }
  cache = { key: storageKey, set };
  return set;
}

function save(storageKey: string, set: Set<string>): void {
  try { localStorage.setItem(storageKey, JSON.stringify([...set].slice(-MAX))); } catch { /* still applies this session */ }
  version++;
  listeners.forEach(l => l());
}

let version = 0;

export function isDismissed(storageKey: string, itemKey: string): boolean {
  return load(storageKey).has(itemKey);
}

export function getDismissed(storageKey: string): ReadonlySet<string> {
  return load(storageKey);
}

export function dismiss(storageKey: string, itemKey: string): void {
  const set = load(storageKey);
  set.delete(itemKey);
  set.add(itemKey);
  save(storageKey, set);
}

export function undismiss(storageKey: string, itemKey: string): void {
  const set = load(storageKey);
  if (set.delete(itemKey)) save(storageKey, set);
}

export function clearDismissed(storageKey: string): void {
  load(storageKey).clear();
  save(storageKey, load(storageKey));
}

/** For useSyncExternalStore: a number that changes whenever the list does. */
export function dismissedVersion(): number {
  return version;
}

export function subscribeDismissed(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
