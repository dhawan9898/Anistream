// historyService.ts - Watch history, bookmarks, and preferences management
import { Preferences } from '@capacitor/preferences';
import type { AnimeItem } from '../providers/aniCliCore';
import { createSerialQueue, createChangeNotifier, parseValidatedList } from 'streamkit/core/library.ts';

export interface WatchHistoryItem {
  animeId: string;
  animeTitle: string;
  poster: string;
  episodeId: string;
  episodeNumber: string;
  currentTime: number;
  duration: number;
  updatedAt: number;
  mode: 'sub' | 'dub';
}

export interface UserPreferences {
  defaultQuality: string;
  defaultMode: 'sub' | 'dub';
  autoSkipIntro: boolean;
  autoPlayNext: boolean;
  subtitlesEnabled?: boolean;
  aspectRatio?: 'fit' | 'crop' | 'fill';
  // Highest video height (px) fetched by Downloads.
  downloadQuality?: '1080' | '720' | '480';
  // After half an episode, download this many of the next ones (0 = off). Wi-Fi only unless false.
  autoDownloadNext?: number;
  autoDownloadWifiOnly?: boolean;
  // Remove an episode's download once it has been watched to the end.
  deleteWatched?: boolean;
  // Bumped when a default changes, so old saved copies of it are reset once.
  prefsVersion?: number;
}

const HISTORY_KEY = 'anistream_watch_history';
const BOOKMARKS_KEY = 'anistream_bookmarks';
const PREFERENCES_KEY = 'anistream_preferences';
const EPISODE_LOG_KEY = 'anistream_episode_log';
const EPISODE_LOG_MAX = 300;

// How far into one episode the viewer got. Kept for every episode watched
// (not just the latest per title) so the episode list can show what has been
// seen and what is half-finished.
export interface EpisodeProgress {
  currentTime: number;
  duration: number;
}

const PREFS_VERSION = 2;

// Auto-Skip Intro is off by default: jumping past the opening without being
// asked surprised people. (v1 saved copies had it on - see getUserPreferences.)
export const DEFAULT_PREFERENCES: UserPreferences = {
  defaultQuality: 'Auto',
  defaultMode: 'sub',
  autoSkipIntro: false,
  autoPlayNext: true,
  subtitlesEnabled: true,
  aspectRatio: 'fit',
  downloadQuality: '720',
  autoDownloadNext: 0,
  autoDownloadWifiOnly: true,
  deleteWatched: false,
  prefsVersion: PREFS_VERSION
};

// All mutations run through one serial queue (see streamkit/core/library):
// read-modify-write updates of the same key must not interleave.
const serialized = createSerialQueue();

// Screens that show history/bookmarks (Home's Continue Watching, the title
// page's Resume button, the Library) stay mounted underneath the player, so
// they subscribe here instead of only reading storage once on mount - which
// left "Resume E3" showing after the user had already watched E4.
const library = createChangeNotifier(err => console.error('Library change listener failed:', err));

export const subscribeLibraryChanges = library.subscribe;
export const setPlaybackActive = library.setPlaybackActive;
const notifyLibraryChanged = library.notify;
const parseList = parseValidatedList;

// Real episode ids are numeric. Older builds saved "<slug>-ep-N" ids for
// made-up placeholder episodes (they only ever played a demo clip), which
// can't be resumed - those entries are dropped.
const isHistoryItem = (value: unknown): boolean => {
  const h = value as Partial<WatchHistoryItem> | null;
  return !!h && typeof h.animeId === 'string' && typeof h.episodeId === 'string' &&
    /^\d+$/.test(h.episodeId) && typeof h.currentTime === 'number' && isFinite(h.currentTime);
};

const isAnimeItem = (value: unknown): boolean => {
  const a = value as Partial<AnimeItem> | null;
  return !!a && typeof a.id === 'string' && typeof a.title === 'string';
};

// Progress ticks are coalesced: while a write is in flight only the newest
// pending tick is kept, instead of queueing one full rewrite per second.
let pendingProgress: WatchHistoryItem | null = null;

export function saveWatchProgress(item: WatchHistoryItem): Promise<void> {
  const alreadyQueued = pendingProgress !== null;
  pendingProgress = item;
  if (alreadyQueued) return serialized(async () => undefined); // resolves once the in-flight write has finished
  return serialized(async () => {
    const latest = pendingProgress;
    pendingProgress = null;
    if (!latest) return;
    try {
      const list = await getWatchHistory();
      const filtered = list.filter(h => h.animeId !== latest.animeId);
      filtered.unshift(latest); // Put most recent first
      const trimmed = filtered.slice(0, 30); // Keep last 30
      await Preferences.set({
        key: HISTORY_KEY,
        value: JSON.stringify(trimmed)
      });
      await recordEpisode(latest);
      notifyLibraryChanged(false);
    } catch (err) {
      console.error("Failed to save watch history:", err);
    }
  });
}

