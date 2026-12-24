// animeThemesService.ts - CC0 OP/ED song metadata provider backed by
// https://api.animethemes.moe (matched by AniList or MyAnimeList ID).
import { HttpError, request } from 'streamkit/core/http.ts';
import { isOffline, readPersistedJson, writePersistedJson } from '../services/persistentCache.ts';
import { trimOldest } from './boundedCache.ts';

const ANIMETHEMES_ENDPOINT = 'https://api.animethemes.moe/anime';
const REQUEST_TIMEOUT_MS = 8000;
const MAX_CACHE_ENTRIES = 150;
const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;

export interface AnimeTheme {
  type: 'OP' | 'ED';
  sequence: number;
  slug: string;
  songTitle?: string;
  artists: string[];
  episodes?: string;
  nsfw?: boolean;
  spoiler?: boolean;
}

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function parseSequence(rawSeq: unknown, slug: unknown): number {
  if (typeof rawSeq === 'number' && Number.isFinite(rawSeq) && rawSeq > 0) return Math.trunc(rawSeq);
  if (typeof slug === 'string') {
    const m = slug.match(/(\d+)/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 1;
}

/** Pure parser for `https://api.animethemes.moe/anime` payloads. */
export function parseAnimeThemesResponse(data: unknown): AnimeTheme[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const root = data as Record<string, unknown>;
  const animeList = Array.isArray(root.anime) ? root.anime : [];
  const rawThemes: unknown[] = [];
  for (const item of animeList) {
    if (item && typeof item === 'object' && Array.isArray((item as Record<string, unknown>).animethemes)) {
      rawThemes.push(...((item as Record<string, unknown>).animethemes as unknown[]));
    }
  }

  const themes: AnimeTheme[] = [];
  for (const raw of rawThemes) {
    if (!raw || typeof raw !== 'object') continue;
    const t = raw as Record<string, unknown>;
    const rawType = typeof t.type === 'string' ? t.type.trim().toUpperCase() : '';
    if (rawType !== 'OP' && rawType !== 'ED') continue;
    const type: 'OP' | 'ED' = rawType;
    const sequence = parseSequence(t.sequence, t.slug);
    const slug = typeof t.slug === 'string' && t.slug.trim() ? t.slug.trim() : `${type}${sequence}`;

    const songObj = t.song && typeof t.song === 'object' ? (t.song as Record<string, unknown>) : undefined;
    const songTitle = typeof songObj?.title === 'string' && songObj.title.trim() ? songObj.title.trim() : undefined;

    const artists: string[] = [];
    const seenArtists = new Set<string>();
    const rawArtists = Array.isArray(songObj?.artists) ? songObj.artists : [];
    for (const a of rawArtists) {
      if (!a || typeof a !== 'object') continue;
      const name = (a as Record<string, unknown>).name;
      if (typeof name === 'string') {
        const trimmed = name.trim();
        if (trimmed && !seenArtists.has(trimmed)) {
          seenArtists.add(trimmed);
          artists.push(trimmed);
        }
      }
    }

    const rawEntries = Array.isArray(t.animethemeentries) ? t.animethemeentries : [];
    const episodeParts: string[] = [];
    const seenEpisodes = new Set<string>();
    let nsfw = false;
    let spoiler = false;
    for (const entry of rawEntries) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.episodes === 'string') {
        const ep = e.episodes.trim();
        if (ep && !seenEpisodes.has(ep)) {
          seenEpisodes.add(ep);
          episodeParts.push(ep);
        }
      }
      if (e.nsfw === true) nsfw = true;
      if (e.spoiler === true) spoiler = true;
    }

    const theme: AnimeTheme = {
      type,
      sequence,
      slug,
      artists
    };
    if (songTitle !== undefined) theme.songTitle = songTitle;
    if (episodeParts.length > 0) theme.episodes = episodeParts.join(', ');
    if (nsfw) theme.nsfw = true;
    if (spoiler) theme.spoiler = true;
    themes.push(theme);
  }

  return themes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'OP' ? -1 : 1;
    return a.sequence - b.sequence || a.slug.localeCompare(b.slug);
  });
}

const memoryCache = new Map<string, AnimeTheme[]>();
const inFlight = new Map<string, Promise<AnimeTheme[]>>();

function readMemory(key: string): AnimeTheme[] | undefined {
  if (!memoryCache.has(key)) return undefined;
  const val = memoryCache.get(key)!;
  memoryCache.delete(key);
  memoryCache.set(key, val);
  return val;
}

function writeMemory(key: string, value: AnimeTheme[]): void {
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, value);
  trimOldest(memoryCache, MAX_CACHE_ENTRIES);
}

export async function getAnimeThemes(query: {
  anilistId?: number;
  malId?: number;
}): Promise<AnimeTheme[]> {
  const anilistId = toPositiveInt(query.anilistId);
  const malId = toPositiveInt(query.malId);
  if (anilistId === undefined && malId === undefined) return [];

  const cacheKey = anilistId !== undefined ? `al:${anilistId}` : `mal:${malId}`;
  const mem = readMemory(cacheKey);
  if (mem !== undefined) return mem;

  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

  const persistKey = `animethemes:${cacheKey}`;
  const task = (async (): Promise<AnimeTheme[]> => {
    const saved = await readPersistedJson<AnimeTheme[]>(persistKey);
    if (saved) {
      const ttl = saved.value.length > 0 ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
      if (Date.now() - saved.savedAt < ttl || (isOffline() && saved.value.length > 0)) {
        writeMemory(cacheKey, saved.value);
        return saved.value;
      }
    }

    if (isOffline()) return [];

    const site = anilistId !== undefined ? 'AniList' : 'MyAnimeList';
    const externalId = anilistId !== undefined ? anilistId : malId!;
    const url =
      `${ANIMETHEMES_ENDPOINT}?filter[has]=resources&filter[site]=${site}` +
      `&filter[external_id]=${externalId}&include=animethemes.song.artists,animethemes.animethemeentries`;

    try {
      const res = await request(url, { headers: { Accept: 'application/json' } }, { timeoutMs: REQUEST_TIMEOUT_MS, retries: 1 });
      const data: unknown = await res.json();
      const parsed = parseAnimeThemesResponse(data);
      writeMemory(cacheKey, parsed);
      writePersistedJson(persistKey, parsed);
      return parsed;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        writeMemory(cacheKey, []);
        writePersistedJson(persistKey, []);
        return [];
      }
      if (saved?.value?.length) return saved.value;
      return [];
    }
  })().finally(() => {
    if (inFlight.get(cacheKey) === task) inFlight.delete(cacheKey);
  });

  inFlight.set(cacheKey, task);
  return task;
}
