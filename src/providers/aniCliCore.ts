// aniCliCore.ts - Port of ani-cli scraping & deobfuscation logic
import { reportError } from '../services/errorReporter.ts';
import { Capacitor } from '@capacitor/core';
import { HttpError, request } from 'streamkit/core/http.ts';
import { resolveHedged } from 'streamkit/providers/hedged.ts';
import { LastGoodStore, ProviderHealth } from 'streamkit/providers/health.ts';
import { freshUnlessSlow } from '../services/freshUnlessSlow.ts';
import { MAX_STALE_MS, isOffline, readPersisted, writePersisted } from '../services/persistentCache.ts';
import { recordAttempt } from 'streamkit/core/sourceStatus.ts';
import { isServerDisabled } from './serverSwitch.ts';

export interface AnimeItem {
  id: string;          // e.g. "solo-leveling-season-2-arise-from-the-shadow-19413"
  title: string;
  poster: string;
  type?: string;       // TV, Movie, OVA
  duration?: string;
  subCount?: number;
  dubCount?: number;
  description?: string;
  banner?: string;
  // Site path of the anime's own page (e.g. "/mushoku-tensei-123"), when
  // known - used to fetch its collection/suggestions.
  path?: string;
  genres?: string[];
  // Set on entries that came from MyAnimeList (Jikan) rather than the
  // streaming site: they must be matched to a real site entry by title
  // (see resolveAnime in catalogService) before episodes can be loaded.
  malId?: number;
  // Other known titles (romaji, synonyms) for matching MAL entries to the site.
  altTitles?: string[];
  // Label shown on collection entries, e.g. "Season 2".
  seasonLabel?: string;
}

export interface EpisodeItem {
  id: string;          // numeric episode id e.g. "12456"
  number: string;      // e.g. "1", "2.5", "12"
  title?: string;
  isFiller?: boolean;
}

export interface SubtitleTrack {
  src: string;
  label: string;
  default?: boolean;
}

// Chapter interval in seconds, e.g. { start: 85, end: 175 }.
export interface SkipRange {
  start: number;
  end: number;
}

export interface StreamSource {
  streamUrl: string;
  quality: string;
  subtitles: SubtitleTrack[];
  referer: string;
  masterUrl?: string;
  qualities?: { quality: string; url: string }[];
  // True only when every real source failed and streamUrl is the built-in
  // demo clip - callers must make this visible, never present it as if it
  // were the real episode.
  isFallback?: boolean;
  // Opening/ending intervals served by the embed player's own sources
  // endpoint (the same data HiAnime's "Skip Intro"/"Skip Outro" uses).
  // Absent when the server didn't tag this episode.
  intro?: SkipRange;
  outro?: SkipRange;
  // WebVTT file mapping time ranges to regions of thumbnail sprite sheets
  // (the player's own scrub-preview data), when the embed offers one.
  spriteVtt?: string;
}

// The sources payload carries chapter markers as { start, end } (seconds);
// some mirrors send [start, end] or numeric strings instead. Untagged
// episodes come back as { start: 0, end: 0 } - treat that as "no data".
export function parseSkipRange(raw: unknown): SkipRange | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as { start?: unknown; startTime?: unknown; end?: unknown; endTime?: unknown };
  const pair: unknown[] = Array.isArray(raw) ? raw : [obj.start ?? obj.startTime, obj.end ?? obj.endTime];
  const start = Number(pair[0]);
  const end = Number(pair[1]);
  if (!isFinite(start) || !isFinite(end) || start < 0 || end <= start) return undefined;
  return { start, end };
}

// Helper to resolve API URLs: the dev server proxies "/api-hianime" to
// https://hianimes.se (see vite.config.ts), which only exists while running
// `npm run dev`. The built APK has no such proxy, so on a native device we
// must hit the real host directly - CapacitorHttp (enabled in
// capacitor.config.ts) routes fetch() through native networking, which
// isn't subject to the browser's CORS / forbidden-header restrictions.
// The single place the JS side names the streaming site. It can be moved
// without an app release (see siteConfig.ts, which also tells the native Java
// resolver); the dev proxy in vite.config.ts carries its own copy.
export const DEFAULT_REMOTE_HOST = "https://hianime.at";
export let REMOTE_HOST = DEFAULT_REMOTE_HOST;

/** Points the app at the site's new address (an https origin). */
export function setRemoteHost(host: string): void {
  if (host === REMOTE_HOST) return;
  REMOTE_HOST = host;
  responseCache.clear();
}

export function getApiBase(): string {
  return Capacitor.isNativePlatform() ? REMOTE_HOST : "/api-hianime";
}

// Small in-memory LRU TTL cache with in-flight de-duplication: the home screen,
// genre rails, detail page and player all ask for the same pages/episode
// lists, and without this each of them hit the site separately (the fastest
// way to get rate-limited or IP-banned). Failures are never cached.
const responseCache = new Map<string, { expires: number; value: Promise<unknown> }>();
const CACHE_MAX_ENTRIES = 80; // pages are large strings - keep the in-memory set modest

