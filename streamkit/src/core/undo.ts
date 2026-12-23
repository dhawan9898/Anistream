// undo.ts - Removing with a way back. The item is only hidden at first and really removed when the
// Undo bar goes (after a few seconds, on the next removal, or when the app is left), so Undo never
// has to put anything back into storage or take a removal back from a synced copy.
export const UNDO_MS = 5000;

export interface PendingRemoval { key: string; label: string; commit: () => void }

let pending: PendingRemoval | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

export const getPendingRemoval = () => pending;

export function subscribePendingRemoval(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Carries out the waiting removal now. */
export function commitRemoval(): void {
  const now = pending;
  if (!now) return;
  pending = null;
  clearTimeout(timer);
  now.commit();
  emit();
}

export function removeWithUndo(removal: PendingRemoval): void {
  commitRemoval();
  pending = removal;
  timer = setTimeout(commitRemoval, UNDO_MS);
  emit();
}

export function undoRemoval(): void {
  if (!pending) return;
  pending = null;
  clearTimeout(timer);
  emit();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') commitRemoval(); });
}
