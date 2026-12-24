// Unit tests for the shared HTTP layer. Run with `npm test` (Node's built-in
// runner; no extra dependencies). fetch is replaced with a scripted fake.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { request, getText, getJson, fetchTimed, setHostLimit, invalidateCache, HttpError } from './http.ts';

type Step = { status: number; body?: string; retryAfter?: string } | 'network-error' | 'hang';

let calls: string[] = [];
let script: Step[] = [];

function respond(step: Step): Promise<Response> {
  if (step === 'network-error') return Promise.reject(new TypeError('Failed to fetch'));
  if (step === 'hang') return new Promise(() => {});
  const headers = new Headers();
  // Retry-After: 0 keeps the backoff out of test time.
  headers.set('Retry-After', step.retryAfter ?? '0');
  return Promise.resolve(new Response(step.body ?? '', { status: step.status, headers }));
}

beforeEach(() => {
  calls = [];
  script = [];
  globalThis.fetch = ((url: string) => {
    calls.push(String(url));
    const step = script.shift() ?? { status: 200, body: 'default' };
    return respond(step);
  }) as typeof fetch;
});

test('retries a 503 and returns the eventual success', async () => {
  script = [{ status: 503 }, { status: 503 }, { status: 200, body: 'ok' }];
  const res = await request('https://x/a', undefined, { retries: 2 });
  assert.equal(await res.text(), 'ok');
  assert.equal(calls.length, 3);
});

test('does not retry a 404', async () => {
  script = [{ status: 404 }, { status: 200 }];
  await assert.rejects(request('https://x/b', undefined, { retries: 3 }), (err: unknown) =>
    err instanceof HttpError && err.status === 404);
  assert.equal(calls.length, 1);
});

test('gives up after the retry budget and reports the last failure', async () => {
  script = [{ status: 500 }, { status: 502 }];
  await assert.rejects(request('https://x/c', undefined, { retries: 1 }), (err: unknown) =>
    err instanceof HttpError && err.status === 502);
  assert.equal(calls.length, 2);
});

test('retries network errors', async () => {
  script = ['network-error', { status: 200, body: 'back' }];
  // Network errors use exponential backoff (~250-500ms for the first retry).
  const res = await request('https://x/d', undefined, { retries: 1 });
  assert.equal(await res.text(), 'back');
});

test('times out a hung request and retries it', async () => {
  script = ['hang', { status: 200, body: 'fast' }];
  const res = await request('https://x/e', undefined, { timeoutMs: 50, retries: 1 });
  assert.equal(await res.text(), 'fast');
  assert.equal(calls.length, 2);
});

test('concurrent GETs for the same URL share one request', async () => {
  script = [{ status: 200, body: 'shared' }];
  const [a, b] = await Promise.all([getText('https://x/f'), getText('https://x/f')]);
  assert.equal(a, 'shared');
  assert.equal(b, 'shared');
  assert.equal(calls.length, 1);
});

test('caches successful GETs for their TTL, and invalidateCache clears them', async () => {
  script = [{ status: 200, body: '{"v":1}' }, { status: 200, body: '{"v":2}' }];
  assert.deepEqual(await getJson('https://x/g', undefined, { ttlMs: 60000 }), { v: 1 });
  assert.deepEqual(await getJson('https://x/g', undefined, { ttlMs: 60000 }), { v: 1 });
  assert.equal(calls.length, 1);
  invalidateCache('x/g');
  assert.deepEqual(await getJson('https://x/g', undefined, { ttlMs: 60000 }), { v: 2 });
  assert.equal(calls.length, 2);
});

test('failed GETs are not cached', async () => {
  script = [{ status: 404 }, { status: 200, body: 'later' }];
  await assert.rejects(getText('https://x/h', undefined, { ttlMs: 60000 }));
  assert.equal(await getText('https://x/h', undefined, { ttlMs: 60000 }), 'later');
});

test('caps concurrent requests', async () => {
  let active = 0;
  let peak = 0;
  globalThis.fetch = (() => {
    active++;
    peak = Math.max(peak, active);
    return new Promise<Response>(resolve => setTimeout(() => {
      active--;
      resolve(new Response('x'));
    }, 20));
  }) as typeof fetch;
  await Promise.all(Array.from({ length: 20 }, (_, i) => request(`https://x/p${i}`)));
  assert.ok(peak <= 6, `peak concurrency was ${peak}`);
});

