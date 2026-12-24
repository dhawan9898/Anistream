// officialSources.ts - Where an anime can be watched officially: licensed services, and full series on
// licensors' own YouTube channels (Muse Asia, Ani-One and others), from AniList's list of streaming links.
//
// A YouTube upload or playlist plays inside the app in YouTube's own player (streamkit/ui/YouTubePlayer.tsx),
// as YouTube's terms require: its streams are never extracted. Every other service opens in its own app or site.
import type { YouTubeSource } from 'streamkit/ui/YouTubePlayer.tsx';

/** One AniList external link (MediaExternalLink), as received. */
export interface AniListExternalLink {
  url?: string | null;
  site?: string | null;
  type?: string | null;
  language?: string | null;
  notes?: string | null;
  isDisabled?: boolean | null;
}

export interface OfficialSource {
  /** The service, e.g. "Crunchyroll". */
  name: string;
  url: string;
  /** Extra detail from AniList: a language, or a note such as the channel or the region. */
  note?: string;
  /** Set when it plays inside the app. */
  youTube?: YouTubeSource;
}

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);

/** The upload or playlist an address points to; null for a channel page or anything that is not YouTube. */
export function youTubeSourceOf(address: string): YouTubeSource | null {
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (!YOUTUBE_HOSTS.has(url.hostname)) return null;
  // Mixes (RD...) are made up per viewer and cannot be embedded.
  const list = url.searchParams.get('list');
  if (list && /^(PL|UU|OL)[\w-]{10,}$/.test(list)) return { playlistId: list };
  let id: string | null = null;
  if (url.hostname === 'youtu.be') {
    id = url.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || null;
  } else if (url.pathname === '/watch') {
    id = url.searchParams.get('v');
  } else {
    const m = url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})(?:\/|$)/);
    id = m ? m[1] : null;
  }
  return id && /^[\w-]{11}$/.test(id) ? { videoId: id } : null;
}

const isYouTube = (url: string) => { try { return YOUTUBE_HOSTS.has(new URL(url).hostname); } catch { return false; } };
/** The viewer's country code from navigator.languages/language or India timezone, instead of defaulting regionless 'en' to 'IN'. */
export const deviceRegion = (): string => {
  const langs = [...(globalThis.navigator?.languages ?? []), globalThis.navigator?.language].filter((l): l is string => !!l);
  for (const l of langs) {
    const m = l.match(/[-_]([A-Za-z]{2})\b/);
    if (m) return m[1].toUpperCase();
  }
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    if (/^Asia\/(Kolkata|Calcutta)$/i.test(tz)) return 'IN';
  } catch { /* ignore */ }
  return '';
};

/**
 * The working streaming links, each address once: those that play in the app first, and in India a
 * licensor's India channel (Muse India) before its others. A YouTube channel's front page is left out:
 * it does not lead to the series.
 */
export function officialSourcesFrom(links: Array<AniListExternalLink | null> | null | undefined, region = deviceRegion()): OfficialSource[] {
  const seen = new Set<string>();
  const out: OfficialSource[] = [];
  for (const link of links ?? []) {
    if (link?.type !== 'STREAMING' || link.isDisabled || !link.site || !link.url) continue;
    const url = link.url.replace(/^http:/i, 'https:');
    if (!/^https:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const note = [link.notes, link.language].filter(Boolean).join(' • ') || undefined;
    const youTube = youTubeSourceOf(url) ?? undefined;
    if (!youTube && isYouTube(url)) continue;
    out.push({ name: link.site, url, note, youTube });
  }
  const rank = (s: OfficialSource) => (s.youTube ? 2 : 0) + (region === 'IN' && /\bindia\b/i.test(s.note ?? '') ? 1 : 0);
  return out.sort((a, b) => rank(b) - rank(a));
}

// ---- where the viewer stopped ---------------------------------------------------------------------

const POSITIONS_KEY = 'anistream_youtube_positions_v1';
const MAX_POSITIONS = 100;
type Place = { index: number; seconds: number };

const keyOf = (s: YouTubeSource) => ('playlistId' in s ? s.playlistId : s.videoId);

function places(): Array<[string, Place]> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(POSITIONS_KEY) || '[]');
    return Array.isArray(v)
      ? v.filter((p): p is [string, Place] => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1]?.index === 'number' && typeof p[1]?.seconds === 'number')
      : [];
  } catch { return []; }
}

export function youTubePlace(source: YouTubeSource): Place | undefined {
  return places().find(([id]) => id === keyOf(source))?.[1];
}

/** Remembers the episode and second reached. A finished video starts over; in a playlist the next one starts by itself. */
export function saveYouTubePlace(source: YouTubeSource, at: { index: number; seconds: number; duration: number }): void {
  const id = keyOf(source);
  const current = places();
  const ended = at.duration > 0 && at.seconds >= at.duration * 0.96;
  const seconds = ended ? 0 : Math.floor(at.seconds);
  const prev = current[0];
  if (prev && prev[0] === id && prev[1].index === at.index && prev[1].seconds === seconds) return;
  const rest = current.filter(([p]) => p !== id);
  const next = at.index > 0 || seconds > 30 ? [[id, { index: at.index, seconds }] as [string, Place], ...rest] : rest;
  if (next.length === current.length && next.length > 0 && next[0][0] === current[0][0] && next[0][1].index === current[0][1].index && next[0][1].seconds === current[0][1].seconds) return;
  try { localStorage.setItem(POSITIONS_KEY, JSON.stringify(next.slice(0, MAX_POSITIONS))); } catch { /* storage unavailable */ }
}
