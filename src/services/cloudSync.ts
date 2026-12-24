// cloudSync.ts - Sign-in and sync of history, My List and settings between devices.
//
// The data lives in one Supabase table (see supabase/schema.sql): a row per user, app and
// collection ("history", "bookmarks", ...), holding that collection as JSON. Row-level security
// lets a signed-in user read and write only their own rows, so the project's public ("anon") key
// can ship in the app. Supabase is used over plain HTTPS; no SDK is bundled.
//
// A sync is pull -> merge (cloudMerge.ts) -> push. Nothing here throws into the app: a failed sync
// leaves local data as it was and is retried on the next trigger.
//
// Two devices can sync at the same moment. Each row's updated_at is its revision: a push names the
// revision it was made from, and when the row has moved on the database changes nothing, so this
// device pulls again and merges both. App versions before this one push without looking, so what
// they write over is put back (see OVERWRITTEN_MS). None of this needs a change to the database.
//
// The same file is used by AniStream and CineStream (each passes its own collections).
import { mergeCollection, needsWriting, sameCollection, supersededValues, type CollectionSpec, type Json } from './cloudMerge.ts';

export type { CollectionSpec };

// ---- Supabase over HTTPS --------------------------------------------------------------

export interface CloudUser { id: string; email: string }
interface Session { accessToken: string; refreshToken: string; expiresAt: number; user: CloudUser }

export interface CloudStatus {
  /** False when the app was built without a Supabase project: the account section stays hidden. */
  configured: boolean;
  user: CloudUser | null;
  syncing: boolean;
  lastSyncedAt: number | null;
  error: string | null;
  /** What the server or the connection really said, for error reports. */
  errorDetail?: string;
  /**
   * Set when someone else's library is on this device: nothing syncs until the viewer has chosen
   * what happens to it (resolveAccountSwitch). Holds the email of the account that signed in.
   */
  accountSwitch?: string;
}

