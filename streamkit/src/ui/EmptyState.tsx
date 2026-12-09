// EmptyState.tsx - What an empty list shows: icon, title, one line, and (where
// there is one) the way to fill it, so an empty screen is never a dead end.
import React from 'react';

interface Props {
  icon: React.ReactNode;
  title: string;
  text: string;
  action?: { label: string; onClick: () => void };
}

export const EmptyState: React.FC<Props> = ({ icon, title, text, action }) => (
  <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-secondary)' }}>
    <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '12px', opacity: 0.8 }} aria-hidden="true">{icon}</div>
    <p style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '6px' }}>{title}</p>
    <p style={{ fontSize: '13px', lineHeight: 1.5, maxWidth: '320px', margin: '0 auto' }}>{text}</p>
    {action && (
      <button
        onClick={action.onClick}
        className="interactive glass-pill"
        style={{ marginTop: '18px', padding: '10px 20px', borderRadius: '999px', fontSize: '14px', fontWeight: 700, color: 'var(--text-primary)' }}
      >
        {action.label}
      </button>
    )}
  </div>
);
