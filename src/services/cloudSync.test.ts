import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeCollection, sameCollection, type CollectionSpec } from './cloudMerge.ts';
import { createCloudSync, parseEmailCode } from './cloudSync.ts';

const history: CollectionSpec = { type: 'list', key: i => String(i.id), stamp: i => Number(i.at) };
const list: CollectionSpec = { type: 'list', key: i => String(i.id) };
const settings: CollectionSpec = { type: 'settings' };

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

test('maps merge per entry, settings per setting', () => {
  const map: CollectionSpec = { type: 'map', stamp: v => Number((v as { at?: number }).at) };
  assert.deepEqual(mergeCollection(map, {}, { a: { at: 1 }, b: { at: 5 } }, { b: { at: 2 }, c: { at: 3 } }), { a: { at: 1 }, b: { at: 5 }, c: { at: 3 } });
  assert.deepEqual(mergeCollection(settings, undefined, { theme: 'a', own: 1 }, { theme: 'b' }), { theme: 'b', own: 1 }, 'new device takes the cloud settings');
  assert.deepEqual(mergeCollection(settings, { theme: 'a' }, { theme: 'a' }, { theme: 'b' }), { theme: 'b' }, 'unchanged here: cloud wins');
  assert.deepEqual(mergeCollection(settings, { theme: 'a' }, { theme: 'c' }, { theme: 'b' }), { theme: 'c' }, 'changed here: this device wins');
  assert.deepEqual(mergeCollection(settings, { theme: 'a', lang: 'x' }, { theme: 'c', lang: 'x' }, { theme: 'a', lang: 'y' }), { theme: 'c', lang: 'y' }, 'one setting changed on each side: both are kept');
  assert.deepEqual(mergeCollection(settings, { theme: 'a' }, { theme: 'a' }, { theme: 'a', later: 1 }), { theme: 'a', later: 1 }, 'a setting only a newer app version knows is kept');
});

test('a choice without a time (sub or dub) follows the device that changed it', () => {
  const modes: CollectionSpec = { type: 'map' };
  assert.deepEqual(mergeCollection(modes, { x: 'sub' }, { x: 'sub' }, { x: 'dub' }), { x: 'dub' });
  assert.deepEqual(mergeCollection(modes, { x: 'sub' }, { x: 'dub' }, { x: 'sub' }), { x: 'dub' });
});

test('copies are compared by content, not by the order the database stores them in', () => {
  assert.ok(sameCollection(settings, { a: 1, b: { c: 1, d: 2 } }, { b: { d: 2, c: 1 }, a: 1 }));
  assert.ok(!sameCollection(settings, { a: 1 }, { a: 2 }));
  assert.ok(sameCollection(list, [{ id: 1, t: 'x' }, { id: 2, t: 'y' }], [{ t: 'y', id: 2 }, { t: 'x', id: 1 }]));
  assert.ok(!sameCollection(list, [{ id: 1 }], [{ id: 1 }, { id: 2 }]));
  assert.ok(sameCollection(settings, { a: 1, unset: undefined }, { a: 1 }));
  const text: CollectionSpec = { type: 'settings', json: true };
  assert.ok(sameCollection(text, '{"a":["b",true],"c":["i",1]}', '{"c":["i",1],"a":["b",true]}'));
  assert.equal(mergeCollection(text, '{"a":1,"b":1}', '{"b":1,"a":2}', '{"a":1,"b":3}'), '{"a":2,"b":3}');
  assert.equal(mergeCollection(text, undefined, 'not json', '{"a":1}'), '{"a":1}');
});

const entries = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: to - i, at: to - i }));

