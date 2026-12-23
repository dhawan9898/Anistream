import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); }
};
const { getPickedGenres, setPickedGenres, onboardingDone, markOnboardingDone } = await import('./onboarding.ts');

beforeEach(() => mem.clear());

test('picked genres round trip and are capped at 8', () => {
  setPickedGenres('k', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']);
  assert.deepEqual(getPickedGenres('k'), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
});

test('corrupt or wrongly shaped picks read as empty or are filtered', () => {
  mem.set('k', '{oops');
  assert.deepEqual(getPickedGenres('k'), []);
  mem.set('k', '{"a":1}');
  assert.deepEqual(getPickedGenres('k'), []);
  mem.set('k', '["a", 3, null, "b"]');
  assert.deepEqual(getPickedGenres('k'), ['a', 'b']);
});

test('onboarding is asked until it is answered or skipped, per storage key', () => {
  assert.equal(onboardingDone('k'), false);
  markOnboardingDone('k');
  assert.equal(onboardingDone('k'), true);
  assert.equal(onboardingDone('other'), false);
});
