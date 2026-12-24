import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDownloadQueue, type DownloadBridge, type NativeDownloadEvent, type QueueRecord } from './downloadQueue.ts';

const record = (id: string, patch: Partial<QueueRecord> = {}): QueueRecord => ({
  id, state: 'queued', percent: 0, bytes: 0, createdAt: 1, streamUrl: '', referer: '', subtitles: [], ...patch
});

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

interface Setup {
  saved?: QueueRecord[];
  native?: NativeDownloadEvent[];
  resolve?: (r: QueueRecord) => Promise<{ url: string; referer: string; subtitles: [] }>;
  online?: () => boolean;
  start?: (id: string) => void;
  /** Reading the saved list fails while this answers true. */
  unreadable?: () => boolean;
}

function setup(s: Setup = {}) {
  const calls: string[] = [];
  const stored = new Map((s.saved ?? []).map(r => [r.id, r]));
  let emit: (e: NativeDownloadEvent) => void = () => {};
  const bridge: DownloadBridge = {
    start: async o => { s.start?.(o.id); calls.push(`start ${o.id} ${o.url}`); return { subtitles: [] }; },
    remove: async o => { calls.push(`remove ${o.id}`); },
    list: async () => ({ downloads: s.native ?? [] }),
    pause: async o => { calls.push(`pause ${o.id}`); },
    resume: async o => { calls.push(`resume ${o.id}`); },
    prioritize: async o => { calls.push(`first ${o.id}`); },
    setPaused: async o => { calls.push(`pauseAll ${o.paused}`); },
    configure: async () => {},
    addListener: async (_name, listener) => { emit = listener; return {}; }
  };
  const queue = createDownloadQueue<QueueRecord>({
    supported: () => true,
    bridge,
    store: {
      all: async () => {
        if (s.unreadable?.()) throw new Error('cannot read');
        return [...stored.values()];
      },
      put: async r => { stored.set(r.id, r); },
      delete: async id => { stored.delete(id); }
    },
    resolve: s.resolve ?? (async r => ({ url: `u/${r.id}`, referer: '', subtitles: [] as [] })),
    quality: async () => 720,
    settingsKey: 'test_downloads',
    online: s.online
  });
  return { queue, calls, stored, emit: (e: NativeDownloadEvent) => emit(e) };
}

const starts = (calls: string[]) => calls.filter(c => c.startsWith('start')).map(c => c.split(' ')[1]);

test('a season is handed over one at a time, all of it, in order', async () => {
  let running = 0, most = 0;
  const { queue, calls } = setup({
    resolve: async r => {
      most = Math.max(most, ++running);
      await tick();
      running--;
      return { url: `u/${r.id}`, referer: '', subtitles: [] };
    }
  });
  const ids = Array.from({ length: 60 }, (_, i) => `e${i + 1}`);
  await Promise.all(await queue.add(ids.map(id => record(id))));
  assert.deepEqual(starts(calls), ids);
  assert.equal(most, 1);
});

test('what was still waiting when the app closed carries on after a restart', async () => {
  const { queue, calls, stored } = setup({
    saved: [record('b', { pending: true, order: 2 }), record('a', { pending: true, order: 1 }), record('gone', { state: 'downloading' })]
  });
  await queue.init();
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(starts(calls), ['a', 'b']);
  assert.equal(stored.get('a')?.pending, false);
  assert.equal(stored.has('gone'), false);
});

test('a single tap goes ahead of a waiting season, and Download next moves one up', async () => {
  let open = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  const { queue, calls } = setup({
    resolve: async r => { if (r.id === 'e1') await gate; return { url: `u/${r.id}`, referer: '', subtitles: [] }; }
  });
  await queue.add([record('e1'), record('e2'), record('e3'), record('e4')]);
  await tick();
  await queue.add([record('movie')], { front: true });
  await queue.downloadNext('e4');
  open();
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(starts(calls), ['e1', 'e4', 'movie', 'e2', 'e3']);
  assert.ok(calls.includes('first e4'));
});

test('a download removed while its stream is looked up is never started', async () => {
  let open = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  const { queue, calls } = setup({ resolve: async () => { await gate; return { url: 'u', referer: '', subtitles: [] }; } });
  await queue.add([record('a')]);
  await tick();
  await queue.remove('a');
  open();
  await tick();
  assert.deepEqual(starts(calls), []);
  assert.equal(queue.get('a'), undefined);
});

test('with no network the queue waits and does not fail', async () => {
  let up = false;
  const { queue, calls } = setup({ online: () => up });
  await queue.add([record('a'), record('b')]);
  await tick();
  assert.deepEqual([queue.get('a')?.state, queue.get('a')?.reason], ['stopped', 'network']);
  assert.deepEqual(starts(calls), []);
  up = true;
  await queue.pauseAll(false);
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(starts(calls), ['a', 'b']);
});

test('a full device stops the queue instead of failing every episode', async () => {
  const full = Object.assign(new Error('Not enough free space'), { code: 'NO_SPACE' });
  const { queue, calls } = setup({ start: () => { throw full; } });
  const [first] = await queue.add([record('a'), record('b')]);
  await assert.rejects(first, /free space/);
  await tick();
  assert.equal(queue.get('a')?.state, 'failed');
  assert.deepEqual([queue.get('b')?.state, queue.get('b')?.reason], ['stopped', 'space']);
  assert.deepEqual(starts(calls), []);
});

