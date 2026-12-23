import '../testing/storage.ts';
import { resetStorage } from '../testing/storage.ts';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  saveWatchProgress, getWatchHistory, getEpisodeLog, getEpisodeProgress, removeWatchHistoryItem, clearWatchHistory,
  toggleBookmark, getBookmarks, getUserPreferences, saveUserPreferences, DEFAULT_PREFERENCES,
  exportBackup, importBackup, saveTitlePreferredMode, getTitlePreferredMode, subscribeLibraryChanges, isSameTitle
} from './historyService.ts';
import type { WatchHistoryItem } from './historyService.ts';
import type { AnimeItem } from '../providers/aniCliCore.ts';

beforeEach(() => resetStorage());

const watch = (animeId: string, ep: string, over: Partial<WatchHistoryItem> = {}): WatchHistoryItem => ({
  animeId, animeTitle: animeId, poster: 'https://p/x.jpg', episodeId: ep, episodeNumber: ep,
  currentTime: 100, duration: 1400, updatedAt: Date.now(), mode: 'sub', ...over
});
const anime = (id: string): AnimeItem => ({ id, title: id.toUpperCase(), poster: 'https://p/' + id, path: '/' + id } as AnimeItem);

test('history keeps one entry per title, newest first, capped at 1000', async () => {
  for (let i = 1; i <= 1005; i++) await saveWatchProgress(watch(`a${i}`, '1'));
  await saveWatchProgress(watch('a10', '2'));
  const list = await getWatchHistory();
  assert.equal(list.length, 1000);
  assert.equal(list[0].animeId, 'a10');
  assert.equal(list[0].episodeId, '2');
  assert.equal(list.filter(h => h.animeId === 'a10').length, 1);
});

test('rapid progress ticks coalesce: the newest one is what gets stored', async () => {
  const writes = [1, 2, 3, 4].map(t => saveWatchProgress(watch('x', '5', { currentTime: t * 10 })));
  await Promise.all(writes);
  assert.equal((await getWatchHistory())[0].currentTime, 40);
});

test('the episode log keeps every episode of a title; progress is keyed by episode id', async () => {
  await saveWatchProgress(watch('x', '1', { currentTime: 1390, updatedAt: 1 }));
  await saveWatchProgress(watch('x', '2', { currentTime: 50, updatedAt: 2 }));
  const progress = await getEpisodeProgress('x');
  assert.deepEqual(Object.keys(progress).sort(), ['1', '2']);
  assert.equal(progress['2'].currentTime, 50);
  assert.deepEqual(await getEpisodeProgress('other'), {});
});

test('removing a title clears it from history and the episode log, leaving the others', async () => {
  await saveWatchProgress(watch('x', '1'));
  await saveWatchProgress(watch('y', '1'));
  await removeWatchHistoryItem('x');
  assert.deepEqual((await getWatchHistory()).map(h => h.animeId), ['y']);
  assert.ok((await getEpisodeLog()).every(h => h.animeId !== 'x'));
});

test('clearing history empties everything, and a tick queued before the clear does not come back', async () => {
  await saveWatchProgress(watch('x', '1'));
  const pending = saveWatchProgress(watch('y', '1'));
  await clearWatchHistory();
  await pending;
  assert.deepEqual(await getWatchHistory(), []);
  assert.deepEqual(await getEpisodeLog(), []);
});

test('placeholder (non-numeric) episode ids from old builds are ignored', async () => {
  localStorage.setItem('CapacitorStorage.anistream_watch_history', JSON.stringify([watch('x', 'x-ep-3'), watch('y', '7')]));
  assert.deepEqual((await getWatchHistory()).map(h => h.animeId), ['y']);
});

test('bookmarks toggle on and off and notify listeners', async () => {
  let notified = 0;
  const off = subscribeLibraryChanges(() => { notified++; });
  assert.equal(await toggleBookmark(anime('a')), true);
  assert.equal(await toggleBookmark(anime('b')), true);
  assert.equal(await toggleBookmark(anime('a')), false);
  assert.deepEqual((await getBookmarks()).map(b => b.id), ['b']);
  assert.ok(notified >= 3);
  off();
});

test('concurrent bookmark toggles do not lose updates', async () => {
  await Promise.all(['a', 'b', 'c', 'd'].map(id => toggleBookmark(anime(id))));
  assert.equal((await getBookmarks()).length, 4);
});

test('preferences: defaults, partial saves merge, quick toggles both survive', async () => {
  assert.deepEqual(await getUserPreferences(), DEFAULT_PREFERENCES);
  await Promise.all([saveUserPreferences({ autoPlayNext: false }), saveUserPreferences({ defaultMode: 'dub' })]);
  const p = await getUserPreferences();
  assert.equal(p.autoPlayNext, false);
  assert.equal(p.defaultMode, 'dub');
  assert.equal(p.downloadQuality, '720');
});

