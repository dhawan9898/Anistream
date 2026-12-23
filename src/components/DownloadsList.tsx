// DownloadsList.tsx - Library "Downloads" tab: saved episodes grouped by title.
import React, { useEffect, useMemo, useState } from 'react';
import { Download, WifiOff } from 'lucide-react';
import { FadeImage } from 'streamkit/ui/FadeImage.tsx';
import { ConfirmModal } from 'streamkit/ui/ConfirmModal.tsx';
import { DownloadRow, DownloadsToolbar } from 'streamkit/ui/DownloadControls.tsx';
import {
  downloadNext, downloadsSupported, formatBytes, getDownloadSettings, getOfflinePoster, pauseAllDownloads,
  pauseDownload, removeAllDownloads, removeDownload, resumeDownload, startDownload, type DownloadRecord
} from '../services/downloadService';
import { useDownloads } from '../services/useDownloads';
import { hapticLight, hapticMedium, hapticSuccess, hapticWarning } from '../services/hapticsService';

interface DownloadsListProps {
  onPlay: (record: DownloadRecord) => void;
}

interface Group {
  animeId: string;
  title: string;
  poster?: string;
  items: DownloadRecord[];
}

export const DownloadsList: React.FC<DownloadsListProps> = ({ onPlay }) => {
  const downloads = useDownloads();
  const [posters, setPosters] = useState<Record<string, string>>({});
  const [confirmingClear, setConfirmingClear] = useState(false);

  const groups = useMemo<Group[]>(() => {
    const byAnime = new Map<string, Group>();
    for (const rec of downloads) {
      let g = byAnime.get(rec.anime.id);
      if (!g) {
        g = { animeId: rec.anime.id, title: rec.anime.title, poster: rec.anime.poster, items: [] };
        byAnime.set(rec.anime.id, g);
      }
      g.items.push(rec);
    }
    for (const g of byAnime.values()) {
      g.items.sort((a, b) => parseFloat(a.episode.number) - parseFloat(b.episode.number));
    }
    return [...byAnime.values()];
  }, [downloads]);

  // Cover art saved with the download keeps showing offline.
  useEffect(() => {
    let cancelled = false;
    for (const g of groups) {
      if (posters[g.animeId]) continue;
      getOfflinePoster(g.animeId).then(p => {
        if (p && !cancelled) setPosters(prev => (prev[g.animeId] ? prev : { ...prev, [g.animeId]: p }));
      });
    }
    return () => { cancelled = true; };
  }, [groups, posters]);

  if (!downloadsSupported()) {
    return (
      <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-secondary)' }}>
        <WifiOff size={40} color="var(--accent-primary)" style={{ margin: '0 auto 12px auto', opacity: 0.8 }} />
        <p style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '6px' }}>Downloads need the Android app</p>
        <p style={{ fontSize: '13px' }}>Install the AniStream APK to save episodes and watch them offline.</p>
      </div>
    );
  }

  if (groups.length === 0) {
    return (
      <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-secondary)' }}>
        <Download size={40} color="var(--accent-primary)" style={{ margin: '0 auto 12px auto', opacity: 0.8 }} />
        <p style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '6px' }}>No downloads yet</p>
        <p style={{ fontSize: '13px' }}>Tap the download button on an episode to watch it without internet.</p>
      </div>
    );
  }

  const total = downloads.reduce((sum, r) => sum + (r.state === 'completed' ? r.bytes : 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <DownloadsToolbar
        used={formatBytes(total)}
        unfinished={downloads.filter(r => r.state !== 'completed' && r.state !== 'failed').length}
        paused={getDownloadSettings().pausedAll}
        onPauseAll={paused => { hapticLight(); void pauseAllDownloads(paused); }}
        onDeleteAll={() => { hapticWarning(); setConfirmingClear(true); }}
      />

      <ConfirmModal
        open={confirmingClear}
        title="Delete all downloads"
        message="Every downloaded episode will be removed from this device."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        danger
        onConfirm={async () => { setConfirmingClear(false); await removeAllDownloads(); hapticSuccess(); }}
        onCancel={() => setConfirmingClear(false)}
      />

      {groups.map(g => (
        <div key={g.animeId} className="glass-panel" style={{ borderRadius: 'var(--radius-md)', overflow: 'hidden', padding: '12px' }}>
          <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '8px' }}>
            <div style={{ width: '48px', height: '68px', borderRadius: 'var(--radius-sm)', overflow: 'hidden', flexShrink: 0, background: 'var(--track-bg)' }}>
              <FadeImage src={posters[g.animeId] || g.poster} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.title}</h3>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                {g.items.length} episode{g.items.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          {g.items.map(rec => (
            <DownloadRow
              key={rec.id}
              record={rec}
              label={`Episode ${rec.episode.number}${rec.mode === 'dub' ? ' · Dub' : ''}`}
              formatBytes={formatBytes}
              onTap={hapticLight}
              onPlay={() => { hapticMedium(); onPlay(rec); }}
              onRetry={() => { startDownload(rec.anime, rec.episode, rec.mode).catch(() => undefined); }}
              onPause={() => { void pauseDownload(rec.id); }}
              onResume={() => { void resumeDownload(rec.id); }}
              onDownloadNext={() => { void downloadNext(rec.id); }}
              onDelete={() => { void removeDownload(rec.id); }}
            />
          ))}
        </div>
      ))}
    </div>
  );
};
