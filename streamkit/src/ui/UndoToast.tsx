// UndoToast.tsx - "Removed X · Undo", above the dock. Also the hook lists use to hide the waiting item.
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { getPendingRemoval, subscribePendingRemoval, undoRemoval } from '../core/undo.ts';

/** The key of the item waiting to be removed, so lists can leave it out. */
// oxlint-disable-next-line react/only-export-components -- the hook belongs with the bar it serves
export const usePendingRemovalKey = (): string | null =>
  useSyncExternalStore(subscribePendingRemoval, () => getPendingRemoval()?.key ?? null, () => null);

export const UndoToast: React.FC = () => {
  const pending = useSyncExternalStore(subscribePendingRemoval, getPendingRemoval, getPendingRemoval);
  // Removing something with a remote or keyboard takes its button away with it: focus moves to Undo,
  // which no arrow press would reliably find. Focus that is still on something is left alone.
  const undo = useRef<HTMLButtonElement | null>(null);
  const key = pending?.key;
  useEffect(() => {
    if (key && (!document.activeElement || document.activeElement === document.body)) undo.current?.focus({ preventScroll: true });
  }, [key]);
  // The region stays in the page so screen readers hear what appears in it.
  return (
    <div className="undo-region" role="status">
      {pending && (
        <div key={pending.key} className="undo-toast glass-panel">
          <span>Removed {pending.label}</span>
          <button ref={undo} type="button" className="interactive undo-btn" onClick={undoRemoval}>Undo</button>
        </div>
      )}
    </div>
  );
};
