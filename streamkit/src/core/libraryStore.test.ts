import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecordCollection, createTextStore, newestOf, type LibraryDb, type LibraryOp } from './libraryStore.ts';
import { savesFailing } from './storageAlert.ts';

function fakeDb() {
  const rows = new Map<string, { at: number; data: string }>();
  const applied: LibraryOp[] = [];
  const state = { full: false, unreadable: false, damaged: false };
  const db: LibraryDb = {
    async load(collection) {
      if (state.unreadable) throw new Error('disk error');
      return [...rows].filter(([k]) => k.startsWith(`${collection}\n`)).sort((a, b) => b[1].at - a[1].at).map(([, v]) => v.data);
    },
    async apply(ops) {
      if (state.damaged) {
        // What Android does: the damaged file is replaced with an empty one, and this call fails.
        state.damaged = false;
        rows.clear();
        throw new Error('database disk image is malformed');
      }
      if (state.full) throw Object.assign(new Error('database or disk is full'), { code: 'STORAGE_FULL' });
      for (const op of ops) {
        applied.push(op);
        op.remove?.forEach(id => rows.delete(`${op.collection}\n${id}`));
        op.put?.forEach(r => rows.set(`${op.collection}\n${r.id}`, { at: r.at, data: r.data }));
      }
    }
  };
  return { db, rows, applied, state };
}

interface Entry { id: string; at: number }
const options = { collection: 'history', key: (e: Entry) => e.id, at: (e: Entry) => e.at, isValid: (e: unknown) => typeof (e as Entry | null)?.id === 'string' };

test('only the rows that changed are written', async () => {
  const { db, applied } = fakeDb();
  const records = createRecordCollection<Entry>(db, options);
  assert.deepEqual(await records.load(), []);
  await records.save([{ id: 'b', at: 2 }, { id: 'a', at: 1 }]);
  applied.length = 0;
  await records.save([{ id: 'a', at: 3 }, { id: 'b', at: 2 }]);
  assert.deepEqual(applied, [{ collection: 'history', remove: [], put: [{ id: 'a', at: 3, data: '{"id":"a","at":3}' }] }]);
  await records.save([{ id: 'a', at: 3 }]);
  assert.deepEqual(applied[1], { collection: 'history', remove: ['b'], put: [] });
  await records.save([{ id: 'a', at: 3 }]);
  assert.equal(applied.length, 2, 'nothing changed: nothing written');
  assert.deepEqual(await createRecordCollection<Entry>(db, options).load(), [{ id: 'a', at: 3 }]);
});

test('a database that cannot be read is never written to', async () => {
  const { db, rows, state } = fakeDb();
  rows.set('history\nold', { at: 1, data: '{"id":"old","at":1}' });
  state.unreadable = true;
  const records = createRecordCollection<Entry>(db, options);
  assert.equal(await records.load(), null);
  await records.save([]);
  assert.equal(rows.size, 1);
});

test('a full phone is reported, and the list is stored once there is room', async () => {
  const { db, rows, state } = fakeDb();
  const records = createRecordCollection<Entry>(db, options);
  await records.load();
  state.full = true;
  await assert.rejects(records.save([{ id: 'a', at: 1 }]));
  assert.equal(savesFailing(), true);
  await assert.rejects(records.stored());
  state.full = false;
  await records.stored();
  assert.equal(savesFailing(), false);
  assert.equal(rows.size, 1);
});

test('after the database was damaged and replaced, everything is written again', async () => {
  const { db, rows, state } = fakeDb();
  const records = createRecordCollection<Entry>(db, options);
  const other = createRecordCollection<Entry>(db, { ...options, collection: 'episodes' });
  await records.load();
  await other.load();
  const list = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, at: 100 - i }));
  await records.save(list);
  await other.save(list);
  state.damaged = true;
  await assert.rejects(records.save([{ id: 'new', at: 200 }, ...list]));
  await records.stored();
  await other.stored();
  assert.equal([...rows.keys()].filter(k => k.startsWith('history\n')).length, 51);
  assert.equal([...rows.keys()].filter(k => k.startsWith('episodes\n')).length, 50, 'also the list whose save did not fail');
});

test('unusable rows are skipped; the newer copy of an entry wins', async () => {
  const { db, rows } = fakeDb();
  rows.set('history\nx', { at: 5, data: '{broken' });
  rows.set('history\ny', { at: 4, data: '{"nothing":1}' });
  rows.set('history\nz', { at: 3, data: '{"id":"z","at":3}' });
  assert.deepEqual(await createRecordCollection<Entry>(db, options).load(), [{ id: 'z', at: 3 }]);
  assert.deepEqual(newestOf(options, [{ id: 'z', at: 1 }, { id: 'q', at: 2 }], [{ id: 'z', at: 3 }]), [{ id: 'z', at: 3 }, { id: 'q', at: 2 }]);
});

test('long texts are stored in pieces and come back whole', async () => {
  const { db, rows } = fakeDb();
  const texts = createTextStore(db, 'base:');
  assert.equal(await texts.load('history'), null);
  const long = 'తెలుగు "x" '.repeat(120_000);
  await texts.save('history', long);
  assert.ok(rows.size > 2);
  assert.equal(await texts.load('history'), long);
  await texts.save('history', 'short');
  assert.equal(rows.size, 1);
  assert.equal(await texts.load('history'), 'short');
  await texts.save('history', null);
  assert.equal(rows.size, 0);
});
