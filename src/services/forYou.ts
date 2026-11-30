// forYou.ts - What the viewer's own history says, for the personal rails on Home ("Because You
// Watched", "Top Picks for You", their favourite genres first). Everything stays on the device.
import type { WatchHistoryItem } from './historyService';
import { seedWeight } from 'streamkit/core/recommend.ts';

/**
 * How much of a show the viewer watched, as a percentage for seedWeight(). History keeps one entry
 * per show (its latest episode), so reaching episode 3 says more than any one episode's progress.
 */
export function historyEngagement(h: Pick<WatchHistoryItem, 'episodeNumber' | 'currentTime' | 'duration'>): number {
  const episode = parseFloat(h.episodeNumber);
  const ratio = h.duration > 0 && Number.isFinite(h.currentTime) ? Math.min(100, Math.max(0, (h.currentTime / h.duration) * 100)) : 0;
  if (episode >= 3) return 100;
  if (episode >= 2) return Math.max(70, ratio);
  return ratio;
}

export interface HistorySeed { item: WatchHistoryItem; weight: number }

/** The history entries that say most about taste, strongest first (at most `limit`). */
export function strongestSeeds(history: readonly WatchHistoryItem[], limit = 4, now = Date.now()): HistorySeed[] {
  return history
    .slice(0, 15)
    .map(item => ({ item, weight: seedWeight(historyEngagement(item), item.updatedAt, now) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit);
}

/** Genre names ranked by how much of the viewer's (weighted) history carries them. */
export function genreAffinity(seeds: readonly { weight: number; genres: readonly string[] }[], limit = 3): string[] {
  const score = new Map<string, number>();
  for (const s of seeds) {
    for (const g of new Set(s.genres.map(x => x.trim()).filter(Boolean))) score.set(g, (score.get(g) ?? 0) + s.weight);
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([g]) => g);
}

export interface EpisodeWatermark { latest: number }

/**
 * New episodes for a show the viewer follows. The site gives no air dates, so the app remembers the
 * newest episode it saw for each show: when the viewer had caught up with that one and the show now
 * has more, those are new. The first sighting only records (it cannot tell "new" from "not caught
 * up yet"). Returns how many are new and the watermark to keep.
 */
export function checkNewEpisodes(watchedEpisode: number, latest: number, previous: EpisodeWatermark | undefined): { newCount: number; next: EpisodeWatermark } {
  if (!Number.isFinite(latest) || latest <= 0) return { newCount: 0, next: previous ?? { latest: 0 } };
  const watched = Number.isFinite(watchedEpisode) ? watchedEpisode : 0;
  if (!previous) return { newCount: 0, next: { latest } };
  // Watched up to the newest: nothing new, and this is the new mark.
  if (watched >= latest) return { newCount: 0, next: { latest } };
  if (watched >= previous.latest && latest > previous.latest) {
    // Keep the old watermark until they catch up, so the show stays in New Episodes.
    return { newCount: latest - Math.max(watched, previous.latest), next: previous };
  }
  return { newCount: 0, next: { latest } };
}