function cached<T>(key: string, ttlMs: number, load: (invalidate: () => void) => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = responseCache.get(key);
  if (hit && hit.expires > now) {
    // Refresh recency so Map insertion order behaves as an LRU.
    responseCache.delete(key);
    responseCache.set(key, hit);
    return hit.value as Promise<T>;
  }
  if (hit) responseCache.delete(key);
  let value: Promise<T>;
  const invalidate = () => {
    if (responseCache.get(key)?.value === value) responseCache.delete(key);
  };
  value = load(invalidate);
  responseCache.set(key, { expires: now + ttlMs, value });
  value.catch(() => {
    invalidate();
  });
  while (responseCache.size > CACHE_MAX_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest === undefined) break;
    responseCache.delete(oldest);
  }
  return value;
}

const PAGE_TTL_MS = 5 * 60 * 1000;
const EPISODE_LIST_TTL_MS = 10 * 60 * 1000;
// A page that takes longer than this shows its saved copy, when that is recent enough, while the new
// one keeps loading. Episode lists always wait: an old one would hide the newest episode.
const SLOW_PAGE_MS = 2500;
const STAND_IN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Headers the dev proxy injects automatically; native requests need them set explicitly.
const UPSTREAM_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  // Read on every request: the host can change while the app runs.
  get Referer() { return `${REMOTE_HOST}/`; }
};

function isListingHtmlWorthKeeping(html: string): boolean {
  if (!html) return false;
  const doc = parseHtml(html);
  return doc.querySelectorAll('.film-detail, .flw-item').length > 0;
}

// Fetches a page of the streaming site as HTML. `path` may be a site path
// ("/genre/action") or an absolute URL on the site.
export function fetchSiteHtml(path: string, worthKeeping?: (html: string) => boolean): Promise<string> {
  const sitePath = path.startsWith('http') ? new URL(path).pathname + new URL(path).search : path;
  // Browse pages (home, genres) are kept on disk too; searches are not.
  const persist = !sitePath.startsWith('/search');
  const keep = worthKeeping ?? (sitePath === '/home' || sitePath.startsWith('/home?') ? isListingHtmlWorthKeeping : undefined);
  return cached(`html:${sitePath}`, PAGE_TTL_MS, invalidate => loadPersisted(`html:${sitePath}`, PAGE_TTL_MS, persist, async () => {
    const res = await request(`${getApiBase()}${sitePath}`, {
      headers: {
        'Accept': 'text/html,application/xhtml+xml',
        ...UPSTREAM_HEADERS
      }
    }, { retries: 1 });
    return res.text();
  }, keep, SLOW_PAGE_MS, invalidate));
}

// Pull to refresh: browse pages saved before this moment are no longer "fresh", so the next load
// asks the network. They still stand in when the network fails, so refreshing offline loses nothing.
let browseRefreshedAt = 0;

function isBrowseCacheKey(key: string): boolean {
  return key.startsWith('html:') && !key.startsWith('html:/search');
}

/** Drops the cached browse pages (home feed, genre listings) so they load again from the site. */
export function refreshBrowsePages(): void {
  browseRefreshedAt = Date.now();
  for (const key of [...responseCache.keys()]) {
    if (isBrowseCacheKey(key)) responseCache.delete(key);
  }
}

// Disk layer under the in-memory cache: a copy younger than ttlMs is used
// as is (instant cold start); otherwise the network is asked, and if that
// fails the last saved copy (up to MAX_STALE_MS old) stands in.
async function loadPersisted(
  key: string,
  ttlMs: number,
  persist: boolean,
  load: () => Promise<string>,
  // False for an answer that is not worth keeping (an empty episode list from a site hiccup): it is
  // not saved, and a saved copy, when there is one, is served instead.
  worthKeeping: (value: string) => boolean = () => true,
  // How long the network may take before the saved copy is shown instead; not set = wait for it.
  slowMs?: number,
  invalidate?: () => void
): Promise<string> {
  const minSavedAt = isBrowseCacheKey(key) ? browseRefreshedAt : 0;
  const saved = persist ? await readPersisted(key) : null;
  if (saved && Date.now() - saved.savedAt < ttlMs && saved.savedAt >= minSavedAt) return saved.value;
  // No connection: use the saved copy right away instead of waiting for the
  // request to time out.
  if (saved && isOffline() && Date.now() - saved.savedAt < MAX_STALE_MS) return saved.value;
  const loadAndSave = async (): Promise<string> => {
    const fresh = await load();
    if (!worthKeeping(fresh)) {
      if (saved && worthKeeping(saved.value) && Date.now() - saved.savedAt < MAX_STALE_MS) return saved.value;
      invalidate?.();
      return fresh;
    }
    if (persist) writePersisted(key, fresh);
    return fresh;
  };
  try {
    if (slowMs === undefined) return await loadAndSave();
    // After a pull to refresh the older copy is not good enough to show early.
    const usable = saved && saved.savedAt >= minSavedAt && Date.now() - saved.savedAt < STAND_IN_MAX_AGE_MS;
    const fresh = loadAndSave();
    const { value, standIn } = await freshUnlessSlow(fresh, usable ? saved.value : null, slowMs);
    // The memory cache holds the saved copy now: drop it once the new page is in (only if still this entry).
    if (standIn) fresh.then(() => invalidate?.(), () => undefined);
    return value;
  } catch (err) {
    if (saved && Date.now() - saved.savedAt < MAX_STALE_MS) {
      console.warn(`[aniCliCore] ${key} unreachable, serving the saved copy`, err);
      return saved.value;
    }
    throw err;
  }
}

