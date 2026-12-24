// library.ts - Where a title's episodes and streams come from: the viewer's own server for its titles,
// the streaming site for everything else. The one place that chooses, so that a source can be added or
// taken away without touching the screens.
import { Capacitor } from '@capacitor/core';
import { getEpisodes as getSiteEpisodes, type AnimeItem, type EpisodeItem, type StreamSource } from './aniCliCore';
import { resolveStream as resolveSiteStream, type ResolveOptions } from './streamResolver';
import { isServerId, type Jellyfin } from './jellyfin.ts';
import { serverClient } from '../services/serverAccount.ts';

export { isServerId };

function server(): Jellyfin {
  const client = serverClient();
  if (!client) throw new Error('Sign in to your server again in Settings.');
  return client;
}

export async function getEpisodes(animeId: string): Promise<EpisodeItem[]> {
  return isServerId(animeId) ? server().episodes(animeId) : getSiteEpisodes(animeId);
}

export interface LibraryResolveOptions extends ResolveOptions {
  /** The stream handed out before did not play: take the server's transcode instead of the file. */
  afterError?: boolean;
}

export async function resolveStream(
  anime: AnimeItem,
  episode: EpisodeItem,
  mode: 'sub' | 'dub',
  options: LibraryResolveOptions = {}
): Promise<StreamSource> {
  if (!isServerId(anime.id)) return resolveSiteStream(anime, episode, mode, options);
  return server().stream(episode.id, mode, { native: Capacitor.isNativePlatform(), transcode: options.afterError });
}
