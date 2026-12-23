import '../testing/storage.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillFromSaved, type LoadedDetails } from './catalogService.ts';

const item = (id: string) => ({ id, title: id, poster: '', type: 'TV' });
const saved: LoadedDetails = { description: 'Saved', genres: ['Action'], collection: [item('movie')], seasons: [item('s1'), item('s2')], suggestions: [item('similar')], complete: true };

test('details loaded without AniList keep the rails of the earlier visit', () => {
  const fresh: LoadedDetails = { description: 'New', genres: ['Drama'], collection: [], seasons: [], suggestions: [], complete: false };
  const out = fillFromSaved(fresh, saved);
  assert.equal(out.description, 'New');
  assert.deepEqual(out.genres, ['Drama']);
  assert.deepEqual([out.collection, out.seasons, out.suggestions], [saved.collection, saved.seasons, saved.suggestions]);
});

test('a complete load is taken as it is, empty rails included', () => {
  const fresh: LoadedDetails = { genres: [], collection: [], seasons: [], suggestions: [], complete: true };
  assert.equal(fillFromSaved(fresh, saved), fresh);
});

test('official links survive a visit without AniList, but a title that lost them shows none', () => {
  const official = [{ name: 'Crunchyroll', url: 'https://www.crunchyroll.com/x' }];
  const fresh: LoadedDetails = { genres: [], collection: [], seasons: [], suggestions: [], complete: false };
  assert.deepEqual(fillFromSaved(fresh, { ...saved, official }).official, official);
  assert.deepEqual(fillFromSaved({ ...fresh, official: [] }, { ...saved, official }).official, []);
});