export interface CloudSyncOptions {
  /** Row label in the shared table, e.g. "cinestream". */
  app: string;
  url?: string;
  anonKey?: string;
  collections: Record<string, CollectionSpec>;
  /** The app's current data, one entry per collection. */
  read: () => Promise<Record<string, Json>>;
  /**
   * Replaces the app's data with the merged result, and resolves once it is stored for good.
   * `seen` is the data the merge was made from: when the app's data is no longer that, nothing may
   * be written (it would undo the change) and the answer is false.
   */
  write: (state: Record<string, Json>, seen: Record<string, Json>) => Promise<boolean | void>;
  /**
   * Last say on the merged state before it is written here and pushed (e.g. leaving out history
   * entries that a synced removal covers). Must be pure.
   */
  reconcile?: (merged: Record<string, Json>) => Record<string, Json>;
  /**
   * Where the last synced copy of the large collections is kept: in the same database as the
   * collections themselves, so that one is never stored without the other. The rest is in `storage`.
   */
  largeBase?: { kinds: string[]; load: (kind: string) => Promise<string | null>; save: (kind: string, text: string | null) => Promise<void> };
  fetchImpl?: typeof fetch;
  /** What is on this device when a different account signs in (without it, everything is merged). */
  switching?: {
    hasData: () => Promise<boolean>;
    /** Saves a copy under `userId`, then clears the device. */
    setAside: (userId: string) => Promise<void>;
    /** Adds back what was saved for `userId`, if anything. */
    takeBack: (userId: string) => Promise<void>;
  };
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

const REQUEST_TIMEOUT_MS = 15_000;
// A whole history or list can take far longer to travel than a sign-in on a slow line.
const DATA_TIMEOUT_MS = 60_000;
const DEBOUNCE_MS = 4_000;
// Re-merges when the app's data changed during a sync, at most this many times (playback keeps saving).
const MERGE_ATTEMPTS = 3;
// Pulls again when another device pushed in between, at most this many times.
const PUSH_ATTEMPTS = 5;
// An old app version that replaced this device's push within this time had pulled before it.
const OVERWRITTEN_MS = 60_000;
// So soon after a push the cloud is looked at once more, while that can still be told.
const CONFIRM_MS = 10_000;
// While the server cannot be reached the waits between tries grow from the first to the second.
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;

/** Shown when it is the server or the connection, and nothing the viewer entered. */
const UNAVAILABLE = 'Accounts and sync are not available right now. What is on this device is safe. Try again later.';
type RequestError = Error & { status?: number; unavailable?: boolean; detail?: string };
const unavailable = (detail: string, status?: number): RequestError => Object.assign(new Error(UNAVAILABLE), { unavailable: true, detail, status });

/** What this device and the cloud agreed on for one collection. */
interface Base {
  data: Json;
  /** The cloud row's updated_at; missing when an app version before this one saved the base. */
  rev?: string;
  /** What the cloud held before this device's last push, until someone else pushes. */
  before?: { data?: Json };
  superseded?: Record<string, string>;
}

/**
 * A revision no other device picks: the time, with random microseconds. They are never 000, which
 * also tells these rows from the ones of app versions that push without looking (whole ms).
 */
function newRevision(): string {
  const micros = String(1 + Math.floor(Math.random() * 999)).padStart(3, '0');
  return new Date().toISOString().replace('Z', `${micros}Z`);
}
const pushedBlindly = (rev: string) => (/\.(\d+)/.exec(rev)?.[1].length ?? 0) <= 3;

/** The code of a password email, or the token in its link when the whole link was pasted. */
export function parseEmailCode(text: string): { token: string } | { token_hash: string } | null {
  const clean = text.trim();
  if (/^https?:\/\//i.test(clean)) {
    try {
      const params = new URL(clean).searchParams;
      const hash = params.get('token_hash') || params.get('token');
      return hash ? { token_hash: hash } : null;
    } catch { return null; }
  }
  const code = clean.replace(/[\s-]/g, '');
  return /^\d{6,10}$/.test(code) ? { token: code } : null;
}

export function createCloudSync(options: CloudSyncOptions) {
  const base = (options.url ?? '').replace(/\/+$/, '');
  const anonKey = options.anonKey ?? '';
  const configured = /^https:\/\//.test(base) && anonKey.length > 20;
  const doFetch: typeof fetch = (...args) => (options.fetchImpl ?? fetch)(...args);
  const storage = options.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const SESSION_KEY = `${options.app}_cloud_session`;
  const BASE_KEY = `${options.app}_cloud_base`;
  const SYNCED_KEY = `${options.app}_cloud_synced_at`;
  // Whose library is on this device. Outlives sign-out: that is what it is for.
  const OWNER_KEY = `${options.app}_cloud_owner`;

  const load = <T,>(key: string): T | null => {
    try { return JSON.parse(storage?.getItem(key) || 'null') as T | null; } catch { return null; }
  };
  const save = (key: string, value: unknown) => {
    try {
      if (value === null) storage?.removeItem(key); else storage?.setItem(key, JSON.stringify(value));
      return true;
    } catch { return false; /* storage full or unavailable */ }
  };

  let session = load<Session>(SESSION_KEY);
  // Signed in by a version that did not note the owner yet: it is the one signed in.
  if (session && !load<string>(OWNER_KEY)) save(OWNER_KEY, session.user.id);
  let status: CloudStatus = { configured, user: session?.user ?? null, syncing: false, lastSyncedAt: load<number>(SYNCED_KEY), error: null };
  const listeners = new Set<(s: CloudStatus) => void>();
  const setStatus = (patch: Partial<CloudStatus>) => {
    status = { ...status, ...patch };
    listeners.forEach(l => { try { l(status); } catch { /* a listener must not break sync */ } });
  };

  async function request(path: string, init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<unknown> {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Raced as well as aborted: on Android everything but a GET goes through CapacitorHttp, which
    // ignores the signal and has no time limit of its own.
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(unavailable('The server took too long to answer')); ctl.abort(); }, init.timeoutMs ?? REQUEST_TIMEOUT_MS);
    });
    const answer = (async () => {
      const res = await doFetch(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${init.token ?? anonKey}`,
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: ctl.signal
      });
      return { status: res.status, ok: res.ok, text: await res.text() };
    })();
    try {
      const { status: code, ok, text } = await Promise.race([answer, timeout]).catch((e: RequestError) => {
        throw e?.unavailable ? e : unavailable(e instanceof Error ? e.message : 'No connection');
      });
      let data: unknown = null;
      // A page instead of JSON is not from Supabase: a paused project, a proxy or a Wi-Fi login page.
      try { data = text ? JSON.parse(text) : null; } catch { throw unavailable(`Not an answer from the server (HTTP ${code})`, code); }
      if (!ok) {
        const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
        const said = d.msg ?? d.error_description ?? d.message ?? d.error;
        const message = String(said ?? `Request failed (HTTP ${code})`);
        // Down, paused, without its tables, or no longer accepting the app's key.
        if (code >= 500 || code === 404 || said === undefined || (code !== 400 && /api key/i.test(message))) throw unavailable(`${message} (HTTP ${code})`, code);
        throw Object.assign(new Error(message), { status: code });
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function adopt(data: unknown): Session | null {
    const d = (data ?? {}) as { access_token?: string; refresh_token?: string; expires_in?: number; user?: { id?: string; email?: string } };
    if (!d.access_token || !d.refresh_token || !d.user?.id) return null;
    session = {
      accessToken: d.access_token,
      refreshToken: d.refresh_token,
      expiresAt: Date.now() + (Number(d.expires_in) || 3600) * 1000,
      user: { id: d.user.id, email: d.user.email ?? '' }
    };
    save(SESSION_KEY, session);
    setStatus({ user: session.user, error: null });
    return session;
  }

  // Moves on whenever someone signs in or out. Work started before that must not finish for the new
  // state: a token refresh answered after "Sign out" used to sign the device back in.
  let epoch = 0;
  let running: Promise<void> | null = null;
  let runningEpoch = 0;
  let again = false;
  // Set while the account is being deleted: a sync must not put its data back.
  let closing = false;
  let confirmTimer: ReturnType<typeof setTimeout> | null = null;
  // Syncs in a row that could not reach the server.
  let outages = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let refreshPromise: Promise<string | null> | null = null;

  function resetSyncState(): void {
    outages = 0;
    again = false;
    refreshPromise = null;
    if (timer) clearTimeout(timer);
    timer = null;
    if (confirmTimer) clearTimeout(confirmTimer);
    confirmTimer = null;
  }

  function forget(): void {
    epoch++;
    resetSyncState();
    session = null;
    save(SESSION_KEY, null);
    save(BASE_KEY, null);
    for (const kind of options.largeBase?.kinds ?? []) void options.largeBase!.save(kind, null).catch(() => undefined);
    save(SYNCED_KEY, null);
    setStatus({ user: null, lastSyncedAt: null, syncing: false, error: null, errorDetail: undefined, accountSwitch: undefined });
  }

  /** A token good for the next request, refreshed when it is about to run out (or `renew` is set). */
  async function token(renew = false): Promise<string | null> {
    if (!session) return null;
    if (!renew && session.expiresAt - Date.now() > 60_000) return session.accessToken;
    if (refreshPromise) return refreshPromise;
    const started = epoch;
    const refreshToken = session.refreshToken;
    let p!: Promise<string | null>;
    p = (async () => {
      try {
        const answer = await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
        return epoch === started ? adopt(answer)?.accessToken ?? null : null;
      } catch (e) {
        // The refresh token was revoked or expired: signed out. Anything else (offline): try again later.
        const { status: code, unavailable: down } = e as RequestError;
        if (epoch === started && !down && (code === 400 || code === 401 || code === 403)) {
          forget();
          setStatus({ error: 'You were signed out. Sign in again to keep syncing. What is on this device is safe.', errorDetail: (e as Error).message });
        }
        throw e;
      } finally {
        if (refreshPromise === p) refreshPromise = null;
      }
    })();
    refreshPromise = p;
    return p;
  }

  /** A request as the signed-in user. A token the server no longer accepts is renewed once. */
  async function authed(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<unknown> {
    const bearer = await token();
    if (!bearer) throw new Error('Signed out');
    try {
      return await request(path, { ...init, token: bearer });
    } catch (e) {
      if ((e as { status?: number }).status !== 401) throw e;
      const renewed = await token(true);
      if (!renewed) throw e;
      return request(path, { ...init, token: renewed });
    }
  }

  // ---- the last synced copies

  // Small collections: { user, state: { kind: data }, meta: { kind: the rest of Base } }. App versions
  // before this one wrote `user` and `state` only.
  type Meta = Omit<Base, 'data'>;
  interface StoredBases { user: string; state: Record<string, Json>; meta?: Record<string, Meta> }
  const isLarge = (kind: string) => !!options.largeBase?.kinds.includes(kind);

  async function loadBases(userId: string): Promise<Record<string, Base>> {
    const out: Record<string, Base> = {};
    const stored = load<StoredBases>(BASE_KEY);
    if (stored?.user === userId) {
      for (const [kind, data] of Object.entries(stored.state ?? {})) out[kind] = { data, ...stored.meta?.[kind] };
    }
    for (const kind of options.largeBase?.kinds ?? []) {
      // Not readable: without a base nothing counts as removed, so nothing can be lost.
      const text = await options.largeBase!.load(kind).catch(() => { delete out[kind]; return null; });
      try {
        const row = JSON.parse(text || 'null') as ({ user: string } & Base) | null;
        if (row?.user === userId) out[kind] = { data: row.data, rev: row.rev, before: row.before, superseded: row.superseded };
      } catch { delete out[kind]; }
    }
    return out;
  }

  async function saveBases(userId: string, bases: Record<string, Base>, changed: Set<string>): Promise<void> {
    if (changed.size === 0) return;
    const small = Object.entries(bases).filter(([kind]) => !isLarge(kind));
    for (const kind of changed) {
      if (!isLarge(kind)) continue;
      await options.largeBase!.save(kind, JSON.stringify({ user: userId, ...bases[kind] }))
        .catch(() => options.largeBase!.save(kind, null).catch(() => undefined));
    }
    const stored: StoredBases = {
      user: userId,
      state: Object.fromEntries(small.map(([kind, b]) => [kind, b.data])),
      meta: Object.fromEntries(small.map(([kind, { data: _data, ...meta }]) => [kind, meta]))
    };
    // An outdated base could pass something new off as removed; none at all cannot.
    if (!save(BASE_KEY, stored)) save(BASE_KEY, null);
    changed.clear();
  }

  // ---- one sync


  /** Pull, merge, push once. False: another device pushed in between, so it has to be done again. */
  async function syncOnce(started: number): Promise<boolean> {
    if (!session) return true;
    const userId = session.user.id;
    const mine = `user_id=eq.${encodeURIComponent(userId)}&app=eq.${encodeURIComponent(options.app)}`;
    const specs = options.collections;

    // Only the collections that moved on since the last sync are downloaded.
    const heads = (await authed(`/rest/v1/user_data?${mine}&select=kind,updated_at`)) as Array<{ kind: string; updated_at: string }> | null;
    const bases = await loadBases(userId);
    // The apps never delete a row: none left means the account's data was deleted on another device.
    // Uploading this device's copy would bring it back.
    if (heads?.length === 0 && Object.values(bases).some(b => b.rev)) {
      if (epoch === started) {
        forget();
        setStatus({ error: 'Your synced data was deleted on another device, so this one was signed out. Everything saved here is still here.' });
      }
      return true;
    }
    const remote: Record<string, { data: Json; rev: string }> = {};
    const moved: string[] = [];
    for (const { kind, updated_at: rev } of heads ?? []) {
      if (!specs[kind]) continue;
      if (bases[kind]?.rev === rev) remote[kind] = { data: bases[kind].data, rev }; else moved.push(kind);
    }
    if (moved.length > 0) {
      const rows = (await authed(`/rest/v1/user_data?${mine}&kind=in.(${moved.map(encodeURIComponent).join(',')})&select=kind,data,updated_at`, { timeoutMs: DATA_TIMEOUT_MS })) as Array<{ kind: string; data: Json; updated_at: string }> | null;
      for (const row of rows ?? []) remote[row.kind] = { data: row.data, rev: row.updated_at };
    }

    const mergeWith = (local: Record<string, Json>) => {
      const out: Record<string, Json> = {};
      for (const [kind, spec] of Object.entries(specs)) {
        // A collection this device does not have (player settings on the web) is left alone.
        if (local[kind] === undefined) continue;
        const known = bases[kind];
        const cloudRow = remote[kind];
        const blind = !!cloudRow && pushedBlindly(cloudRow.rev);
        const overwritten = blind && !!known?.before && !!known.rev && known.rev !== cloudRow.rev
          && Math.abs(Date.parse(cloudRow.rev) - Date.parse(known.rev)) < OVERWRITTEN_MS;
        out[kind] = mergeCollection(spec, overwritten ? known.before!.data : known?.data, local[kind], cloudRow?.data, {
          remoteCapped: blind, localCapped: !!known && !known.rev, superseded: blind ? known?.superseded : undefined
        });
      }
      return options.reconcile ? options.reconcile(out) : out;
    };

    // The app's data can change while the merge is worked out (a title removed, progress saved): the
    // merge is only written when it was made from what is there now, or it would undo that change.
    let merged: Record<string, Json> = {};
    for (let attempt = 0; ; attempt++) {
      const local = await options.read();
      merged = mergeWith(local);
      // Signed out (or in to another account) meanwhile: this account's data is not for this device now.
      if (epoch !== started) return true;
      if (!Object.keys(merged).some(kind => needsWriting(specs[kind], merged[kind], local[kind], bases[kind]?.data))) break;
      if (await options.write(merged, local) !== false) break;
      if (attempt >= MERGE_ATTEMPTS) { schedule(); return true; }
    }
    if (epoch !== started) return true;

    // This device now has everything the cloud had: that is what they agree on, pushed or not.
    const changed = new Set<string>();
    for (const kind of Object.keys(merged)) {
      const row = remote[kind];
      if (!row) continue;
      const known = bases[kind];
      if (known?.rev === row.rev) continue;
      bases[kind] = { data: row.data, rev: row.rev, superseded: known?.superseded };
      changed.add(kind);
    }
    await saveBases(userId, bases, changed);

    let conflict = false;
    let pushed = false;
    let failure: unknown = null;
    for (const [kind, data] of Object.entries(merged)) {
      const row = remote[kind];
      if (data === undefined || (row && sameCollection(specs[kind], data, row.data))) continue;
      if (epoch !== started) return true;
      try {
        const answer = (row
          ? await authed(`/rest/v1/user_data?${mine}&kind=eq.${encodeURIComponent(kind)}&updated_at=eq.${encodeURIComponent(row.rev)}&select=updated_at`, {
            method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { data, updated_at: newRevision() }, timeoutMs: DATA_TIMEOUT_MS
          })
          : await authed('/rest/v1/user_data?on_conflict=user_id,app,kind&select=updated_at', {
            method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
            body: [{ user_id: userId, app: options.app, kind, data, updated_at: newRevision() }], timeoutMs: DATA_TIMEOUT_MS
          })) as Array<{ updated_at: string }> | null;
        const rev = answer?.[0]?.updated_at;
        if (!rev) { conflict = true; continue; }
        pushed = true;
        bases[kind] = { data, rev, before: { data: row?.data }, superseded: supersededValues(specs[kind], data, row?.data, bases[kind]?.superseded) };
        changed.add(kind);
      } catch (e) {
        // One collection the server refuses must not hold back the others.
        failure ??= e;
        const code = (e as { status?: number }).status;
        if (!code || code === 401) break;
      }
    }
    if (epoch !== started) return true;
    await saveBases(userId, bases, changed);
    if (pushed) confirmSoon();
    if (failure) throw failure;
    return !conflict;
  }

  /** False: the library here belongs to another account and the viewer has not said what to do. */
  async function mayMerge(started: number): Promise<boolean> {
    if (!session) return false;
    const { id, email } = session.user;
    const owner = load<string>(OWNER_KEY);
    if (owner === id) return true;
    if (owner && options.switching) {
      const occupied = await options.switching.hasData();
      if (epoch !== started) return false;
      if (occupied) { setStatus({ accountSwitch: email }); return false; }
      await options.switching.takeBack(id);
      if (epoch !== started) return false;
    }
    save(OWNER_KEY, id);
    return true;
  }

  /** The viewer's answer: add what is here to the signed-in account, or keep it apart. */
  async function resolveAccountSwitch(choice: 'add' | 'separate'): Promise<void> {
    if (!session || !status.accountSwitch) return;
    const started = epoch;
    const { id } = session.user;
    const owner = load<string>(OWNER_KEY);
    setStatus({ accountSwitch: undefined });
    try {
      if (choice === 'separate' && owner && options.switching) {
        await options.switching.setAside(owner);
        if (epoch !== started) return;
        await options.switching.takeBack(id);
      }
      if (epoch !== started) return;
      save(OWNER_KEY, id);
    } catch (e) {
      // The copy could not be saved (a full phone): nothing was merged, and the question comes again.
      if (epoch === started) setStatus({ accountSwitch: session?.user.email, error: e instanceof Error ? e.message : 'Could not switch accounts' });
      return;
    }
    await syncNow();
  }

  async function runSync(): Promise<void> {
    const started = epoch;
    if (!(await mayMerge(started))) return;
    for (let attempt = 1; !(await syncOnce(started)); attempt++) {
      if (attempt >= PUSH_ATTEMPTS) { schedule(); return; }
      await new Promise(resolve => setTimeout(resolve, Math.random() * 200 * attempt));
    }
    if (epoch !== started) return;
    save(SYNCED_KEY, Date.now());
    outages = 0;
    setStatus({ lastSyncedAt: Date.now(), error: null, errorDetail: undefined });
  }

  function confirmSoon(): void {
    if (confirmTimer) clearTimeout(confirmTimer);
    confirmTimer = setTimeout(() => { confirmTimer = null; void syncNow(); }, CONFIRM_MS);
    (confirmTimer as { unref?: () => void }).unref?.();
  }

  /** Syncs now. Calls made while one is running are folded into one more run after it. */
  async function syncNow(): Promise<void> {
    if (!configured || !session || closing) return;
    const started = epoch;
    if (running) {
      if (runningEpoch === started) { again = true; return running; }
      await running.catch(() => undefined);
      if (!configured || !session || closing || epoch !== started) return;
      return syncNow();
    }
    setStatus({ syncing: true });
    const run = runSync()
      .catch(e => {
        // Signed out or switched account while it ran: nothing to report.
        if (epoch !== started) return;
        const { message, detail, unavailable: down } = e as RequestError;
        setStatus({ error: e instanceof Error ? message : 'Sync failed', errorDetail: detail });
        if (!down) { outages = 0; return; }
        // Not again at once for what changed meanwhile; the next try takes everything along.
        again = false;
        outages++;
        if (timer) clearTimeout(timer);
        timer = null;
        schedule();
      })
      .finally(() => {
        if (running === run) running = null;
        if (epoch === started) setStatus({ syncing: false });
        if (again && epoch === started) { again = false; void syncNow(); }
      });
    running = run;
    runningEpoch = started;
    return run;
  }

  /**
   * Call when local data changed: syncs a few seconds later, once, however many changes arrive.
   * During an outage the next try is already set, and playback (which saves all the time) does not
   * bring it forward. Opening the app, coming online and "Sync now" still try at once.
   */
  function schedule(): void {
    if (!configured || !session || closing) return;
    if (timer && outages > 0) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void syncNow(); }, outages > 0 ? Math.min(RETRY_MIN_MS * 2 ** (outages - 1), RETRY_MAX_MS) : DEBOUNCE_MS);
    if (outages > 0) (timer as { unref?: () => void }).unref?.();
  }

  /** Adopts the session of someone who just signed in. */
  function enter(data: unknown): Session | null {
    epoch++;
    resetSyncState();
    return adopt(data);
  }

  async function signIn(email: string, password: string): Promise<void> {
    if (!enter(await request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: email.trim(), password } }))) {
      throw new Error('Sign-in failed');
    }
    await syncNow();
  }

  /** Creates the account. `needsConfirmation`: Supabase sent a confirmation email; sign in after opening it. */
  async function signUp(email: string, password: string): Promise<{ needsConfirmation: boolean }> {
    const response = await request('/auth/v1/signup', { method: 'POST', body: { email: email.trim(), password } });
    // For an email that already has a confirmed account Supabase answers like a new sign-up but
    // sends no email (so nobody can probe which addresses are registered); the only sign is a user
    // without identities. Waiting for a code then never ends: say what to do instead.
    const identities = ((response ?? {}) as { user?: { identities?: unknown }; identities?: unknown });
    const ids = identities.user?.identities ?? identities.identities;
    if (Array.isArray(ids) && ids.length === 0) {
      throw Object.assign(new Error('This email already has an account. Sign in with its password instead.'), { code: 'account_exists' });
    }
    const signedIn = enter(response);
    if (!signedIn) return { needsConfirmation: true };
    await syncNow();
    return { needsConfirmation: false };
  }

  async function signOut(): Promise<void> {
    const bearer = session?.accessToken;
    forget();
    if (bearer) await request('/auth/v1/logout', { method: 'POST', token: bearer }).catch(() => undefined);
  }

  /** Verifies a 6-digit confirmation / OTP code from an email without needing to open the link. */
  async function verifyOtp(email: string, token: string): Promise<void> {
    const cleanToken = token.trim();
    let res: unknown = null;
    try {
      res = await request('/auth/v1/verify', {
        method: 'POST',
        body: { type: 'signup', email: email.trim(), token: cleanToken }
      });
    } catch (e) {
      if ((e as RequestError).unavailable) throw e;
      res = await request('/auth/v1/verify', {
        method: 'POST',
        body: { type: 'email', email: email.trim(), token: cleanToken }
      });
    }
    if (!enter(res)) {
      throw new Error('Verification failed. Invalid or expired confirmation code.');
    }
    await syncNow();
  }

  /** Resends the signup confirmation email / code. */
  async function resendOtp(email: string): Promise<void> {
    await request('/auth/v1/resend', {
      method: 'POST',
      body: { type: 'signup', email: email.trim() }
    });
  }

  /** Sends the email with the code for a new password (also answered for an address without an account). */
  async function requestPasswordReset(email: string): Promise<void> {
    await request('/auth/v1/recover', { method: 'POST', body: { email: email.trim() } });
  }

  // A code works once. When the new password is refused (too weak), the next try goes on from here.
  let recovery: { email: string; data: { access_token?: string } } | null = null;

  /** Sets a new password with the code (or the link) from the email, and signs in. */
  async function resetPassword(email: string, codeOrLink: string, password: string): Promise<void> {
    const address = email.trim();
    if (recovery?.email !== address) {
      const code = parseEmailCode(codeOrLink);
      if (!code) throw new Error('Enter the code from the email, or paste its link.');
      const data = (await request('/auth/v1/verify', {
        method: 'POST', body: { type: 'recovery', ...code, ...('token' in code ? { email: address } : {}) }
      })) as { access_token?: string } | null;
      if (!data?.access_token) throw new Error('This code is wrong or has expired. Ask for a new one.');
      recovery = { email: address, data };
    }
    const { data } = recovery;
    try {
      await request('/auth/v1/user', { method: 'PUT', token: data.access_token, body: { password } });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401 || status === 403) recovery = null;
      throw e;
    }
    recovery = null;
    if (!enter(data)) throw new Error('The password was changed. Sign in with it.');
    await syncNow();
  }

  /**
   * Deletes the account and everything synced with it; what is on this device stays. The password
   * is asked for again, so nobody else holding the phone can do it. `accountRemoved` is false when
   * the database does not have delete_own_account() yet (supabase/schema.sql): then the synced data
   * is deleted and every device signed out, but the email address can still sign in.
   */
  async function deleteAccount(password: string): Promise<{ accountRemoved: boolean }> {
    if (!session) throw new Error('Signed out');
    const { id, email } = session.user;
    const fresh = (await request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } })) as { access_token?: string; user?: { id?: string } } | null;
    const bearer = fresh?.access_token;
    if (!bearer || fresh?.user?.id !== id) throw new Error('Sign-in failed');
    closing = true;
    try {
      await running;
      let accountRemoved = true;
      try {
        await request('/rest/v1/rpc/delete_own_account', { method: 'POST', token: bearer, body: {} });
      } catch (e) {
        if ((e as { status?: number }).status !== 404) throw e;
        accountRemoved = false;
        // Signed out everywhere first: a device that is still signed in would upload its copy again.
        await request('/auth/v1/logout?scope=global', { method: 'POST', token: bearer });
        await request(`/rest/v1/user_data?user_id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', token: bearer });
      }
      forget();
      // Nobody can sign in to a removed account again, so what is here must not be held for it.
      if (accountRemoved) save(OWNER_KEY, null);
      return { accountRemoved };
    } finally {
      closing = false;
    }
  }

  return {
    getStatus: () => status,
    subscribe(listener: (s: CloudStatus) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    signIn, signUp, signOut, verifyOtp, resendOtp, requestPasswordReset, resetPassword, deleteAccount, resolveAccountSwitch, syncNow, schedule
  };
}