test('titles an old app version dropped for space are not removals', () => {
  const spec: CollectionSpec = { ...history, oldCap: 30, max: 50 } as CollectionSpec;
  const base = entries(1, 45);
  // The old version played title 46, which cut its list to the newest 30.
  const cut = entries(17, 46);
  assert.equal((mergeCollection(spec, base, base, cut, { remoteCapped: true }) as unknown[]).length, 46);
  // The same list from this app version means the titles were removed.
  assert.equal((mergeCollection(spec, base, base, cut) as unknown[]).length, 30);
  // Cut, and then one of the newer titles removed: only that one goes.
  const tidied = cut.filter(e => e.id !== 40);
  const merged = mergeCollection(spec, base, base, tidied, { remoteCapped: true }) as { id: number }[];
  assert.equal(merged.length, 45);
  assert.ok(!merged.some(e => e.id === 40));
  // The app was just updated: its own list was cut by the version before.
  assert.equal((mergeCollection(spec, base, cut, base, { localCapped: true }) as unknown[]).length, 46);
  // Cleared history is a removal.
  assert.deepEqual(mergeCollection(spec, base, base, [], { remoteCapped: true }), []);
  // Every device keeps the same newest entries.
  assert.deepEqual((mergeCollection(spec, [], entries(1, 40), entries(35, 80)) as { id: number }[]).map(e => e.id), entries(31, 80).map(e => e.id));
});

test('the code or the pasted link of a password email is understood', () => {
  assert.deepEqual(parseEmailCode(' 123 456 '), { token: '123456' });
  assert.deepEqual(parseEmailCode('https://p.supabase.co/auth/v1/verify?token=abc123&type=recovery&redirect_to=http://x'), { token_hash: 'abc123' });
  assert.equal(parseEmailCode('hello'), null);
  assert.equal(parseEmailCode('https://p.supabase.co/'), null);
});

// What the database does to a stored object: keys come back in its own order (shorter first).
const asStored = (v: unknown): unknown => (Array.isArray(v) ? v.map(asStored)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).map(([k, x]) => [k, asStored(x)])) : v);

// A tiny stand-in for the Supabase endpoints the client uses. (The same scenarios also ran against
// PostgreSQL and PostgREST with supabase/schema.sql.)
function fakeSupabase(opts: { deleteFunction?: boolean } = {}) {
  const rows = new Map<string, unknown>();
  const revs = new Map<string, string>();
  const calls: string[] = [];
  const pushes: string[] = [];
  let password = 'right';
  const put = (kind: string, data: unknown, rev: string) => { rows.set(kind, asStored(data)); revs.set(kind, rev); pushes.push(kind); };
  const revOf = (kind: string) => { if (!revs.has(kind)) revs.set(kind, '2026-01-01T00:00:00+00:00'); return revs.get(kind)!; };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const prefer = new Headers(init?.headers).get('Prefer') ?? '';
    calls.push(`${method} ${url.pathname}`);
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    const session = { access_token: 'tok', refresh_token: 'ref', expires_in: 3600, user: { id: 'u1', email: 'a@b.c' } };
    if (url.pathname === '/auth/v1/token') {
      if (body.password && body.password !== password) return json({ error_description: 'Invalid login credentials' }, 400);
      return json(session);
    }
    if (url.pathname === '/auth/v1/signup') {
      // Supabase: an already confirmed email gets an obfuscated user without identities and no email.
      if (body.email === 'taken@b.c') return json({ id: 'fake', email: body.email, identities: [] });
      return json({ id: 'new', email: body.email, identities: [{ provider: 'email' }], confirmation_sent_at: 'now' });
    }
    if (url.pathname === '/auth/v1/recover' || url.pathname === '/auth/v1/logout') return json({});
    if (url.pathname === '/auth/v1/verify') {
      return body.type === 'recovery' && (body.token === '123456' || body.token_hash === 'hash') ? json(session) : json({ msg: 'Token has expired or is invalid' }, 403);
    }
    if (url.pathname === '/auth/v1/user' && method === 'PUT') {
      if (body.password.length < 8) return json({ msg: 'Password should be at least 8 characters.' }, 422);
      password = body.password;
      return json({ id: 'u1' });
    }
    if (url.pathname === '/rest/v1/rpc/delete_own_account') {
      if (!opts.deleteFunction) return json({ code: 'PGRST202', message: 'Could not find the function' }, 404);
      rows.clear(); revs.clear();
      return new Response(null, { status: 204 });
    }
    if (url.pathname !== '/rest/v1/user_data') return json({}, 404);
    const kind = url.searchParams.get('kind');
    if (method === 'GET') {
      const wanted = kind?.startsWith('in.(') ? kind.slice(4, -1).split(',') : [...rows.keys()];
      const withData = url.searchParams.get('select')!.includes('data');
      return json(wanted.filter(k => rows.has(k)).map(k => ({ kind: k, updated_at: revOf(k), ...(withData ? { data: rows.get(k) } : {}) })));
    }
    if (method === 'DELETE') { rows.clear(); revs.clear(); return new Response(null, { status: 204 }); }
    if (method === 'PATCH') {
      const k = kind!.slice(3);
      if (!rows.has(k) || `eq.${revOf(k)}` !== url.searchParams.get('updated_at')) return json([]);
      put(k, body.data, body.updated_at);
      return json([{ updated_at: body.updated_at }]);
    }
    const written = (body as Array<{ kind: string; data: unknown; updated_at: string }>).filter(r => !(prefer.includes('ignore-duplicates') && rows.has(r.kind)));
    for (const r of written) put(r.kind, r.data, r.updated_at);
    return json(written.map(r => ({ updated_at: r.updated_at })), 201);
  }) as typeof fetch;
  /** What an app version before revisions does with its merged copy: writes it, whatever is there. */
  const oldAppPushes = (kind: string, data: unknown, at = Date.now()) => put(kind, data, new Date(at).toISOString());
  return { rows, calls, pushes, fetchImpl, oldAppPushes };
}

