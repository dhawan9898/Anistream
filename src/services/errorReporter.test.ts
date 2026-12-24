import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { _resetErrorReporterForTests, anonymous, configureErrorReporter, errorReportsOn, fingerprintOf, flush, reportError, scrubUrls, setErrorReportsOn } from './errorReporter.ts';

afterEach(() => _resetErrorReporterForTests());

function setup(opts: { ok?: boolean; online?: boolean } = {}) {
  const store = new Map<string, string>();
  const sent: Array<Record<string, unknown>[]> = [];
  const headers: Array<Record<string, string>> = [];
  let ok = opts.ok ?? true;
  configureErrorReporter({
    app: 'anistream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '2.0.1', device: 'android (Android 17; SM-S928U1)',
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } },
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      if (!ok) throw new Error('offline');
      sent.push(JSON.parse(String(init?.body)));
      headers.push(init?.headers as Record<string, string>);
      return new Response('', { status: 201 });
    }) as typeof fetch
  });
  return { store, sent, headers, setOk: (v: boolean) => { ok = v; } };
}

test('URLs lose their query strings, secrets in context are removed', async () => {
  assert.equal(scrubUrls('GET https://api.themoviedb.org/3/tv/1?api_key=abc&x=1 failed'), 'GET https://api.themoviedb.org/3/tv/1 failed');
  const { sent } = setup();
  reportError('network', new Error('timed out: https://host/x?token=SECRET'), { url: 'https://host/y?key=SECRET', password: 'p', nested: { authorization: 'Bearer x', ok: 1 } });
  await flush();
  const body = JSON.stringify(sent);
  assert.ok(!body.includes('SECRET') && !body.includes('Bearer x') && !body.includes('"p"'), body);
  assert.equal(sent[0][0].message, 'timed out: https://host/x');
});

test('the same error is sent once per session, later sightings are counted', async () => {
  const { sent } = setup();
  for (let i = 0; i < 5; i++) reportError('provider', new Error(`vidrock failed for title ${100 + i}`), { i });
  reportError('provider', new Error('a different problem'));
  await flush();
  assert.equal(sent[0].length, 2);
  assert.equal(sent[0][0].occurrences, 5);
  assert.equal(sent[0][0].app, 'anistream');
  assert.equal(sent[0][0].kind, 'provider');
});

test('reports wait while offline and go out later, without an account', async () => {
  const { sent, store, setOk, headers } = setup({ ok: false });
  reportError('crash', new Error('boom'));
  await flush();
  assert.equal(sent.length, 0);
  assert.ok(store.get('anistream_error_queue')?.includes('boom'), 'kept in storage for the next start');
  setOk(true);
  await flush();
  assert.equal(sent[0][0].message, 'boom');
  assert.equal(headers[0].Authorization, `Bearer ${'k'.repeat(40)}`);
  assert.equal(store.get('anistream_error_queue'), undefined, 'queue emptied once sent');
});

test('fingerprints group variants that differ only in numbers and URLs', () => {
  assert.equal(fingerprintOf('network', 'HTTP 404 from https://a.com/tv/1?x=1'), fingerprintOf('network', 'HTTP 404 from https://a.com/tv/2'));
  assert.notEqual(fingerprintOf('network', 'HTTP 404 from https://a.com/tv/1'), fingerprintOf('network', 'HTTP 404 from https://b.com/tv/1'));
});

test('nothing is sent before the reporter is configured, and a reporting failure never throws', async () => {
  assert.doesNotThrow(() => reportError('error', new Error('before setup')));
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  setup();
  assert.doesNotThrow(() => reportError('error', circular as unknown as Error, circular));
});

test('a report does not say what was being watched', async () => {
  const { sent } = setup();
  reportError('provider', new Error('No stream for Some Film at https://site.example/watch/some-film-2024-1234/ep/7'), {
    title: 'Some Film', id: 1234, season: 1, episode: 7, provider: 'abc', url: 'https://api.themoviedb.org/3/tv/1234/season/1', nested: { title: 'Some Film', note: 'Some Film failed' }
  });
  await flush();
  const body = JSON.stringify(sent);
  assert.ok(!/Some Film|some-film|1234/.test(body), body);
  assert.equal(sent[0][0].message, 'No stream for [title] at https://site.example/watch/#/ep/#');
  assert.equal((sent[0][0].context as { provider: string }).provider, 'abc');
});

test('links keep the site and the kind of page; stack traces stay readable', () => {
  assert.equal(anonymous('HTTP 404 from api.themoviedb.org/3/tv/12/season/1'), 'HTTP 404 from api.themoviedb.org/3/tv/#/season/#');
  assert.equal(anonymous('at x (https://localhost/assets/index-Bx12.js:10:2)'), 'at x (https://localhost/assets/index-Bx12.js:10:2)');
  assert.equal(anonymous('at com.cinehype.stream.ExoPlayerActivity.onCreate(ExoPlayerActivity.java:120)'), 'at com.cinehype.stream.ExoPlayerActivity.onCreate(ExoPlayerActivity.java:120)');
});

