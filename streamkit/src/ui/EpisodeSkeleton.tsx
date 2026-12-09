// EpisodeSkeleton.tsx - Placeholder episode tiles while a title's episode list loads (the same
// shimmer as the Home rails), instead of a spinner: the page keeps its shape and nothing jumps.
import React from 'react';

export const EpisodeSkeleton: React.FC<{ rows?: number }> = ({ rows = 4 }) => (
  <div role="status" aria-label="Loading episodes" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
    {Array.from({ length: rows }).map((_, i) => (
      <div key={i} className="glass-panel" style={{ borderRadius: 'var(--radius-md)', display: 'flex', gap: '14px', padding: '12px', alignItems: 'center' }}>
        <div className="skeleton" style={{ width: '128px', height: '72px', borderRadius: 'var(--radius-sm)', flexShrink: 0 }} />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div className="skeleton" style={{ height: '14px', width: '70%', borderRadius: '6px' }} />
          <div className="skeleton" style={{ height: '11px', width: '45%', borderRadius: '6px' }} />
        </div>
      </div>
    ))}
  </div>
);
