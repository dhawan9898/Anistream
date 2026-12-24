// downloadService.ts - Offline downloads of episodes (Android app only).
//
// The native DownloadsPlugin owns the video files; the shared download queue keeps what the UI needs
// about each download and finds each one's stream in turn (streamkit/core/downloadQueue.ts). This
// file says what an AniStream download is and how its stream is found.
import { Capacitor } from '@capacitor/core';
import { DownloadsPlugin } from '../plugins/downloadsPlugin';
import type { ServerStream } from '../providers/jellyfin';
import { resolveStream } from '../providers/library';
import type { AnimeItem, EpisodeItem, StreamSource, SkipRange } from '../providers/aniCliCore';
import { getUserPreferences } from './historyService';
import { cacheRead, cacheWrite, idbDelete, idbGetAll, idbPut } from './offlineStore';
import { fetchTimed } from 'streamkit/core/http.ts';
import { untilAborted } from 'streamkit/core/untilAborted.ts';
import { createDownloadQueue, type DownloadSettings, type DownloadState, type QueueRecord } from 'streamkit/core/downloadQueue.ts';

export type { DownloadState };

export interface DownloadRecord extends QueueRecord {
  anime: AnimeItem;
  episode: EpisodeItem;
  mode: 'sub' | 'dub';
  intro?: SkipRange;
  outro?: SkipRange;
  /** A server's file holds every language: which one this download is for. */
  preferredAudio?: string;
  hasDub?: boolean;
}

export const downloadsSupported = (): boolean => Capacitor.isNativePlatform();

export const downloadId = (animeId: string, episodeId: string, mode: 'sub' | 'dub'): string =>
  `${animeId}|${episodeId}|${mode}`;

// ------------------------------------------------------------------- queue

/** What the anime CDNs expect when a source names no page of its own. */
const DEFAULT_REFERER = 'https://zokoanime.video/';

async function findStream(rec: DownloadRecord, signal?: AbortSignal) {
  // The lookup itself cannot be stopped, but a paused or removed item must not hold up the queue.
  const resolved = await untilAborted(resolveStream(rec.anime, rec.episode, rec.mode, { fresh: true }), signal);
  if (resolved.isFallback) throw new Error('This episode has no stream available right now.');
  return {
    url: resolved.streamUrl,
    referer: resolved.referer || DEFAULT_REFERER,
    subtitles: resolved.subtitles,
    extra: {
      intro: resolved.intro,
      outro: resolved.outro,
      ...('preferredAudio' in resolved ? { preferredAudio: (resolved as ServerStream).preferredAudio, hasDub: (resolved as ServerStream).hasDub } : {})
    }
  };
}

const queue = createDownloadQueue<DownloadRecord>({
  supported: () => Capacitor.isNativePlatform(),
  bridge: DownloadsPlugin,
  store: {
    all: () => idbGetAll<DownloadRecord>('downloads'),
    put: rec => idbPut('downloads', rec),
    delete: id => idbDelete('downloads', id)
  },
  resolve: findStream,
  quality: async () => Number((await getUserPreferences()).downloadQuality || '720'),
  settingsKey: 'anistream_download_settings',
  // Rows from disk: one with a missing title or episode would crash every screen listing them.
  valid: r => isDownloadRecord(r),
  started: rec => { void savePoster(rec.anime); },
  removed: async (rec, rest) => {
    // The poster is only needed while some episode of the title is stored.
    if (!rest.some(r => r.anime.id === rec.anime.id)) await idbDelete('cache', `poster:${rec.anime.id}`);
  }
});

export const subscribeDownloads = queue.subscribe;
export const getDownloadsSnapshot = queue.snapshot;

/** Loads saved downloads and starts following the native side. Safe to call repeatedly. */
export const initDownloads = queue.init;

export function isDownloadRecord(r: unknown): r is DownloadRecord {
  const d = r as Partial<DownloadRecord> | null;
  return !!d && typeof d.id === 'string' && !!d.anime && typeof d.anime.id === 'string'
    && typeof d.anime.title === 'string' && !!d.episode && typeof d.episode.id === 'string'
    && typeof d.episode.number === 'string' && (d.mode === 'sub' || d.mode === 'dub')
    && typeof d.state === 'string' && Array.isArray(d.subtitles ?? []);
}

// ------------------------------------------------------------------ queries

export const findDownload = (animeId: string, episodeId: string, mode: 'sub' | 'dub'): DownloadRecord | undefined =>
  queue.get(downloadId(animeId, episodeId, mode));

