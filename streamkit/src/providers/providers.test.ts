import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveHedged } from './hedged.ts';
import { ProviderHealth, LastGoodStore, type KeyValueStore } from './health.ts';

const after = <T,>(ms: number, v: T) => new Promise<T>(r => setTimeout(() => r(v), ms));
const memStore = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); } };
};

test('hedged: a fast first candidate wins and nothing else starts', async () => {
  const started: string[] = [];
  const r = await resolveHedged(['a', 'b'], x => { started.push(x); return after(5, x); }, { hedgeDelayMs: 100 });
  assert.equal(r, 'a');
  assert.deepEqual(started, ['a']);
});

test('hedged: a slow first candidate is hedged by the next', async () => {
  const t0 = Date.now();
  const r = await resolveHedged(['slow', 'fast'], x => after(x === 'slow' ? 1000 : 5, x), { hedgeDelayMs: 30 });
  assert.equal(r, 'fast');
  assert.ok(Date.now() - t0 < 500);
});

test('hedged: failures (reject, null, sync throw) hand over immediately; all failing yields null', async () => {
  const errors: number[] = [];
  const t0 = Date.now();
  const r = await resolveHedged(['x', 'y', 'z', 'ok'], (item): Promise<string | null> => {
    if (item === 'x') return Promise.reject(new Error('403'));
    if (item === 'y') return Promise.resolve(null);
    if (item === 'z') throw new Error('sync');
    return after(5, item);
  }, { hedgeDelayMs: 10_000, onError: (_e, i) => errors.push(i) });
  assert.equal(r, 'ok');
  assert.deepEqual(errors, [0, 2]);
  assert.ok(Date.now() - t0 < 500);
  assert.equal(await resolveHedged([], async () => 'never', { hedgeDelayMs: 1 }), null);
  assert.equal(await resolveHedged(['a'], async () => null, { hedgeDelayMs: 1 }), null);
});

test('health: three failures bench a provider until the cooldown passes; success clears it', () => {
  let now = 1000;
  const store = memStore();
  const h = new ProviderHealth({ storageKey: 'h', store, now: () => now, cooldownMs: 500 });
  h.record('p', false); h.record('p', false);
  assert.equal(h.isCoolingDown('p'), false);
  h.record('p', false);
  assert.equal(h.isCoolingDown('p'), true);
  now += 501;
  assert.equal(h.isCoolingDown('p'), false);
  h.record('p', false); h.record('p', false); h.record('p', false);
  h.record('p', true);
  assert.equal(h.isCoolingDown('p'), false);
  assert.equal(new ProviderHealth({ storageKey: 'h', store, now: () => now }).isCoolingDown('p'), false, 'persisted state reloads');
});

test('lastGood: remembers per key, caps its size, survives reload', () => {
  const store = memStore();
  const l = new LastGoodStore('lg', 2, store);
  l.remember('a', 'p1'); l.remember('b', 'p2'); l.remember('c', 'p3');
  assert.equal(l.get('a'), undefined, 'oldest evicted');
  assert.equal(l.get('c'), 'p3');
  assert.equal(new LastGoodStore('lg', 2, store).get('b'), 'p2');
  l.remember('b', undefined);
  assert.equal(l.get('b'), 'p2', 'undefined provider is ignored');
});

test('health: a stored value that is not an object is ignored instead of throwing later', () => {
  for (const bad of ['null', '[]', '42', '"x"', '{broken']) {
    const store = memStore();
    store.data.set('h', bad);
    store.data.set('lg', bad);
    const health = new ProviderHealth({ storageKey: 'h', store });
    assert.equal(health.isCoolingDown('a'), false, bad);
    health.record('a', false);
    const lastGood = new LastGoodStore('lg', 10, store);
    assert.equal(lastGood.get('t'), undefined, bad);
    lastGood.remember('t', 'p');
    assert.equal(lastGood.get('t'), 'p', bad);
  }
});

test('last good: clear() forgets every title, also on disk', () => {
  const store = memStore();
  const lastGood = new LastGoodStore('lg', 10, store);
  lastGood.remember('a', 'p1');
  lastGood.remember('b', 'p2');
  lastGood.clear();
  assert.equal(lastGood.get('a'), undefined);
  assert.equal(new LastGoodStore('lg', 10, store).get('b'), undefined);
});

test('hedged: falsy non-null values win immediately', async () => {
  assert.equal(await resolveHedged([0, 1], async x => x, { hedgeDelayMs: 50 }), 0);
  assert.equal(await resolveHedged(['', 'x'], async x => x, { hedgeDelayMs: 50 }), '');
  assert.equal(await resolveHedged([false, true], async x => x, { hedgeDelayMs: 50 }), false);
});

