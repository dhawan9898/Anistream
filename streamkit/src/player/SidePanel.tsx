// The player's one kind of panel: a column on the right (a bottom sheet on a portrait phone), like
// the native player's. It holds no playback state: the player passes rows and callbacks in.
import React, { useEffect } from 'react';
import { Check, ChevronRight, X } from 'lucide-react';
import { useBackHandler } from '../core/backStack.ts';
import { useDialogFocus } from '../ui/useDialogFocus.ts';
import './player.css';

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

export interface PanelTab {
  id: string;
  label: string;
}

interface SidePanelProps {
  title: string;
  onClose: () => void;
  tabs?: PanelTab[];
  tab?: string;
  onTab?: (id: string) => void;
  children: React.ReactNode;
}

export const SidePanel: React.FC<SidePanelProps> = ({ title, onClose, tabs, tab, onTab, children }) => {
  const ref = useDialogFocus<HTMLDivElement>(true);
  useBackHandler(true, onClose);

  // On the window, so Escape works even after a tap left focus on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // A long season opens at the episode that is playing, not at the top.
  useEffect(() => {
    const body = ref.current?.querySelector<HTMLElement>('.nf-sheet-body');
    const current = body?.querySelector<HTMLElement>('[data-autofocus], [aria-pressed="true"]');
    if (body && current) body.scrollTop = current.offsetTop - (body.clientHeight - current.clientHeight) / 2;
  }, [ref, tab]);

  return (
    // Taps and swipes must not reach the video underneath.
    <div className="nf-layer" data-modal-root="true" onClick={stop} onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop}>
      <div className="nf-scrim" onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className="nf-sheet">
        <div className="nf-sheet-head">
          <h2>{title}</h2>
          <button onClick={onClose} className="nf-icon-btn" aria-label="Close">
            <X size={24} />
          </button>
        </div>
        {tabs && tabs.length > 1 && (
          <div className="nf-tabs" role="tablist">
            {tabs.map(t => (
              <button key={t.id} role="tab" aria-selected={t.id === tab} className="nf-tab" onClick={() => onTab?.(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
        )}
        <div className="nf-sheet-body">{children}</div>
      </div>
    </div>
  );
};

export const PanelHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <h3 className="nf-heading">{children}</h3>
);

interface PanelRowProps {
  label: React.ReactNode;
  detail?: string;
  /** Set on rows that are a choice: the chosen one gets the check mark. */
  checked?: boolean;
  /** For rows that lead on: what is set now. */
  value?: string;
  more?: boolean;
  icon?: React.ReactNode;
  thumbnail?: string;
  number?: string | number;
  current?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export const PanelRow: React.FC<PanelRowProps> = ({
  label, detail, checked, value, more, icon, thumbnail, number, current, disabled, onClick
}) => (
  <button
    className={`nf-row ${checked ? 'is-checked' : ''}`}
    aria-pressed={checked}
    aria-current={current || undefined}
    data-autofocus={current || undefined}
    disabled={disabled}
    onClick={onClick}
  >
    {icon}
    {thumbnail && (
      <span className="nf-thumb">
        <img src={thumbnail} alt="" loading="lazy" decoding="async" />
        {number !== undefined && <b>{number}</b>}
      </span>
    )}
    <span className="nf-row-text">
      <span className="nf-row-label">{label}</span>
      {detail && <span className="nf-row-detail">{detail}</span>}
    </span>
    {value && <span className="nf-row-value">{value}</span>}
    {checked !== undefined && <span className="nf-row-check" aria-hidden="true">{checked && <Check size={20} />}</span>}
    {more && <ChevronRight size={20} aria-hidden="true" />}
  </button>
);
