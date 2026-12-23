// UndoToast.tsx - "Removed X · Undo", above the dock. Also the hook lists use to hide the waiting item.
import React, { useSyncExternalStore } from 'react';
import { getPendingRemoval, subscribePendingRemoval, undoRemoval } from '../core/undo.ts';

/** The key of the item waiting to be removed, so lists can leave it out. */
// oxlint-disable-next-line react/only-export-components -- the hook belongs with the bar it serves
export const usePendingRemovalKey = (): string | null =>
  useSyncExternalStore(subscribePendingRemoval, () => getPendingRemoval()?.key ?? null, () => null);

export const UndoToast: React.FC = () => {
  const pending = useSyncExternalStore(subscribePendingRemoval, getPendingRemoval, getPendingRemoval);
  // The region stays in the page so screen readers hear what appears in it.
  return (
    <div className="undo-region" role="status">
      {pending && (
        <div key={pending.key} className="undo-toast glass-panel">
          <span>Removed {pending.label}</span>
          <button type="button" className="interactive undo-btn" onClick={undoRemoval}>Undo</button>
        </div>
      )}
    </div>
  );
};
