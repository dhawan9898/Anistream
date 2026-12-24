import '../testing/storage.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exactMatch, sameService, servicesIn, showTitle } from './watchServices.ts';

test('a season is looked up as its show', () => {
  assert.equal(showTitle('Jujutsu Kaisen Season 2'), 'Jujutsu Kaisen');
  assert.equal(showTitle('Attack on Titan: The Final Season Part 2'), 'Attack on Titan');
  assert.equal(showTitle('Dr. Stone 3rd Season'), 'Dr. Stone');
  assert.equal(showTitle('One Piece'), 'One Piece');
  assert.equal(showTitle('Season 2'), 'Season 2');
});

test('only one animated title of exactly this name is taken', () => {
  const naruto = { id: 1, name: 'Naruto', genre_ids: [16] };
  assert.equal(exactMatch([naruto, { id: 2, name: 'Naruto Shippuden', genre_ids: [16] }], ['Naruto']), 1);
  assert.equal(exactMatch([{ id: 3, name: 'One Piece', genre_ids: [18] }], ['One Piece']), null);
  assert.equal(exactMatch([naruto, { ...naruto, id: 4 }], ['Naruto']), null, 'a remake of the same name');
});

test('free services come first and each is named once', () => {
  const link = 'https://www.themoviedb.org/tv/1/watch?locale=IN';
  const entry = (provider_name: string) => ({ provider_name });
  assert.deepEqual(servicesIn({ link, flatrate: [entry('Netflix'), entry('Tubi')], ads: [entry('Tubi')], free: [entry('Pluto')] })?.services,
    [{ name: 'Pluto', kind: 'free' }, { name: 'Tubi', kind: 'ads' }, { name: 'Netflix', kind: 'flatrate' }]);
  assert.equal(servicesIn({ link: 'https://elsewhere.example/', free: [entry('Pluto')] }), null);
  assert.equal(servicesIn(undefined), null);
});

test('one service under two names', () => {
  assert.ok(sameService('Crunchyroll', 'Crunchyroll Amazon Channel'));
  assert.ok(sameService('Netflix', 'Netflix Standard with Ads'));
  assert.ok(!sameService('Netflix', 'Tubi'));
});