test('hedged: winning aborts pending losers, caller abort aborts all, and onError is guarded/suppressed', async () => {
  const signals: AbortSignal[] = [];
  const errors: number[] = [];
  let releaseLoser!: () => void;

  const winner = await resolveHedged(['slow', 'fast'], (item, _i, signal) => {
    signals.push(signal!);
    if (item === 'slow') {
      return new Promise<string | null>((_, reject) => {
        releaseLoser = () => reject(new Error('late failure'));
      });
    }
    return Promise.resolve('fast');
  }, {
    hedgeDelayMs: 20,
    onError: (_e, i) => { errors.push(i); }
  });

  assert.equal(winner, 'fast');
  assert.equal(signals[0].aborted, true, 'loser aborted');
  assert.equal(signals[1].aborted, false, 'winner not aborted');
  releaseLoser();
  await after(10, undefined);
  assert.deepEqual(errors, [], 'late rejection after finish is suppressed');

  // Caller abort cancels all pending attempts and resolves null without calling onError.
  const caller = new AbortController();
  const pendingSignals: AbortSignal[] = [];
  const abortErrors: number[] = [];
  const abortedPromise = resolveHedged(['a', 'b'], (_item, _i, signal) => {
    pendingSignals.push(signal!);
    return new Promise<string | null>((_, reject) => {
      signal!.addEventListener('abort', () => reject(new Error('aborted')));
    });
  }, { hedgeDelayMs: 5, signal: caller.signal, onError: (_e, i) => abortErrors.push(i) });
  await after(15, undefined);
  caller.abort();
  assert.equal(await abortedPromise, null);
  assert.ok(pendingSignals.every(s => s.aborted));
  assert.deepEqual(abortErrors, []);

  // Pre-aborted caller signal never starts run().
  let ran = false;
  assert.equal(await resolveHedged(['a'], async () => { ran = true; return 'a'; }, { hedgeDelayMs: 1, signal: caller.signal }), null);
  assert.equal(ran, false);

  // Throwing onError does not break hedging.
  const recovered = await resolveHedged(['bad', 'good'], async item => {
    if (item === 'bad') throw new Error('fail');
    return item;
  }, { hedgeDelayMs: 1000, onError: () => { throw new Error('listener exploded'); } });
  assert.equal(recovered, 'good');
});

test('health: half-open recovery, remaining cooldown, reset, and sortByHealth', () => {
  let now = 1000;
  const store = memStore();
  const h = new ProviderHealth({ storageKey: 'h', store, now: () => now, cooldownMs: 500, failsBeforeCooldown: 3 });

  h.record('a', false); h.record('a', false); h.record('a', false); // until 1500
  assert.equal(h.getRemainingCooldownMs('a'), 500);
  now += 200; // 1200
  h.record('b', false); h.record('b', false); h.record('b', false); // until 1700
  assert.equal(h.getRemainingCooldownMs('a'), 300);
  assert.equal(h.getRemainingCooldownMs('b'), 500);

  // Non-cooling-down first preserving order; cooling-down at back by soonest expiry.
  assert.deepEqual(h.sortByHealth(['b', 'c', 'a', 'd'], x => x), ['c', 'd', 'a', 'b']);
  // When all are cooling down, still returns all sorted by soonest expiry.
  assert.deepEqual(h.sortByHealth(['b', 'a'], x => x), ['a', 'b']);

  // Cooldown expires at 1500 -> half-open probe failure resets fail count instead of re-benching immediately.
  now = 1500;
  assert.equal(h.isCoolingDown('a'), false);
  assert.equal(h.getRemainingCooldownMs('a'), 0);
  h.record('a', false);
  assert.equal(h.isCoolingDown('a'), false, 'single hiccup after recovery does not instantly re-bench');
  h.record('a', false);
  assert.equal(h.isCoolingDown('a'), false);
  h.record('a', false);
  assert.equal(h.isCoolingDown('a'), true, 'three consecutive failures re-bench');

  // reset(id) clears one; reset() clears all.
  h.reset('a');
  assert.equal(h.isCoolingDown('a'), false);
  assert.equal(h.isCoolingDown('b'), true);
  h.reset();
  assert.equal(h.isCoolingDown('b'), false);
});

test('health and lastGood: prototype-special keys do not collide', () => {
  const store = memStore();
  const h = new ProviderHealth({ storageKey: 'h', store, failsBeforeCooldown: 1, cooldownMs: 1000 });
  const l = new LastGoodStore('lg', 10, store);

  for (const key of ['__proto__', 'constructor', 'toString']) {
    assert.equal(h.isCoolingDown(key), false);
    assert.equal(l.get(key), undefined);
  }
  h.record('__proto__', false);
  assert.equal(h.isCoolingDown('__proto__'), true);
  assert.equal(h.isCoolingDown('constructor'), false);
  assert.equal(({} as Record<string, unknown>).fails, undefined);

  l.remember('__proto__', 'p1');
  l.remember('toString', 'p2');
  assert.equal(l.get('__proto__'), 'p1');
  assert.equal(l.get('toString'), 'p2');
  assert.equal(l.get('constructor'), undefined);

  const hReload = new ProviderHealth({ storageKey: 'h', store, failsBeforeCooldown: 1, cooldownMs: 1000 });
  assert.equal(hReload.isCoolingDown('__proto__'), true);
  assert.equal(hReload.isCoolingDown('toString'), false);
});

test('lastGood: remember() refreshes LRU order even when provider is unchanged', () => {
  const store = memStore();
  const l = new LastGoodStore('lg', 2, store);
  l.remember('a', 'p1');
  l.remember('b', 'p2');
  l.remember('a', 'p1'); // refresh 'a'
  l.remember('c', 'p3'); // should evict 'b', not 'a'
  assert.equal(l.get('a'), 'p1');
  assert.equal(l.get('b'), undefined);
  assert.equal(l.get('c'), 'p3');

  // Numeric-string keys keep true LRU order in memory.
  const ln = new LastGoodStore('lgn', 2, store);
  ln.remember('10', 'p1');
  ln.remember('20', 'p2');
  ln.remember('10', 'p1');
  ln.remember('30', 'p3');
  assert.equal(ln.get('10'), 'p1');
  assert.equal(ln.get('20'), undefined);
  assert.equal(ln.get('30'), 'p3');
});
