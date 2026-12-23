import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCloudSync, mergeCollection, type CollectionSpec } from './cloudSync.ts';

const history: CollectionSpec = { type: 'list', key: i => String(i.id), stamp: i => Number(i.at) };
const list: CollectionSpec = { type: 'list', key: i => String(i.id) };

test('nothing in the cloud yet: local data is kept as it is', () => {
  assert.deepEqual(mergeCollection(history, undefined, [{ id: 1, at: 5 }], undefined), [{ id: 1, at: 5 }]);
});

test('first sync on a device: both sides are combined, newest progress first', () => {
  const merged = mergeCollection(history, undefined, [{ id: 1, at: 5 }, { id: 2, at: 9, pos: 'local' }], [{ id: 2, at: 4, pos: 'cloud' }, { id: 3, at: 7 }]);
  assert.deepEqual(merged, [{ id: 2, at: 9, pos: 'local' }, { id: 3, at: 7 }, { id: 1, at: 5 }]);
});

test('the same title watched on two devices keeps the newer progress', () => {
  const base = [{ id: 1, at: 1, pos: 10 }];
  assert.deepEqual(mergeCollection(history, base, [{ id: 1, at: 1, pos: 10 }], [{ id: 1, at: 8, pos: 90 }]), [{ id: 1, at: 8, pos: 90 }]);
  assert.deepEqual(mergeCollection(history, base, [{ id: 1, at: 9, pos: 95 }], [{ id: 1, at: 8, pos: 90 }]), [{ id: 1, at: 9, pos: 95 }]);
});

test('a title removed on one device is removed on the other, not brought back', () => {
  const base = [{ id: 1 }, { id: 2 }];
  assert.deepEqual(mergeCollection(list, base, [{ id: 1 }], [{ id: 1 }, { id: 2 }]), [{ id: 1 }], 'removed here');
  assert.deepEqual(mergeCollection(list, base, [{ id: 1 }, { id: 2 }], [{ id: 1 }]), [{ id: 1 }], 'removed on the other device');
});

test('a removal does not win over progress made since the last sync', () => {
  const base = [{ id: 1, at: 1 }];
  assert.deepEqual(mergeCollection(history, base, [{ id: 1, at: 6 }], []), [{ id: 1, at: 6 }]);
});

test('maps merge per entry; settings are replaced as a whole', () => {
  const map: CollectionSpec = { type: 'map', stamp: v => Number((v as { at?: number }).at) };
  assert.deepEqual(mergeCollection(map, {}, { a: { at: 1 }, b: { at: 5 } }, { b: { at: 2 }, c: { at: 3 } }), { a: { at: 1 }, b: { at: 5 }, c: { at: 3 } });
  const blob: CollectionSpec = { type: 'blob' };
  assert.deepEqual(mergeCollection(blob, undefined, { theme: 'a' }, { theme: 'b' }), { theme: 'b' }, 'new device takes the cloud settings');
  assert.deepEqual(mergeCollection(blob, { theme: 'a' }, { theme: 'a' }, { theme: 'b' }), { theme: 'b' }, 'unchanged here: cloud wins');
  assert.deepEqual(mergeCollection(blob, { theme: 'a' }, { theme: 'c' }, { theme: 'b' }), { theme: 'c' }, 'changed here: this device wins');
});

// A tiny stand-in for the Supabase endpoints the client uses.
function fakeSupabase() {
  const rows = new Map<string, unknown>();
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.includes('/auth/v1/token')) {
      const body = JSON.parse(String(init?.body));
      if (body.password && body.password !== 'right') return json({ error_description: 'Invalid login credentials' }, 400);
      return json({ access_token: 'tok', refresh_token: 'ref', expires_in: 3600, user: { id: 'u1', email: 'a@b.c' } });
    }
    if (url.includes('/auth/v1/signup')) {
      const body = JSON.parse(String(init?.body));
      // Supabase: an already confirmed email gets an obfuscated user without identities and no email.
      if (body.email === 'taken@b.c') return json({ id: 'fake', email: body.email, identities: [] });
      return json({ id: 'new', email: body.email, identities: [{ provider: 'email' }], confirmation_sent_at: 'now' });
    }
    if (url.includes('/rest/v1/user_data') && (init?.method ?? 'GET') === 'GET') {
      return json([...rows.entries()].map(([kind, data]) => ({ kind, data })));
    }
    if (url.includes('/rest/v1/user_data')) {
      for (const row of JSON.parse(String(init?.body))) rows.set(row.kind, row.data);
      return new Response('', { status: 201 });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { rows, calls, fetchImpl };
}