function device(server: ReturnType<typeof fakeSupabase>, state: Record<string, unknown>) {
  const store = new Map<string, string>();
  const sync = createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40),
    collections: { history, bookmarks: list, preferences: settings },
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
      if (++reads === 2) state.history = [{ id: 2, at: 6 }];
      return snapshot;
    },
    write: async next => { Object.assign(state, structuredClone(next)); },
    fetchImpl: server.fetchImpl,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  await sync.signIn('a@b.c', 'right');
  await sync.syncNow();
  assert.deepEqual(state.history, [{ id: 2, at: 6 }]);
  await sync.syncNow(); // the one the removal itself asks for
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
  // Only whose library is on the device outlives a sign-out.
  assert.deepEqual([...store.keys()], ['cinestream_cloud_owner']);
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

// ---- two devices at once, and app versions that push without looking

async function pair(phoneState: Record<string, unknown>, tabletState: Record<string, unknown>, server = fakeSupabase()) {
  const phone = device(server, phoneState);
  const tablet = device(server, tabletState);
  await phone.sync.signIn('a@b.c', 'right');
  await tablet.sync.signIn('a@b.c', 'right');
  await phone.sync.syncNow();
  return { server, phone, tablet };
}

test('two devices that sync at the same moment both keep what the other saved', async () => {
  const { server, phone, tablet } = await pair({ history: [], bookmarks: [{ id: 'a' }] }, { history: [], bookmarks: [] });
  phone.state.bookmarks = [{ id: 'a' }, { id: 'phone' }];
  tablet.state.bookmarks = [{ id: 'a' }, { id: 'tablet' }];
  await Promise.all([phone.sync.syncNow(), tablet.sync.syncNow()]);
  await phone.sync.syncNow();
  await tablet.sync.syncNow();
  const ids = (v: unknown) => (v as { id: string }[]).map(i => i.id).sort();
  assert.deepEqual(ids(server.rows.get('bookmarks')), ['a', 'phone', 'tablet']);
  assert.deepEqual(ids(phone.state.bookmarks), ['a', 'phone', 'tablet']);
  assert.deepEqual(ids(tablet.state.bookmarks), ['a', 'phone', 'tablet']);
});