// The site's pages carry <link rel="preload|modulepreload|stylesheet"> tags for its own scripts and
// styles. Chromium (and so the Android WebView) fetches those even from a DOMParser document that is
// never shown, so every parsed page downloaded the site's JS/CSS bundles in the background. Only
// the markup is needed: links, scripts, styles and iframes are dropped before parsing.
export function stripInertTags(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<(?:link|meta|base|iframe)\b[^>]*>/gi, '');
}

/** Parses a page of the site (or a fragment of one) without fetching anything it references. */
export function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(stripInertTags(html), 'text/html');
}

export function decodeHtmlEntities(str: string): string {
  if (!str) return "";
  const fromCode = (code: number, raw: string) => {
    // An out-of-range reference (&#99999999;) would throw: leave it as written.
    if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return raw;
    return String.fromCodePoint(code);
  };
  // One pass, so "&amp;lt;" becomes "&lt;" (not "<"), and &#x1F600; keeps its surrogate pair.
  return str.replace(/&(?:amp|lt|gt|quot|apos|#039|#x27|#(\d+)|#x([0-9a-fA-F]+));/g, (m, dec, hex) => {
    if (dec !== undefined) return fromCode(Number(dec), m);
    if (hex !== undefined) return fromCode(parseInt(hex, 16), m);
    switch (m) {
      case '&amp;': return '&';
      case '&lt;': return '<';
      case '&gt;': return '>';
      case '&quot;': return '"';
      default: return "'";
    }
  });
}

// Live search only - no curated/mock fallback. Throws on network failure.
export async function searchAnimeLive(query: string): Promise<AnimeItem[]> {
  const cleanKeyword = query.replace(/(^|\s)-+(\w)/g, '$1$2').trim();
  const html = await fetchSiteHtml(`/search?keyword=${encodeURIComponent(cleanKeyword)}`);
  return parseSearchResults(html);
}

// Search anime. Throws on network failure - callers show an error with a
// retry instead of placeholder results.
export async function searchAnime(query: string): Promise<AnimeItem[]> {
  if (!query.trim()) return [];
  return searchAnimeLive(query);
}

// Trending/homepage anime (same card markup as search results).
// The root "/" is just a landing page - /home is the actual suggestions feed.
// Throws when the feed can't be loaded so Home can offer a retry - never
// substitutes placeholder titles that don't exist on the site.
export async function getTrendingAnime(): Promise<AnimeItem[]> {
  // Same cached request the genre menu (catalogService.getGenres) uses.
  const results = parseSearchResults(await fetchSiteHtml('/home'));
  if (results.length === 0) throw new SourceUnavailableError('The home feed came back empty');
  return results;
}