test('request: a cancelled caller gets no further retries', async () => {
  const controller = new AbortController();
  globalThis.fetch = ((url: string) => {
    calls.push(String(url));
    controller.abort(); // the screen goes away while the first attempt is out
    return Promise.resolve(new Response('', { status: 503, headers: { 'Retry-After': '0' } }));
  }) as typeof fetch;
  await assert.rejects(request('https://x.test/cancel', { signal: controller.signal }, { retries: 2 }), (err: Error) => err.name === 'AbortError');
  assert.equal(calls.length, 1);
});

test('getText: a request with its own signal is not shared with other callers', async () => {
  script = [{ status: 200, body: 'one' }, { status: 200, body: 'two' }];
  const controller = new AbortController();
  const [a, b] = await Promise.all([
    getText('https://x.test/signal', { signal: controller.signal }),
    getText('https://x.test/signal')
  ]);
  assert.equal(calls.length, 2);
  assert.deepEqual([a, b].sort(), ['one', 'two']);
});

test('request: never more than six requests run at once', async () => {
  let running = 0;
  let peak = 0;
  globalThis.fetch = (() => {
    running++;
    peak = Math.max(peak, running);
    return new Promise<Response>(resolve => setTimeout(() => { running--; resolve(new Response('ok')); }, 5));
  }) as typeof fetch;
  await Promise.all(Array.from({ length: 20 }, (_, i) => request(`https://x.test/slot/${i}`)));
  assert.ok(peak <= 6, `peak ${peak}`);
});

/** A response whose headers arrive but whose body never finishes (the connection dropped halfway). */
const stalledBody = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"half":')); } }));

test('a body that never finishes times out and is retried', async () => {
  globalThis.fetch = ((url: string) => {
    calls.push(String(url));
    return Promise.resolve(calls.length === 1 ? stalledBody() : new Response('{"v":1}'));
  }) as typeof fetch;
  assert.deepEqual(await getJson('https://x.test/stalled', undefined, { timeoutMs: 40, retries: 1 }), { v: 1 });
  assert.equal(calls.length, 2);
});

test('stalled bodies give their slots back', async () => {
  globalThis.fetch = (() => Promise.resolve(stalledBody())) as typeof fetch;
  await Promise.allSettled(Array.from({ length: 6 }, (_, i) => request(`https://x.test/stall/${i}`, undefined, { timeoutMs: 30, retries: 0 })));
  globalThis.fetch = (() => Promise.resolve(new Response('ok'))) as typeof fetch;
  assert.equal(await (await request('https://x.test/after')).text(), 'ok');
});

test('a timed-out request is aborted even when the caller passed a signal', async () => {
  let seen: AbortSignal | null | undefined;
  globalThis.fetch = ((_: string, init?: RequestInit) => { seen = init?.signal; return new Promise(() => {}); }) as typeof fetch;
  await assert.rejects(request('https://x.test/own-signal', { signal: new AbortController().signal }, { timeoutMs: 20, retries: 0 }), /timed out/);
  assert.equal(seen?.aborted, true);
});

test('a request cancelled while waiting for a slot is never sent', async () => {
  let open = true;
  const release: (() => void)[] = [];
  globalThis.fetch = ((url: string) => {
    calls.push(String(url));
    if (!open) return Promise.resolve(new Response('ok'));
    return new Promise<Response>(resolve => release.push(() => resolve(new Response('ok'))));
  }) as typeof fetch;
  const busy = Array.from({ length: 6 }, (_, i) => request(`https://x.test/busy/${i}`));
  const controller = new AbortController();
  const waiting = request('https://x.test/late', { signal: controller.signal });
  controller.abort();
  open = false;
  release.splice(0).forEach(r => r());
  await assert.rejects(waiting, (err: Error) => err.name === 'AbortError');
  await Promise.all(busy);
  assert.ok(!calls.includes('https://x.test/late'));
});

