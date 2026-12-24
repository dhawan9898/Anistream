// aniSkipService.ts - Resolves the real per-episode opening/ending intervals so
// "Skip Intro" / "Skip Outro" jump accurately. Prefers a known MAL id (from
// AniList idMal or AniZip), falls back to a validated Jikan title lookup, routes
// all traffic through streamkit/core/http.ts request(), and persists results
// with positive (7d) and negative (24h) TTLs.
import { HttpError, request } from 'streamkit/core/http.ts';
import { readPersistedJson, writePersistedJson } from '../services/persistentCache.ts';
import { lruGet, lruSet } from './boundedCache.ts';

export interface SkipInterval {
  start: number;
  end: number;
}

export interface EpisodeSkipIntervals {
  opening: SkipInterval | null;
  ending: SkipInterval | null;
}

interface AniSkipResult {
  skipType?: string;
  interval?: { startTime?: unknown; endTime?: unknown };
  episodeLength?: unknown;
}

interface AniSkipResponse {
  results?: AniSkipResult[];
}

const FETCH_TIMEOUT_MS = 6000;
const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;
const MAL_CACHE_MAX = 300;
const SKIP_CACHE_MAX = 500;

const norm = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Title -> MAL id (or null if not found), with in-flight deduplication and LRU eviction.
const malIdCache = new Map<string, number | null>();
const malIdInFlight = new Map<string, Promise<number | null>>();

function pickBestJikanMalId(title: string, items: unknown[]): number | null {
  const wanted = norm(title);
  if (!wanted) return null;
  let bestId: number | null = null;
  let bestScore = 0;

  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as {
      mal_id?: unknown;
      title?: string;
      title_english?: string;
      title_synonyms?: string[];
      titles?: Array<{ title?: string }>;
    };
    if (typeof item.mal_id !== 'number' || item.mal_id <= 0) continue;
    const candidates = [
      item.title,
      item.title_english,
      ...(Array.isArray(item.title_synonyms) ? item.title_synonyms : []),
      ...(Array.isArray(item.titles) ? item.titles.map(t => t?.title) : [])
    ]
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map(norm);

    let score = 0;
    if (candidates.some(c => c === wanted)) score = 3;
    else if (candidates.some(c => c.length >= 4 && wanted.length >= 4 && (c.includes(wanted) || wanted.includes(c)))) score = 1;

    if (score > bestScore) {
      bestScore = score;
      bestId = item.mal_id;
    }
  }
  return bestScore >= 1 ? bestId : null;
}

export async function resolveMalId(title: string): Promise<number | null> {
  const cacheKey = title.trim().toLowerCase();
  if (!cacheKey) return null;
  if (malIdCache.has(cacheKey)) return lruGet(malIdCache, cacheKey) ?? null;

  const pending = malIdInFlight.get(cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<number | null> => {
    const persistKey = `aniskip-mal:${cacheKey}`;
    const saved = await readPersistedJson<number | null>(persistKey);
    if (saved) {
      const ttl = saved.value !== null ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
      if (Date.now() - saved.savedAt < ttl) {
        lruSet(malIdCache, cacheKey, saved.value, MAL_CACHE_MAX);
        return saved.value;
      }
    }

    try {
      const res = await request(
        `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(title)}&limit=5`,
        undefined,
        { timeoutMs: FETCH_TIMEOUT_MS, retries: 1 }
      );
      const data = (await res.json()) as { data?: unknown[] };
      const malId = Array.isArray(data?.data) ? pickBestJikanMalId(title, data.data) : null;
      lruSet(malIdCache, cacheKey, malId, MAL_CACHE_MAX);
      writePersistedJson(persistKey, malId);
      return malId;
    } catch (err) {
      // Transient failure (timeout, Jikan's 429 rate limit, offline) - don't cache it.
      console.warn('[aniSkipService] MAL id lookup failed:', err);
      return saved?.value ?? null;
    }
  })().finally(() => {
    if (malIdInFlight.get(cacheKey) === task) malIdInFlight.delete(cacheKey);
  });

  malIdInFlight.set(cacheKey, task);
  return task;
}