test('turned off in Settings: nothing is sent, and what was waiting is discarded', async () => {
  const { sent, store } = setup();
  reportError('error', new Error('one'));
  setErrorReportsOn(false);
  assert.equal(errorReportsOn(), false);
  reportError('error', new Error('two'));
  await flush();
  assert.equal(sent.length, 0);
  assert.ok(![...store.values()].some(v => v.includes('one')));
  setErrorReportsOn(true);
  reportError('error', new Error('three'));
  await flush();
  assert.deepEqual(sent[0].map(x => x.message), ['three']);
});

test('a server that never answers is given up on, and asked less and less often', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = setup();
  let asked = 0;
  configureErrorReporter({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '1', device: 'test',
    fetchImpl: (() => { asked++; return new Promise(() => undefined); }) as unknown as typeof fetch,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  reportError('error', new Error('while away'));
  for (let s = 0; s < 3600; s += 5) {
    t.mock.timers.tick(5_000);
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(asked >= 2 && asked <= 9, `asked ${asked} times in an hour`);
  assert.ok([...store.values()].some(v => v.includes('while away')), 'kept for later');
});

test('sanitize skips __proto__, constructor, prototype and drops expanded IDENTIFYING keys', async () => {
  const { sent } = setup();
  const ctx = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"slug":"secret-show","animeTitle":"Secret Show","showName":"Other Show","rawStreamUrl":"https://cdn.example/secret.m3u8","provider":"ok"}') as Record<string, unknown>;
  reportError('provider', new Error('Failed for Secret Show and Other Show'), ctx);
  await flush();
  const out = sent[0][0].context as Record<string, unknown>;
  assert.equal(Object.prototype.hasOwnProperty.call(out, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(out, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(out, 'prototype'), false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(out.slug, undefined);
  assert.equal(out.animeTitle, undefined);
  assert.equal(out.showName, undefined);
  assert.equal(out.rawStreamUrl, undefined);
  assert.equal(out.provider, 'ok');
  assert.equal(sent[0][0].message, 'Failed for [title] and [title]');
});

test('408 and 429 are retried while 400 is dropped', async () => {
  const store = new Map<string, string>();
  const statuses = [408, 429, 201];
  let calls = 0;
  configureErrorReporter({
    app: 'anistream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '1', device: 'test',
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } },
    fetchImpl: (async () => new Response('', { status: statuses[calls++] ?? 201 })) as typeof fetch
  });
  reportError('network', new Error('retry me'));
  await flush();
  assert.ok(store.get('anistream_error_queue')?.includes('retry me'), '408 keeps item queued');
  await flush();
  assert.ok(store.get('anistream_error_queue')?.includes('retry me'), '429 keeps item queued');
  await flush();
  assert.equal(store.get('anistream_error_queue'), undefined, '201 clears item');

  // 400 is still dropped.
  statuses.splice(0, statuses.length, 400);
  calls = 0;
  reportError('network', new Error('drop me'));
  await flush();
  assert.equal(store.get('anistream_error_queue'), undefined, '400 drops item');
});

test('flush removes sent items by reference so concurrent MAX_QUEUED trims keep new reports', async () => {
  const store = new Map<string, string>();
  const sent: Array<Array<{ message: string }>> = [];
  let releaseFirst!: () => void;
  let calls = 0;
  configureErrorReporter({
    app: 'anistream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '1', device: 'test',
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } },
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      calls++;
      sent.push(JSON.parse(String(init?.body)));
      if (calls === 1) await new Promise<void>(resolve => { releaseFirst = resolve; });
      return new Response('', { status: 201 });
    }) as typeof fetch
  });

  // Seed 26 distinct errors (first flush takes 0..24).
  for (let i = 0; i < 26; i++) reportError('error', new Error(`old-${String.fromCharCode(65 + i)}`));
  const firstFlush = flush();
  // While first flush is in-flight, push 50 new errors so MAX_QUEUED (60) trims old-A..old-P from the front.
  for (let i = 0; i < 50; i++) reportError('error', new Error(`new-${String.fromCharCode(65 + (i % 26))}-${String.fromCharCode(97 + Math.floor(i / 26))}-${'x'.repeat(i + 1)}`));
  releaseFirst();
  await firstFlush;

  // Flush remaining queue until empty and verify every new report survived.
  for (let i = 0; i < 5; i++) await flush();
  const allMessages = new Set(sent.flat().map(r => r.message));
  assert.ok(allMessages.has('new-A-a-x'), 'first concurrent new report preserved');
  assert.ok(allMessages.has(`new-X-b-${'x'.repeat(50)}`), 'last concurrent new report preserved');
  assert.equal(sent.flat().filter(r => r.message.startsWith('new-')).length, 50, 'all 50 new reports delivered');
});

