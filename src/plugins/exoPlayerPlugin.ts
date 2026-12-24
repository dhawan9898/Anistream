import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { SubtitleTrack } from '../providers/aniCliCore';

export interface QualityOption {
  quality: string;
  url: string;
}

export interface ModeSwitchRequestedEvent {
  title: string;
  episode: string;
  mode: 'sub' | 'dub';
  // Where the old audio was, so the new one continues from there.
  positionMs?: number;
}

// The player started the prefetched next episode on its own.
export interface NextEpisodeStartedEvent {
  title: string;
  episode: string;
  mode: 'sub' | 'dub';
  url: string;
}

export interface NextEpisodeRequestedEvent {
  title: string;
  episode: string;
}

export interface EpisodeSelectedEvent {
  title: string;
  episode: string;
  selectedNumber: string;
}

export interface ProgressUpdateEvent {
  title: string;
  episode: string;
  mode: 'sub' | 'dub';
  positionMs: number;
  durationMs: number;
}

export interface SubtitleToggledEvent {
  subtitlesEnabled: boolean;
}

export interface QualitySelectedEvent {
  quality: string;
}

export interface AspectRatioChangedEvent {
  aspectRatio: 'fit' | 'crop' | 'fill';
}

// The stream failed with an HTTP error; JS resolves the same episode again
// and play()s it at positionMs (once per episode - see ExoPlayerActivity).
/** The native player hit a playback error (it fails over by itself; this is for error reporting). */
export interface PlaybackErrorEvent {
  title?: string;
  episode?: string;
  mode?: string;
  serverId?: string;
  /** Host of the stream that failed. */
  host?: string;
  /** Media3 error code name, e.g. ERROR_CODE_IO_BAD_HTTP_STATUS. */
  code?: string;
  message: string;
}

export interface ReloadRequestedEvent {
  title: string;
  episode: string;
  mode: 'sub' | 'dub';
  positionMs: number;
}

export interface PlayEpisodeOption {
  id: string;
  number: string;
  // For the player's Netflix-style episode list; any of them may be missing.
  title?: string;
  synopsis?: string;
  thumbnail?: string;
  // The audio it is downloaded in: 'sub', 'dub' or 'sub,dub'. The player then asks the app for it.
  saved?: string;
}

export type PlayOptions = Parameters<ExoPlayerPluginInterface['play']>[0];

export interface ExoPlayerPluginInterface {
  play(options: {
    url: string;
    title?: string;
    // A wide picture of the title, shown until the video starts.
    art?: string;
    episode?: string;
    referer?: string;
    mode?: 'sub' | 'dub';
    subtitles?: SubtitleTrack[];
    qualities?: QualityOption[];
    episodes?: PlayEpisodeOption[];
    isFallback?: boolean;
    // Opening/ending chapter markers in seconds, from the stream's sources payload.
    intro?: { start: number; end: number };
    outro?: { start: number; end: number };
    // Where to start playing (resume), in ms.
    startPositionMs?: number;
    // Thumbnail sprite VTT for the seek bar preview, when the stream has one.
    spriteVtt?: string;
    // Playback settings, applied by the player itself.
    autoSkipIntro?: boolean;
    autoPlayNext?: boolean;
    // False when the title has no English dub (the audio panel then hides it).
    hasDub?: boolean;
    // Languages to pick among a file's own audio tracks, e.g. "ja,jpn" (titles from a server).
    preferredAudio?: string;
    subtitlesEnabled?: boolean;
    defaultQuality?: string;
    aspectRatio?: 'fit' | 'crop' | 'fill';
    // The stream is a download: read it from the offline store.
    offline?: boolean;
  }): Promise<{ success: boolean }>;

  // Same options as play(), for the episode after `afterEpisode`: the
  // player keeps it and starts it itself on Next Episode / countdown end.
  setNextEpisode(options: PlayOptions & { afterEpisode: string }): Promise<void>;

  // Opens the player immediately in its loading state (title + spinner)
  // while the stream is being resolved; play() then hands it the stream.
  // If the player is already open it just shows its spinner again.
  // `art`: a wide picture of the title, shown until the video starts.
  open(options: { title?: string; episode?: string; mode?: 'sub' | 'dub'; art?: string }): Promise<void>;

  // Shows a playback error inside the open player (stream resolution failed).
  fail(options: { message: string }): Promise<void>;
  /** Moves the player's own stream lookups to the site's new address (see siteConfig.ts). */
  setSiteHost(options: { host: string }): Promise<void>;

  /** Enhance settings as JSON, for syncing between devices (native only). */
  getEnhancePrefs(): Promise<{ json: string }>;
  setEnhancePrefs(options: { json: string }): Promise<void>;

  // "Open Downloads" on the player's offline message; the player closes by itself.
  addListener(
    eventName: 'openDownloads',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'playerClosed',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'playbackError',
    listenerFunc: (event: PlaybackErrorEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'modeSwitchRequested',
    listenerFunc: (event: ModeSwitchRequestedEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'nextEpisodeRequested',
    listenerFunc: (event: NextEpisodeRequestedEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'episodeSelected',
    listenerFunc: (event: EpisodeSelectedEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'reloadRequested',
    listenerFunc: (event: ReloadRequestedEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'nextEpisodeStarted',
    listenerFunc: (event: NextEpisodeStartedEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'progressUpdate',
    listenerFunc: (event: ProgressUpdateEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'subtitleToggled',
    listenerFunc: (event: SubtitleToggledEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'qualitySelected',
    listenerFunc: (event: QualitySelectedEvent) => void
  ): Promise<PluginListenerHandle>;

  addListener(
    eventName: 'aspectRatioChanged',
    listenerFunc: (event: AspectRatioChangedEvent) => void
  ): Promise<PluginListenerHandle>;
}

export const ExoPlayerPlugin = registerPlugin<ExoPlayerPluginInterface>('ExoPlayerPlugin');