// Parse HTML search results matching ani-cli regex patterns
export function parseSearchResults(html: string): AnimeItem[] {
  const doc = parseHtml(html);

  // Cut off sidebar like ani-cli does: `sed '/id="main-sidebar"/,$d'`
  const sidebar = doc.getElementById("main-sidebar");
  if (sidebar && sidebar.parentNode) {
    sidebar.parentNode.removeChild(sidebar);
  }

  const filmDetails = doc.querySelectorAll(".film-detail");
  const results: AnimeItem[] = [];
  const seenIds = new Set<string>();

  filmDetails.forEach((el) => {
    const titleEl = el.querySelector(".film-name a") as HTMLAnchorElement | null;
    const parentCard = el.closest(".flw-item");
    const posterEl = parentCard?.querySelector(".film-poster img") as HTMLImageElement | null;

    if (!titleEl) return;

    const href = titleEl.getAttribute("href") || "";
    const cleanHref = href.split(/[?#]/)[0];
    const slug = cleanHref.split("/").filter(Boolean).pop() || "";
    const path = sitePathOf(href);
    const rawTitle = titleEl.getAttribute("title") || titleEl.textContent?.trim() || "";
    const title = decodeHtmlEntities(rawTitle).trim();
    const rawPoster = (posterEl?.getAttribute("data-src") || posterEl?.getAttribute("src") || "").trim();
    const isRelativePoster = rawPoster.startsWith("/") && !rawPoster.startsWith("//");
    const poster = isRelativePoster ? (toWebUrl(rawPoster, REMOTE_HOST + '/') || "") : rawPoster;
    const hasValidPoster =
      poster.startsWith("http://") || poster.startsWith("https://") || poster.startsWith("//");

    // Some pages mix in non-anime cards (ad slots, "load more" tiles, slider
    // clones used for seamless looping) alongside real ones with the same
    // .film-detail markup - drop anything missing the essentials or that
    // isn't a real, distinct entry rather than surfacing it as junk.
    const isValid = slug.length > 0 && title.length > 1 && hasValidPoster;
    if (!isValid || seenIds.has(slug)) return;
    seenIds.add(slug);

    const subBadge = (parentCard?.querySelector(".tick-sub") || el.querySelector(".tick-sub"))?.textContent?.trim();
    const dubBadge = (parentCard?.querySelector(".tick-dub") || el.querySelector(".tick-dub"))?.textContent?.trim();
    const epBadge = (parentCard?.querySelector(".tick-eps") || el.querySelector(".tick-eps"))?.textContent?.trim();
    const parseCount = (val: string | undefined): number | undefined => {
      if (!val) return undefined;
      const n = parseInt(val, 10);
      return Number.isFinite(n) && n >= 0 ? n : undefined;
    };

    results.push({
      id: slug,
      title,
      poster,
      path,
      type: parseTypeBadge(el),
      subCount: parseCount(subBadge) ?? parseCount(epBadge),
      // 0 = the site lists no dub for this title; undefined (other sources) = unknown.
      dubCount: parseCount(dubBadge) ?? 0
    });
  });

  return results;
}

const KNOWN_TYPES = ["TV", "Movie", "OVA", "ONA", "Special", "Music"];

function parseTypeBadge(el: Element): string {
  for (const item of Array.from(el.querySelectorAll(".fdi-item"))) {
    const text = item.textContent?.trim() || "";
    const match = KNOWN_TYPES.find(t => t.toLowerCase() === text.toLowerCase());
    if (match) return match;
  }
  return "TV";
}

// True for the site's own host and its mirrors under the same name: the site moves between domains
// (hianime.at now redirects to hianime.fm) and its pages then link to the new one with absolute URLs.
export function isSiteHost(hostname: string, siteHost: string = REMOTE_HOST): boolean {
  const name = (h: string) => h.toLowerCase().replace(/^www\./, '');
  let site: string;
  try { site = name(new URL(siteHost).hostname); } catch { return false; }
  const host = name(hostname);
  if (host === site) return true;
  const label = (h: string) => h.split('.')[0];
  // Same first label and a single-label suffix (hianime.at / hianime.fm), never a subdomain trick
  // such as hianime.evil.example.
  return host.split('.').length === 2 && site.split('.').length === 2 && label(host) === label(site);
}

// Site-relative path of a link on the streaming site ("" when not a link
// to the site itself).
export function sitePathOf(href: string): string {
  if (!href) return "";
  try {
    const url = new URL(href, REMOTE_HOST);
    if (!isSiteHost(url.hostname) && !url.pathname.startsWith('/api-hianime')) return "";
    return url.pathname.replace(/^\/api-hianime/, '');
  } catch {
    return "";
  }
}

// Fetch episodes list. Cached per anime: the detail page and the player
// both need it, and re-opening a title shouldn't refetch it.
// Throws when the list can't be loaded (failures aren't cached, so the
// next call retries) - it never invents episodes.
export function getEpisodes(animeId: string): Promise<EpisodeItem[]> {
  const normId = animeId.includes("-") ? (animeId.split("-").pop() || animeId) : animeId;
  const cacheKey = `episodes:${normId}`;
  const pending = cached(cacheKey, EPISODE_LIST_TTL_MS, async () => {
    const json = await loadPersisted(cacheKey, EPISODE_LIST_TTL_MS, true,
      async () => JSON.stringify(await loadEpisodes(animeId)),
      value => value !== '[]');
    return parseEpisodeList(json);
  });
  // An empty list (an upcoming title, or the site answering nothing for a moment) is not kept for the
  // cache's ten minutes: the next visit asks again instead of showing "no episodes" until then.
  pending.then(list => {
    if (list.length === 0 && responseCache.get(cacheKey)?.value === pending) responseCache.delete(cacheKey);
  }, () => undefined);
  return pending;
}

// A saved episode list is read back from disk: a damaged copy must not reach the screens, which
// call string methods on every entry.
export function parseEpisodeList(json: string): EpisodeItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('The saved episode list is unreadable');
  }
  if (!Array.isArray(parsed)) throw new Error('The saved episode list is unreadable');
  return parsed.filter((e): e is EpisodeItem =>
    !!e && typeof e === 'object' && typeof (e as EpisodeItem).id === 'string' && typeof (e as EpisodeItem).number === 'string');
}

async function loadEpisodes(animeId: string): Promise<EpisodeItem[]> {
  let numericId = animeId.includes("-") ? animeId.split("-").pop() : animeId;
  let endpoint = `${getApiBase()}/api/theme/episode/list/${numericId}`;
  let res: Response;
  try {
    res = await request(endpoint, { headers: UPSTREAM_HEADERS }, { retries: 1 });
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    // The site may have re-numbered the title: find it again by name, but
    // only accept the very same slug - never a different show that
    // happens to be the first search result.
    const slugBase = animeId.replace(/-[0-9]+$/, '');
    if (!slugBase) throw err;
    const found = await searchAnimeLive(slugBase.replace(/-/g, ' '));
    const same = found.find(r => r.id.replace(/-[0-9]+$/, '') === slugBase);
    const newNumericId = same?.id.split("-").pop();
    if (!newNumericId || !/^\d+$/.test(newNumericId) || newNumericId === numericId) throw err;
    endpoint = `${getApiBase()}/api/theme/episode/list/${newNumericId}`;
    res = await request(endpoint, { headers: UPSTREAM_HEADERS }, { retries: 1 });
  }

  // A firewall or error page instead of JSON is a failure, not "this title has no episodes".
  const data = await res.json().catch(() => null) as { html?: unknown } | null;
  if (!data || typeof data !== 'object') throw new Error('Episodes fetch returned an unexpected answer');
  if (typeof data.html !== 'string' || !data.html) return [];

  const doc = parseHtml(data.html);
  const epItems = doc.querySelectorAll(".ep-item");
  const episodes: EpisodeItem[] = [];

  epItems.forEach((ep) => {
    const id = ep.getAttribute("data-id") || "";
    const number = ep.getAttribute("data-number") || "";
    const title = ep.getAttribute("title") || `Episode ${number}`;
    if (id && number) {
      episodes.push({ id, number, title });
    }
  });

  return sortEpisodes(episodes);
}

