// Settings.tsx - The building blocks of the Settings screen, shared by AniStream and CineStream (and
// copied in Compose by Mangapill's ui/components/Kit.kt), so all three screens look and read alike:
// a section label, a rounded card, and rows of [icon] title / one-line hint [trailing].
import React from 'react';
import { getUpdateState, resetUpdateState, startUpdate, subscribeUpdateState, type AvailableUpdate, type InstallUpdate } from '../core/appUpdate.ts';

export const SettingsSection: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section style={{ marginBottom: '26px' }}>
    <h2 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-secondary)', margin: '0 4px 10px' }}>
      {title}
    </h2>
    <div className="glass-panel" style={{ borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
      {children}
    </div>
  </section>
);

/** Settings most people never need, folded away at the end of the screen. */
export const AdvancedSettings: React.FC<{ hint: string; onTap?: () => void; children: React.ReactNode }> = ({ hint, onTap, children }) => {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" className="interactive glass-panel advanced-toggle" aria-expanded={open} onClick={() => { onTap?.(); setOpen(v => !v); }}>
        <span>Advanced<small>{hint}</small></span>
        <span className="advanced-mark" aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open && children}
    </>
  );
};

const divider: React.CSSProperties = { borderTop: '1px solid var(--border-subtle)' };

export const SettingsIcon: React.FC<{ danger?: boolean; children: React.ReactNode }> = ({ danger, children }) => (
  <div style={{
    width: '36px', height: '36px', borderRadius: 'var(--radius-sm)', flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: danger ? 'var(--accent-danger-bg)' : 'var(--ghost)',
    color: danger ? 'var(--accent-danger)' : 'var(--text-primary)'
  }}>
    {children}
  </div>
);

export interface SettingsRowProps {
  icon: React.ReactNode;
  title: string;
  hint?: React.ReactNode;
  trailing?: React.ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Every row but the first in a card draws a line above itself. */
  first?: boolean;
}

/** One line of a card. With onClick it is a button; without, plain information. */
export const SettingsRow: React.FC<SettingsRowProps> = ({ icon, title, hint, trailing, onClick, danger, disabled, first }) => {
  const clickable = !!onClick && !disabled;
  // A row with a switch is the switch: focus lands on the row, so the row says on or off.
  const on = clickable && React.isValidElement<{ on: boolean }>(trailing) && trailing.type === Switch ? trailing.props.on : undefined;
  return (
    <div
      className={clickable ? 'interactive' : undefined}
      role={clickable ? (on === undefined ? 'button' : 'switch') : undefined}
      aria-checked={on}
      tabIndex={clickable ? 0 : undefined}
      onClick={clickable ? onClick : undefined}
      onKeyDown={clickable ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick!(); } } : undefined}
      style={{
        ...(first ? {} : divider),
        display: 'flex', alignItems: 'center', gap: '14px', padding: '14px 16px',
        userSelect: 'none', opacity: disabled ? 0.45 : 1
      }}
    >
      <SettingsIcon danger={danger}>{icon}</SettingsIcon>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h3 style={{ fontSize: '15px', fontWeight: 700, color: danger ? 'var(--accent-danger)' : 'var(--text-primary)', letterSpacing: '-0.2px' }}>{title}</h3>
        {hint != null && hint !== '' && (
          <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px', lineHeight: 1.35 }}>{hint}</p>
        )}
      </div>
      {on === undefined ? trailing : <span aria-hidden="true" style={{ display: 'flex' }}>{trailing}</span>}
    </div>
  );
};

/** The on/off switch shown at the end of a toggle row. */
export const Switch: React.FC<{ on: boolean; label: string }> = ({ on, label }) => (
  <div aria-hidden="true" tabIndex={-1} data-label={label} className={`toggle-switch ${on ? 'on' : ''}`} style={{ flexShrink: 0 }}>
    <div className="knob" />
  </div>
);

/** Text at the end of a row: a value ("720p", "12 items") or a size. */
export const RowValue: React.FC<{ children: React.ReactNode; accent?: boolean }> = ({ children, accent }) => (
  <span style={{ fontSize: '13px', fontWeight: 600, color: accent ? 'var(--accent-primary)' : 'var(--text-secondary)', flexShrink: 0, whiteSpace: 'nowrap' }}>
    {children}
  </span>
);

export interface ChoiceRowProps<T extends string> {
  title: string;
  hint?: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onSelect: (id: T) => void;
  disabled?: boolean;
  first?: boolean;
}