test('the first sync of two devices at the same moment combines them', async () => {
  const server = fakeSupabase();
  const phone = device(server, { history: [{ id: 1, at: 1 }], bookmarks: [] });
  const tablet = device(server, { history: [{ id: 2, at: 2 }], bookmarks: [] });
  await Promise.all([phone.sync.signIn('a@b.c', 'right'), tablet.sync.signIn('a@b.c', 'right')]);
  await phone.sync.syncNow();
  await tablet.sync.syncNow();
  assert.deepEqual(phone.state.history, [{ id: 2, at: 2 }, { id: 1, at: 1 }]);
  assert.deepEqual(tablet.state.history, phone.state.history);
});

test('a setting changed on one device is not undone by the other, and each keeps its own change', async () => {
  const prefs = { theme: 'dark', autoplay: true, language: 'en' };
  const { phone, tablet } = await pair({ history: [], bookmarks: [], preferences: { ...prefs } }, { history: [], bookmarks: [], preferences: { ...prefs } });
  phone.state.preferences = { ...prefs, theme: 'light' };
  await phone.sync.syncNow();
  await tablet.sync.syncNow();
  assert.equal((tablet.state.preferences as typeof prefs).theme, 'light');
  phone.state.preferences = { ...prefs, theme: 'light', autoplay: false };
  tablet.state.preferences = { ...prefs, theme: 'light', language: 'te' };
  await Promise.all([phone.sync.syncNow(), tablet.sync.syncNow()]);
  await phone.sync.syncNow();
  await tablet.sync.syncNow();
  assert.deepEqual(phone.state.preferences, { theme: 'light', autoplay: false, language: 'te' });
  assert.ok(sameCollection(settings, phone.state.preferences, tablet.state.preferences));
});

test('a sync with nothing new uploads nothing and downloads no collection', async () => {
  const { server, phone, tablet } = await pair({ history: [{ id: 1, at: 1 }], bookmarks: [{ title: 'b', id: 'x' }], preferences: { theme: 'a', bb: 1 } }, { history: [], bookmarks: [], preferences: { theme: 'a', bb: 1 } });
  server.pushes.length = 0;
  server.calls.length = 0;
  await phone.sync.syncNow();
  await tablet.sync.syncNow();
  assert.deepEqual(server.pushes, []);
  assert.deepEqual(server.calls, ['GET /rest/v1/user_data', 'GET /rest/v1/user_data']);
});

test('a title an old app version wrote over, because it had pulled just before, is put back', async () => {
  const { server, phone } = await pair({ history: [], bookmarks: [{ id: 'a' }] }, { history: [], bookmarks: [] });
  phone.state.bookmarks = [{ id: 'a' }, { id: 'new' }];
  await phone.sync.syncNow();
  server.oldAppPushes('bookmarks', [{ id: 'a' }, { id: 'old' }]);
  await phone.sync.syncNow();
  assert.deepEqual((phone.state.bookmarks as { id: string }[]).map(b => b.id).sort(), ['a', 'new', 'old']);
  assert.equal((server.rows.get('bookmarks') as unknown[]).length, 3);
  // The same when this device has synced once more before that.
  phone.state.bookmarks = [...(phone.state.bookmarks as { id: string }[]), { id: 'late' }];
  await phone.sync.syncNow();
  await phone.sync.syncNow();
  server.oldAppPushes('bookmarks', [{ id: 'a' }, { id: 'new' }, { id: 'old' }]);
  await phone.sync.syncNow();
  assert.equal((phone.state.bookmarks as unknown[]).length, 4);
  // Later it removes the titles: that is a removal.
  server.oldAppPushes('bookmarks', [{ id: 'a' }, { id: 'old' }], Date.now() + 3_600_000);
  await phone.sync.syncNow();
  assert.deepEqual((phone.state.bookmarks as { id: string }[]).map(b => b.id).sort(), ['a', 'old']);
});

