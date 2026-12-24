import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportServerProgress, resumePoint, stopServerReport } from './serverAccount.ts';

const stored = new Map([['anistream_server', JSON.stringify({ url: 'http://nas:8096', token: 't', userId: 'u', userName: 'me', serverName: 'Home', deviceId: 'd' })]]);
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); }, removeItem: (k: string) => { stored.delete(k); } }
});

test('a position saved by the closing player does not mark the title as playing again', async t => {
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    sent.push(new URL(String(input)).pathname);
    return new Response(null, { status: 204 });
  });
  const episode = `jf-${'a'.repeat(32)}`;
  reportServerProgress(episode, 's1', 10);
  stopServerReport();
  reportServerProgress(episode, 's1', 12);
  reportServerProgress(episode, 's2', 0);
  stopServerReport();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent, ['/Sessions/Playing', '/Sessions/Playing/Stopped', '/Sessions/Playing', '/Sessions/Playing/Stopped']);
});

test('a server title resumes from whichever device watched it last', () => {
  const server = { resumeSec: 1200, playedAt: 2_000_000 };
  assert.equal(resumePoint(0, server), 1200, 'never watched here');
  assert.equal(resumePoint(300, server, { updatedAt: 1_000_000 }), 1200, 'watched further on elsewhere since');
  assert.equal(resumePoint(300, server, { updatedAt: 1_990_000 }), 300, 'this device reported it itself');
  assert.equal(resumePoint(300, server, { updatedAt: 3_000_000 }), 300, 'this device is newer');
  assert.equal(resumePoint(0, { resumeSec: 0, playedAt: 2_000_000 }, { updatedAt: 1 }), 0, 'finished elsewhere');
});
