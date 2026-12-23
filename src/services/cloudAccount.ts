// cloudAccount.ts - AniStream's account: what is synced between devices, and when.
import { Capacitor } from '@capacitor/core';
import { createCloudSync } from './cloudSync.ts';
import { ExoPlayerPlugin } from '../plugins/exoPlayerPlugin.ts';
import { exportBackup, importBackup, subscribeLibraryChanges } from './historyService.ts';

const env = (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env) || {};

// The player's Enhance settings live in native preferences; on the web there are none.
async function readEnhance(): Promise<string | undefined> {
  if (!Capacitor.isNativePlatform()) return undefined;
  try { return (await ExoPlayerPlugin.getEnhancePrefs()).json; } catch { return undefined; }
}

async function writeEnhance(json: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try { await ExoPlayerPlugin.setEnhancePrefs({ json }); } catch { /* an older native build: ignore */ }
}

export const cloud = createCloudSync({
  app: 'anistream',
  url: env.VITE_SUPABASE_URL,
  anonKey: env.VITE_SUPABASE_ANON_KEY,
  collections: {
    // Continue Watching: one entry per title, the newest progress wins.
    history: { type: 'list', key: i => String(i.animeId), stamp: i => Number(i.updatedAt) },
    bookmarks: { type: 'list', key: i => String(i.id) },
    // Progress of every episode watched.
    episodeLog: { type: 'list', key: i => `${i.animeId}|${i.episodeId}`, stamp: i => Number(i.updatedAt) },
    // Sub or dub, remembered per title.
    titleModes: { type: 'map' },
    preferences: { type: 'blob' },
    // Player Enhance settings (sharpening, glow, colour, audio, subtitle look), native only.
    enhance: { type: 'blob' }
  },
  read: async () => {
    const b = JSON.parse(await exportBackup());
    const state: Record<string, unknown> = { history: b.history, bookmarks: b.bookmarks, episodeLog: b.episodeLog, titleModes: b.titleModes, preferences: b.preferences };
    const enhance = await readEnhance();
    if (enhance !== undefined) state.enhance = enhance;
    return state;
  },
  write: async state => {
    const { enhance, ...rest } = state;
    await importBackup(JSON.stringify({ app: 'AniStream', ...rest }));
    if (typeof enhance === 'string') await writeEnhance(enhance);
  }
});

let started = false;
/** Syncs at launch, when the app comes back to the front or online, and a few seconds after anything changes. */
export function startCloudSync(): void {
  if (started || !cloud.getStatus().configured) return;
  started = true;
  subscribeLibraryChanges(() => cloud.schedule());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void cloud.syncNow(); });
  window.addEventListener('online', () => void cloud.syncNow());
  void cloud.syncNow();
}