test('an old app version that uploads its outdated settings again does not undo a change', async () => {
  const { server, phone } = await pair({ history: [], bookmarks: [], preferences: { theme: 'dark', lang: 'en' } }, { history: [], bookmarks: [] });
  phone.state.preferences = { theme: 'light', lang: 'en' };
  await phone.sync.syncNow();
  server.oldAppPushes('preferences', { theme: 'dark', lang: 'te' }, Date.now() + 3_600_000);
  await phone.sync.syncNow();
  assert.deepEqual(phone.state.preferences, { theme: 'light', lang: 'te' }, 'its outdated theme is ignored, its new language is taken');
});

test('data that changed before the merge could be written is merged again, not overwritten', async () => {
  const server = fakeSupabase();
  server.oldAppPushes('bookmarks', [{ id: 'cloud' }]);
  const state: Record<string, unknown> = { history: [], bookmarks: [] };
  let first = true;
  const sync = createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), collections: { history, bookmarks: list },
    read: async () => structuredClone(state),
    write: async (next, seen) => {
      if (first) { first = false; state.bookmarks = [{ id: 'just saved' }]; }
      if (JSON.stringify(seen) !== JSON.stringify(state)) return false;
      Object.assign(state, structuredClone(next));
      return true;
    },
    fetchImpl: server.fetchImpl, storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
  });
  await sync.signIn('a@b.c', 'right');
  assert.deepEqual((state.bookmarks as { id: string }[]).map(b => b.id).sort(), ['cloud', 'just saved']);
  assert.equal((server.rows.get('bookmarks') as unknown[]).length, 2);
});

test('data that could not be stored is not remembered as synced, so it is not taken for removed', async () => {
  const server = fakeSupabase();
  server.oldAppPushes('bookmarks', [{ id: 'cloud' }]);
  const store = new Map<string, string>();
  const make = (write: () => Promise<void>) => createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), collections: { bookmarks: list },
    read: async () => ({ bookmarks: [] }), write, fetchImpl: server.fetchImpl,
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  const full = make(async () => { throw new Error('Storage is full'); });
  await full.signIn('a@b.c', 'right');
  assert.equal(full.getStatus().error, 'Storage is full');
  await make(async () => undefined).syncNow();
  assert.deepEqual(server.rows.get('bookmarks'), [{ id: 'cloud' }]);
});

test('the base of a large collection is kept with the collection, and one that cannot be read removes nothing', async () => {
  const server = fakeSupabase();
  const state: Record<string, unknown> = { history: [{ id: 1, at: 1 }, { id: 2, at: 2 }], bookmarks: [] };
  const store = new Map<string, string>();
  const large = new Map<string, string>();
  let broken = false;
  const make = () => createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), collections: { history, bookmarks: list },
    read: async () => structuredClone(state), write: async next => { Object.assign(state, structuredClone(next)); },
    largeBase: {
      kinds: ['history'],
      load: async kind => { if (broken) throw new Error('unreadable'); return large.get(kind) ?? null; },
      save: async (kind, text) => { if (text === null) large.delete(kind); else large.set(kind, text); }
    },
    fetchImpl: server.fetchImpl, storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: k => { store.delete(k); } }
  });
  await make().signIn('a@b.c', 'right');
  assert.ok(large.get('history')?.includes('"rev"'));
  assert.ok(!store.get('cinestream_cloud_base')!.includes('"history"'));
  // The database is lost: the list on this device is short, and the cloud's fills it again.
  broken = true;
  state.history = [{ id: 2, at: 2 }];
  await make().syncNow();
  assert.deepEqual(state.history, [{ id: 2, at: 2 }, { id: 1, at: 1 }]);
  broken = false;
  state.history = [{ id: 2, at: 2 }];
  const last = make();
  await last.syncNow();
  assert.deepEqual(server.rows.get('history'), [{ id: 2, at: 2 }], 'readable again: a removal counts');
  await last.signOut();
  assert.equal(large.size, 0);
});

