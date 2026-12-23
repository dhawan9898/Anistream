import { test } from 'node:test';
import assert from 'node:assert/strict';
import { episodesOf, nextEpisodeIn, withinMs } from './playerEpisodes.ts';

const eps = (prefix: string, ...numbers: string[]) => numbers.map(n => ({ id: `${prefix}-${n}`, number: n, title: `Episode ${n}` }));

test('the next episode is the following entry, by id first and then by number', () => {
  const list = eps('a', '1', '2', '2.5', '3');
  assert.equal(nextEpisodeIn(list, { id: 'a-2', number: '2' })?.number, '2.5');
  assert.equal(nextEpisodeIn(list, { id: 'gone', number: '2.5' })?.number, '3');
});

test('no next episode after the last one, for an unknown one, or without a list', () => {
  const list = eps('a', '1', '2');
  assert.equal(nextEpisodeIn(list, { number: '2' }), undefined);
  assert.equal(nextEpisodeIn(list, { number: '9' }), undefined);
  assert.equal(nextEpisodeIn([], { number: '1' }), undefined);
  assert.equal(nextEpisodeIn(list, null), undefined);
});

test("another show's list is never used", () => {
  const list = { animeId: 'show-a', episodes: eps('a', '1', '2') };
  assert.equal(episodesOf(list, 'show-a').length, 2);
  assert.deepEqual(episodesOf(list, 'show-b'), []);
  assert.deepEqual(episodesOf(null, 'show-b'), []);
});

test('a slow or failing list does not hold playback up', async () => {
  assert.equal(await withinMs(new Promise<number>(() => undefined), 5), null);
  assert.equal(await withinMs(Promise.reject(new Error('offline')), 50), null);
  assert.equal(await withinMs(Promise.resolve(3), 50), 3);
});
