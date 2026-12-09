import { test } from 'node:test';
import assert from 'node:assert/strict';
import { episodeWatchState, isEpisodeFinished } from './historyService.ts';

test('an episode with under 30s left, or 95% watched, counts as finished', () => {
  assert.equal(isEpisodeFinished({ currentTime: 1400, duration: 1420 }), true);
  assert.equal(isEpisodeFinished({ currentTime: 1350, duration: 1420 }), true);
  assert.equal(isEpisodeFinished({ currentTime: 600, duration: 1420 }), false);
  assert.equal(isEpisodeFinished({ currentTime: 10, duration: 0 }), false);
});

test('episodeWatchState distinguishes unwatched, partial and finished', () => {
  assert.equal(episodeWatchState(undefined), 'unwatched');
  assert.equal(episodeWatchState({ currentTime: 5, duration: 1400 }), 'unwatched');
  assert.equal(episodeWatchState({ currentTime: 700, duration: 1400 }), 'partial');
  assert.equal(episodeWatchState({ currentTime: 1395, duration: 1400 }), 'finished');
});

test('saved preferences with wrong types fall back to the defaults field by field', async () => {
  const { sanitizePreferences, DEFAULT_PREFERENCES } = await import('./historyService.ts');
  assert.deepEqual(sanitizePreferences(null), DEFAULT_PREFERENCES);
  assert.deepEqual(sanitizePreferences([1, 2]), DEFAULT_PREFERENCES);
  const p = sanitizePreferences({ defaultMode: 'xyz', autoPlayNext: 'yes', aspectRatio: 'crop', autoDownloadNext: 99, prefsVersion: 2, autoSkipIntro: true });
  assert.equal(p.defaultMode, 'sub');
  assert.equal(p.autoPlayNext, true);
  assert.equal(p.aspectRatio, 'crop');
  assert.equal(p.autoDownloadNext, 5);
  assert.equal(p.autoSkipIntro, true);
  // v1 copies get Auto-Skip Intro reset once.
  assert.equal(sanitizePreferences({ autoSkipIntro: true }).autoSkipIntro, false);
});

test('title modes keep only sub/dub entries of a plain object', async () => {
  const { parseTitleModes } = await import('./historyService.ts');
  assert.deepEqual(parseTitleModes('null'), {});
  assert.deepEqual(parseTitleModes('[1]'), {});
  assert.deepEqual(parseTitleModes('{bad'), {});
  assert.deepEqual(parseTitleModes('{"a":"dub","b":"x","c":1}'), { a: 'dub' });
});