function device(server: ReturnType<typeof fakeSupabase>, state: Record<string, unknown>) {
  const store = new Map<string, string>();
  const sync = createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40),
    collections: { history, bookmarks: list },
    read: async () => structuredClone(state),
    write: async next => { Object.assign(state, structuredClone(next)); },
    fetchImpl: server.fetchImpl,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  return { sync, state };
}

test('two devices signed in to one account end up with the same data', async () => {
  const server = fakeSupabase();
  const phone = device(server, { history: [{ id: 1, at: 5 }], bookmarks: [{ id: 'a' }] });
  const tablet = device(server, { history: [{ id: 2, at: 7 }], bookmarks: [] });
  await phone.sync.signIn('a@b.c', 'right');
  await tablet.sync.signIn('a@b.c', 'right');
  assert.deepEqual(tablet.state.history, [{ id: 2, at: 7 }, { id: 1, at: 5 }]);
  assert.deepEqual(tablet.state.bookmarks, [{ id: 'a' }]);
  await phone.sync.syncNow();
  assert.deepEqual(phone.state, tablet.state);

  // Removed on the phone, then synced on both: gone on the tablet too.
  phone.state.bookmarks = [];
  await phone.sync.syncNow();
  await tablet.sync.syncNow();
  assert.deepEqual(tablet.state.bookmarks, []);
  assert.equal(phone.sync.getStatus().error, null);
});

test('a wrong password is reported and nothing is synced; an unconfigured build does nothing', async () => {
  const server = fakeSupabase();
  const phone = device(server, { history: [], bookmarks: [] });
  await assert.rejects(phone.sync.signIn('a@b.c', 'wrong'), /Invalid login credentials/);
  assert.equal(phone.sync.getStatus().user, null);
  assert.ok(!server.calls.some(c => c.includes('user_data')));

  const off = createCloudSync({ app: 'cinestream', collections: {}, read: async () => ({}), write: async () => {} });
  assert.equal(off.getStatus().configured, false);
  await off.syncNow();
});

test('create account for an email that already has an account says so instead of waiting for a code', async () => {
  const server = fakeSupabase();
  const phone = device(server, { history: [], bookmarks: [] });
  await assert.rejects(phone.sync.signUp('taken@b.c', 'secret1'), /already has an account/);
  assert.deepEqual(await phone.sync.signUp('new@b.c', 'secret1'), { needsConfirmation: true });
  assert.equal(phone.sync.getStatus().user, null);
});

test('a title removed while a sync is running stays removed (here and in the cloud)', async () => {
  const server = fakeSupabase();
  const state: Record<string, unknown> = { history: [{ id: 1, at: 5 }, { id: 2, at: 6 }], bookmarks: [] };
  let reads = 0;
  const store = new Map<string, string>();
  const sync = createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40),
    collections: { history, bookmarks: list },
    read: async () => {
      const snapshot = structuredClone(state);
      // The second sync's first read: right after it, the viewer taps ✕ on title 1.
      if (++reads === 3) state.history = [{ id: 2, at: 6 }];
      return snapshot;
    },
    write: async next => { Object.assign(state, structuredClone(next)); },
    fetchImpl: server.fetchImpl,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  await sync.signIn('a@b.c', 'right');
  await sync.syncNow();
  assert.deepEqual(state.history, [{ id: 2, at: 6 }]);
  assert.deepEqual(server.rows.get('history'), [{ id: 2, at: 6 }]);
});

// A device that signed in earlier and whose access token has run out.
function expiredDevice(fetchImpl: typeof fetch) {
  const store = new Map<string, string>([[
    'cinestream_cloud_session',
    JSON.stringify({ accessToken: 'old', refreshToken: 'ref', expiresAt: Date.now() - 1000, user: { id: 'u1', email: 'a@b.c' } })
  ]]);
  const state: Record<string, unknown> = { history: [{ id: 1, at: 5 }], bookmarks: [] };
  const sync = createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40),
    collections: { history, bookmarks: list },
    read: async () => structuredClone(state),
    write: async next => { Object.assign(state, structuredClone(next)); },
    fetchImpl,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  return { sync, state, store };
}