/**
 * Episodes in number order. Entries without a number ("SP", "OVA") keep their place after the
 * numbered ones: comparing NaN made the order depend on the engine's sort, so lists came out mixed.
 */
export function sortEpisodes(episodes: EpisodeItem[]): EpisodeItem[] {
  const num = (e: EpisodeItem) => { const n = parseFloat(e.number); return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY; };
  return episodes
    .map((e, i) => ({ e, i, n: num(e) }))
    .sort((a, b) => (a.n === b.n ? a.i - b.i : a.n - b.n))
    .map(x => x.e);
}

export async function decryptToken(enc: string): Promise<string> {
  try {
    const base64 = enc.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4;
    const fullBase64 = pad ? base64 + '='.repeat(4 - pad) : base64;
    const raw = atob(fullBase64);
    const encryptedBuf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      encryptedBuf[i] = raw.charCodeAt(i);
    }

    const keyStr = "i?LMTAx0Q6,:}50U";
    const keyBuf = new Uint8Array(32);
    for (let i = 0; i < Math.min(32, keyStr.length); i++) {
      keyBuf[i] = keyStr.charCodeAt(i);
    }

    const ivStr = "W0;27ToaUpl_P%'c";
    const ivBuf = new Uint8Array(ivStr.length);
    for (let i = 0; i < ivStr.length; i++) {
      ivBuf[i] = ivStr.charCodeAt(i);
    }

    const cryptoObj = typeof window !== 'undefined' && window.crypto ? window.crypto : globalThis.crypto;
    const key = await cryptoObj.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, ['decrypt']);
    const decryptedBuf = await cryptoObj.subtle.decrypt({ name: 'AES-CBC', iv: ivBuf }, key, encryptedBuf);
    return new TextDecoder().decode(decryptedBuf);
  } catch (err) {
    console.error("[aniCliCore] decryptToken error:", err);
    return "";
  }
}

function hostOf(rawUrl: string): string {
  try { return new URL(rawUrl).hostname || '(unknown)'; } catch { return '(relative)'; }
}

// Fetch servers and resolve stream
export async function getEpisodeStream(
  animeTitleOrId: string,
  episodeIdOrNumber: string = '1',
  mode: 'sub' | 'dub' = 'sub',
  animeId?: string,
  episodeId?: string
): Promise<StreamSource> {
  const explicitEpId = episodeId && /^\d+$/.test(episodeId) ? episodeId : '';
  const epNum = episodeIdOrNumber.replace(/^.*-ep-/, '').replace(/[^0-9.]/g, '') || '1';

  // 1. First priority: Invoke real ani-cli bridge (when running in Vite dev mode).
  if (!Capacitor.isNativePlatform()) {
    try {
      const rawAnimeId = animeId || animeTitleOrId;
      const cleanQuery = rawAnimeId.replace(/-[0-9]+$/, '').replace(/-/g, ' ');
      const epIdParam = explicitEpId ? `&episodeId=${encodeURIComponent(explicitEpId)}` : '';
      const bridgeUrl = `/api/ani-cli/stream?query=${encodeURIComponent(cleanQuery)}&ep=${encodeURIComponent(epNum)}&mode=${mode}&animeId=${encodeURIComponent(rawAnimeId)}${epIdParam}`;
      console.log(`[aniCliCore] Requesting stream from bridge: animeId="${rawAnimeId}" ep=${epNum} mode=${mode}`);
      const res = await request(bridgeUrl, undefined, { retries: 0 });
      const data = (await res.json().catch(() => null)) as {
        streamUrl?: string;
        rawStreamUrl?: string;
        qualities?: { quality: string; url: string }[];
        subtitles?: unknown;
        referer?: string;
        intro?: unknown;
        outro?: unknown;
        spriteVtt?: string;
      } | null;
      if (data?.streamUrl) {
        const subCount = Array.isArray(data.subtitles) ? data.subtitles.length : 0;
        console.log(`[aniCliCore] Received stream from bridge: host=${hostOf(data.rawStreamUrl || data.streamUrl)} subtitles=${subCount}`);
        const qualities = Array.isArray(data.qualities) && data.qualities.length > 0
          ? data.qualities
          : [{ quality: "Auto", url: data.streamUrl }];
        return {
          streamUrl: data.streamUrl,
          quality: qualities[0]?.quality || "Auto",
          subtitles: parseSubtitleTracks(data.subtitles),
          referer: data.referer || `${REMOTE_HOST}/`,
          masterUrl: data.streamUrl,
          qualities,
          intro: parseSkipRange(data.intro),
          outro: parseSkipRange(data.outro),
          ...(typeof data.spriteVtt === 'string' && data.spriteVtt ? { spriteVtt: data.spriteVtt } : {})
        };
      }
    } catch (err) {
      console.warn("[aniCliCore] bridge call failed, falling back to direct scraper:", err);
    }
  }

  // 2. Secondary fallback (and primary path on Capacitor Native App): direct scrape
  let rootError: unknown = undefined;
  try {
    let targetEpisodeId = explicitEpId;
    if (!targetEpisodeId) {
      let numericAnimeId = (animeId || animeTitleOrId).includes("-") ? (animeId || animeTitleOrId).split("-").pop() : "";
      if (!numericAnimeId || !/^\d+$/.test(numericAnimeId)) {
        // Only the very same title counts: the first search result can be a different show
        // (a sequel, a spin-off), which would play the wrong episode.
        const same = pickSameTitle(await searchAnime(animeTitleOrId), animeTitleOrId);
        numericAnimeId = same?.id.split("-").pop() || "";
      }
      if (numericAnimeId && /^\d+$/.test(numericAnimeId)) {
        const list = await getEpisodes(numericAnimeId);
        // Match by episode number first so a 4-digit episode number (e.g. "1100") is never
        // confused with another episode's site data-id; fall back to exact id match for legacy callers.
        const match = list.find(e => e.number === epNum || e.number === episodeIdOrNumber)
          || list.find(e => e.id === episodeIdOrNumber);
        if (match && match.id) {
          targetEpisodeId = match.id;
        }
      }
      // Still no site episode id: asking the servers endpoint with an episode number
      // would return whatever episode of whatever show has that id.
      if (!targetEpisodeId || !/^\d+$/.test(targetEpisodeId)) {
        throw new SourceUnavailableError(`Episode ${episodeIdOrNumber} could not be found for this title`);
      }
    }

    const endpoint = `${getApiBase()}/api/theme/episode/servers?episodeId=${targetEpisodeId}`;
    const res = await request(endpoint, { headers: UPSTREAM_HEADERS }, { retries: 1 });
    const data = (await res.json().catch(() => null)) as { html?: unknown } | null;

    if (data && typeof data.html === 'string' && data.html) {
      const hashes = pickServerHashes(data.html, mode);
      if (hashes.length === 0) {
        console.warn("[aniCliCore] Direct scrape: no server entry found in servers HTML for mode", mode);
      }
      // Every healthy server of the requested audio type, hedged: see resolveFirstServer.
      let lastServerErr: unknown = undefined;
      const source = await resolveFirstServer(hashes, targetEpisodeId, mode, resolveEmbed, HEDGE_DELAY_MS, err => {
        lastServerErr = err;
      });
      if (source) return source;
      if (lastServerErr !== undefined) rootError = lastServerErr;
    } else {
      console.warn("[aniCliCore] Direct scrape: servers endpoint response had no 'html' field");
    }
  } catch (err) {
    console.warn("[aniCliCore] Direct scrape threw:", err);
    rootError = err;
  }

  // Every real source failed. Preserve root-cause errors instead of masking them.
  console.error(`[aniCliCore] All stream sources failed for "${animeTitleOrId}" ep ${episodeIdOrNumber} (${mode})`);
  if (rootError instanceof Error) throw rootError;
  if (rootError !== undefined) throw new SourceUnavailableError(`No ${mode} server could play episode ${episodeIdOrNumber}`, { cause: rootError });
  throw new SourceUnavailableError(`No ${mode} server could play episode ${episodeIdOrNumber}`);
}

