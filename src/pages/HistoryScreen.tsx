// HistoryScreen.tsx - User watch history, bookmarks, and preferences
import React, { useState, useEffect } from 'react';
import { Clock, Bookmark, Trash2, Play, Loader2, X, Download } from 'lucide-react';
import {
  getWatchHistory, clearWatchHistory, removeWatchHistoryItem, getBookmarks,
  isEpisodeFinished, subscribeLibraryChanges, type WatchHistoryItem
} from '../services/historyService';
import type { AnimeItem } from '../providers/aniCliCore';
import { ConfirmModal } from 'streamkit/ui/ConfirmModal.tsx';
import { PosterCard } from '../components/PosterCard';
import { FadeImage } from 'streamkit/ui/FadeImage.tsx';
import { DownloadsList } from '../components/DownloadsList';
import { useDownloads } from '../services/useDownloads';
import type { DownloadRecord } from '../services/downloadService';
import { hapticLight, hapticMedium, hapticWarning, hapticSuccess } from '../services/hapticsService';
import { EmptyState } from 'streamkit/ui/EmptyState.tsx';
import { pressable } from '../components/pressable';
import { removeWithUndo } from 'streamkit/core/undo.ts';
import { usePendingRemovalKey } from 'streamkit/ui/UndoToast.tsx';

interface HistoryScreenProps {
  // True while this tab is the visible one (tabs stay mounted when hidden).
  active: boolean;
  // Plays that episode, continuing from where it was left.
  onPlayHistoryItem: (history: WatchHistoryItem) => void;
  onSelectAnime: (anime: AnimeItem, rect?: DOMRect) => void;
  // Plays a downloaded episode (offline).
  onPlayDownload: (record: DownloadRecord) => void;
  // Empty lists offer a way to fill them: Home.
  onBrowse?: () => void;
  // Goes up each time Downloads should be shown.
  showDownloads?: number;
}

// Titles shown at first, and added by each "Show more".
const PAGE = 60;

