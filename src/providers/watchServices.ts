// watchServices.ts - Official services that carry a title in the viewer's country, free ones first.
//
// From TMDB's watch providers, whose data comes from JustWatch: TMDB asks for both to be named where it is
// shown. TMDB gives one page per title and country, not a link per service, so every service opens that page.
import type { AnimeItem } from './aniCliCore';
import { deviceRegion } from '../services/officialSources.ts';
import { readPersistedJson, writePersistedJson } from '../services/persistentCache.ts';
import { apiKey, norm, tmdb } from './tmdbClient.ts';

export interface WatchService { name: string; kind: 'free' | 'ads' | 'flatrate' | 'rent' | 'buy' }
export interface WatchServices { link: string; services: WatchService[] }

export const SERVICE_KIND: Record<WatchService['kind'], string> = { free: 'Free', ads: 'Free with ads', flatrate: 'Subscription', rent: 'Rent', buy: 'Buy' };

type Region = { link?: string } & Partial<Record<WatchService['kind'], Array<{ provider_name?: string; display_priority?: number }>>>;
interface SearchResult { id: number; name?: string; original_name?: string; title?: string; original_title?: string; genre_ids?: number[] }

const FRESH_MS = 24 * 60 * 60 * 1000;
const ANIMATION = 16;

/** TMDB lists a show once, so "Show Season 2" and "Show 2nd Season Part 1" are looked up as "Show". */
export const showTitle = (title: string): string =>
  title.replace(/[\s:,-]*\b(?:(?:final |the final )?season(?: \d+)?|\d+(?:st|nd|rd|th) season|(?:part|cour) \d+)\b.*$/i, '').trim() || title;

/** The one animated title with exactly this name. Two with the same name (a remake) cannot be told apart: null. */
export function exactMatch(results: SearchResult[], titles: string[]): number | null {
  const wanted = new Set(titles.map(norm).filter(Boolean));
  const found = results.filter(r => r.genre_ids?.includes(ANIMATION)
    && [r.name, r.original_name, r.title, r.original_title].some(n => !!n && wanted.has(norm(n))));
  return found.length === 1 ? found[0].id : null;
}

export function servicesIn(region: Region | undefined): WatchServices | null {
  if (!region?.link?.startsWith('https://www.themoviedb.org/')) return null;
  const services: WatchService[] = [];
  for (const kind of ['free', 'ads', 'flatrate', 'rent', 'buy'] as const) {
    for (const p of [...(region[kind] ?? [])].sort((a, b) => (a.display_priority ?? 99) - (b.display_priority ?? 99))) {
      if (p.provider_name && !services.some(s => s.name === p.provider_name)) services.push({ name: p.provider_name, kind });
    }
  }
  return services.length ? { link: region.link, services } : null;
}

const key = (name: string) => norm(name).replace(/\b(?:amazon channel|with ads|plus|premium|standard)\b/g, '').replace(/\s+/g, '');
/** "Crunchyroll" and "Crunchyroll Amazon Channel", "Netflix" and "Netflix Standard with Ads". */
export const sameService = (a: string, b: string): boolean => key(a) === key(b);

/** null: none known in this country, or no TMDB key in this build. Rejects when TMDB cannot be reached. */
export async function getWatchServices(anime: AnimeItem, region = deviceRegion()): Promise<WatchServices | null> {
  const apiKeyValue = apiKey();
  if (!apiKeyValue) return null;
  const cacheKey = `watch1:${region}:${anime.id}`;
  const saved = await readPersistedJson<WatchServices | null>(cacheKey);
  if (saved && Date.now() - saved.savedAt < FRESH_MS) return saved.value;
  const kind = anime.type === 'Movie' ? 'movie' : 'tv';
  const title = kind === 'tv' ? showTitle(anime.title) : anime.title;
  const { results } = await tmdb<{ results?: SearchResult[] }>(`/search/${kind}?query=${encodeURIComponent(title)}`, apiKeyValue);
  const id = exactMatch(results ?? [], [title, ...(anime.altTitles ?? []).map(t => (kind === 'tv' ? showTitle(t) : t))]);
  const found = id === null ? null
    : servicesIn((await tmdb<{ results?: Record<string, Region> }>(`/${kind}/${id}/watch/providers`, apiKeyValue)).results?.[region]);
  writePersistedJson(cacheKey, found);
  return found;
}
