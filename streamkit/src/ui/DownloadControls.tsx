// DownloadControls.tsx - What both apps' Downloads screens are made of: a row per video with pause,
// resume, "download next", retry and delete, the toolbar above them, and the delete question.
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpToLine, Download, Pause, Play, RotateCw, Trash2 } from 'lucide-react';
import { ConfirmModal } from './ConfirmModal.tsx';
import { downloadStatus, type QueueRecord } from '../core/downloadQueue.ts';

/** Asks before a download is deleted. Drawn over the whole screen, and keeps its taps to itself. */
export const DeleteDownloadConfirm: React.FC<{ name: string; open: boolean; finished: boolean; onDelete: () => void; onClose: () => void }> =
  ({ name, open, finished, onDelete, onClose }) => (open ? createPortal(
    <div onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      <ConfirmModal
        open
        title={finished ? 'Delete download' : 'Cancel download'}
        message={finished ? `${name} will be removed from this device.` : `${name} will stop, and what has downloaded so far is deleted.`}
        confirmLabel="Delete"
        cancelLabel="Keep"
        danger
        onConfirm={() => { onClose(); onDelete(); }}
        onCancel={onClose}
      />
    </div>,
    document.body
  ) : null);

const mainArea: React.CSSProperties = { flex: 1, minWidth: 0, minHeight: 44, display: 'flex', alignItems: 'center', gap: '8px' };

const roundButton: React.CSSProperties = {
  width: 44, height: 44, borderRadius: '50%', border: 'none', flexShrink: 0,
  display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)'
};

interface DownloadRowProps {
  record: QueueRecord;
  /** "Episode 4", "S1:E2 · Pilot", a film's title. */
  label: string;
  formatBytes: (bytes: number) => string;
  onPlay: () => void;
  onRetry: () => void;
  onPause: () => void;
  onResume: () => void;
  onDownloadNext: () => void;
  onDelete: () => void;
  onTap?: () => void;
}

export const DownloadRow: React.FC<DownloadRowProps> = ({ record, label, formatBytes, onPlay, onRetry, onPause, onResume, onDownloadNext, onDelete, onTap }) => {
  const [asking, setAsking] = useState(false);
  const done = record.state === 'completed';
  const failed = record.state === 'failed';
  const paused = record.state === 'paused';
  const action = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); onTap?.(); fn(); };

  const main = (
    <>
      <span style={{ width: '30px', height: '30px', borderRadius: '50%', background: done ? 'var(--accent-primary)' : 'var(--track-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        {done ? <Play size={13} fill="var(--on-accent, #fff)" color="var(--on-accent, #fff)" style={{ marginLeft: '1px' }} /> : <Download size={14} color="var(--text-secondary)" />}
      </span>
      <span style={{ display: 'block', flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        <span style={{ fontSize: '12px', color: failed ? 'var(--accent-danger)' : 'var(--text-secondary)', marginTop: '1px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
          {downloadStatus(record, formatBytes)}
        </span>
      </span>
    </>
  );

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 4px', borderTop: '1px solid var(--border-subtle)' }}>
      {/* A finished download plays from a real button, so a keyboard, a TV remote and TalkBack reach it. */}
      {done
        ? <button type="button" onClick={onPlay} aria-label={`Play ${label}, ${downloadStatus(record, formatBytes)}`} className="interactive" style={{ ...mainArea, border: 'none', background: 'none', padding: 0, textAlign: 'left', fontFamily: 'inherit' }}>{main}</button>
        : <div style={mainArea}>{main}</div>}
      {record.state === 'queued' && (
        <button onClick={action(onDownloadNext)} aria-label={`Download ${label} next`} title="Download next" className="interactive glass-pill" style={roundButton}>
          <ArrowUpToLine size={15} />
        </button>
      )}
      {!done && !failed && (
        <button onClick={action(paused ? onResume : onPause)} aria-label={`${paused ? 'Resume' : 'Pause'} ${label}`} className="interactive glass-pill" style={roundButton}>
          {paused ? <Play size={15} /> : <Pause size={15} />}
        </button>
      )}
      {failed && (
        <button onClick={action(onRetry)} aria-label={`Retry ${label}`} className="interactive glass-pill" style={roundButton}>
          <RotateCw size={15} />
        </button>
      )}
      <button
        // Nothing to lose yet: no question.
        onClick={action(() => { if (done || record.percent > 0) setAsking(true); else onDelete(); })}
        aria-label={done ? `Delete ${label}` : `Cancel ${label}`}
        className="interactive glass-pill"
        style={{ ...roundButton, color: 'var(--text-muted)' }}
      >
        <Trash2 size={15} />
      </button>
      {!done && !failed && (
        <span style={{ position: 'absolute', left: 0, bottom: 0, height: 2, width: `${Math.round(record.percent)}%`, background: 'var(--accent-primary)', transition: 'width 0.4s linear' }} />
      )}
      <DeleteDownloadConfirm name={label} open={asking} finished={done} onDelete={onDelete} onClose={() => setAsking(false)} />
    </div>
  );
};

const toolbarButton: React.CSSProperties = {
  background: 'none', border: 'none', fontSize: '13px', fontWeight: 600, minHeight: '44px',
  display: 'flex', alignItems: 'center', gap: '4px'
};

export const DownloadsToolbar: React.FC<{ used: string; unfinished: number; paused: boolean; onPauseAll: (paused: boolean) => void; onDeleteAll: () => void }> =
  ({ used, unfinished, paused, onPauseAll, onDeleteAll }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', color: 'var(--text-secondary)', fontSize: '12px' }}>
      <span style={{ flex: 1 }}>{used} used</span>
      {unfinished > 0 && (
        <button onClick={() => onPauseAll(!paused)} className="interactive" style={{ ...toolbarButton, color: 'var(--accent-primary)' }}>
          {paused ? <Play size={15} /> : <Pause size={15} />}<span>{paused ? 'Resume all' : 'Pause all'}</span>
        </button>
      )}
      <button onClick={onDeleteAll} className="interactive" style={{ ...toolbarButton, color: 'var(--accent-danger)' }}>
        <Trash2 size={15} /><span>Delete all</span>
      </button>
    </div>
  );
