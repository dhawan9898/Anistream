import test from 'node:test';
import assert from 'node:assert/strict';
import { genreAffinity, historyEngagement, strongestSeeds } from './forYou.ts';
import type { WatchHistoryItem } from './historyService.ts';

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const h = (animeId: string, episodeNumber: string, currentTime: number, duration: number, daysAgo: number): WatchHistoryItem =>
  ({ animeId, animeTitle: animeId, poster: '', episodeId: '1', episodeNumber, currentTime, duration, updatedAt: NOW - daysAgo * DAY, mode: 'sub' });

test('reaching later episodes counts as real engagement', () => {
  assert.equal(historyEngagement(h('a', '5', 10, 1400, 0)), 100);
  assert.equal(historyEngagement(h('a', '2', 10, 1400, 0)), 70);
  assert.ok(historyEngagement(h('a', '1', 30, 1400, 0)) < 5);
  assert.equal(historyEngagement(h('a', 'SP', 700, 1400, 0)), 50);
  assert.equal(historyEngagement(h('a', '1', 10, 0, 0)), 0);
});

test('the strongest seeds are recent shows watched for real', () => {
  const seeds = strongestSeeds([h('bounced', '1', 20, 1400, 0), h('binged', '8', 100, 1400, 2), h('old', '9', 100, 1400, 200)], 2, NOW);
  assert.deepEqual(seeds.map(s => s.item.animeId), ['binged', 'bounced']);
});

test('genres rank by weighted history', () => {
  const top = genreAffinity([
    { weight: 1, genres: ['Action', 'Fantasy'] },
    { weight: 0.9, genres: ['Action', 'Romance'] },
    { weight: 0.2, genres: ['Comedy', 'Comedy'] }
  ], 2);
  assert.deepEqual(top, ['Action', 'Fantasy']);
});