test('corrupt stored values fall back instead of throwing', async () => {
  localStorage.setItem('CapacitorStorage.anistream_preferences', '{not json');
  localStorage.setItem('CapacitorStorage.anistream_bookmarks', 'null');
  localStorage.setItem('CapacitorStorage.anistream_watch_history', '"str"');
  assert.deepEqual(await getUserPreferences(), DEFAULT_PREFERENCES);
  assert.deepEqual(await getBookmarks(), []);
  assert.deepEqual(await getWatchHistory(), []);
  await saveUserPreferences({ autoPlayNext: false });
  assert.equal((await getUserPreferences()).autoPlayNext, false);
});

test('per-title audio choice is remembered and survives a corrupt store', async () => {
  assert.equal(await getTitlePreferredMode('x'), null);
  await saveTitlePreferredMode('x', 'dub');
  assert.equal(await getTitlePreferredMode('x'), 'dub');
  localStorage.setItem('CapacitorStorage.anistream_title_modes', 'null');
  await saveTitlePreferredMode('y', 'sub');
  assert.equal(await getTitlePreferredMode('y'), 'sub');
});

test('backup round trip restores history, bookmarks, preferences and per-title modes', async () => {
  await saveWatchProgress(watch('x', '3'));
  await toggleBookmark(anime('a'));
  await saveUserPreferences({ autoPlayNext: false, downloadQuality: '480' });
  await saveTitlePreferredMode('x', 'dub');
  const json = await exportBackup();
  resetStorage();
  assert.equal(await importBackup(json), true);
  assert.equal((await getWatchHistory())[0].episodeId, '3');
  assert.deepEqual((await getBookmarks()).map(b => b.id), ['a']);
  const p = await getUserPreferences();
  assert.equal(p.autoPlayNext, false);
  assert.equal(p.downloadQuality, '480');
  assert.equal(await getTitlePreferredMode('x'), 'dub');
});

test('importing rejects other apps\' files and junk, and drops invalid entries', async () => {
  await assert.rejects(importBackup(JSON.stringify({ app: 'Other' })));
  await assert.rejects(importBackup('not json'));
  assert.equal(await importBackup('[1,2]'), false);
  await importBackup(JSON.stringify({
    app: 'AniStream', history: [watch('ok', '1'), { animeId: 1 }, null],
    bookmarks: [anime('b'), { id: 5 }], preferences: { defaultMode: 'weird', autoDownloadNext: 99 }
  }));
  assert.deepEqual((await getWatchHistory()).map(h => h.animeId), ['ok']);
  assert.deepEqual((await getBookmarks()).map(b => b.id), ['b']);
  const p = await getUserPreferences();
  assert.equal(p.defaultMode, 'sub');
  assert.equal(p.autoDownloadNext, 5);
});

test('a title saved from Coming Soon is the same title on the site once it is out', async () => {
  const soon = { ...anime('al-7'), title: 'Sky Garden', altTitles: ['Sora no Niwa'] };
  const site = { ...anime('sora-no-niwa-12'), title: 'Sora no Niwa' };
  const sequel = { ...anime('sora-no-niwa-2-13'), title: 'Sora no Niwa Season 2' };
  assert.equal(isSameTitle(soon, site), true);
  assert.equal(isSameTitle(soon, sequel), false);
  assert.equal(isSameTitle({ ...soon, title: 'K-On!', altTitles: [] }, { ...site, title: 'K-On!!' }), false);
  // Two site entries are matched by id only.
  assert.equal(isSameTitle(site, { ...site, id: 'other-9' }), false);

  await toggleBookmark(soon);
  assert.equal(await toggleBookmark(site), false, 'removes it instead of saving it twice');
  assert.deepEqual(await getBookmarks(), []);
});

test('restoring an older backup keeps what was watched and saved since', async () => {
  await saveWatchProgress(watch('x', '1', { updatedAt: 1 }));
  await toggleBookmark(anime('x'));
  const backup = await exportBackup();
  await toggleBookmark(anime('x'));
  await toggleBookmark(anime('y'));
  await saveWatchProgress(watch('y', '1', { updatedAt: 2 }));
  await saveWatchProgress(watch('x', '2', { updatedAt: 3 }));
  await importBackup(backup);
  assert.deepEqual((await getWatchHistory()).map(h => `${h.animeId}:${h.episodeId}`), ['x:2', 'y:1']);
  assert.equal((await getEpisodeLog()).length, 3);
  assert.deepEqual((await getBookmarks()).map(b => b.id).sort(), ['x', 'y']);
});
