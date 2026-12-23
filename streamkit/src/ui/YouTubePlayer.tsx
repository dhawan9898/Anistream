// YouTubePlayer.tsx - Plays an official upload, or an official playlist, in YouTube's own embedded player.
//
// YouTube's terms shape this screen: its player, controls and ads stay as they are, nothing is drawn over
// the player, playback stops when the app goes to the background, and YouTube is named as the source.
import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { useBackHandler } from '../core/backStack.ts';
import { useDialogFocus } from './useDialogFocus.ts';
import '../styles/youtube.css';

interface YTPlayer {
  getCurrentTime(): number;
  getDuration(): number;
  pauseVideo(): void;
  getPlaylistIndex?(): number;
  loadPlaylist?(opts: { listType: 'playlist'; list: string; index: number; startSeconds: number }): void;
}
interface YTApi { Player: new (el: HTMLIFrameElement, opts: { events: Record<string, (e: { data: number }) => void> }) => YTPlayer }
type YTWindow = Window & { YT?: YTApi; onYouTubeIframeAPIReady?: () => void };

const SAVE_EVERY_MS = 10_000;

let api: Promise<YTApi> | null = null;
/** YouTube's player script, loaded the first time a video is opened. */
function loadApi(): Promise<YTApi> {
  const w = window as YTWindow;
  api ??= new Promise<YTApi>((resolve, reject) => {
    w.onYouTubeIframeAPIReady = () => resolve(w.YT!);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { api = null; s.remove(); reject(new Error('YouTube player script did not load')); };
    document.head.appendChild(s);
  });
  return api;
}

function errorText(code: number): string {
  if (code === 100) return 'This video was taken down from YouTube.';
  if (code === 101 || code === 150) return 'The channel does not allow this video to play here, or not in your country.';
  return "YouTube couldn't play this video here.";
}

/** One upload, or a playlist (a series, one episode after the other). */
export type YouTubeSource = { videoId: string } | { playlistId: string };
/** Where the viewer is. `index` is the place in the playlist, 0 for a single video. */
export interface YouTubePosition { index: number; seconds: number; duration: number }

interface YouTubePlayerProps {
  source: YouTubeSource;
  title: string;
  /** Under the title: must name YouTube, and the channel when known. */
  subtitle: string;
  start?: { index: number; seconds: number };
  onPosition: (position: YouTubePosition) => void;
  onClose: () => void;
}

function youTubeEmbedUrl(source: YouTubeSource, origin: string, startSeconds = 0): string {
  const params = new URLSearchParams({ autoplay: '1', playsinline: '1', rel: '0', enablejsapi: '1', origin });
  if ('playlistId' in source) params.set('list', source.playlistId);
  else params.set('start', String(startSeconds));
  return `https://www.youtube.com/embed/${'playlistId' in source ? 'videoseries' : source.videoId}?${params}`;
}

export const YouTubePlayer: React.FC<YouTubePlayerProps> = ({ source, title, subtitle, start, onPosition, onClose }) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState<string | null>(null);
  useBackHandler(true, onClose);
  const dialogRef = useDialogFocus<HTMLDivElement>(true);
  // The caller remounts the player for another source, so what it opened with holds for its whole life.
  const [opened] = useState(() => ({ source, start, src: youTubeEmbedUrl(source, window.location.origin, start?.seconds) }));
  const latest = useRef({ onPosition, onClose });
  useEffect(() => { latest.current = { onPosition, onClose }; });

  useEffect(() => {
    let player: YTPlayer | null = null;
    let ready = false;
    let gone = false;
    const playlistId = 'playlistId' in opened.source ? opened.source.playlistId : null;
    const save = () => {
      if (!player || !ready) return;
      const seconds = player.getCurrentTime();
      // 0 while a video is still loading: it would wipe the saved place.
      if (seconds > 0) latest.current.onPosition({ index: Math.max(0, player.getPlaylistIndex?.() ?? 0), seconds, duration: player.getDuration() });
    };
    loadApi().then(YT => {
      if (gone || !frame.current) return;
      player = new YT.Player(frame.current, {
        events: {
          onReady: () => {
            ready = true;
            if (playlistId && opened.start) player?.loadPlaylist?.({ listType: 'playlist', list: playlistId, index: opened.start.index, startSeconds: opened.start.seconds });
          },
          onError: e => setError(errorText(e.data))
        }
      });
    }).catch(() => { if (!gone) setError("YouTube couldn't be reached. Check your connection."); });
    const onHidden = () => { if (document.hidden && ready) { save(); player?.pauseVideo(); } };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') latest.current.onClose(); };
    const timer = window.setInterval(save, SAVE_EVERY_MS);
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('keydown', onKey);
    return () => {
      save();
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('keydown', onKey);
    };
  }, [opened]);

  const watchUrl = 'playlistId' in source ? `https://www.youtube.com/playlist?list=${source.playlistId}` : `https://www.youtube.com/watch?v=${source.videoId}`;

  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={`${title} on YouTube`} data-modal-root="true" className="yt-player">
      <div className="yt-player-bar">
        <div className="yt-player-heading">
          <h3>{title}</h3>
          <span>{subtitle}</span>
        </div>
        <button onClick={onClose} className="interactive yt-player-close" aria-label="Close player"><X size={20} /></button>
      </div>
      {error ? (
        <div role="alert" className="yt-player-error">{error}</div>
      ) : (
        <iframe
          ref={frame}
          src={opened.src}
          title={`${title} on YouTube`}
          className="yt-player-frame"
          // YouTube refuses to play (error 153) when it is not told which app embeds it.
          referrerPolicy="strict-origin-when-cross-origin"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
        />
      )}
      <div className="yt-player-links">
        <a href={watchUrl} target="_blank" rel="noopener" className="interactive"><ExternalLink size={14} aria-hidden="true" /> Open in YouTube</a>
        <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener" className="interactive">YouTube Terms of Service</a>
      </div>
    </div>
  );
};
