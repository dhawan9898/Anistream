// aniZipService.ts - Cross-ID, season-offset, and episode metadata resolver
// backed by https://api.ani.zip/mappings (AniList / MAL -> TMDB, TVDB, Kitsu,
// IMDb, AniDB, plus TMDB/TVDB seasonNumber and per-episode metadata).
import { HttpError, request } from 'streamkit/core/http.ts';
import { isOffline, readPersistedJson, writePersistedJson } from '../services/persistentCache.ts';
import { trimOldest } from './boundedCache.ts';

const ANIZIP_ENDPOINT = 'https://api.ani.zip/mappings';
const REQUEST_TIMEOUT_MS = 8000;
const MAX_CACHE_ENTRIES = 200;
const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;

export interface AniZipIds {
  anilistId?: number;
  malId?: number;
  kitsuId?: number;
  themoviedbId?: number;
  tvdbId?: number;
  imdbId?: string;
  anidbId?: number;
}

export interface AniZipEpisode {
  title?: string;
  synopsis?: string;
  thumbnail?: string;
  airDate?: string;
  runtime?: number;
}

export interface AniZipMappings {
  ids: AniZipIds;
  seasonNumber?: number;
  episodes: Map<string, AniZipEpisode>;
}

interface PersistedAniZip {
  ids: AniZipIds;
  seasonNumber?: number;
  episodes: [string, AniZipEpisode][];
}

const PLACEHOLDER_TITLE = /^(title|tba|tbd|n\/a|episode\s*\d+)$/i;

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    }
  }
  return undefined;
}

function toNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function pickEpisodeTitle(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const t = raw.trim();
    return t && !PLACEHOLDER_TITLE.test(t) ? t : undefined;
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const candidates = [obj.en, obj['x-jat'], obj.ja, ...Object.values(obj)];
  for (const c of candidates) {
    if (typeof c === 'string') {
      const t = c.trim();
      if (t && !PLACEHOLDER_TITLE.test(t)) return t;
    }
  }
  return undefined;
}

function inferSeasonNumber(raw: Record<string, unknown>, rawEpisodes: Record<string, unknown>): number | undefined {
  const topLevel = toPositiveInt(raw.seasonNumber);
  if (topLevel !== undefined) return topLevel;

  const counts = new Map<number, number>();
  let firstSeason: number | undefined;
  for (const [key, entry] of Object.entries(rawEpisodes)) {
    if (!/^\d+$/.test(key) || !entry || typeof entry !== 'object') continue;
    const ep = entry as Record<string, unknown>;
    const season = toPositiveInt(ep.seasonNumber);
    if (season === undefined) continue;
    if (firstSeason === undefined) firstSeason = season;
    counts.set(season, (counts.get(season) ?? 0) + 1);
  }
  if (counts.size === 0) return undefined;

  let bestSeason = firstSeason!;
  let bestCount = -1;
  for (const [season, count] of counts.entries()) {
    if (count > bestCount) {
      bestSeason = season;
      bestCount = count;
    }
  }
  return bestSeason;
}

/** Pure parser for `https://api.ani.zip/mappings` payloads. */
export function parseAniZipResponse(data: unknown): AniZipMappings | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const root = data as Record<string, unknown>;
  const rawMappings = root.mappings && typeof root.mappings === 'object' && !Array.isArray(root.mappings)
    ? (root.mappings as Record<string, unknown>)
    : {};

  const ids: AniZipIds = {
    anilistId: toPositiveInt(rawMappings.anilist_id),
    malId: toPositiveInt(rawMappings.mal_id),
    kitsuId: toPositiveInt(rawMappings.kitsu_id),
    themoviedbId: toPositiveInt(rawMappings.themoviedb_id),
    tvdbId: toPositiveInt(rawMappings.thetvdb_id ?? rawMappings.tvdb_id),
    imdbId: toNonEmptyString(rawMappings.imdb_id),
    anidbId: toPositiveInt(rawMappings.anidb_id)
  };

  const rawEpisodes = root.episodes && typeof root.episodes === 'object' && !Array.isArray(root.episodes)
    ? (root.episodes as Record<string, unknown>)
    : {};

  const episodes = new Map<string, AniZipEpisode>();
  for (const [key, value] of Object.entries(rawEpisodes)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const ep = value as Record<string, unknown>;
    const title = pickEpisodeTitle(ep.title);
    const synopsis = toNonEmptyString(ep.overview ?? ep.synopsis);
    const thumbnail = toNonEmptyString(ep.image ?? ep.thumbnail);
    const airDate = toNonEmptyString(ep.airDate ?? ep.airdate ?? ep.airDateUtc);
    const runtime = toPositiveInt(ep.runtime ?? ep.length);
    if (!title && !synopsis && !thumbnail && !airDate && runtime === undefined) continue;
    const item: AniZipEpisode = {};
    if (title !== undefined) item.title = title;
    if (synopsis !== undefined) item.synopsis = synopsis;
    if (thumbnail !== undefined) item.thumbnail = thumbnail;
    if (airDate !== undefined) item.airDate = airDate;
    if (runtime !== undefined) item.runtime = runtime;
    episodes.set(key, item);
  }

  const hasAnyId = Object.values(ids).some(v => v !== undefined);
  if (!hasAnyId && episodes.size === 0) return null;

  const seasonNumber = inferSeasonNumber(root, rawEpisodes);
  return seasonNumber !== undefined
    ? { ids, seasonNumber, episodes }
    : { ids, episodes };
}

