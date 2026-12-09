import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); }
};
const { addRecentSearch, clearRecentSearches, getRecentSearches } = await import('./recentSearches.ts');

test('newest first, duplicates folded case-insensitively, capped at 8', () => {
  clearRecentSearches('k');
  addRecentSearch('k', 'One Piece');
  addRecentSearch('k', '  naruto  ');
  addRecentSearch('k', 'one piece');
  assert.deepEqual(getRecentSearches('k'), ['one piece', 'naruto']);
  for (let i = 0; i < 12; i++) addRecentSearch('k', `q${i}`);
  assert.equal(getRecentSearches('k').length, 8);
  assert.equal(getRecentSearches('k')[0], 'q11');
});

test('too-short queries are ignored and damaged data reads as none', () => {
  clearRecentSearches('k');
  addRecentSearch('k', 'a');
  assert.deepEqual(getRecentSearches('k'), []);
  mem.set('k', '{"not":"a list"}');
  assert.deepEqual(getRecentSearches('k'), []);
  mem.set('k', 'not json');
  assert.deepEqual(getRecentSearches('k'), []);
});
