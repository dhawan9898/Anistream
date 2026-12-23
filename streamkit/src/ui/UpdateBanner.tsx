// UpdateBanner.tsx - "Update available" on Home: one tap downloads it and opens Android's installer.
// Styled by each app (.update-banner).
import React from 'react';
import { DownloadCloud, X } from 'lucide-react';
import { getUpdateState, startUpdate, subscribeUpdateState, type AvailableUpdate, type InstallUpdate } from '../core/appUpdate.ts';

interface UpdateBannerProps {
  update: AvailableUpdate;
  install: InstallUpdate;
  /** Settings has the release notes, and the browser download for when this fails. */
  onDetails: () => void;
  onDismiss: () => void;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({ update, install, onDetails, onDismiss }) => {
  const state = React.useSyncExternalStore(subscribeUpdateState, getUpdateState, getUpdateState);
  const version = `v${update.version}${update.prerelease ? ' (beta)' : ''}`;
  const [title, detail, action] =
    state.phase === 'downloading' ? [`Downloading ${version}… ${Math.round(state.percent)}%`, 'You can keep using the app', null]
    : state.phase === 'waiting' ? [`${version} downloaded`, 'Waiting to show the installer', 'Install']
    : state.phase === 'confirm' ? [`${version} is ready`, 'Confirm the update when Android asks', 'Install']
    : state.phase === 'failed' ? ['Update failed', state.message, 'Retry']
    : [`Update available: ${version}`, "Tap here to see what's new", 'Update'];

  return (
    <div className="update-banner animate-fade-in" role="status">
      <DownloadCloud size={20} color="var(--accent-primary)" style={{ flexShrink: 0 }} aria-hidden="true" />
      <button
        onClick={onDetails}
        style={{ minWidth: 0, flex: 1, background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer' }}
      >
        <span style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>{title}</span>
        <span style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detail}</span>
        {state.phase === 'downloading' && (
          <span style={{ display: 'block', height: '3px', marginTop: '5px', borderRadius: '2px', overflow: 'hidden', background: 'var(--border-subtle)' }}>
            <span style={{ display: 'block', height: '100%', background: 'var(--accent-primary)', transformOrigin: 'left', transform: `scaleX(${state.percent / 100})`, transition: 'transform 0.2s' }} />
          </span>
        )}
      </button>
      {action && (
        <button onClick={() => { void startUpdate(update, install); }} className="interactive update-banner-cta">
          {action}
        </button>
      )}
      <button onClick={onDismiss} className="interactive update-banner-close" aria-label="Dismiss update notice">
        <X size={18} />
      </button>
    </div>
  );
};
