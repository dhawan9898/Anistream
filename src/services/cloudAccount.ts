// cloudAccount.ts - AniStream's account: what is synced between devices, and when.
import { Capacitor } from '@capacitor/core';
import { createTextStore, libraryDb } from 'streamkit/core/libraryStore.ts';
import { createCloudSync } from './cloudSync.ts';
import { sameCollection, type CollectionSpec } from './cloudMerge.ts';
import { createSyncWriter } from './syncWrite.ts';
import { createLibraryStash } from './libraryStash.ts';
import { Preferences } from '@capacitor/preferences';
import { ExoPlayerPlugin } from '../plugins/exoPlayerPlugin.ts';
import {
  applySyncedState, clearLibrary, exportBackup, hasLibrary, restoreBackup, libraryInDatabase, librarySnapshot, libraryStored, openLibrary,
  subscribeLibraryChanges,
  EPISODES_MAX, EPISODES_MAX_OLD, HISTORY_MAX, HISTORY_MAX_OLD
} from './historyService.ts';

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

const collections: Record<string, CollectionSpec> = {
  // Continue Watching: one entry per title, the newest progress wins.
  history: { type: 'list', key: i => String(i.animeId), stamp: i => Number(i.updatedAt), max: HISTORY_MAX, oldCap: HISTORY_MAX_OLD },
  bookmarks: { type: 'list', key: i => String(i.id) },
  // Progress of every episode watched.
  episodeLog: { type: 'list', key: i => `${i.animeId}|${i.episodeId}`, stamp: i => Number(i.updatedAt), max: EPISODES_MAX, oldCap: EPISODES_MAX_OLD },
  // Sub or dub, remembered per title.
  titleModes: { type: 'map' },
  preferences: { type: 'settings' },
  // Player Enhance settings (sharpening, glow, colour, audio, subtitle look), native only.
  enhance: { type: 'settings', json: true }
};

const db = libraryDb();
const texts = createTextStore(db, 'cloud-base:');
const stashes = createTextStore(db, 'account-stash:');

export const cloud = createCloudSync({
  app: 'anistream',
  url: env.VITE_SUPABASE_URL,
  anonKey: env.VITE_SUPABASE_ANON_KEY,
  collections,
  // With the history itself, and only used with it: a base without its history would make every
  // title look removed.
  largeBase: db ? {
    kinds: ['history', 'episodeLog'],
    load: async kind => { await openLibrary(); if (!libraryInDatabase()) throw new Error('No database'); return texts.load(kind); },
    save: async (kind, text) => {
      if (text === null) return texts.save(kind, null);
      if (!libraryInDatabase()) return;
      // Never ahead of the history: that has to be in the database (again) first.
      await libraryStored();
      await texts.save(kind, text);
    }
  } : undefined,
  read: async () => {
    await libraryStored();
    const enhance = await readEnhance();
    const state: Record<string, unknown> = await librarySnapshot();
    if (enhance !== undefined) state.enhance = enhance;
    return state;
  },
  write: createSyncWriter({
    specs: collections,
    readEnhance,
    writeEnhance,
    apply: (rest, seen) => applySyncedState(rest, now => Object.keys(rest).every(kind => sameCollection(collections[kind], now[kind], seen[kind])))
  }),
  switching: createLibraryStash({
    hasData: hasLibrary,
    exportData: exportBackup,
    importData: restoreBackup,
    clear: clearLibrary,
    // In the database where there is one: a long history is too big for preferences.
    load: async name => (db ? stashes.load(name) : (await Preferences.get({ key: `anistream_stash:${name}` })).value),
    save: async (name, text) => {
      if (db) return stashes.save(name, text);
      const key = `anistream_stash:${name}`;
      if (text === null) await Preferences.remove({ key }); else await Preferences.set({ key, value: text });
    }
  })
});

let started = false;
/** Syncs at launch, when the app comes back to the front or online, and a few seconds after anything changes. */
export function startCloudSync(): void {
  if (started || !cloud.getStatus().configured) return;
  started = true;
  subscribeLibraryChanges(() => cloud.schedule());
  // On Android the page always counts as visible (KeepAliveWebView): the app sends its own event when
  // it comes back to the front, also after the player closes.
  window.addEventListener('streamkit:resume', () => void cloud.syncNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void cloud.syncNow(); });
  window.addEventListener('online', () => void cloud.syncNow());
  void cloud.syncNow();
}
