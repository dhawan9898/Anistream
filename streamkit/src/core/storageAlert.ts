// storageAlert.ts - Remembers which saves are failing because the phone's storage is full, so the
// app can say so (streamkit/ui/StorageAlert.tsx) instead of losing history and lists without a word.

const failing = new Set<string>();
const listeners = new Set<() => void>();

/** Full storage, as localStorage and LibraryStorePlugin.java report it. */
export function isStorageFull(error: unknown): boolean {
  const e = error as { name?: string; code?: unknown } | null;
  return e?.code === 'STORAGE_FULL' || e?.name === 'QuotaExceededError' || e?.name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

/** Says how the last save of `what` went. */
export function setSaveFailing(what: string, isFailing: boolean): void {
  const before = failing.size > 0;
  if (isFailing) failing.add(what); else failing.delete(what);
  if (before !== failing.size > 0) listeners.forEach(l => l());
}

export const savesFailing = (): boolean => failing.size > 0;

export function subscribeSavesFailing(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