/** The search result that is the same title as `query` (slug or name), never just the first one. */
export function pickSameTitle(results: AnimeItem[], query: string): AnimeItem | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/-[0-9]+$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const want = norm(query);
  if (!want) return undefined;
  return results.find(r => norm(r.id) === want) ?? results.find(r => norm(r.title) === want);
}

// Thrown when no server can serve an episode right now.
export class SourceUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SourceUnavailableError';
  }
}

// If the server being tried hasn't produced a stream after this long, the
// next one is started alongside it.
const HEDGE_DELAY_MS = 1500;

/** Persisted server cooldown state and global last-working embed host. */
export const SERVER_HEALTH_KEY = 'anistream:server-health';
export const LAST_GOOD_SERVER_KEY = 'anistream:last-good-server';
const LAST_GOOD_GLOBAL = 'global';
const serverHealth = new ProviderHealth({
  storageKey: SERVER_HEALTH_KEY,
  failsBeforeCooldown: 3,
  cooldownMs: 10 * 60 * 1000
});
const lastGoodServer = new LastGoodStore(LAST_GOOD_SERVER_KEY, 10);

// Resolves the first server (of `hashes`, in the site's preference order)
// that yields a playable stream. Servers aren't tried strictly one after
// another: a slow or hanging mirror would hold playback for its full
// timeouts (2 x 15 s) before the next was even asked. Instead each server
// gets a HEDGE_DELAY_MS head start, then the next starts in parallel; a
// server that fails outright hands over immediately. A fast first server
// behaves exactly like the sequential walk.
export function resolveFirstServer(
  hashes: string[],
  episodeId: string,
  mode: 'sub' | 'dub',
  resolve: (hash: string, episodeId: string, mode: 'sub' | 'dub') => Promise<StreamSource | null> = resolveEmbed,
  hedgeDelayMs = HEDGE_DELAY_MS,
  onServerError?: (err: unknown) => void
): Promise<StreamSource | null> {
  return resolveHedged(hashes, hash => resolve(hash, episodeId, mode), {
    hedgeDelayMs,
    onError: err => {
      console.warn(`[aniCliCore] episodeId=${episodeId} server failed:`, err);
      reportError('provider', err, { episodeId, mode });
      onServerError?.(err);
    }
  });
}