/** A finished download of this episode, in `mode` if possible, else in the other audio. */
export function findCompletedDownload(animeId: string, episodeId: string, mode: 'sub' | 'dub'): DownloadRecord | undefined {
  const exact = findDownload(animeId, episodeId, mode);
  if (exact?.state === 'completed') return exact;
  const other = findDownload(animeId, episodeId, mode === 'sub' ? 'dub' : 'sub');
  return other?.state === 'completed' ? other : undefined;
}

/** Finished downloads of one title, in `mode`, ordered by episode number. */
export function completedEpisodes(animeId: string, mode: 'sub' | 'dub'): EpisodeItem[] {
  return queue.snapshot()
    .filter(r => r.anime.id === animeId && r.mode === mode && r.state === 'completed')
    .map(r => r.episode)
    .sort((a, b) => parseFloat(a.number) - parseFloat(b.number));
}

/** The stream description the player needs to play a download offline. */
export function sourceFromDownload(rec: DownloadRecord): StreamSource {
  return {
    streamUrl: rec.streamUrl,
    quality: 'Offline',
    subtitles: rec.subtitles,
    referer: rec.referer,
    masterUrl: rec.streamUrl,
    qualities: [],
    intro: rec.intro,
    outro: rec.outro,
    ...(rec.preferredAudio ? { preferredAudio: rec.preferredAudio, hasDub: !!rec.hasDub } : {})
  };
}

// ------------------------------------------------------------------ actions

// Cover art is kept as a data URL so the Downloads list still shows it offline.
async function savePoster(anime: AnimeItem): Promise<void> {
  const key = `poster:${anime.id}`;
  if (!anime.poster || await cacheRead(key)) return;
  try {
    // Timed: a stalled image server must not hold the download's last step open.
    const res = await fetchTimed(anime.poster, undefined, 10_000);
    if (!res.ok) return;
    const blob = await res.blob();
    if (blob.size > 600_000 || blob.type.startsWith('text/')) return; // an error page, not art
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    await cacheWrite(key, dataUrl);
  } catch {
    // Best effort: the list falls back to the remote URL.
  }
}

export async function getOfflinePoster(animeId: string): Promise<string | null> {
  return (await cacheRead<string>(`poster:${animeId}`))?.value ?? null;
}

const newRecord = (anime: AnimeItem, episode: EpisodeItem, mode: 'sub' | 'dub'): DownloadRecord => ({
  id: downloadId(anime.id, episode.id, mode),
  anime, episode, mode,
  state: 'queued', percent: 0, bytes: 0, createdAt: Date.now(),
  streamUrl: '', referer: '', subtitles: []
});

/** Queues one download; rejects when it cannot be downloaded. `auto`: queued by the app, not by a tap. */
export async function startDownload(anime: AnimeItem, episode: EpisodeItem, mode: 'sub' | 'dub', { auto = false } = {}): Promise<void> {
  if (!downloadsSupported()) throw new Error('Downloads are only available in the Android app.');
  await queue.start(newRecord(anime, episode, mode), { auto });
}

/**
 * Queues several episodes (a season, or the range shown). Episodes already downloaded or on their way
 * are skipped; the queue outlives a restart.
 */
export async function downloadEpisodes(anime: AnimeItem, episodes: EpisodeItem[], mode: 'sub' | 'dub'): Promise<void> {
  if (!downloadsSupported()) return;
  const handedOver = await queue.add(episodes.map(ep => newRecord(anime, ep, mode)));
  // Failures show on the episode itself.
  handedOver.forEach(p => { p.catch(err => console.warn('[downloads] could not start:', err)); });
}

/** How many of `episodes` still need downloading (not done, queued or in progress). */
export function episodesToDownload(animeId: string, episodes: EpisodeItem[], mode: 'sub' | 'dub'): number {
  return episodes.filter(ep => {
    const r = queue.get(downloadId(animeId, ep.id, mode));
    return !r || r.state === 'failed';
  }).length;
}

export const removeDownload = queue.remove;
export const removeAllDownloads = queue.removeAll;
export const pauseDownload = queue.pause;
export const resumeDownload = queue.resume;
export const downloadNext = queue.downloadNext;
export const pauseAllDownloads = queue.pauseAll;
export const getDownloadSettings = (): DownloadSettings => queue.getSettings();
export const setDownloadSettings = queue.setSettings;

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 / 1024)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