// (MAL id, episode, length) -> intervals
const skipCache = new Map<string, EpisodeSkipIntervals>();
const skipInFlight = new Map<string, Promise<EpisodeSkipIntervals>>();

function extractInterval(
  data: AniSkipResponse | null | undefined,
  skipType: 'op' | 'ed',
  episodeLengthSeconds: number
): SkipInterval | null {
  const candidates = (data?.results || [])
    .filter(r => r?.skipType === skipType)
    .map(r => {
      const interval = r.interval;
      if (!interval || typeof interval.startTime !== 'number' || typeof interval.endTime !== 'number') return null;
      if (!Number.isFinite(interval.startTime) || !Number.isFinite(interval.endTime)) return null;
      const start = Math.max(0, interval.startTime);
      const end = interval.endTime;
      if (end <= start || end - start < 5 || end - start > 300) return null;
      if (episodeLengthSeconds > 0 && end > episodeLengthSeconds + 30) return null;
      const lenDiff = typeof r.episodeLength === 'number' && episodeLengthSeconds > 0
        ? Math.abs(r.episodeLength - episodeLengthSeconds)
        : 9999;
      return { start, end, lenDiff };
    })
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .sort((a, b) => a.lenDiff - b.lenDiff);

  if (candidates.length === 0) return null;
  return { start: candidates[0].start, end: candidates[0].end };
}

/**
 * Returns this exact anime + episode's opening and ending [start, end] in seconds.
 * Pass `knownMalId` (from AniList `idMal` or AniZip) whenever available to skip Jikan lookup.
 */
export async function getEpisodeSkipIntervals(
  title: string,
  episodeNumber: string,
  episodeLengthSeconds: number,
  knownMalId?: number
): Promise<EpisodeSkipIntervals> {
  const none: EpisodeSkipIntervals = { opening: null, ending: null };
  const epNum = parseInt(episodeNumber, 10);
  if ((!title && !knownMalId) || !Number.isFinite(epNum) || epNum <= 0 || !episodeLengthSeconds || episodeLengthSeconds <= 0) {
    return none;
  }

  const malId = typeof knownMalId === 'number' && knownMalId > 0 ? Math.trunc(knownMalId) : await resolveMalId(title);
  if (!malId) return none;

  const roundedLen = Math.round(episodeLengthSeconds);
  const cacheKey = `${malId}:${epNum}:${roundedLen}`;
  const hit = lruGet(skipCache, cacheKey);
  if (hit) return hit;

  const pending = skipInFlight.get(cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<EpisodeSkipIntervals> => {
    const persistKey = `aniskip:${cacheKey}`;
    const saved = await readPersistedJson<EpisodeSkipIntervals>(persistKey);
    if (saved) {
      const hasData = !!(saved.value?.opening || saved.value?.ending);
      const ttl = hasData ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
      if (Date.now() - saved.savedAt < ttl) {
        lruSet(skipCache, cacheKey, saved.value, SKIP_CACHE_MAX);
        return saved.value;
      }
    }

    try {
      const url = `https://api.aniskip.com/v2/skip-times/${malId}/${epNum}?types[]=op&types[]=ed&episodeLength=${roundedLen}`;
      const res = await request(url, undefined, { timeoutMs: FETCH_TIMEOUT_MS, retries: 1 });
      const data = (await res.json()) as AniSkipResponse;
      const result: EpisodeSkipIntervals = {
        opening: extractInterval(data, 'op', episodeLengthSeconds),
        ending: extractInterval(data, 'ed', episodeLengthSeconds)
      };
      lruSet(skipCache, cacheKey, result, SKIP_CACHE_MAX);
      writePersistedJson(persistKey, result);
      return result;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        lruSet(skipCache, cacheKey, none, SKIP_CACHE_MAX);
        writePersistedJson(persistKey, none);
        return none;
      }
      console.warn('[aniSkipService] Skip-time lookup failed:', err);
      return saved?.value ?? none;
    }
  })().finally(() => {
    if (skipInFlight.get(cacheKey) === task) skipInFlight.delete(cacheKey);
  });

  skipInFlight.set(cacheKey, task);
  return task;
}
