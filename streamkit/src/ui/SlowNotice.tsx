// SlowNotice.tsx - Beside loading skeletons: after a while, say the wait is unusual and offer a retry,
// so a stalled network is not just shimmer until the request gives up.
import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

export const SLOW_AFTER_MS = 8000;

/** Mounted only while loading; give it a new `key` per attempt to start the wait again. */
export const SlowNotice: React.FC<{ onRetry: () => void; style?: React.CSSProperties }> = ({ onRetry, style }) => {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: '12px', padding: '12px 16px', fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', ...style }}>
      <span>Still loading…</span>
      <button type="button" onClick={onRetry} className="interactive glass-pill" style={{ display: 'flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: '0 18px', border: 'none', borderRadius: '999px', fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>
        <RefreshCw size={14} aria-hidden="true" />Try again
      </button>
    </div>
  );
};
