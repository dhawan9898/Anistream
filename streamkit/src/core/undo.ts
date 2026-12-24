// undo.ts - Removing with a way back. The item is only hidden at first and really removed when the
// Undo bar goes (after a few seconds, on the next removal, or when the app is left), so Undo never
// has to put anything back into storage or take a removal back from a synced copy.
export const UNDO_MS = 5000;

/** `commit` may return a promise: the lists are told when it settles. */
export interface PendingRemoval { key: string; label: string; commit: () => unknown }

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
  const done = now.commit() as PromiseLike<unknown> | undefined;
  // An asynchronous removal: tell the lists only once it is stored, or the row flashes back.
  if (typeof done?.then === 'function') done.then(emit, emit);
  else emit();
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

// On Android the page stays "visible" in the background, so the app says when it leaves the front.
if (typeof window !== 'undefined') window.addEventListener('streamkit:pause', commitRemoval);

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') commitRemoval(); });
}