test('a setting this app version does not know stays in the cloud and is not written here again and again', async () => {
  const server = fakeSupabase();
  server.oldAppPushes('preferences', { theme: 'light', fromTheFuture: 1 });
  const state: Record<string, unknown> = { preferences: { theme: 'dark' } };
  let writes = 0;
  const sync = createCloudSync({
    app: 'cinestream', url: 'https://project.supabase.test', anonKey: 'k'.repeat(40), collections: { preferences: settings },
    read: async () => structuredClone(state),
    write: async next => { writes++; state.preferences = { theme: (next.preferences as { theme: string }).theme }; },
    fetchImpl: server.fetchImpl, storage: (() => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; })()
  });
  await sync.signIn('a@b.c', 'right');
  assert.deepEqual(state.preferences, { theme: 'light' });
  await sync.syncNow();
  await sync.syncNow();
  assert.equal(writes, 1);
  state.preferences = { theme: 'slate' };
  await sync.syncNow();
  assert.deepEqual(server.rows.get('preferences'), { theme: 'slate', fromTheFuture: 1 });
  assert.equal(writes, 1);
});

test('data deleted on another device is not uploaded again: this one is signed out and keeps its own', async () => {
  const { server, phone, tablet } = await pair({ history: [{ id: 1, at: 1 }], bookmarks: [] }, { history: [], bookmarks: [] });
  await phone.sync.deleteAccount('right');
  await tablet.sync.syncNow();
  assert.equal(server.rows.size, 0);
  assert.equal(tablet.sync.getStatus().user, null);
  assert.match(tablet.sync.getStatus().error!, /deleted on another device/);
  assert.deepEqual(tablet.state.history, [{ id: 1, at: 1 }]);
});

// ---- forgotten password, account deletion

test('a forgotten password: the code sets a new one and signs in; a refused password can be tried again', async () => {
  const server = fakeSupabase();
  const phone = device(server, { history: [{ id: 1, at: 1 }], bookmarks: [] });
  await phone.sync.requestPasswordReset('a@b.c');
  await assert.rejects(phone.sync.resetPassword('a@b.c', '999999', 'long enough'), /expired/);
  await assert.rejects(phone.sync.resetPassword('a@b.c', '123456', 'short'), /at least 8/);
  const verified = server.calls.filter(c => c.includes('verify')).length;
  await phone.sync.resetPassword('a@b.c', '123456', 'long enough');
  assert.equal(server.calls.filter(c => c.includes('verify')).length, verified, 'the code works only once and is not sent again');
  assert.equal(phone.sync.getStatus().user?.id, 'u1');
  assert.deepEqual(server.rows.get('history'), [{ id: 1, at: 1 }]);
  await phone.sync.signOut();
  await phone.sync.signIn('a@b.c', 'long enough');
});

for (const deleteFunction of [true, false]) {
  test(`deleting the account removes the synced data and signs out (${deleteFunction ? 'with' : 'without'} the database function)`, async () => {
    const server = fakeSupabase({ deleteFunction });
    const phone = device(server, { history: [{ id: 1, at: 1 }], bookmarks: [] });
    await phone.sync.signIn('a@b.c', 'right');
    await assert.rejects(phone.sync.deleteAccount('wrong'), /Invalid login/);
    assert.ok(server.rows.size > 0);
    assert.deepEqual(await phone.sync.deleteAccount('right'), { accountRemoved: deleteFunction });
    assert.equal(server.rows.size, 0);
    assert.equal(phone.sync.getStatus().user, null);
    assert.deepEqual(phone.state.history, [{ id: 1, at: 1 }], 'what is on the device stays');
  });
}

// ---- the server is away

/** A device that has synced before, and a server whose state can be switched. */
async function syncedDevice() {
  const server = fakeSupabase();
  let away: null | (() => Promise<Response>) = null;
  let asked = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked++;
    return away ? away() : server.fetchImpl(input, init);
  }) as typeof fetch;
  const phone = device({ ...server, fetchImpl }, { history: [{ id: 1, at: 5 }], bookmarks: [{ id: 'a' }], preferences: { theme: 'red' } });
  await phone.sync.signIn('a@b.c', 'right');
  return { server, ...phone, asked: () => asked, goAway: (how: typeof away) => { away = how; } };
}

