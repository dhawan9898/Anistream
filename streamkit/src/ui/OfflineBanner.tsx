// OfflineBanner.tsx - A slim notice while the device has no connection, pointing at what still works.
// It sits above the dock: at the top it would cover a header's buttons or tabs. stage.css gives the screens room for it.
import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

function online(): boolean {
  try { return typeof navigator === 'undefined' || navigator.onLine !== false; } catch { return true; }
}

export function useOnline(): boolean {
  const [isOnline, setOnline] = useState(online);
  useEffect(() => {
    const update = () => setOnline(online());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return isOnline;
}

export const OfflineBanner: React.FC<{ onOpenDownloads?: () => void; what?: string }> = ({ onOpenDownloads, what = 'Downloads still play' }) => {
  const isOnline = useOnline();
  if (isOnline) return null;
  return (
    <div role="status" className="offline-bar" style={{ position: 'fixed', bottom: 'calc(var(--safe-bottom) + 88px)', left: '12px', right: '12px', zIndex: 120, maxWidth: '460px', margin: '0 auto', display: 'flex', alignItems: 'center', gap: '10px', padding: '4px 8px 4px 14px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', boxShadow: 'var(--shadow-lg)' }}>
      <WifiOff size={18} color="var(--accent-amber, #f59e0b)" aria-hidden="true" />
      <span style={{ flex: 1, fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>You're offline. {what}.</span>
      {onOpenDownloads && (
        <button onClick={onOpenDownloads} className="interactive" style={{ minHeight: '44px', padding: '0 12px', border: 'none', borderRadius: '10px', background: 'var(--accent-primary)', color: 'var(--on-accent, #fff)', fontSize: '12px', fontWeight: 700 }}>
          Downloads
        </button>
      )}
    </div>
  );
};
