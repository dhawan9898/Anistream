// streamResolver.ts - Resolves episode streams, sharing the work between the
// "next episode" prefetch and an explicit play request.
//
// Resolving a stream is several sequential requests (servers, embed, token
// decryption) and takes seconds. The next episode is resolved ahead of time
// while the current one plays; if the viewer presses Next before that has
// finished, the request must join the one already in flight instead of
// starting over - restarting doubled the wait and was a big part of the
// "stuck on loading" reports.
import { getEpisodeStream, type AnimeItem, type EpisodeItem, type StreamSource } from './aniCliCore';

// Stream links are time-limited; a resolved one is only reused briefly.
const REUSE_MS = 4 * 60 * 1000;

interface Entry {
  promise: Promise<StreamSource>;
  createdAt: number | null;
}

const entries = new Map<string, Entry>();

const keyOf = (anime: AnimeItem, episode: EpisodeItem, mode: 'sub' | 'dub') =>
  `${anime.id || anime.title}|${episode.id || episode.number}|${mode}`;

function cloneSource(source: StreamSource): StreamSource {
  return {
    ...source,
    subtitles: source.subtitles.map(sub => ({ ...sub })),
    ...(source.qualities ? { qualities: source.qualities.map(q => ({ ...q })) } : {}),
    ...(source.intro ? { intro: { ...source.intro } } : {}),
    ...(source.outro ? { outro: { ...source.outro } } : {})
  };
}

export interface ResolveOptions {
  // Skip anything cached/in flight (a retry, or a stream that just failed).
  fresh?: boolean;
}

export function resolveStream(
  anime: AnimeItem,
  episode: EpisodeItem,
  mode: 'sub' | 'dub',
  options: ResolveOptions = {}
): Promise<StreamSource> {
  const key = keyOf(anime, episode, mode);
  const existing = entries.get(key);
  if (!options.fresh && existing && (existing.createdAt === null || Date.now() - existing.createdAt < REUSE_MS)) {
    // Refresh recency so the Map's insertion order behaves as an LRU.
    entries.delete(key);
    entries.set(key, existing);
    // Callers adjust the source they get (preferred quality, arrays), so each gets a deep copy.
    return existing.promise.then(cloneSource);
  }

  const explicitEpisodeId = episode.id && episode.id !== episode.number ? episode.id : undefined;
  const epArg = episode.number || episode.id || '1';
  const promise = getEpisodeStream(anime.id || anime.title, epArg, mode, anime.id, explicitEpisodeId);
  const entry: Entry = { promise, createdAt: null };
  entries.delete(key);
  entries.set(key, entry);
  promise
    .then(source => {
      // The demo fallback is never worth reusing.
      if (source.isFallback) {
        if (entries.get(key) === entry) entries.delete(key);
        return;
      }
      entry.createdAt = Date.now();
    })
    .catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
  // Bound the map; oldest entries first.
  while (entries.size > 8) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  return promise.then(cloneSource);
}
