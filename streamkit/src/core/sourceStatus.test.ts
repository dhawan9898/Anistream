import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); }
};
const { readSourceStatus, recordAttempt, stateFromCounts } = await import('./sourceStatus.ts');

test('states from counts', () => {
  assert.equal(stateFromCounts(0, 0, 0), 'unknown');
  assert.equal(stateFromCounts(0, 3, 0), 'failing');
  assert.equal(stateFromCounts(1, 5, 900), 'failing');
  assert.equal(stateFromCounts(4, 1, 12000), 'slow');
  assert.equal(stateFromCounts(4, 1, 900), 'working');
});

test('recorded attempts become rows, failing first; old ones drop out', () => {
  const now = 1_800_000_000_000;
  recordAttempt('s', 'good', true, 800, now);
  recordAttempt('s', 'good', true, 1000, now);
  recordAttempt('s', 'bad', false, 3000, now);
  recordAttempt('s', 'bad', false, 3000, now);
  recordAttempt('s', 'stale', true, 500, now - 2 * 86400000);
  const rows = readSourceStatus('s', now);
  assert.deepEqual(rows.map(r => [r.source, r.state]), [['bad', 'failing'], ['good', 'working']]);
  assert.equal(rows[1].medianMs, 1000);
  mem.set('s', 'not json');
  assert.deepEqual(readSourceStatus('s', now), []);
});
