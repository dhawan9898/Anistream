import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearWatchHistory, getEpisodeLog, importBackup, saveWatchProgress, type WatchHistoryItem } from './historyService.ts';

const memory = new Map<string, string>();
globalThis.window = globalThis as never;
globalThis.localStorage = { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); }, removeItem: k => { memory.delete(k); } } as Storage;

const at = (episode: string, currentTime: number): WatchHistoryItem => ({
  animeId: 'a', animeTitle: 'A', poster: '', episodeId: episode, episodeNumber: episode, currentTime, duration: 1000, updatedAt: Date.now() + currentTime, mode: 'sub'
});

test('the last report of an episode survives the next one starting', async () => {
  await clearWatchHistory();
  // While the queue is busy: both wait together.
  await Promise.all([saveWatchProgress(at('1', 990)), saveWatchProgress(at('2', 1))]);
  // Within the log's write interval: held back, then written when the next episode takes over.
  await saveWatchProgress(at('2', 995));
  await saveWatchProgress(at('3', 1));
  const seen = Object.fromEntries((await getEpisodeLog()).map(h => [h.episodeId, h.currentTime]));
  assert.deepEqual(seen, { 1: 990, 2: 995, 3: 1 });
});

test('an empty object is not a backup', async () => {
  await assert.rejects(importBackup('{}'), /backup/);
});
