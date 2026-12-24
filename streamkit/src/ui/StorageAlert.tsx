// StorageAlert.tsx - Says that history and lists cannot be saved because the phone is full, with the
// way to make room. It goes away by itself once a save works again.
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { HardDrive, X } from 'lucide-react';
import { savesFailing, subscribeSavesFailing } from '../core/storageAlert.ts';

export const StorageAlert: React.FC<{ onFreeSpace: () => void }> = ({ onFreeSpace }) => {
  const failing = useSyncExternalStore(subscribeSavesFailing, savesFailing);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => { if (!failing) setDismissed(false); }, [failing]);
  if (!failing || dismissed) return null;
  return (
    <div role="alert" className="storage-alert" style={{ position: 'fixed', top: 'calc(var(--safe-top) + 8px)', left: '12px', right: '12px', zIndex: 121, maxWidth: '460px', margin: '0 auto', display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 4px 8px 14px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', boxShadow: 'var(--shadow-lg)' }}>
      <HardDrive size={18} color="var(--accent-danger)" aria-hidden="true" style={{ flexShrink: 0 }} />
      <span style={{ flex: 1, fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>Your phone is full, so history and My List are not being saved.</span>
      <button onClick={() => { setDismissed(true); onFreeSpace(); }} className="interactive" style={{ minHeight: '44px', padding: '0 12px', border: 'none', borderRadius: '10px', background: 'var(--accent-primary)', color: 'var(--on-accent, #fff)', fontSize: '12px', fontWeight: 700, whiteSpace: 'nowrap' }}>
        Free up space
      </button>
      <button onClick={() => setDismissed(true)} className="interactive" aria-label="Dismiss" style={{ width: '44px', height: '44px', border: 'none', background: 'none', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <X size={18} />
      </button>
    </div>
  );
};
