// crossAppPlugin.ts - Links between the sibling apps (android: CrossAppPlugin.java).
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

interface CrossAppPluginApi {
  open(options: { url: string }): Promise<{ opened: boolean }>;
  takeLaunchSearch(): Promise<{ query?: string }>;
  takeLaunchTitle(): Promise<{ id?: string; title?: string; poster?: string }>;
  addListener(event: 'launchSearch', fn: (e: { query: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'launchTitle', fn: (e: { id: string; title: string; poster: string }) => void): Promise<PluginListenerHandle>;
}

export const CrossApp = registerPlugin<CrossAppPluginApi>('CrossApp');

/** MangaPill's search for a title (its deep link). */
export const mangaSearchLink = (title: string) => `mangapill://search?q=${encodeURIComponent(title.slice(0, 120))}`;
