// GenreOnboarding.tsx - First launch: "What do you like?" Picked genres seed the personal rails until
// the viewer's own history takes over. Skippable; asked once.
import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useDialogFocus } from './useDialogFocus.ts';

export interface GenreOption { id: string; label: string }

interface GenreOnboardingProps {
  open: boolean;
  appName: string;
  genres: readonly GenreOption[];
  onDone: (picked: string[]) => void;
}

const MAX_PICKS = 5;

export const GenreOnboarding: React.FC<GenreOnboardingProps> = ({ open, appName, genres, onDone }) => {
  const [picked, setPicked] = useState<string[]>([]);
  const ref = useDialogFocus<HTMLDivElement>(open);
  // Nothing behind the sheet can take focus: a TV remote's arrows otherwise wandered off to the
  // screen underneath and could not get back to Skip.
  const scrim = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scrim.current;
    if (!open || !el?.parentElement) return;
    const behind = Array.from(el.parentElement.children).filter((c): c is HTMLElement => c !== el && c instanceof HTMLElement && !c.inert);
    behind.forEach(c => { c.inert = true; });
    return () => behind.forEach(c => { c.inert = false; });
  }, [open]);
  if (!open) return null;
  const toggle = (id: string) => setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : p.length >= MAX_PICKS ? p : [...p, id]));
  return (
    <div ref={scrim} className="onboarding-scrim" style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        data-modal-root="true"
        aria-labelledby="onboarding-title"
        className="animate-fade-in onboarding-sheet"
        style={{
          width: '100%', maxWidth: '520px', maxHeight: '86vh', overflowY: 'auto',
          background: 'var(--bg-surface)', borderTop: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-xl) var(--radius-xl) 0 0',
          padding: '24px 20px calc(var(--safe-bottom) + 20px) 20px', boxShadow: 'var(--shadow-lg)'
        }}
      >
        <h2 id="onboarding-title" style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.4px' }}>Welcome to {appName}</h2>
        <p style={{ fontSize: '14px', color: 'var(--text-secondary)', margin: '6px 0 18px 0' }}>
          Pick up to {MAX_PICKS} genres you like, and Home starts with them. Your picks stay on this device.
        </p>
        <div role="group" aria-label="Genres" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {genres.map(g => {
            const on = picked.includes(g.id);
            return (
              <button
                key={g.id}
                onClick={() => toggle(g.id)}
                aria-pressed={on}
                className={`interactive glass-pill chip ${on ? 'active' : ''}`}
                style={{ padding: '9px 14px', borderRadius: 'var(--radius-pill)', fontSize: '13px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '6px', color: on ? undefined : 'var(--text-primary)' }}
              >
                {on && <Check size={14} aria-hidden="true" />}
                {g.label}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: '10px', marginTop: '22px' }}>
          <button
            onClick={() => onDone([])}
            className="interactive glass-pill"
            style={{ flex: 1, padding: '13px', borderRadius: 'var(--radius-md)', fontSize: '14px', fontWeight: 700, color: 'var(--text-secondary)' }}
          >
            Skip
          </button>
          <button
            data-autofocus
            onClick={() => onDone(picked)}
            disabled={picked.length === 0}
            className="interactive"
            style={{ flex: 2, padding: '13px', borderRadius: 'var(--radius-md)', border: 'none', fontSize: '14px', fontWeight: 800, color: 'var(--on-accent, #fff)', background: 'var(--accent-primary)', opacity: picked.length === 0 ? 0.5 : 1 }}
          >
            {picked.length === 0 ? 'Pick a genre' : `Continue with ${picked.length}`}
          </button>
        </div>
      </div>
    </div>
  );
};
