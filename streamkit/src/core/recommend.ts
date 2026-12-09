// recommend.ts - "Because you watched" / "Top picks" from the viewer's own history, shared by both apps.
//
// Each title the viewer watched (or saved) brings a list of related titles from the catalogue. A
// candidate scores by how many of those lists carry it, how near the top, and how much the viewer
// cared about the title that suggested it (finished > bounced off, recent > months ago). A small
// rating bonus breaks ties, with the rating shrunk toward the average when few people voted, so a
// 9.0 with twelve votes does not outrank what three of the viewer's shows agree on. All local.

const DAY_MS = 24 * 60 * 60 * 1000;

/** How much one history entry should steer suggestions: engagement times a 30-day half-life. */
export function seedWeight(progressPercent: number, lastWatchedAt: number, now = Date.now()): number {
  const progress = Number.isFinite(progressPercent) ? Math.max(0, Math.min(100, progressPercent)) : 0;
  const ageDays = Number.isFinite(lastWatchedAt) ? Math.max(0, (now - lastWatchedAt) / DAY_MS) : 365;
  const recency = Math.pow(0.5, ageDays / 30);
  // Bounced off (under 5%): a weak signal, not none - they did pick it.
  const engagement = progress < 5 ? 0.3 : 0.6 + progress / 100;
  return recency * engagement;
}

/** A 0-10 rating pulled toward `mean` when it rests on few votes (Bayesian average), as 0..1. */
export function trustedRating(average: number | undefined, votes: number | undefined, mean = 6.5, minVotes = 150): number {
  const r = Number.isFinite(average) ? Math.max(0, Math.min(10, average as number)) : mean;
  const v = Number.isFinite(votes) && (votes as number) > 0 ? (votes as number) : 0;
  return ((v * r + minVotes * mean) / (v + minVotes)) / 10;
}

export interface SeedList<T> {
  /** seedWeight() of the title these suggestions came from. */
  weight: number;
  /** Its related titles, best first, as the catalogue ordered them. */
  items: readonly T[];
}

export interface BlendOptions<T> {
  /** Stable identity ("movie-550"). */
  keyOf: (item: T) => string;
  /** Keys never suggested: already watched, removed, the seeds themselves. */
  exclude?: ReadonlySet<string>;
  /** 0..1 quality for the tie-break bonus (see trustedRating). */
  quality?: (item: T) => number;
  limit?: number;
}

/** Candidates from every seed list, best first (see the file comment). */
export function blendRecommendations<T>(lists: readonly SeedList<T>[], opts: BlendOptions<T>): T[] {
  const scored = new Map<string, { item: T; score: number; first: number }>();
  let order = 0;
  const maxWeight = Math.max(0, ...lists.map(l => (Number.isFinite(l.weight) ? l.weight : 0)));
  for (const list of lists) {
    const w = Number.isFinite(list.weight) && list.weight > 0 ? list.weight : 0;
    if (!w) continue;
    const seenInList = new Set<string>();
    list.items.forEach((item, pos) => {
      const key = opts.keyOf(item);
      if (!key || seenInList.has(key) || opts.exclude?.has(key)) return;
      seenInList.add(key);
      // Near the top of a list counts more: 1 at the top, 0.5 by the 5th place.
      const add = w / (1 + pos / 4);
      const hit = scored.get(key);
      if (hit) hit.score += add;
      else scored.set(key, { item, score: add, first: order++ });
    });
  }
  const bonus = (item: T) => (opts.quality ? Math.max(0, Math.min(1, opts.quality(item))) * 0.25 * maxWeight : 0);
  return [...scored.values()]
    .map(s => ({ ...s, total: s.score + bonus(s.item) }))
    .sort((a, b) => b.total - a.total || a.first - b.first)
    .slice(0, opts.limit ?? 20)
    .map(s => s.item);
}
