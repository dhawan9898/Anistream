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
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), version: '2.0.1', device: 'android (Android 17; SM-S928U1)',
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
  assert.equal(sent[0][0].app, 'cinestream');
  assert.equal(sent[0][0].kind, 'provider');
});

test('reports wait while offline and go out later, without an account', async () => {
  const { sent, store, setOk, headers } = setup({ ok: false });
  reportError('crash', new Error('boom'));
  await flush();
  assert.equal(sent.length, 0);
  assert.ok(store.get('cinestream_error_queue')?.includes('boom'), 'kept in storage for the next start');
  setOk(true);
  await flush();
  assert.equal(sent[0][0].message, 'boom');
  assert.equal(headers[0].Authorization, `Bearer ${'k'.repeat(40)}`);
  assert.equal(store.get('cinestream_error_queue'), undefined, 'queue emptied once sent');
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
