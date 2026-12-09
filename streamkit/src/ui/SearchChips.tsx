// SearchChips.tsx - The chip row under the search bar: the viewer's recent searches first, then
// (optionally) fixed suggestions to fill the row, and "Clear" when there is history. Same look in
// both apps.
import React from 'react';
import { History, Sparkles, X } from 'lucide-react';

interface SearchChipsProps {
  recent: string[];
  /** Shown after the recent ones (those not already there), up to `max` chips in all. */
  suggestions?: readonly string[];
  max?: number;
  onPick: (text: string) => void;
  onClearRecent: () => void;
}

const chipStyle: React.CSSProperties = {
  padding: '7px 14px',
  borderRadius: 'var(--radius-pill)',
  fontSize: '12px',
  fontWeight: 600,
  color: 'var(--text-primary)',
  whiteSpace: 'nowrap',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  flexShrink: 0
};

export const SearchChips: React.FC<SearchChipsProps> = ({ recent, suggestions = [], max = 8, onPick, onClearRecent }) => {
  const seen = new Set(recent.map(s => s.toLowerCase()));
  const fill = suggestions.filter(s => !seen.has(s.toLowerCase())).slice(0, Math.max(0, max - recent.length));
  if (recent.length === 0 && fill.length === 0) return null;
  return (
    <div className="rail" role="list" aria-label="Search suggestions" style={{ gap: '8px', padding: '14px 20px 6px 20px' }}>
      {recent.map(text => (
        <button key={`r-${text}`} role="listitem" onClick={() => onPick(text)} className="interactive glass-pill" style={chipStyle} aria-label={`Search again for ${text}`}>
          <History size={12} color="var(--text-muted)" aria-hidden="true" />
          <span>{text}</span>
        </button>
      ))}
      {fill.map(text => (
        <button key={`s-${text}`} role="listitem" onClick={() => onPick(text)} className="interactive glass-pill" style={chipStyle}>
          <Sparkles size={12} color="var(--accent-primary)" aria-hidden="true" />
          <span>{text}</span>
        </button>
      ))}
      {recent.length > 0 && (
        <button onClick={onClearRecent} className="interactive glass-pill" style={{ ...chipStyle, color: 'var(--text-secondary)' }} aria-label="Clear recent searches">
          <X size={12} aria-hidden="true" />
          <span>Clear</span>
        </button>
      )}
    </div>
  );
};
