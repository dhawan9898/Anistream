// playerSession.ts - What the native player is playing: which report belongs to it, and a copy on the
// device so that a page Android restarted (WebView renderer gone) still knows. No React here.
import type { AnimeItem, EpisodeItem } from '../providers/aniCliCore';
import type { PlaybackSession } from './playbackSession.ts';
import type { ShowEpisodes } from './playerEpisodes.ts';

export interface PlayRequest {
  anime: AnimeItem;
  episode: EpisodeItem;
  mode: 'sub' | 'dub';
  startTime?: number;
}

export interface PlayerState {
  /** The committed session: progress is saved against this one. */
  session: PlaybackSession | null;
  /** The latest play request, also when it has no stream (yet). */
  request: PlayRequest | null;
  /** The episode list the player was given. */
  list: ShowEpisodes | null;
}

/** Whether a report from the player (title, episode number, audio) is about this session or request. */
export function reportIsAbout(
  of: PlayRequest | PlaybackSession,
  report: { title?: string; episode: string; mode?: 'sub' | 'dub' }
): boolean {
  if (report.title && of.anime.title && report.title !== of.anime.title) return false;
  return report.episode === of.episode.number && (!report.mode || report.mode === of.mode);
}

/**
 * What the player's "Try again" is about, and where to start it. A request that failed before it had a
 * stream is not the session that played before it, so both are looked at; neither may be of another show.
 */
export function pickReloadTarget(
  session: PlaybackSession | null,
  request: PlayRequest | null,
  animeId: string | undefined,
  report: { title?: string; episode: string; mode?: 'sub' | 'dub'; positionMs: number }
): PlayRequest | null {
  const fits = (c: PlayRequest | null): c is PlayRequest => !!c && c.anime.id === animeId && reportIsAbout(c, report);
  const target = fits(session) ? session : fits(request) ? request : null;
  if (!target) return null;
  // A stream that never started reports position 0: go on from where it was asked to start.
  const startTime = report.positionMs > 0 ? report.positionMs / 1000 : (fits(request) ? request.startTime ?? 0 : 0);
  return { anime: target.anime, episode: target.episode, mode: target.mode, startTime };
}

const KEY = 'anistream_playing';

const isRequest = (r: unknown): r is PlayRequest => {
  const p = r as Partial<PlayRequest> | null;
  return !!p && typeof p.anime?.id === 'string' && typeof p.anime.title === 'string'
    && typeof p.episode?.id === 'string' && typeof p.episode.number === 'string'
    && (p.mode === 'sub' || p.mode === 'dub');
};

export function savePlayerState(state: PlayerState): void {
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(state)); } catch { /* full or blocked: not restorable */ }
}

export function clearPlayerState(): void {
  try { globalThis.localStorage?.removeItem(KEY); } catch { /* blocked */ }
}

/** What was playing when the page was last alive, or null. */
export function loadPlayerState(): PlayerState | null {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(KEY) || 'null') as Partial<PlayerState> | null;
    if (!saved) return null;
    const session = isRequest(saved.session) && saved.session.source ? saved.session as PlaybackSession : null;
    const request = isRequest(saved.request) ? saved.request : null;
    if (!session && !request) return null;
    const list = saved.list && typeof saved.list.animeId === 'string' && Array.isArray(saved.list.episodes) ? saved.list : null;
    return { session, request, list };
  } catch {
    return null;
  }
}