test('an expired access token is refreshed before syncing, and the new session is kept', async () => {
  const server = fakeSupabase();
  const { sync, store } = expiredDevice(server.fetchImpl);
  await sync.syncNow();
  assert.ok(server.calls.indexOf('POST /auth/v1/token') >= 0, 'refreshed');
  assert.ok(server.calls.indexOf('POST /auth/v1/token') < server.calls.findIndex(c => c.includes('user_data')), 'before touching data');
  assert.equal(JSON.parse(store.get('cinestream_cloud_session')!).accessToken, 'tok');
  assert.equal(sync.getStatus().user?.id, 'u1');
});

test('a revoked refresh token signs the device out instead of retrying forever', async () => {
  const server = fakeSupabase();
  const revoked = (async (input: RequestInfo | URL, init?: RequestInit) => (
    String(input).includes('/auth/v1/token')
      ? new Response(JSON.stringify({ error_description: 'Invalid Refresh Token' }), { status: 400 })
      : server.fetchImpl(input, init)
  )) as typeof fetch;
  const { sync, store } = expiredDevice(revoked);
  await sync.syncNow();
  assert.equal(sync.getStatus().user, null);
  assert.equal(store.get('cinestream_cloud_session') ?? null, null);
  assert.ok(!server.calls.some(c => c.includes('user_data')), 'no data sent with a dead session');
});

test('no connection while refreshing keeps the device signed in for the next try', async () => {
  const offline = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
  const { sync, store } = expiredDevice(offline);
  await sync.syncNow();
  assert.equal(sync.getStatus().user?.id, 'u1');
  assert.ok(store.get('cinestream_cloud_session'));
});

test('signing out while the token is being renewed stays signed out', async () => {
  const server = fakeSupabase();
  let answer: () => void = () => undefined;
  const slowRefresh = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('grant_type=refresh_token')) await new Promise<void>(resolve => { answer = resolve; });
    return server.fetchImpl(input, init);
  }) as typeof fetch;
  const { sync, store } = expiredDevice(slowRefresh);
  const running = sync.syncNow();
  await sync.signOut();
  answer();
  await running;
  assert.equal(sync.getStatus().user, null);
  assert.equal(sync.getStatus().error, null);
  assert.equal(store.has('cinestream_cloud_session'), false);
});

test('signing out during a sync: the account data is not written here and nothing is remembered', async () => {
  const server = fakeSupabase();
  server.rows.set('history', [{ id: 9, at: 99 }]);
  let answer: () => void = () => undefined;
  let hold = false;
  const slowRead = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (hold && String(input).includes('/rest/v1/')) await new Promise<void>(resolve => { answer = resolve; });
    return server.fetchImpl(input, init);
  }) as typeof fetch;
  const { sync, state, store } = expiredDevice(slowRead);
  hold = true;
  const running = sync.syncNow();
  while (!server.calls.includes('POST /auth/v1/token')) await new Promise(r => setTimeout(r, 1));
  await new Promise(r => setTimeout(r, 5));
  await sync.signOut();
  answer();
  await running;
  assert.deepEqual(state.history, [{ id: 1, at: 5 }]);
  assert.equal(store.size, 0);
  assert.equal(sync.getStatus().lastSyncedAt, null);
});

test('a token the server no longer accepts is renewed once and the sync goes through', async () => {
  const server = fakeSupabase();
  let refused = 0;
  const strict = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('Authorization');
    if (String(input).includes('/rest/v1/') && auth === 'Bearer stale') { refused++; return new Response('{"message":"JWT expired"}', { status: 401 }); }
    return server.fetchImpl(input, init);
  }) as typeof fetch;
  const { store } = expiredDevice(strict);
  store.set('cinestream_cloud_session', JSON.stringify({ accessToken: 'stale', refreshToken: 'ref', expiresAt: Date.now() + 3_600_000, user: { id: 'u1', email: 'a@b.c' } }));
  const sync = createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40),
    collections: { history }, read: async () => ({ history: [{ id: 1, at: 5 }] }), write: async () => {}, fetchImpl: strict,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  await sync.syncNow();
  assert.equal(refused, 1);
  assert.equal(sync.getStatus().error, null);
  assert.deepEqual(server.rows.get('history'), [{ id: 1, at: 5 }]);
});