test('a failure is retried once on the same link, then looked up afresh', async () => {
  let lookups = 0;
  const { queue, calls, emit } = setup({ resolve: async () => ({ url: `link${++lookups}`, referer: '', subtitles: [] }) });
  await queue.start(record('a'));
  emit({ id: 'a', state: 'failed', percent: 40, bytes: 4 });
  await queue.start(record('a'));
  emit({ id: 'a', state: 'failed', percent: 45, bytes: 5 });
  await queue.start(record('a'));
  assert.deepEqual(calls.filter(c => c.startsWith('start')), ['start a link1', 'start a link1', 'start a link2']);
  assert.ok(calls.includes('remove a'));
});

test('pausing works before and after the hand-over', async () => {
  const { queue, calls } = setup();
  await queue.start(record('a'));
  await queue.pause('a');
  assert.equal(queue.get('a')?.state, 'paused');
  assert.ok(calls.includes('pause a'));
});

test('asking for one download, or resuming one, under "pause all" starts only that one', async () => {
  const { queue, calls } = setup();
  await queue.start(record('a'));
  await queue.pauseAll(true);
  calls.length = 0;
  await queue.start(record('b'));
  assert.deepEqual(starts(calls), ['b']);
  assert.equal(queue.getSettings().pausedAll, false);
  assert.ok(calls.includes('pause a') && calls.includes('resume b'));
  assert.equal(queue.get('a')?.state, 'paused');
  assert.ok(!calls.includes('pauseAll false'), 'native must not resume everything');

  await queue.pauseAll(true);
  calls.length = 0;
  await queue.resume('a');
  assert.ok(calls.includes('pause b') && calls.includes('resume a'));
  assert.equal(queue.get('b')?.state, 'paused');
});

test('resuming a waiting download leaves the other pauses alone', async () => {
  let open = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  const { queue, calls } = setup({ resolve: async r => { await gate; return { url: `u/${r.id}`, referer: '', subtitles: [] }; } });
  await queue.add([record('a'), record('b')]);
  await queue.pause('b');
  await queue.resume('b');
  assert.ok(!calls.includes('pauseAll false'));
  open();
});

test('a download the app queues by itself does not lift "pause all"', async () => {
  const { queue, calls } = setup();
  await queue.pauseAll(true);
  await queue.start(record('next'), { auto: true });
  assert.equal(queue.getSettings().pausedAll, true);
  assert.equal(queue.get('next')?.state, 'paused');
  assert.deepEqual(starts(calls), []);
});

test('a hand-over cut off by closing the app can still be played', async () => {
  let atStart: QueueRecord | undefined;
  const first = setup({ start: id => { atStart = first.stored.get(id); } });
  await first.queue.start(record('a'));
  assert.equal(atStart?.streamUrl, 'u/a');
  assert.equal(atStart?.pending, true);
  // Next start: the native side has it, and the record kept the link.
  const next = setup({ saved: [atStart!], native: [{ id: 'a', state: 'completed', percent: 100, bytes: 9 }] });
  await next.queue.init();
  assert.equal(next.queue.get('a')?.pending, false);
  assert.equal(next.queue.get('a')?.streamUrl, 'u/a');
  assert.equal(next.queue.get('a')?.state, 'completed');
});

test('pausing a queued download while resolving aborts its signal without marking it failed', async () => {
  let seenSignal: AbortSignal | undefined;
  let rejectResolve: (err: unknown) => void = () => undefined;
  const { queue } = setup({
    resolve: (_r, signal) => new Promise((_res, rej) => {
      seenSignal = signal;
      rejectResolve = rej;
    })
  });
  const pending = queue.start(record('a'));
  for (let i = 0; i < 10 && !seenSignal; i++) await new Promise(r => setImmediate(r));
  assert.ok(seenSignal);
  assert.equal(seenSignal.aborted, false);
  await queue.pause('a');
  assert.equal(seenSignal.aborted, true);
  rejectResolve(new Error('aborted'));
  await pending;
  assert.equal(queue.get('a')?.state, 'paused');
});

test('a saved list that cannot be read removes nothing, and is read again later', async () => {
  let broken = true;
  const { queue, calls, stored } = setup({
    unreadable: () => broken,
    saved: [record('done', { state: 'completed', streamUrl: 'u' })],
    native: [{ id: 'done', state: 'completed', percent: 100, bytes: 9 }]
  });
  await queue.init();
  await Promise.all(await queue.add([record('new')]));
  assert.deepEqual(calls.filter(c => c.startsWith('remove')), []);
  assert.ok(stored.has('done'));
  broken = false;
  await queue.init();
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(calls.filter(c => c.startsWith('remove')), []);
  assert.equal(queue.get('done')?.state, 'completed');
  assert.ok(queue.get('new'), 'what was added meanwhile is kept');
});

test('a list that reads as empty still frees files nothing knows about', async () => {
  const { queue, calls } = setup({ native: [{ id: 'orphan', state: 'completed', percent: 100, bytes: 9 }] });
  await queue.init();
  assert.ok(calls.includes('remove orphan'));
});
