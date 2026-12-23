// autoDownload.ts - "Auto-download next episodes" and "Delete after watching".
//
// Driven by the native player's progress reports. Once an episode is half watched, the next
// few are downloaded (Wi-Fi only unless the viewer says otherwise), so a binge or a flight is
// ready; once an episode is (nearly) finished its download is marked, and removed when the player
// closes, to free the space. Not while it plays: offline, the ending would stop.
import type { AnimeItem, EpisodeItem } from '../providers/aniCliCore';
import { getUserPreferences } from './historyService';
import { downloadsSupported, findCompletedDownload, initDownloads, removeDownload, startDownload } from './downloadService';

const queued = new Set<string>();

// Download ids watched to the end, kept across restarts in case the app closes with the player open.
const WATCHED_KEY = 'anistream_watched_downloads';
let watched: Set<string> | null = null;

function watchedIds(): Set<string> {
  if (watched) return watched;
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(WATCHED_KEY) || '[]');
    watched = new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    watched = new Set();
  }
  return watched;
}

function saveWatched(): void {
  try { globalThis.localStorage?.setItem(WATCHED_KEY, JSON.stringify([...watchedIds()])); } catch { /* storage unavailable */ }
}

/** Removes the downloads watched to the end. Call when nothing is playing. */
export async function deleteWatchedDownloads(): Promise<void> {
  if (!downloadsSupported() || watchedIds().size === 0) return;
  if (!(await getUserPreferences()).deleteWatched) return;
  await initDownloads();
  for (const id of [...watchedIds()]) {
    try {
      await removeDownload(id);
      watchedIds().delete(id);
    } catch {
      // Tried again the next time the player closes.
    }
  }
  saveWatched();
}

/** Wi-Fi or ethernet. Where the browser cannot tell, assume it is not, so mobile data is never spent by surprise. */
function onUnmeteredNetwork(): boolean {
  const type = (navigator as unknown as { connection?: { type?: string } }).connection?.type;
  return type === 'wifi' || type === 'ethernet';
}

export const AUTO_DOWNLOAD_AFTER = 0.5;
export const DELETE_WATCHED_AFTER = 0.92;

export async function handlePlaybackProgress(
  anime: AnimeItem, episode: EpisodeItem, mode: 'sub' | 'dub',
  episodes: EpisodeItem[], positionSec: number, durationSec: number
): Promise<void> {
  if (!downloadsSupported() || !(durationSec > 0)) return;
  const fraction = positionSec / durationSec;
  const key = `${anime.id}|${episode.id}|${mode}`;
  const prefs = await getUserPreferences();

  const count = Math.max(0, Math.min(5, prefs.autoDownloadNext ?? 0));
  if (count > 0 && fraction >= AUTO_DOWNLOAD_AFTER && !queued.has(key)) {
    if (prefs.autoDownloadWifiOnly === false || onUnmeteredNetwork()) {
      queued.add(key);
      const index = episodes.findIndex(e => e.id === episode.id);
      if (index >= 0) {
        for (const next of episodes.slice(index + 1, index + 1 + count)) {
          try { await startDownload(anime, next, mode, { auto: true }); } catch { /* shown in Downloads; do not interrupt playback */ }
        }
      }
    }
  }

  if (prefs.deleteWatched && fraction >= DELETE_WATCHED_AFTER) {
    const record = findCompletedDownload(anime.id, episode.id, mode);
    if (record && !watchedIds().has(record.id)) {
      watchedIds().add(record.id);
      saveWatched();
    }
  }
}