test('per-host limit isolates slow hosts and caps global concurrency at 8', async () => {
  const perHost = new Map<string, number>();
  const peakPerHost = new Map<string, number>();
  let globalActive = 0;
  let globalPeak = 0;
  let slowOpen = true;
  const releaseHostA: (() => void)[] = [];

  globalThis.fetch = ((url: string) => {
    const host = new URL(url).host;
    const n = (perHost.get(host) ?? 0) + 1;
    perHost.set(host, n);
    peakPerHost.set(host, Math.max(peakPerHost.get(host) ?? 0, n));
    globalActive++;
    globalPeak = Math.max(globalPeak, globalActive);
    const done = () => {
      perHost.set(host, (perHost.get(host) ?? 1) - 1);
      globalActive--;
    };
    if (host === 'slow.test') {
      if (!slowOpen) return new Promise<Response>(resolve => setTimeout(() => { done(); resolve(new Response('slow')); }, 5));
      return new Promise<Response>(resolve => releaseHostA.push(() => { done(); resolve(new Response('slow')); }));
    }
    return new Promise<Response>(resolve => setTimeout(() => { done(); resolve(new Response('fast')); }, 20));
  }) as typeof fetch;

  const slowJobs = Array.from({ length: 5 }, (_, i) => request(`https://slow.test/${i}`, undefined, { retries: 0 }));
  // Give the slow host a moment to saturate its 3 slots.
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(perHost.get('slow.test'), 3);

  // Other hosts proceed immediately without being starved by slow.test.
  const otherJobs = ['b.test', 'c.test', 'd.test'].flatMap(h =>
    Array.from({ length: 3 }, (_, i) => request(`https://${h}/${i}`, undefined, { retries: 0 }))
  );
  await Promise.all(otherJobs);
  slowOpen = false;
  releaseHostA.splice(0).forEach(r => r());
  await Promise.all(slowJobs);

  assert.ok(globalPeak <= 8, `global peak was ${globalPeak}`);
  for (const [host, peak] of peakPerHost) {
    assert.ok(peak <= 3, `host ${host} peak was ${peak}`);
  }
});

test('per-host queue preserves FIFO order', async () => {
  const started: string[] = [];
  const releases: (() => void)[] = [];
  globalThis.fetch = ((url: string) => {
    started.push(url);
    return new Promise<Response>(resolve => releases.push(() => resolve(new Response('ok'))));
  }) as typeof fetch;

  const jobs = Array.from({ length: 5 }, (_, i) => request(`https://fifo.test/${i}`, undefined, { retries: 0 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ['https://fifo.test/0', 'https://fifo.test/1', 'https://fifo.test/2']);
  releases.shift()!();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started[3], 'https://fifo.test/3');
  releases.shift()!();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started[4], 'https://fifo.test/4');
  while (releases.length) releases.shift()!();
  await Promise.all(jobs);
});

test('Retry-After supports HTTP-date, rejects whitespace/negative, caps 429 at 60s and 503 at 5s', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 1, 0, 0, 0) });

  const runCase = async (status: number, retryAfter: string, check: (firedAtMs: number) => void) => {
    const times: number[] = [];
    const start = Date.now();
    globalThis.fetch = (() => {
      times.push(Date.now() - start);
      if (times.length === 1) return Promise.resolve(new Response('', { status, headers: { 'Retry-After': retryAfter } }));
      return Promise.resolve(new Response('ok', { status: 200 }));
    }) as typeof fetch;

    const p = request(`https://retry.test/${status}/${encodeURIComponent(retryAfter)}`, undefined, { retries: 1 });
    for (let i = 0; i < 65; i++) {
      await Promise.resolve();
      await new Promise(resolve => setImmediate(resolve));
      if (times.length >= 2) break;
      t.mock.timers.tick(1000);
    }
    assert.equal(await (await p).text(), 'ok');
    check(times[1]);
  };

  await runCase(429, '120', dt => assert.equal(dt, 60_000, '429 capped at 60s'));
  await runCase(503, '120', dt => assert.equal(dt, 5_000, '503 capped at 5s'));
  await runCase(429, new Date(Date.now() + 12_000).toUTCString(), dt => assert.equal(dt, 12_000, 'HTTP-date parsed for 429'));
  await runCase(503, '   ', dt => assert.ok(dt > 0 && dt <= 1_000, `whitespace Retry-After fell back to backoff (${dt}ms)`));
  await runCase(503, '-5', dt => assert.ok(dt > 0 && dt <= 1_000, `negative Retry-After fell back to backoff (${dt}ms)`));
});

