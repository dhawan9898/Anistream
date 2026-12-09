import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); }
};
const d = await import('./dismissed.ts');
const o = await import('./onboarding.ts');

test('dismissed titles are remembered, notify listeners and can be undone', () => {
  let calls = 0;
  const off = d.subscribeDismissed(() => { calls++; });
  const v0 = d.dismissedVersion();
  d.dismiss('k', 'tv-1');
  assert.equal(d.isDismissed('k', 'tv-1'), true);
  assert.ok(d.dismissedVersion() > v0);
  d.undismiss('k', 'tv-1');
  assert.equal(d.isDismissed('k', 'tv-1'), false);
  assert.equal(calls, 2);
  off();
  assert.deepEqual(JSON.parse(mem.get('k')!), []);
});

test('picked genres and the done flag survive; damaged data reads as none', () => {
  assert.equal(o.onboardingDone('g'), false);
  o.setPickedGenres('g', ['action', 'romance']);
  o.markOnboardingDone('g');
  assert.deepEqual(o.getPickedGenres('g'), ['action', 'romance']);
  assert.equal(o.onboardingDone('g'), true);
  mem.set('g', 'oops');
  assert.deepEqual(o.getPickedGenres('g'), []);
});