// Server hashes to try, best first: every server tagged with the requested
// audio type, or - only when the episode has none of that type at all -
// whatever servers exist (better than nothing; the player labels the mode).
// Disabled hosts are filtered out BEFORE slicing to 4, and healthy/last-good
// hosts are tried ahead of cooling-down hosts without ever dropping all candidates.
function pickServerHashes(serversHtml: string, mode: 'sub' | 'dub'): string[] {
  const doc = parseHtml(serversHtml);
  const hashesOf = (selector: string) => Array.from(doc.querySelectorAll(selector))
    .map(el => el.getAttribute("data-hash") || "")
    .filter(Boolean);
  const preferred = hashesOf(`[data-type="${mode}"][data-hash]`);
  // Prefer the requested audio mode; fall back to available servers if requested mode has none
  const list = preferred.length > 0 ? preferred : hashesOf("[data-hash]");
  const lastGoodHost = lastGoodServer.get(LAST_GOOD_GLOBAL);
  const lastGood: string[] = [];
  const healthy: string[] = [];
  const cooling: string[] = [];
  for (const hash of new Set(list)) {
    const embedUrl = decodeEmbedUrl(hash);
    if (!embedUrl) continue;
    let host = '';
    try { host = new URL(embedUrl).hostname.toLowerCase(); } catch { continue; }
    if (!host || isServerDisabled(host)) continue;
    if (serverHealth.isCoolingDown(host)) {
      cooling.push(hash);
    } else if (lastGoodHost && host === lastGoodHost) {
      lastGood.push(hash);
    } else {
      healthy.push(hash);
    }
  }
  return [...lastGood, ...healthy, ...cooling].slice(0, 4);
}

function decodeEmbedUrl(hash: string): string | null {
  try {
    const url = new URL(atob(hash));
    // The hash comes from a third-party page - never follow it to anything
    // but a plain web URL (no javascript:, file:, content:, ...).
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

// Subtitle tracks from a sources payload. Players also list a "thumbnails"
// sprite VTT in the same array, which must never show up as a caption.
// A track entry as it appears in a sources payload (field names vary by mirror).
interface RawTrack { file?: string; src?: string; kind?: string; label?: string; lang?: string; default?: boolean }

// Shape of the inline `window.__P` embed payload (only what we read).
export interface EmbedPayload {
  src?: unknown;
  backup_src?: unknown;
  subtitles?: RawTrack[];
  skip?: { intro?: unknown; outro?: unknown };
  sprite_vtt?: unknown;
}

// Shape of the legacy getSourcesNew response (only what we read).
interface SourcesJson {
  intro?: unknown;
  outro?: unknown;
  tracks?: unknown;
  sources?: { file?: string }[];
  enc?: string;
}

function parseSubtitleTracks(tracks: unknown, baseUrl?: string): SubtitleTrack[] {
  if (!Array.isArray(tracks)) return [];
  const seen = new Set<string>();
  const out: SubtitleTrack[] = [];
  for (const t of tracks as RawTrack[]) {
    if (!t || typeof t !== 'object') continue;
    const rawSrc = t.file || t.src;
    const kind = String(t.kind || "captions").toLowerCase();
    if (!rawSrc || typeof rawSrc !== "string" || (kind !== "captions" && kind !== "subtitles")) continue;
    const src = baseUrl ? toWebUrl(rawSrc, baseUrl) : rawSrc.trim();
    if (!src || seen.has(src)) continue;
    seen.add(src);
    out.push({ src, label: t.label || t.lang || "English", default: t.default === true });
  }
  return out;
}

// Resolves one server entry (base64 embed URL) to a playable stream, or
// null when that server doesn't yield one.
/** Settings -> Source status (per server host); see streamkit/core/sourceStatus. */
export const SOURCE_STATUS_KEY = 'anistream:source-status';

// Each server attempt is timed and noted for Source status; servers switched off remotely
// (site-config.json "disabledServers") are skipped without a request.
async function resolveEmbed(hash: string, episodeId: string, mode: 'sub' | 'dub'): Promise<StreamSource | null> {
  const embedUrl = decodeEmbedUrl(hash);
  if (!embedUrl) return null;
  let host = '';
  try { host = new URL(embedUrl).hostname.toLowerCase(); } catch { return null; }
  if (isServerDisabled(host)) return null;
  const started = Date.now();
  try {
    const source = await resolveEmbedPage(embedUrl, episodeId, mode);
    const ok = !!source;
    recordAttempt(SOURCE_STATUS_KEY, host, ok, Date.now() - started);
    serverHealth.record(host, ok);
    if (ok) lastGoodServer.remember(LAST_GOOD_GLOBAL, host);
    return source;
  } catch (err) {
    recordAttempt(SOURCE_STATUS_KEY, host, false, Date.now() - started);
    serverHealth.record(host, false);
    throw err;
  }
}

async function resolveEmbedPage(embedUrl: string, episodeId: string, mode: 'sub' | 'dub'): Promise<StreamSource | null> {
  console.log(`[aniCliCore] episodeId=${episodeId} mode=${mode} embed host=${hostOf(embedUrl)}`);
  const embedRes = await request(embedUrl, {
    headers: {
      ...UPSTREAM_HEADERS,
      'Referer': `${REMOTE_HOST}/`
    }
  }, { timeoutMs: 7000, retries: 1 });
  const embedHtml = await embedRes.text();
  const effectiveEmbedUrl = embedRes.url || embedUrl;
  let embedOrigin: string;
  try {
    embedOrigin = new URL(effectiveEmbedUrl).origin;
  } catch {
    embedOrigin = new URL(embedUrl).origin;
  }

  // Current embeds carry the whole payload inline (window.__P, XOR-obfuscated);
  // older ones expose a sources endpoint keyed by a data-id.
  const inline = parseEmbedPayload(embedHtml);
  if (inline) {
    const primarySrc = typeof inline.src === 'string' ? inline.src : '';
    const backupSrc = typeof inline.backup_src === 'string' ? inline.backup_src : '';
    const rawTracks = Array.isArray(inline.subtitles) ? inline.subtitles : [];
    const intro = parseSkipRange(inline.skip?.intro);
    const outro = parseSkipRange(inline.skip?.outro);
    const spriteVtt = typeof inline.sprite_vtt === 'string' ? inline.sprite_vtt : findSpriteVtt(rawTracks);
    return (primarySrc ? sourceFrom(primarySrc, embedOrigin, rawTracks, intro, outro, spriteVtt) : null)
      ?? (backupSrc ? sourceFrom(backupSrc, embedOrigin, rawTracks, intro, outro, spriteVtt) : null);
  }

  const idMatch = embedHtml.match(/data-id="(\d+)"/i);
  if (!idMatch) return null;

  const sourcesUrl = `${embedOrigin}/stream/getSourcesNew?id=${idMatch[1]}`;
  const sourcesRes = await request(sourcesUrl, {
    headers: {
      ...UPSTREAM_HEADERS,
      'Referer': effectiveEmbedUrl,
      'X-Requested-With': 'XMLHttpRequest'
    }
  }, { timeoutMs: 7000, retries: 1 });
  const sourcesJson = (await sourcesRes.json().catch(() => null)) as SourcesJson | null;
  if (!sourcesJson || typeof sourcesJson !== 'object') return null;

  let rawStreamUrl = "";
  let intro = parseSkipRange(sourcesJson.intro);
  let outro = parseSkipRange(sourcesJson.outro);
  let tracks: unknown = sourcesJson.tracks;
  if (sourcesJson.sources && sourcesJson.sources[0]?.file) {
    rawStreamUrl = sourcesJson.sources[0].file;
  } else if (sourcesJson.enc) {
    const decStr = await decryptToken(sourcesJson.enc);
    if (decStr) {
      try {
        const dec = JSON.parse(decStr) as { file?: string; src?: string; intro?: unknown; outro?: unknown; tracks?: unknown };
        rawStreamUrl = dec.file || dec.src || '';
        intro = intro || parseSkipRange(dec.intro);
        outro = outro || parseSkipRange(dec.outro);
        tracks = tracks || dec.tracks;
      } catch (e) {
        console.error("[aniCliCore] JSON parse error on decrypted token:", e);
      }
    }
  }
  if (!rawStreamUrl || typeof rawStreamUrl !== "string") return null;

  console.log(`[aniCliCore] episodeId=${episodeId} mode=${mode} resolved stream host=${hostOf(rawStreamUrl)}`);
  console.log(`[aniCliCore] episodeId=${episodeId} skip markers: intro=`, intro, 'outro=', outro);

  return sourceFrom(rawStreamUrl, embedOrigin, tracks, intro, outro, findSpriteVtt(tracks));
}

function safeAtob(b64: string): string {
  const clean = b64.replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4;
  const padded = pad ? clean + '='.repeat(4 - pad) : clean;
  return atob(padded);
}

// The inline payload of current embeds: base64 of JSON, XOR-ed with a fixed key.
export function parseEmbedPayload(html: string): EmbedPayload | null {
  const match = html.match(/window\.__P\s*=\s*"([^"]+)"/);
  if (!match) return null;
  try {
    const raw = safeAtob(match[1]);
    const key = "otaku-embed-v1";
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i) ^ key.charCodeAt(i % key.length);
    return JSON.parse(new TextDecoder().decode(bytes)) as EmbedPayload;
  } catch (err) {
    console.warn("[aniCliCore] embed payload could not be decoded:", err);
    return null;
  }
}

