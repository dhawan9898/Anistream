import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearPlayerState, loadPlayerState, pickReloadTarget, reportIsAbout, savePlayerState, type PlayRequest } from './playerSession.ts';
import { withinMsOrLater } from './playerEpisodes.ts';
import type { PlaybackSession } from './playbackSession.ts';

const request = (show: string, number: string, mode: 'sub' | 'dub' = 'sub', startTime = 0): PlayRequest => ({
  anime: { id: show, title: `Show ${show}`, poster: '', type: 'TV' },
  episode: { id: `${show}${number}`, number, title: '' },
  mode, startTime
});
const session = (r: PlayRequest): PlaybackSession => ({ ...r, startTime: 0, source: { streamUrl: 'u', isFallback: false } as PlaybackSession['source'] });

test('retry after a failed load repeats the failed request, not the previous show or episode', () => {
  const a1 = session(request('a', '1'));
  const b1 = request('b', '1', 'sub', 300);
  assert.deepEqual(pickReloadTarget(a1, b1, 'b', { title: 'Show b', episode: '1', mode: 'sub', positionMs: 0 }), { ...b1, startTime: 300 });
  const a2 = request('a', '2');
  assert.equal(pickReloadTarget(a1, a2, 'a', { episode: '2', mode: 'sub', positionMs: 0 })?.episode.id, 'a2');
  // An episode the player started by itself is only known as the session.
  assert.equal(pickReloadTarget(a1, b1, 'a', { episode: '1', mode: 'sub', positionMs: 5000 })?.startTime, 5);
  assert.equal(pickReloadTarget(a1, a2, 'a', { episode: '3', mode: 'sub', positionMs: 0 }), null);
});

test('a report is only about the same title, episode and audio', () => {
  const a1 = session(request('a', '1'));
  assert.ok(reportIsAbout(a1, { title: 'Show a', episode: '1', mode: 'sub' }));
  assert.ok(!reportIsAbout(a1, { title: 'Show b', episode: '1', mode: 'sub' }));
  assert.ok(!reportIsAbout(a1, { title: 'Show a', episode: '2', mode: 'sub' }));
  assert.ok(!reportIsAbout(a1, { title: 'Show a', episode: '1', mode: 'dub' }));
});

test('what is playing survives a restart of the page, until the player closes', () => {
  const store = new Map<string, string>();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } } as Storage;
  const state = { session: session(request('a', '1')), request: request('a', '2'), list: { animeId: 'a', episodes: [] } };
  savePlayerState(state);
  assert.deepEqual(loadPlayerState(), state);
  clearPlayerState();
  assert.equal(loadPlayerState(), null);
  store.set('anistream_playing', '{"session":{"anime":{}},"request":5}');
  assert.equal(loadPlayerState(), null);
  store.set('anistream_playing', 'garbage');
  assert.equal(loadPlayerState(), null);
});

test('a slow episode list does not hold the stream back and still arrives', async () => {
  let late: string | undefined;
  let finish!: (v: string) => void;
  assert.equal(await withinMsOrLater(new Promise<string>(r => { finish = r; }), 5, v => { late = v; }), null);
  finish('list');
  await new Promise(r => setImmediate(r));
  assert.equal(late, 'list');
});
