// SourceStatusList.tsx - Settings -> Source status: a dot and a plain word per source.
import React from 'react';
import type { SourceState, SourceStatusRow } from '../core/sourceStatus.ts';

const LABEL: Record<SourceState, string> = { working: 'Working', slow: 'Slow', failing: 'Not answering', unknown: 'Not tried yet' };
const COLOR: Record<SourceState, string> = { working: '#34c759', slow: 'var(--accent-amber, #f59e0b)', failing: 'var(--accent-danger, #fb7185)', unknown: 'var(--text-muted)' };

export const SourceStatusList: React.FC<{ rows: SourceStatusRow[]; empty?: string }> = ({ rows, empty = 'Play a few titles and the sources they used show up here.' }) => (
  <div style={{ padding: '0 16px 14px' }}>
    {rows.length === 0 ? (
      <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>{empty}</p>
    ) : rows.map(r => (
      <div key={r.source} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 0' }}>
        <span aria-hidden="true" style={{ width: '9px', height: '9px', borderRadius: '50%', background: COLOR[r.state], flexShrink: 0 }} />
        <span style={{ flex: 1, minWidth: 0, fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.source}</span>
        <span style={{ fontSize: '12px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
          {LABEL[r.state]}{r.ok > 0 && r.medianMs > 0 ? ` · ${(r.medianMs / 1000).toFixed(1)}s` : ''}
        </span>
      </div>
    ))}
  </div>
);
