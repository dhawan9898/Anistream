import assert from 'node:assert/strict';
import { test } from 'node:test';
import { idbGetAll, idbPut, prunable } from './offlineStore.ts';
import { createDownloadQueue, type QueueRecord } from '../../streamkit/src/core/downloadQueue.ts';
import { untilAborted } from '../../streamkit/src/core/untilAborted.ts';
import { commitRemoval, removeWithUndo, subscribePendingRemoval } from '../../streamkit/src/core/undo.ts';

test('cover art of downloads is never pruned', () => {
  assert.ok(!prunable('poster:123'));
  assert.ok(prunable('pc:page'));
});

// A database whose transaction ends as `outcome` says, after its request succeeded.
function fakeDb(outcome: 'oncomplete' | 'onabort') {
  const later = (fn: () => void) => { setImmediate(fn); };
  const db = {
    transaction() {
      const tx: Record<string, unknown> = {};
      const request: Record<string, unknown> = { result: 'key' };
      const make = () => { later(() => (tx[outcome] as () => void)()); return request; };
      tx.objectStore = () => ({ put: make, getAll: make });
      return tx;
    }
  };
  return {
    open() {
      const request: Record<string, unknown> = { result: db };
      later(() => (request.onsuccess as () => void)());
      return request;
    }
  };
}

test('a write that does not commit is not reported as saved, and a failed read is not an empty one', async () => {
  globalThis.indexedDB = fakeDb('onabort') as unknown as IDBFactory;
  assert.equal(await idbPut('downloads', { id: 'a' }), false);
  await assert.rejects(idbGetAll('downloads'));
  delete (globalThis as { indexedDB?: unknown }).indexedDB;
});

test('a failed read of the saved downloads deletes no file, and the next call tries again', async () => {
  const removed: string[] = [];
  let fail = true;
  const queue = createDownloadQueue<QueueRecord>({
    supported: () => true,
    bridge: {
      addListener: async () => undefined,
      configure: async () => undefined,
      setPaused: async () => undefined,
      list: async () => ({ downloads: [{ id: 'a', state: 'completed', percent: 100, bytes: 1 }] }),
      remove: async ({ id }: { id: string }) => { removed.push(id); }
    } as never,
    store: {
      all: async () => {
        if (fail) throw new Error('blocked');
        return [{ id: 'a', state: 'completed', percent: 100, bytes: 1, createdAt: 0, streamUrl: 'u', referer: '', subtitles: [] }];
      },
      put: async () => true,
      delete: async () => undefined
    },
    resolve: async () => { throw new Error('unused'); },
    quality: async () => 720,
    settingsKey: 'test'
  });
  await queue.init(); // reported, not thrown
  assert.deepEqual(removed, []);
  fail = false;
  await queue.init();
  assert.equal(queue.snapshot().length, 1);
  assert.deepEqual(removed, []);
});

test('an aborted wait ends at once', async () => {
  const ctl = new AbortController();
  const waiting = untilAborted(new Promise<void>(() => undefined), ctl.signal);
  ctl.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
});

test('lists are told of a removal only once it is stored', async () => {
  let told = 0;
  let stored!: () => void;
  removeWithUndo({ key: 'a', label: 'a', commit: () => new Promise<void>(r => { stored = r; }) });
  const stop = subscribePendingRemoval(() => { told++; });
  commitRemoval();
  assert.equal(told, 0);
  stored();
  await new Promise(r => setImmediate(r));
  assert.equal(told, 1);
  stop();
});