/** A setting with a few fixed choices: its name, then a segmented control across the card. */
export function ChoiceRow<T extends string>({ title, hint, options, value, onSelect, disabled, first }: ChoiceRowProps<T>) {
  return (
    <div style={{ ...(first ? {} : divider), padding: '14px 16px 16px', opacity: disabled ? 0.45 : 1 }}>
      <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)', letterSpacing: '-0.2px' }}>{title}</h3>
      {hint && <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px', lineHeight: 1.35 }}>{hint}</p>}
      <div className="seg-track" style={{ marginTop: '12px' }}>
        {options.map(o => (
          <button
            key={o.id}
            disabled={disabled}
            aria-pressed={value === o.id}
            onClick={() => onSelect(o.id)}
            className={`interactive seg-pill ${value === o.id ? 'active' : ''}`}
            style={{ padding: '8px 4px', fontSize: '13px' }}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A short message under the rows of a card ("Backup saved", "Up to date"). */
export const SettingsNote: React.FC<{ children: React.ReactNode; tone?: 'accent' | 'danger' | 'plain' }> = ({ children, tone = 'accent' }) => (
  <div style={{
    ...divider, padding: '10px 16px', fontSize: '13px', fontWeight: 600, lineHeight: 1.4,
    background: tone === 'plain' ? 'transparent' : tone === 'danger' ? 'var(--accent-danger-bg)' : 'var(--accent-soft, rgba(229, 9, 20, 0.14))',
    color: tone === 'plain' ? 'var(--text-secondary)' : tone === 'danger' ? 'var(--accent-danger)' : 'var(--accent-primary)'
  }}>
    {children}
  </div>
);

export type { AvailableUpdate };

export interface UpdateRowsProps {
  appName: string;
  version: string;
  icon: React.ReactNode;
  installIcon: React.ReactNode;
  check: () => Promise<AvailableUpdate | null>;
  /** Downloads the APK in the app and opens Android's installer. */
  install: InstallUpdate;
  /** Hands the APK to the phone's browser; offered when `install` fails. */
  openInBrowser: (apkUrl: string) => Promise<void>;
  onTap?: () => void;
}

/** "Check for updates" as a row of the About card; a found update opens below it. */
export const UpdateRows: React.FC<UpdateRowsProps> = ({ appName, version, icon, installIcon, check, install, openInBrowser, onTap }) => {
  const [info, setInfo] = React.useState<AvailableUpdate | null>(null);
  const [checking, setChecking] = React.useState(false);
  // Shared with the Home banner: an update started there shows its progress here.
  const update = React.useSyncExternalStore(subscribeUpdateState, getUpdateState, getUpdateState);
  const installing = update.phase === 'downloading';
  const progress = update.phase === 'downloading' ? update.percent : 0;
  const failed = update.phase === 'failed';
  const [note, setNote] = React.useState<{ text: string; tone: 'accent' | 'danger' | 'plain' } | null>(null);
  const status = note
    ?? (update.phase === 'failed' ? { text: `Update failed: ${update.message}`, tone: 'danger' as const }
      : update.phase === 'waiting' ? { text: 'Downloaded. The install screen opens when you are back in the app.', tone: 'accent' as const }
      : update.phase === 'confirm' ? { text: 'Downloaded. Confirm the update when Android asks.', tone: 'accent' as const }
      : null);

  const runCheck = async () => {
    if (checking || installing) return;
    onTap?.();
    setChecking(true);
    setNote(null);
    resetUpdateState();
    try {
      const found = await check();
      setInfo(found);
      setNote(found ? null : { text: `${appName} is up to date.`, tone: 'plain' });
    } catch (err) {
      setNote({ text: `Could not check for updates: ${err instanceof Error ? err.message : 'network error'}`, tone: 'danger' });
    } finally {
      setChecking(false);
    }
  };

  const runInstall = () => {
    if (!info || installing) return;
    onTap?.();
    setNote(null);
    void startUpdate(info, install);
  };

  const runBrowser = async () => {
    if (!info) return;
    onTap?.();
    try {
      await openInBrowser(info.apkUrl);
      setNote({ text: 'Downloading in your browser. Open the file when it finishes to update.', tone: 'accent' });
    } catch (err) {
      setNote({ text: `Could not open the download: ${err instanceof Error ? err.message : 'unknown error'}`, tone: 'danger' });
    }
  };

  return (
    <>
      <SettingsRow
        icon={icon}
        title="Check for updates"
        hint={checking ? 'Checking…' : `Installed: v${version}`}
        onClick={runCheck}
        disabled={installing}
        trailing={info ? <RowValue accent>v{info.version} available</RowValue> : undefined}
      />
      {info && (
        <div style={{ ...divider, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' }}>
            <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--accent-primary)' }}>Version {info.version}</span>
            {info.publishedAt && (
              <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{new Date(info.publishedAt).toLocaleDateString()}</span>
            )}
          </div>
          {info.releaseNotes && (
            <p style={{ fontSize: '12px', color: 'var(--text-secondary)', maxHeight: '96px', overflowY: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.4 }}>
              {info.releaseNotes}
            </p>
          )}
          {installing && (
            <div role="progressbar" aria-label="Downloading the update" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}
              style={{ height: '4px', background: 'var(--border-subtle)', borderRadius: '2px', overflow: 'hidden' }}>
              <div style={{ height: '100%', background: 'var(--accent-primary)', transformOrigin: 'left', transform: `scaleX(${progress / 100})`, transition: 'transform 0.2s' }} />
            </div>
          )}
          <button
            className="interactive btn-primary"
            disabled={installing}
            onClick={runInstall}
            style={{ width: '100%', padding: '11px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
          >
            {installIcon}
            {installing ? `Downloading… ${Math.round(progress)}%` : update.phase === 'confirm' || update.phase === 'waiting' ? 'Open the install screen' : 'Download & update'}
          </button>
          {failed && (
            <button className="interactive" onClick={runBrowser} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '11px', fontSize: '13px', fontWeight: 600, color: 'var(--accent-primary)' }}>
              Download in browser instead
            </button>
          )}
        </div>
      )}
      {status && <SettingsNote tone={status.tone}>{status.text}</SettingsNote>}
    </>
  );
};
