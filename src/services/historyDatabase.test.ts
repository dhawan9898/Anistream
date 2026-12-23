// History in the phone's database: the move from Preferences, more than 30 titles, sync writes.
import '../testing/storage.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryDb } from 'streamkit/core/libraryStore.ts';
import * as H from './historyService.ts';
import type { WatchHistoryItem } from './historyService.ts';

const rows = new Map<string, { at: number; data: string }>();
const db: LibraryDb = {
  load: async c => [...rows].filter(([k]) => k.startsWith(`${c}/`)).sort((a, b) => b[1].at - a[1].at).map(([, v]) => v.data),
  apply: async ops => {
    for (const op of ops) {
      op.remove?.forEach(id => rows.delete(`${op.collection}/${id}`));
      op.put?.forEach(r => rows.set(`${op.collection}/${r.id}`, { at: r.at, data: r.data }));
    }
  }
};
const watched = (n: number, at: number): WatchHistoryItem => ({
  animeId: `a${n}`, animeTitle: `A${n}`, poster: '', episodeId: '1', episodeNumber: '1', currentTime: 100, duration: 1400, updatedAt: at, mode: 'sub'
});
const inPreferences = (key: string) => JSON.parse(localStorage.getItem(`CapacitorStorage.${key}`) || '[]') as WatchHistoryItem[];

test('the update keeps the titles in Preferences, and older ones from the database join them', async () => {
  localStorage.setItem('CapacitorStorage.anistream_watch_history', JSON.stringify(Array.from({ length: 30 }, (_, i) => watched(30 - i, 1030 - i))));
  for (let i = 0; i < 20; i++) rows.set(`history/a${200 + i}`, { at: 500 + i, data: JSON.stringify(watched(200 + i, 500 + i)) });
  await H.openLibrary(db);
  assert.equal(H.libraryInDatabase(), true);
  assert.equal((await H.getWatchHistory()).length, 50);
  await H.saveWatchProgress(watched(999, 5000));
  assert.equal((await H.getWatchHistory())[0].animeId, 'a999');
  assert.ok(rows.has('history/a999') && rows.has('episodes/a999|1'));
  assert.equal([...rows.keys()].filter(k => k.startsWith('history/')).length, 51);
  assert.equal(inPreferences('anistream_watch_history').length, 30, 'the widget reads the newest ones here');
  assert.equal(inPreferences('anistream_watch_history')[0].animeId, 'a999');
});

test('removing and clearing reach the database', async () => {
  await H.removeWatchHistoryItem('a999');
  assert.ok(!rows.has('history/a999') && !rows.has('episodes/a999|1'));
  await H.clearWatchHistory();
  assert.equal(rows.size, 0);
  assert.deepEqual(await H.getWatchHistory(), []);
});

test('a synced state is only written over the library it was merged from', async () => {
  const seen = await H.librarySnapshot();
  await H.saveWatchProgress(watched(1, 6000));
  const same = (now: Record<string, unknown>) => (now.history as unknown[]).length === seen.history.length;
  assert.equal(await H.applySyncedState({ history: [] }, same), false);
  assert.equal((await H.getWatchHistory()).length, 1);
  assert.equal(await H.applySyncedState({ history: [watched(2, 7000), watched(1, 6000)] }, () => true), true);
  assert.equal([...rows.keys()].filter(k => k.startsWith('history/')).length, 2);
});

test('changed settings are announced, so they sync', async () => {
  let notified = 0;
  const off = H.subscribeLibraryChanges(() => { notified++; });
  await H.saveUserPreferences({ autoPlayNext: false });
  await H.saveTitlePreferredMode('a1', 'dub');
  await H.clearBookmarks();
  off();
  assert.equal(notified, 3);
});