const page = '<html><body>Not here</body></html>';
const outages: Record<string, () => Promise<Response>> = {
  'no connection': async () => { throw new TypeError('Failed to fetch'); },
  'a paused project': async () => new Response(JSON.stringify({ message: 'Project paused' }), { status: 540 }),
  'an error page': async () => new Response(page, { status: 503 }),
  'a page that is no answer at all': async () => new Response(page, { status: 200 }),
  'a gateway that refuses': async () => new Response(page, { status: 403 }),
  'the app\'s key no longer accepted': async () => new Response(JSON.stringify({ message: 'Invalid API key', hint: 'x' }), { status: 401 }),
  'missing tables': async () => new Response(JSON.stringify({ code: 'PGRST205', message: "Could not find the table 'public.user_data' in the schema cache" }), { status: 404 })
};

for (const [name, how] of Object.entries(outages)) {
  test(`server away (${name}): nothing is lost, the device stays signed in, and it catches up afterwards`, async () => {
    const { server, sync, state, goAway } = await syncedDevice();
    goAway(how);
    state.history = [{ id: 2, at: 9 }, { id: 1, at: 5 }];
    state.bookmarks = [];
    const mine = structuredClone(state);
    await sync.syncNow();
    assert.deepEqual(state, mine);
    assert.equal(sync.getStatus().user?.id, 'u1');
    assert.equal(sync.getStatus().syncing, false);
    assert.match(sync.getStatus().error!, /not available right now/);
    for (const attempt of [
      () => sync.deleteAccount('right'), () => sync.requestPasswordReset('a@b.c'), () => sync.resetPassword('a@b.c', '123456', 'longenough'),
      () => sync.signIn('a@b.c', 'right'), () => sync.signUp('new@b.c', 'secret1'), () => sync.verifyOtp('a@b.c', '123456')
    ]) await assert.rejects(attempt(), /not available right now/);
    assert.equal(sync.getStatus().user?.id, 'u1', 'still signed in');
    assert.deepEqual(state, mine);

    goAway(null);
    await sync.syncNow();
    assert.equal(sync.getStatus().error, null);
    assert.deepEqual(state, mine);
    assert.deepEqual(server.rows.get('history'), [{ at: 9, id: 2 }, { at: 5, id: 1 }]);
    assert.deepEqual(server.rows.get('bookmarks'), [], 'the removal made meanwhile counts');
  });
}

test('the token cannot be renewed while the server is away: the device stays signed in', async () => {
  for (const how of Object.values(outages)) {
    const { sync, store } = expiredDevice((async () => how()) as typeof fetch);
    await sync.syncNow();
    assert.equal(sync.getStatus().user?.id, 'u1');
    assert.ok(store.get('cinestream_cloud_session'));
  }
});

test('a server that never answers does not keep the app waiting, also where requests cannot be aborted', async t => {
  const { sync, goAway } = await syncedDevice();
  goAway(() => new Promise(() => undefined)); // like CapacitorHttp: the abort signal does nothing
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signingIn = assert.rejects(sync.signIn('a@b.c', 'right'), /not available right now/);
  t.mock.timers.tick(15_000);
  await signingIn;
  const syncing = sync.syncNow();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(15_000);
  await syncing;
  assert.equal(sync.getStatus().syncing, false);
});

test('while the server is away, saving progress does not ask it again and again, and it is asked less often', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, asked, goAway } = await syncedDevice();
  goAway(outages['no connection']);
  await sync.syncNow();
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  let from = asked();
  const playFor = async (seconds: number) => {
    from = asked();
    for (let s = 0; s < seconds; s += 5) { sync.schedule(); t.mock.timers.tick(5_000); await settle(); }
    return asked() - from;
  };
  assert.equal(await playFor(60), 1);
  assert.ok(await playFor(3600) <= 7);
  goAway(null);
  await playFor(900);
  assert.equal(sync.getStatus().error, null, 'found by itself that the server is back');
  assert.ok(await playFor(60) > 1, 'and syncs as usual again');
});
