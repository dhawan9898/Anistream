// aniSkipService.ts - Resolves the real per-episode opening interval so
// "Skip Intro" can jump to where the intro actually ends, instead of a
// guessed, one-size-fits-all timestamp. ani-cli/hianime carry no chapter
// metadata of their own, so this looks the anime up on MyAnimeList (via the
// Jikan API) to get a MAL id, then asks the AniSkip API - a community
// database built for exactly this - for that episode's opening timestamps.

export interface SkipInterval {
  start: number;
  end: number;
}

import { fetchTimed } from 'streamkit/core/http.ts';
import { trimOldest } from './boundedCache.ts';

const FETCH_TIMEOUT_MS = 6000;

// Title -> MAL id (or null if not found), so a multi-episode binge only
// pays for the MAL lookup once.
const malIdCache = new Map<string, number | null>();

// fetchTimed races a timer (the native CapacitorHttp fetch ignores abort signals) and, unlike the
// bare race used before, clears it, so every lookup no longer left a 6 s timer behind.
function fetchWithTimeout(url: string): Promise<Response> {
  return fetchTimed(url, undefined, FETCH_TIMEOUT_MS);
}

export async function resolveMalId(title: string): Promise<number | null> {
  const cacheKey = title.trim().toLowerCase();
  if (malIdCache.has(cacheKey)) return malIdCache.get(cacheKey)!;

  try {
    const res = await fetchWithTimeout(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(title)}&limit=1`);
    if (!res.ok) throw new Error(`Jikan lookup failed (${res.status})`);
    const data = await res.json();
    const malId: number | null = typeof data?.data?.[0]?.mal_id === 'number' ? data.data[0].mal_id : null;
    malIdCache.set(cacheKey, malId);
    trimOldest(malIdCache, 300);
    return malId;
  } catch (err) {
    // Transient failure (timeout, Jikan's 429 rate limit, offline) - don't
    // cache it, or skip markers would stay off for the rest of the session.
    console.warn('[aniSkipService] MAL id lookup failed:', err);
    return null;
  }
}

// (MAL id, episode, length) -> intervals, so re-opening or retrying an
// episode doesn't query AniSkip again.
const skipCache = new Map<string, EpisodeSkipIntervals>();

export interface EpisodeSkipIntervals {
  opening: SkipInterval | null;
  ending: SkipInterval | null;
}

interface AniSkipResponse {
  results?: { skipType?: string; interval?: { startTime?: unknown; endTime?: unknown } }[];
}

function extractInterval(data: AniSkipResponse | null | undefined, skipType: 'op' | 'ed'): SkipInterval | null {
  const result = (data?.results || []).find(r => r?.skipType === skipType);
  const interval = result?.interval;
  if (!interval || typeof interval.startTime !== 'number' || typeof interval.endTime !== 'number' || interval.endTime <= interval.startTime) {
    return null;
  }
  return { start: interval.startTime, end: interval.endTime };
}

// Returns this exact anime + episode's opening and ending [start, end] in
// seconds (either may be null when no real data exists for that one) -
// callers should treat a null half as "don't offer to skip it" rather than
// falling back to a guess.
export async function getEpisodeSkipIntervals(
  title: string,
  episodeNumber: string,
  episodeLengthSeconds: number
): Promise<EpisodeSkipIntervals> {
  const none: EpisodeSkipIntervals = { opening: null, ending: null };
  const epNum = parseInt(episodeNumber, 10);
  if (!title || !isFinite(epNum) || epNum <= 0 || !episodeLengthSeconds || episodeLengthSeconds <= 0) {
    return none;
  }

  const malId = await resolveMalId(title);
  if (!malId) return none;

  const cacheKey = `${malId}:${epNum}:${Math.round(episodeLengthSeconds)}`;
  const hit = skipCache.get(cacheKey);
  if (hit) return hit;

  try {
    const url = `https://api.aniskip.com/v2/skip-times/${malId}/${epNum}?types[]=op&types[]=ed&episodeLength=${Math.round(episodeLengthSeconds)}`;
    const res = await fetchWithTimeout(url);
    if (res.status === 404) {
      // AniSkip's "no timestamps for this episode" - a real answer, cache it.
      skipCache.set(cacheKey, none);
      trimOldest(skipCache, 500);
      return none;
    }
    if (!res.ok) throw new Error(`AniSkip lookup failed (${res.status})`);
    const data = await res.json();
    const result = {
      opening: extractInterval(data, 'op'),
      ending: extractInterval(data, 'ed')
    };
    skipCache.set(cacheKey, result);
    trimOldest(skipCache, 500);
    return result;
  } catch (err) {
    console.warn('[aniSkipService] Skip-time lookup failed:', err);
    return none;
  }
}