// Every episode ever watched, one entry per title + episode, newest first.
// (HISTORY_KEY keeps only the latest episode per title for Continue Watching.)
async function readEpisodeLog(): Promise<WatchHistoryItem[]> {
  try {
    const { value } = await Preferences.get({ key: EPISODE_LOG_KEY });
    return parseList<WatchHistoryItem>(value, isHistoryItem);
  } catch {
    return [];
  }
}

const logKey = (h: Pick<WatchHistoryItem, 'animeId' | 'episodeId'>) => `${h.animeId}|${h.episodeId}`;

// Progress arrives every few seconds; the (larger) episode log is only
// rewritten every LOG_WRITE_INTERVAL_MS or when the episode changes. The
// latest-per-title list above is written every time, so the log can lag by
// at most that interval and getEpisodeLog() reconciles the two.
const LOG_WRITE_INTERVAL_MS = 20_000;
let lastLogWrite = 0;
let lastLogKey = '';

async function recordEpisode(item: WatchHistoryItem): Promise<void> {
  const key = logKey(item);
  const now = Date.now();
  if (key === lastLogKey && now - lastLogWrite < LOG_WRITE_INTERVAL_MS) return;
  lastLogKey = key;
  lastLogWrite = now;
  const log = (await readEpisodeLog()).filter(h => logKey(h) !== logKey(item));
  log.unshift(item);
  await Preferences.set({ key: EPISODE_LOG_KEY, value: JSON.stringify(log.slice(0, EPISODE_LOG_MAX)) });
}

