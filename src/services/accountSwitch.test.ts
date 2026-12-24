import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCloudSync } from './cloudSync.ts';
import { createLibraryStash } from './libraryStash.ts';
import { createSyncWriter } from './syncWrite.ts';
import type { CollectionSpec } from './cloudMerge.ts';

const list: CollectionSpec = { type: 'list', key: i => String(i.id) };

function device() {
  const rows = new Map<string, { kind: string; data: unknown; updated_at: string }[]>();
  let library: number[] = [];
  const stash = new Map<string, string>();
  const memory = new Map<string, string>();
  let current = '';
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const cloud = createCloudSync({
    app: 'anistream', url: 'https://p.supabase.test', anonKey: 'k'.repeat(40),
    collections: { bookmarks: list },
    read: async () => ({ bookmarks: library.map(id => ({ id })) }),
    write: async state => { library = (state.bookmarks as { id: number }[]).map(b => b.id); },
    switching: createLibraryStash({
      hasData: async () => library.length > 0,
      exportData: async () => JSON.stringify(library),
      importData: async json => { library = [...new Set([...library, ...JSON.parse(json) as number[]])]; },
      clear: async () => { library = []; },
      load: async name => stash.get(name) ?? null,
      save: async (name, text) => { if (text === null) stash.delete(name); else stash.set(name, text); }
    }),
    storage: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); }, removeItem: k => { memory.delete(k); } },
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.includes('grant_type=password')) {
        current = body.email;
        return reply({ access_token: 't', refresh_token: 'r', expires_in: 3600, user: { id: current, email: current } });
      }
      if (url.includes('/logout') || url.includes('/rpc/delete_own_account')) return reply({});
      const mine = rows.get(current) ?? [];
      if (init?.method === 'POST') { rows.set(current, [...mine, body[0]]); return reply([body[0]]); }
      if (init?.method === 'PATCH') return reply([{ updated_at: body.updated_at }]);
      return reply(mine);
    }) as typeof fetch
  });
  return { cloud, rows, library: () => library, add: (id: number) => { library.push(id); } };
}

test('another account is not given the previous person\'s library without asking', async () => {
  const d = device();
  d.add(1);
  await d.cloud.signIn('a@x', 'pw');
  await d.cloud.signOut();
  await d.cloud.signIn('b@x', 'pw');
  assert.equal(d.cloud.getStatus().accountSwitch, 'b@x');
  assert.equal(d.rows.get('b@x'), undefined, 'nothing pushed before the answer');
  await d.cloud.resolveAccountSwitch('separate');
  assert.deepEqual(d.library(), []);
  d.add(2);
  await d.cloud.signOut();
  await d.cloud.signIn('a@x', 'pw');
  await d.cloud.resolveAccountSwitch('separate');
  assert.deepEqual(d.library(), [1], 'the first account gets its own back');
});

test('"add them" merges, and the same account is never asked', async () => {
  const d = device();
  d.add(1);
  await d.cloud.signIn('a@x', 'pw');
  await d.cloud.signOut();
  await d.cloud.signIn('a@x', 'pw');
  assert.equal(d.cloud.getStatus().accountSwitch, undefined);
  await d.cloud.signOut();
  await d.cloud.signIn('b@x', 'pw');
  await d.cloud.resolveAccountSwitch('add');
  assert.deepEqual(d.library(), [1]);
  assert.equal(d.rows.get('b@x')?.length, 1);
});

test('after deleting an account, the next one is not asked about its library', async () => {
  const d = device();
  d.add(1);
  await d.cloud.signIn('a@x', 'pw');
  await d.cloud.deleteAccount('pw');
  await d.cloud.signIn('b@x', 'pw');
  assert.equal(d.cloud.getStatus().accountSwitch, undefined);
  assert.deepEqual(d.library(), [1]);
});

test('a player setting changed during a sync is not overwritten', async () => {
  const written: string[] = [];
  let now = '{"a":2}';
  const write = createSyncWriter({
    specs: { enhance: { type: 'settings', json: true } },
    readEnhance: async () => now,
    writeEnhance: async json => { written.push(json); },
    apply: async () => true
  });
  assert.equal(await write({ enhance: '{"a":3}' }, { enhance: '{"a":1}' }), false);
  now = '{"a":1}';
  assert.equal(await write({ enhance: '{"a":3}' }, { enhance: '{"a":1}' }), true);
  assert.deepEqual(written, ['{"a":3}']);
});