const memoryCache = new Map<string, AniZipMappings | null>();
const inFlight = new Map<string, Promise<AniZipMappings | null>>();

function readMemory(key: string): { hit: boolean; value: AniZipMappings | null } {
  if (!memoryCache.has(key)) return { hit: false, value: null };
  const value = memoryCache.get(key)!;
  memoryCache.delete(key);
  memoryCache.set(key, value);
  return { hit: true, value };
}

function writeMemory(key: string, value: AniZipMappings | null): void {
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, value);
  trimOldest(memoryCache, MAX_CACHE_ENTRIES);
}

function serialize(value: AniZipMappings | null): PersistedAniZip | null {
  if (!value) return null;
  return {
    ids: value.ids,
    seasonNumber: value.seasonNumber,
    episodes: Array.from(value.episodes.entries())
  };
}

function hydrate(saved: PersistedAniZip | null): AniZipMappings | null {
  if (!saved) return null;
  return {
    ids: saved.ids ?? {},
    ...(saved.seasonNumber !== undefined ? { seasonNumber: saved.seasonNumber } : {}),
    episodes: new Map(Array.isArray(saved.episodes) ? saved.episodes : [])
  };
}

export async function getAniZipMappings(query: {
  anilistId?: number;
  malId?: number;
}): Promise<AniZipMappings | null> {
  const anilistId = toPositiveInt(query.anilistId);
  const malId = toPositiveInt(query.malId);
  if (anilistId === undefined && malId === undefined) return null;

  const cacheKey = anilistId !== undefined ? `al:${anilistId}` : `mal:${malId}`;
  const mem = readMemory(cacheKey);
  if (mem.hit) return mem.value;

  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

  const persistKey = `anizip:${cacheKey}`;
  const task = (async (): Promise<AniZipMappings | null> => {
    const saved = await readPersistedJson<PersistedAniZip | null>(persistKey);
    if (saved) {
      const ttl = saved.value !== null ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
      if (Date.now() - saved.savedAt < ttl || (isOffline() && saved.value !== null)) {
        const hydrated = hydrate(saved.value);
        writeMemory(cacheKey, hydrated);
        return hydrated;
      }
    }

    if (isOffline()) return null;

    const param = anilistId !== undefined ? `anilist_id=${anilistId}` : `mal_id=${malId}`;
    const url = `${ANIZIP_ENDPOINT}?${param}`;
    try {
      const res = await request(url, undefined, { timeoutMs: REQUEST_TIMEOUT_MS, retries: 1 });
      const data: unknown = await res.json();
      const parsed = parseAniZipResponse(data);
      writeMemory(cacheKey, parsed);
      writePersistedJson(persistKey, serialize(parsed));
      return parsed;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        writeMemory(cacheKey, null);
        writePersistedJson(persistKey, null);
        return null;
      }
      if (saved?.value) {
        return hydrate(saved.value);
      }
      return null;
    }
  })().finally(() => {
    if (inFlight.get(cacheKey) === task) inFlight.delete(cacheKey);
  });

  inFlight.set(cacheKey, task);
  return task;
}