test('flush(true) enforces ~55KB keepalive limit and disables keepalive for oversized single item', async () => {
  const store = new Map<string, string>();
  const calls: Array<{ bodyBytes: number; count: number; keepalive?: boolean }> = [];
  configureErrorReporter({
    app: 'anistream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '1', device: 'test',
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } },
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body);
      calls.push({ bodyBytes: Buffer.byteLength(body, 'utf8'), count: JSON.parse(body).length, keepalive: init?.keepalive });
      return new Response('', { status: 201 });
    }) as typeof fetch
  });

  // Multiple medium reports (>55KB total): shrinks batch to fit keepalive limit.
  const bigChunk = 'a'.repeat(450);
  for (let i = 0; i < 10; i++) {
    const ctx: Record<string, unknown> = {};
    for (let j = 0; j < 20; j++) ctx[`k${j}`] = `${'z'.repeat(j)}-${bigChunk}`;
    reportError('provider', new Error(`big-${String.fromCharCode(65 + i)}`), ctx);
  }
  await flush(true);
  assert.equal(calls[0].keepalive, true);
  assert.ok(calls[0].bodyBytes <= 55 * 1024, `expected <= 55KB, got ${calls[0].bodyBytes}`);
  assert.ok(calls[0].count < 10, 'batch was shrunk to stay under 55KB');

  // Drain rest, then test a single item larger than 55KB.
  for (let i = 0; i < 10; i++) await flush(true);
  calls.length = 0;
  const hugeCtx: Record<string, unknown> = {};
  for (let j = 0; j < 35; j++) hugeCtx[`f${j}`] = Array.from({ length: 5 }, () => 'q'.repeat(450));
  reportError('provider', new Error('single-huge'), hugeCtx);
  await flush(true);
  assert.equal(calls[0].count, 1);
  assert.ok(calls[0].bodyBytes > 55 * 1024);
  assert.equal(calls[0].keepalive, false, 'keepalive disabled for single oversized item');
});

test('_resetErrorReporterForTests resets retryDelay to RETRY_MIN_MS', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const makeFailing = () => {
    const store = new Map<string, string>();
    let asked = 0;
    configureErrorReporter({
      app: 'anistream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '1', device: 'test',
      storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } },
      fetchImpl: (async () => { asked++; return new Response('', { status: 500 }); }) as typeof fetch
    });
    return () => asked;
  };

  // Drive retryDelay upward across several failures.
  const asked1 = makeFailing();
  reportError('error', new Error('backoff-1'));
  await flush(); // 30s -> 60s
  await flush(); // 60s -> 120s
  await flush(); // 120s -> 240s
  assert.equal(asked1(), 3);

  _resetErrorReporterForTests();
  const asked2 = makeFailing();
  reportError('error', new Error('backoff-2'));
  await flush(); // should schedule next flush at 60s (2 * 30s), NOT 480s
  assert.equal(asked2(), 1);
  t.mock.timers.tick(59_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(asked2(), 1);
  t.mock.timers.tick(1_000);
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(asked2(), 2, 'retryDelay was reset to RETRY_MIN_MS');
});

test('anonymous handles long path without backtracking', () => {
  const path = '/' + 'a'.repeat(5000);
  const start = Date.now();
  const out = anonymous(`https://example.test${path}`);
  assert.ok(Date.now() - start < 200);
  assert.equal(out, 'https://example.test/#');
});

test('one row the server refuses does not take the rest of the batch with it', async () => {
  const kept: string[] = [];
  configureErrorReporter({
    app: 'anistream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '1', device: 'd',
    storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      const rows = JSON.parse(String(init?.body)) as { message: string }[];
      if (rows.some(r => r.message === 'bad row')) return new Response('', { status: 400 });
      kept.push(...rows.map(r => r.message));
      return new Response(null, { status: 201 });
    }) as typeof fetch
  });
  for (const m of ['first', 'bad row', 'last']) reportError('error', new Error(m));
  await flush();
  assert.deepEqual(kept, ['first', 'last']);
});

test('relative URLs lose their query strings too', () => {
  assert.equal(scrubUrls('GET /api/x?token=S failed'), 'GET /api/x failed');
});

test('every row of a batch has the same fields, as a bulk insert requires', async () => {
  const { sent } = setup();
  reportError('error', 'no stack and no details');
  reportError('error', new Error('with a stack'), { step: 'x' });
  await flush();
  assert.equal(sent[0].length, 2);
  assert.deepEqual(Object.keys(sent[0][0]).sort(), Object.keys(sent[0][1]).sort());
});

test('the viewer\'s own server is never named in a report', async () => {
  const store = new Map<string, string>();
  const sent: string[] = [];
  configureErrorReporter({
    app: 'anistream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '1', device: 'test',
    privateHosts: () => ['media.example.com:8920', 'media.example.com'],
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } },
    fetchImpl: (async (_url: unknown, init?: RequestInit) => { sent.push(String(init?.body)); return new Response('', { status: 201 }); }) as typeof fetch
  });
  reportError('playback', new Error('Cannot open https://media.example.com:8920/Videos/1/stream.mkv'), { host: 'media.example.com' });
  await flush();
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].includes('example.com'), sent[0]);
  assert.match(sent[0], /\[server\]/);
});
