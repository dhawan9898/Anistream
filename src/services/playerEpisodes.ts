// playerEpisodes.ts - Which episode comes next, and which list to look in. Plain functions, no storage.
import type { EpisodeItem } from '../providers/aniCliCore';

/** An episode list, together with the show it belongs to: a list is only ever used for that show. */
export interface ShowEpisodes {
  animeId: string;
  episodes: EpisodeItem[];
}

/** The episode after `current`; undefined when the list does not know of one (never a guessed number). */
export function nextEpisodeIn(
  list: EpisodeItem[] | null | undefined,
  current: { id?: string; number?: string } | null | undefined
): EpisodeItem | undefined {
  if (!list || !current) return undefined;
  let index = current.id ? list.findIndex(e => e.id === current.id) : -1;
  if (index === -1 && current.number) index = list.findIndex(e => String(e.number) === String(current.number));
  return index === -1 ? undefined : list[index + 1];
}

/** The list's episodes if it belongs to this show, else none. */
export function episodesOf(list: ShowEpisodes | null | undefined, animeId: string): EpisodeItem[] {
  return list && list.animeId === animeId ? list.episodes : [];
}

/** `promise`, or null when it fails or is not there within `ms`. */
export function withinMs<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); }
    );
  });
}

/** `withinMs` for a list that is still worth having late: then `onLate` gets it. */
export async function withinMsOrLater<T>(promise: Promise<T | null>, ms: number, onLate: (value: T) => void): Promise<T | null> {
  const value = await withinMs(promise, ms);
  if (value === null) promise.then(late => { if (late !== null) onLate(late); }, () => undefined);
  return value;
}