export const HistoryScreen: React.FC<HistoryScreenProps> = ({
  active,
  onPlayHistoryItem,
  onSelectAnime,
  onPlayDownload,
  onBrowse,
  showDownloads = 0
}) => {
  const downloads = useDownloads();
  const downloadedCount = downloads.filter(d => d.state === 'completed').length;
  const [activeTab, setActiveTab] = useState<'history' | 'bookmarks' | 'downloads'>('history');
  const [shownFor, setShownFor] = useState(0);
  if (showDownloads !== shownFor) {
    setShownFor(showDownloads);
    setActiveTab('downloads');
  }
  const [visible, setVisible] = useState(PAGE);
  const [historyList, setHistoryList] = useState<WatchHistoryItem[]>([]);
  const [bookmarkedAnime, setBookmarkedAnime] = useState<AnimeItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [confirmingClear, setConfirmingClear] = useState<boolean>(false);

  // Reloaded whenever the tab is opened and whenever history/bookmarks change
  // while it is visible (hidden tabs stay quiet).
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const loadData = async () => {
      const [history, bookmarks] = await Promise.all([getWatchHistory(), getBookmarks()]);
      if (cancelled) return;
      // Show only the last episode watched for each title
      const seen = new Set<string>();
      const singleEpisodePerAnime: WatchHistoryItem[] = [];
      for (const item of history) {
        if (!seen.has(item.animeId)) {
          seen.add(item.animeId);
          singleEpisodePerAnime.push(item);
        }
      }
      setHistoryList(singleEpisodePerAnime);
      setBookmarkedAnime(bookmarks);
      setLoading(false);
    };
    loadData();
    const unsubscribe = subscribeLibraryChanges(loadData);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [active]);

  // A removed entry is hidden at once and only really removed when the Undo bar goes.
  const removing = usePendingRemovalKey();
  const shownHistory = historyList.filter(h => h.animeId !== removing);

  const handleClearHistory = async () => {
    await clearWatchHistory();
    setHistoryList([]);
    setConfirmingClear(false);
    hapticSuccess();
  };

  const handleRemoveItem = (e: React.MouseEvent, item: WatchHistoryItem) => {
    e.stopPropagation(); // don't start playback via the card underneath
    hapticLight();
    // The row goes with its button: keep the remote's focus on the neighbouring entry.
    const row = e.currentTarget.closest<HTMLElement>('.media-row');
    const neighbour = (row?.nextElementSibling ?? row?.previousElementSibling) as HTMLElement | null;
    neighbour?.querySelector<HTMLElement>('.media-row-main')?.focus({ preventScroll: true });
    removeWithUndo({
      key: item.animeId,
      label: item.animeTitle,
      commit: () => removeWatchHistoryItem(item.animeId).then(setHistoryList)
    });
  };

  return (
    <div className="screen-scroll" style={{ paddingBottom: '108px' }}>
      {/* Top Header */}
      <div className="screen-bar" style={{ justifyContent: 'space-between' }}>
        <h1 className="screen-title">My Library</h1>
        
        {activeTab === 'history' && shownHistory.length > 0 && (
          <button
            onClick={() => { hapticWarning(); setConfirmingClear(true); }}
            className="interactive"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--accent-danger)',
              fontSize: '13px',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              minWidth: '44px',
              minHeight: '44px',
              justifyContent: 'center'
            }}
          >
            <Trash2 size={16} />
            <span>Clear</span>
          </button>
        )}
      </div>

      <ConfirmModal
        open={confirmingClear}
        title="Clear Watch History"
        message="Are you sure you want to clear your watch history? This cannot be undone."
        confirmLabel="Clear"
        cancelLabel="Cancel"
        danger
        onConfirm={handleClearHistory}
        onCancel={() => setConfirmingClear(false)}
      />

      {/* Tabs */}
      <div className="seg-fit" style={{ padding: '16px 20px 8px 20px' }}>
        <div className="seg-track">
          <button
            onClick={() => { hapticLight(); setActiveTab('history'); }}
            className={`interactive seg-pill ${activeTab === 'history' ? 'active' : ''}`}
            aria-pressed={activeTab === 'history'}
          >
            <Clock size={16} />
            <span className="seg-label">History</span>
            {shownHistory.length > 0 && <span className="seg-count">{shownHistory.length}</span>}
          </button>
          <button
            onClick={() => { hapticLight(); setActiveTab('bookmarks'); }}
            className={`interactive seg-pill ${activeTab === 'bookmarks' ? 'active' : ''}`}
            aria-pressed={activeTab === 'bookmarks'}
          >
            <Bookmark size={16} />
            <span className="seg-label">My List</span>
            {bookmarkedAnime.length > 0 && <span className="seg-count">{bookmarkedAnime.length}</span>}
          </button>
          <button
            onClick={() => { hapticLight(); setActiveTab('downloads'); }}
            className={`interactive seg-pill ${activeTab === 'downloads' ? 'active' : ''}`}
            aria-pressed={activeTab === 'downloads'}
          >
            <Download size={16} />
            <span className="seg-label">Downloads</span>
            {downloadedCount > 0 && <span className="seg-count">{downloadedCount}</span>}
          </button>
        </div>
      </div>

      {/* Content */}
      <div style={{ padding: '12px 20px' }}>
        {activeTab === 'downloads' ? (
          <DownloadsList onPlay={onPlayDownload} onBrowse={onBrowse} />
        ) : loading ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '60px 0', gap: '10px', color: 'var(--text-secondary)' }}>
            <Loader2 size={24} className="animate-spin" />
          </div>
        ) : activeTab === 'history' ? (
          shownHistory.length === 0 ? (
            <EmptyState
              icon={<Clock size={40} color="var(--accent-primary)" />}
              title="No watch history"
              text="Anime episodes you stream will appear here so you can easily resume."
              action={onBrowse ? { label: 'Find something to watch', onClick: onBrowse } : undefined}
            />
          ) : (
            <div className="tab-panel" style={{ display: 'flex', flexDirection: 'column' }}>
              {shownHistory.slice(0, visible).map((item) => {
                const progressPct = Math.min(100, Math.round((item.currentTime / (item.duration || 1)) * 100));
                const finished = isEpisodeFinished(item);
                return (
                  <div key={`${item.animeId}-${item.episodeId}`} className="media-row">
                    {/* The row and its remove button are siblings, so a remote moves between them. */}
                    <div
                      {...pressable(finished ? `Play the episode after ${item.animeTitle}, episode ${item.episodeNumber}` : `Play ${item.animeTitle}, episode ${item.episodeNumber}`, () => { hapticMedium(); onPlayHistoryItem(item); })}
                      className="interactive media-row-main"
                    >
                      <div className="media-row-thumb">
                        <FadeImage src={item.poster} alt="" loading="lazy" />
                        <span className="play-mark"><Play size={14} fill="currentColor" /></span>
                        <span className="bar"><i style={{ transform: `scaleX(${progressPct / 100})` }} /></span>
                      </div>
                      <div className="media-row-text">
                        <h3>{item.animeTitle}</h3>
                        <p className="status">Episode {item.episodeNumber} · {finished ? 'Watched, plays the next one' : `${progressPct}% watched`}</p>
                      </div>
                    </div>

                    <button
                      onClick={(e) => handleRemoveItem(e, item)}
                      className="interactive glass-pill"
                      style={{
                        width: '44px',
                        height: '44px',
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        border: 'none',
                        color: 'var(--text-muted)',
                        flexShrink: 0
                      }}
                      aria-label={`Remove ${item.animeTitle} episode ${item.episodeNumber} from history`}
                    >
                      <X size={15} />
                    </button>
                  </div>
                );
              })}
              {shownHistory.length > visible && (
                <button onClick={() => { hapticLight(); setVisible(n => n + PAGE); }} className="interactive glass-pill" style={{ alignSelf: 'center', minHeight: '44px', margin: '12px 0', padding: '0 20px', borderRadius: 'var(--radius-pill)', fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Show more
                </button>
              )}
            </div>
          )
        ) : (
          bookmarkedAnime.length === 0 ? (
            <EmptyState
              icon={<Bookmark size={40} color="var(--accent-primary)" />}
              title="Your list is empty"
              text="Tap the bookmark on any title to save it here."
              action={onBrowse ? { label: 'Browse anime', onClick: onBrowse } : undefined}
            />
          ) : (
            <div className="grid-collection tab-panel">
              {bookmarkedAnime.map(anime => <PosterCard key={anime.id} anime={anime} onSelect={onSelectAnime} />)}
            </div>
          )
        )}
      </div>
    </div>
  );
};