test('fetchTimed removes abort listener on resolve, reject, and timeout', async () => {
  const makeTrackedController = () => {
    const controller = new AbortController();
    let adds = 0;
    let removes = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal['addEventListener']>) => {
      adds++;
      return origAdd(...args);
    }) as AbortSignal['addEventListener'];
    controller.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      removes++;
      return origRemove(...args);
    }) as AbortSignal['removeEventListener'];
    return { controller, counts: () => ({ adds, removes }) };
  };

  // Resolve
  const c1 = makeTrackedController();
  globalThis.fetch = (() => Promise.resolve(new Response('ok'))) as typeof fetch;
  await fetchTimed('https://clean.test/ok', { signal: c1.controller.signal }, 50);
  assert.deepEqual(c1.counts(), { adds: 1, removes: 1 });

  // Reject
  const c2 = makeTrackedController();
  globalThis.fetch = (() => Promise.reject(new TypeError('boom'))) as typeof fetch;
  await assert.rejects(fetchTimed('https://clean.test/err', { signal: c2.controller.signal }, 50));
  assert.deepEqual(c2.counts(), { adds: 1, removes: 1 });

  // Timeout
  const c3 = makeTrackedController();
  globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
  await assert.rejects(fetchTimed('https://clean.test/to', { signal: c3.controller.signal }, 20), /timed out/);
  assert.deepEqual(c3.counts(), { adds: 1, removes: 1 });
});

test('request shares one deadline across headers and body read', async () => {
  globalThis.fetch = (() => new Promise<Response>(resolve => {
    // Headers arrive after 55ms; body takes another 55ms (total 110ms > 80ms timeout, each half < 80ms).
    setTimeout(() => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          setTimeout(() => {
            c.enqueue(new TextEncoder().encode('late'));
            c.close();
          }, 55);
        }
      });
      resolve(new Response(body, { status: 200 }));
    }, 55);
  })) as typeof fetch;

  await assert.rejects(
    request('https://deadline.test/shared', undefined, { timeoutMs: 80, retries: 0 }),
    /timed out after 80ms/
  );
});

test('request cancels unconsumed body on retryable non-ok response before retrying', async () => {
  const events: string[] = [];
  globalThis.fetch = (() => {
    events.push(`fetch-${events.filter(e => e.startsWith('fetch')).length + 1}`);
    if (events.length === 1) {
      const body = new ReadableStream<Uint8Array>({
        cancel() { events.push('cancel-1'); }
      });
      return Promise.resolve(new Response(body, { status: 503, headers: { 'Retry-After': '0' } }));
    }
    return Promise.resolve(new Response('ok', { status: 200 }));
  }) as typeof fetch;

  const res = await request('https://cancel-body.test/a', undefined, { retries: 1 });
  assert.equal(await res.text(), 'ok');
  assert.deepEqual(events, ['fetch-1', 'cancel-1', 'fetch-2']);
});

test('setHostLimit lets one host take more requests at once, the others keep the default', async () => {
  setHostLimit('Roomy.test', 6);
  const releases: (() => void)[] = [];
  let sent = 0;
  let open = false;
  globalThis.fetch = (() => {
    sent++;
    if (open) return Promise.resolve(new Response('ok'));
    return new Promise<Response>(resolve => releases.push(() => resolve(new Response('ok'))));
  }) as typeof fetch;
  const jobs = Array.from({ length: 8 }, (_, i) => request(`https://roomy.test/${i}`, undefined, { retries: 0 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent, 6);
  open = true;
  releases.splice(0).forEach(r => r());
  await Promise.all(jobs);
  assert.equal(sent, 8);
});

test('maxRetryAfterMs shortens how long a 429 is waited for', async () => {
  let calls = 0;
  globalThis.fetch = (() => {
    calls++;
    return Promise.resolve(calls === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '30' } }) : new Response('ok'));
  }) as typeof fetch;
  const started = Date.now();
  await request('https://hurry.test/a', undefined, { retries: 1, maxRetryAfterMs: 20 });
  assert.equal(calls, 2);
  assert.ok(Date.now() - started < 2_000);
});