// The thumbnails sprite VTT listed among a sources payload's tracks.
function findSpriteVtt(tracks: unknown): string | undefined {
  if (!Array.isArray(tracks)) return undefined;
  const t = (tracks as RawTrack[]).find(x => String(x?.kind || '').toLowerCase() === 'thumbnails' && (x?.file || x?.src));
  return t ? String(t.file || t.src) : undefined;
}

function sourceFrom(
  rawStreamUrl: string,
  embedOrigin: string,
  tracks: unknown,
  intro: SkipRange | undefined,
  outro: SkipRange | undefined,
  spriteVtt: string | undefined
): StreamSource | null {
  // The address comes from a third-party page: relative ones are resolved against the embed, and
  // anything but a web address (javascript:, data:, garbage) is not a stream.
  const baseUrl = embedOrigin + '/';
  const streamUrl = toWebUrl(rawStreamUrl, baseUrl);
  if (!streamUrl) return null;
  const subtitles = parseSubtitleTracks(tracks, baseUrl);
  const resolvedSpriteVtt = spriteVtt ? (toWebUrl(spriteVtt, baseUrl) ?? undefined) : undefined;
  return {
    streamUrl,
    quality: "Auto",
    subtitles,
    referer: baseUrl,
    spriteVtt: resolvedSpriteVtt,
    masterUrl: streamUrl,
    qualities: [{ quality: "Auto", url: streamUrl }],
    intro,
    outro
  };
}

/** `raw` as an absolute http(s) address (relative ones resolved against `base`), else null. */
export function toWebUrl(raw: string, base: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const u = new URL(text, base);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}