// All watched episodes for the Library. Entries from before the log existed
// (latest episode per title) are included so nothing disappears on update.
export async function getEpisodeLog(): Promise<WatchHistoryItem[]> {
  const [log, latest] = await Promise.all([readEpisodeLog(), getWatchHistory()]);
  // Per title + episode the newest record wins (the log is written less
  // often than the "latest" list, so it can be a little behind).
  const newest = new Map<string, WatchHistoryItem>();
  for (const h of [...log, ...latest]) {
    const known = newest.get(logKey(h));
    if (!known || h.updatedAt > known.updatedAt) newest.set(logKey(h), h);
  }
  return Array.from(newest.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

// Per-episode progress for one title, keyed by episode id.
export async function getEpisodeProgress(animeId: string): Promise<Record<string, EpisodeProgress>> {
  const result: Record<string, EpisodeProgress> = {};
  for (const h of await getEpisodeLog()) {
    if (h.animeId === animeId && h.duration > 0) {
      result[h.episodeId] = { currentTime: h.currentTime, duration: h.duration };
    }
  }
  return result;
}

export async function getWatchHistory(): Promise<WatchHistoryItem[]> {
  try {
    const { value } = await Preferences.get({ key: HISTORY_KEY });
    return parseList<WatchHistoryItem>(value, isHistoryItem);
  } catch (err) {
    console.error("Failed to load history:", err);
  }
  return [];
}

export function clearWatchHistory(): Promise<void> {
  pendingProgress = null;
  return serialized(async () => {
    await Preferences.remove({ key: HISTORY_KEY });
    await Preferences.remove({ key: EPISODE_LOG_KEY });
    await Preferences.remove({ key: 'anistream_episode_progress' });
    notifyLibraryChanged();
  });
}

// Removes a single history entry (one per anime - saveWatchProgress already
// de-dupes by animeId) without touching the rest of the list.
export function removeWatchHistoryItem(animeId: string): Promise<WatchHistoryItem[]> {
  return serialized(async () => {
    const list = await getWatchHistory();
    const filtered = list.filter(h => h.animeId !== animeId);
    await Preferences.set({
      key: HISTORY_KEY,
      value: JSON.stringify(filtered)
    });
    const log = (await readEpisodeLog()).filter(h => h.animeId !== animeId);
    await Preferences.set({ key: EPISODE_LOG_KEY, value: JSON.stringify(log) });
    notifyLibraryChanged();
    return filtered;
  });
}

// A title saved from a suggestion or Coming Soon carries an AniList id ("al-"), and the same title on
// the streaming site has another: those two are matched by name. Two site entries are only ever
// matched by id, so seasons and remakes stay separate.
const fromCatalog = (a: AnimeItem) => /^(al|mal)-/.test(a.id);
const titleKeys = (a: AnimeItem) => [a.title, ...(Array.isArray(a.altTitles) ? a.altTitles : [])]
  // "!", "'" and "°" are kept: some seasons differ by nothing else (K-On! and K-On!!).
  .map(t => (typeof t === 'string' ? t.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}!'°]+/gu, '') : ''))
  .filter(Boolean);

/** Whether `saved` is one of `candidates`: the title as it is known on screen. */
export function isSameTitle(saved: AnimeItem, candidates: AnimeItem | AnimeItem[]): boolean {
  return (Array.isArray(candidates) ? candidates : [candidates]).some(c => {
    if (c.id === saved.id) return true;
    if (fromCatalog(c) === fromCatalog(saved)) return false;
    const names = new Set(titleKeys(c));
    return titleKeys(saved).some(k => names.has(k));
  });
}

// Bookmarks store the full AnimeItem, not just its id: the Saved tab needs to
// render posters/titles for anime that may only exist as live search/home
// results, not in the small curated FEATURED_ANIME list.
export function toggleBookmark(anime: AnimeItem, ...aliases: AnimeItem[]): Promise<boolean> {
  return serialized(async () => {
    const bookmarks = await getBookmarks();
    const same = [anime, ...aliases];
    const exists = bookmarks.some(b => isSameTitle(b, same));
    const updated = exists ? bookmarks.filter(b => !isSameTitle(b, same)) : [...bookmarks, anime];
    await Preferences.set({
      key: BOOKMARKS_KEY,
      value: JSON.stringify(updated)
    });
    notifyLibraryChanged();
    return !exists;
  });
}

export async function getBookmarks(): Promise<AnimeItem[]> {
  try {
    const { value } = await Preferences.get({ key: BOOKMARKS_KEY });
    return parseList<AnimeItem>(value, isAnimeItem);
  } catch {
    return [];
  }
}

// Saved settings come from disk, a backup file or another device (cloud sync): every field is
// checked, and one with the wrong type falls back to its default instead of reaching the player
// (an unknown defaultMode, a string where a boolean belongs, ...).
export function sanitizePreferences(raw: unknown): UserPreferences {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_PREFERENCES;
  const bool = (v: unknown, fallback: boolean | undefined) => (typeof v === 'boolean' ? v : fallback);
  const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T | undefined): T | undefined =>
    (typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fallback);
  const prefs: UserPreferences = {
    defaultQuality: typeof r.defaultQuality === 'string' && r.defaultQuality.length <= 16 ? r.defaultQuality : d.defaultQuality,
    defaultMode: oneOf(r.defaultMode, ['sub', 'dub'] as const, d.defaultMode) ?? 'sub',
    autoSkipIntro: bool(r.autoSkipIntro, d.autoSkipIntro) ?? false,
    autoPlayNext: bool(r.autoPlayNext, d.autoPlayNext) ?? true,
    subtitlesEnabled: bool(r.subtitlesEnabled, d.subtitlesEnabled),
    aspectRatio: oneOf(r.aspectRatio, ['fit', 'crop', 'fill'] as const, d.aspectRatio),
    downloadQuality: oneOf(r.downloadQuality, ['1080', '720', '480'] as const, d.downloadQuality),
    autoDownloadNext: typeof r.autoDownloadNext === 'number' && isFinite(r.autoDownloadNext)
      ? Math.max(0, Math.min(5, Math.round(r.autoDownloadNext))) : d.autoDownloadNext,
    autoDownloadWifiOnly: bool(r.autoDownloadWifiOnly, d.autoDownloadWifiOnly),
    deleteWatched: bool(r.deleteWatched, d.deleteWatched),
    prefsVersion: typeof r.prefsVersion === 'number' ? r.prefsVersion : (Object.keys(r).length ? 1 : PREFS_VERSION)
  };
  // Copies saved before v2 carry the old "on" default for Auto-Skip Intro
  // (it was persisted by any unrelated settings change): reset it once.
  if ((prefs.prefsVersion ?? 1) < PREFS_VERSION) {
    prefs.autoSkipIntro = false;
    prefs.prefsVersion = PREFS_VERSION;
  }
  return prefs;
}

export async function getUserPreferences(): Promise<UserPreferences> {
  try {
    const { value } = await Preferences.get({ key: PREFERENCES_KEY });
    if (!value) return DEFAULT_PREFERENCES;
    return sanitizePreferences(JSON.parse(value));
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

// Also a read-modify-write: two quick toggles in Settings must not race
// and drop one of the changes.
export function saveUserPreferences(prefs: Partial<UserPreferences>): Promise<void> {
  return serialized(async () => {
    const current = await getUserPreferences();
    const updated = { ...current, ...prefs };
    await Preferences.set({
      key: PREFERENCES_KEY,
      value: JSON.stringify(updated)
    });
  });
}

// True when an entry is effectively finished (credits or less remaining),
// so "resume" should start the episode over / move on instead of dropping
// the viewer into the end credits.
// 'finished' / 'partial' / 'unwatched' for the episode list badges.
export function episodeWatchState(p: EpisodeProgress | undefined): 'finished' | 'partial' | 'unwatched' {
  if (!p) return 'unwatched';
  if (isEpisodeFinished(p)) return 'finished';
  return p.currentTime >= 15 ? 'partial' : 'unwatched';
}

export function isEpisodeFinished(item: Pick<WatchHistoryItem, 'currentTime' | 'duration'>): boolean {
  return item.duration > 0 && (item.duration - item.currentTime <= 30 || item.currentTime / item.duration >= 0.95);
}

const TITLE_MODES_KEY = 'anistream_title_modes';

// Title id -> 'sub' | 'dub'. Anything else in the stored value is dropped: a stored "null" or array
// used to make every later save throw (silently), so the choice was never remembered again.
export function parseTitleModes(value: string | null | undefined): Record<string, 'sub' | 'dub'> {
  const out: Record<string, 'sub' | 'dub'> = {};
  if (!value) return out;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [id, mode] of Object.entries(parsed as Record<string, unknown>)) {
      if (mode === 'sub' || mode === 'dub') out[id] = mode;
    }
  } catch { /* unreadable: start over */ }
  return out;
}

export async function getTitlePreferredMode(animeId: string): Promise<'sub' | 'dub' | null> {
  try {
    const { value } = await Preferences.get({ key: TITLE_MODES_KEY });
    return parseTitleModes(value)[animeId] ?? null;
  } catch {
    return null;
  }
}

export function saveTitlePreferredMode(animeId: string, mode: 'sub' | 'dub'): Promise<void> {
  return serialized(async () => {
    try {
      const { value } = await Preferences.get({ key: TITLE_MODES_KEY });
      const map = parseTitleModes(value);
      if (map[animeId] === mode) return;
      map[animeId] = mode;
      await Preferences.set({ key: TITLE_MODES_KEY, value: JSON.stringify(map) });
    } catch { /* not remembered this time */ }
  });
}

export interface AniStreamBackupData {
  version: number;
  app: 'AniStream';
  exportedAt: number;
  history: WatchHistoryItem[];
  bookmarks: AnimeItem[];
  preferences?: UserPreferences;
  titleModes?: Record<string, 'sub' | 'dub'>;
  episodeLog?: WatchHistoryItem[];
}

export async function exportBackup(): Promise<string> {
  const [history, bookmarks, preferences] = await Promise.all([
    getWatchHistory(),
    getBookmarks(),
    getUserPreferences()
  ]);

  let titleModes: Record<string, 'sub' | 'dub'> = {};
  try {
    const { value } = await Preferences.get({ key: TITLE_MODES_KEY });
    titleModes = parseTitleModes(value);
  } catch { /* none */ }

  const episodeLog = await readEpisodeLog();

  const data: AniStreamBackupData = {
    version: 1,
    app: 'AniStream',
    exportedAt: Date.now(),
    history,
    bookmarks,
    preferences,
    titleModes,
    episodeLog
  };
  return JSON.stringify(data, null, 2);
}

// Runs on the same queue as every other write: cloud sync imports while progress is being saved,
// and the two read-modify-writes used to interleave.
export function importBackup(jsonStr: string): Promise<boolean> {
  return serialized(() => importBackupNow(jsonStr));
}

async function importBackupNow(jsonStr: string): Promise<boolean> {
  try {
    const data = JSON.parse(jsonStr) as Partial<AniStreamBackupData>;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    if (data.app && data.app !== 'AniStream') {
      throw new Error(`Invalid backup file: created by ${data.app}`);
    }

    if (Array.isArray(data.history)) {
      const valid = data.history.filter(isHistoryItem);
      await Preferences.set({ key: HISTORY_KEY, value: JSON.stringify(valid) });
    }

    if (Array.isArray(data.bookmarks)) {
      const valid = data.bookmarks.filter(isAnimeItem);
      await Preferences.set({ key: BOOKMARKS_KEY, value: JSON.stringify(valid) });
    }

    if (data.preferences && typeof data.preferences === 'object') {
      await Preferences.set({ key: PREFERENCES_KEY, value: JSON.stringify(sanitizePreferences(data.preferences)) });
    }

    if (data.titleModes && typeof data.titleModes === 'object') {
      await Preferences.set({ key: TITLE_MODES_KEY, value: JSON.stringify(parseTitleModes(JSON.stringify(data.titleModes))) });
    }

    // The log is a list of history entries (older backups typed it as a map; those are dropped).
    if (Array.isArray(data.episodeLog)) {
      const valid = (data.episodeLog as unknown[]).filter(isHistoryItem).slice(0, EPISODE_LOG_MAX);
      await Preferences.set({ key: EPISODE_LOG_KEY, value: JSON.stringify(valid) });
    }

    notifyLibraryChanged();
    return true;
  } catch (err) {
    console.error('Failed to import AniStream backup:', err);
    throw err;
  }
}

