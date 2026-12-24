// errorReporter.ts - Sends what goes wrong in the app to the app_errors table (supabase/errors.sql),
// so failures seen on the phones can be looked at and fixed: crashes, screen errors, provider and
// playback failures, failed requests and sync problems.
//
// Reporting must never make things worse, so:
// - nothing here throws or awaits in the caller: reportError() only queues;
// - the same error is sent once per app session (later sightings are counted, not resent) and a
//   session sends at most MAX_PER_SESSION reports;
// - reports wait in storage while offline and go out on the next start;
// - URLs lose their query string (API keys, tokens) and messages are capped in length;
// - they say what failed, not who was watching what: no account, no titles, and links are cut down to
//   the site and the kind of page (anonymous());
// - the viewer can turn them off in Settings, which also discards the ones that wait;
// - it is a no-op until configureErrorReporter() is called with a project, so tests and unconfigured
//   builds send nothing.
//
// The same file is used by AniStream and CineStream.

export type ErrorKind =
  | 'crash' | 'error' | 'render' | 'provider' | 'source' | 'playback' | 'network' | 'sync' | 'image' | 'download' | 'update';

export interface ErrorReporterConfig {
  app: string;
  url?: string;
  anonKey?: string;
  version: string;
  /** Short description of the device and platform. */
  device: string;
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** Addresses that are the viewer's own business (their server's), blanked wherever they appear. */
  privateHosts?: () => string[];
}

interface Report {
  occurred_at: string;
  app: string;
  app_version: string;
  device: string;
  session_id: string;
  kind: ErrorKind;
  message: string;
  stack?: string;
  context?: Record<string, unknown>;
  fingerprint: string;
  occurrences: number;
}

const MAX_PER_SESSION = 150;
const MAX_QUEUED = 60;
const FLUSH_DELAY_MS = 5_000;
const SEND_TIMEOUT_MS = 10_000;
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;
const KEEPALIVE_MAX_BYTES = 55 * 1024;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

let config: ErrorReporterConfig | null = null;
let queue: Report[] = [];
const seen = new Map<string, Report>();
let sentThisSession = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let retryDelay = RETRY_MIN_MS;
const sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const QUEUE_KEY = () => `${config?.app ?? 'app'}_error_queue`;

/** Removes query strings and fragments from every URL in a text (keys and tokens live there). */
export function scrubUrls(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#"'<>]+|(?:^|[\s"'`(:=[])\/[^\s?#"'<>]*)[?#][^\s"'<>)\]]*/gi, '$1');
}

// What names the title in the details callers pass along.
const IDENTIFYING = /^(title|id|animeId|season|episode|episodeId|showId|name|query|slug|animeTitle|showName|rawStreamUrl)$/i;

/**
 * A text without what was being watched: links and "site/path" keep the site and the plain words of
 * the path ("/3/tv/#/season/#"), and the titles in question are blanked.
 */
export function anonymous(text: string, titles: string[] = []): string {
  let out = scrubUrls(text).replace(/((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?)(\/[^\s"'<>()|,]*)/gi, (whole: string, site: string, path: string, offset: number, all: string) => (
    // The app's own files, in a stack trace, stay readable.
    /\.(js|ts|tsx|java|kt)(:\d+)*$/.test(path) || /[\w$]/.test(all[offset - 1] ?? '') ? whole
      : site + path.split('/').map((part, i) => (!part || /^[a-z]{1,12}$/i.test(part) || (i === 1 && /^v?\d$/i.test(part)) ? part : '#')).join('/')
  ));
  for (const title of titles) if (title.length > 2) out = out.split(title).join('[title]');
  for (const host of config?.privateHosts?.() ?? []) if (host) out = out.split(host).join('[server]');
  return out;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Same error, same fingerprint: digits, ids and URLs are blurred so variants group together. */
export function fingerprintOf(kind: string, message: string, stack?: string): string {
  const normal = message
    .replace(/https?:\/\/([^/\s]+)[^\s]*/g, '$1')
    .replace(/\b[0-9a-f]{8,}\b/gi, '#')
    .replace(/\d+/g, '#')
    .slice(0, 300);
  const frame = (stack ?? '').split('\n').map(l => l.trim()).find(l => /^at\s|@/.test(l))?.replace(/:\d+:\d+\)?$/, '') ?? '';
  let h = 5381;
  for (const ch of `${kind}|${normal}|${frame}`) h = ((h << 5) + h + ch.charCodeAt(0)) | 0;
  return `${kind}:${(h >>> 0).toString(36)}`;
}

function describe(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) return { message: `${error.name !== 'Error' ? `${error.name}: ` : ''}${error.message}`, stack: error.stack };
  if (typeof error === 'string') return { message: error };
  try { return { message: JSON.stringify(error) ?? String(error) }; } catch { return { message: String(error) }; }
}

function sanitize(value: unknown, titles: string[], depth = 0): unknown {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return clip(anonymous(value, titles), 500);
  if (depth > 3) return '…';
  if (Array.isArray(value)) return value.slice(0, 30).map(v => sanitize(v, titles, depth + 1));
  if (value instanceof Error) return anonymous(describe(value).message, titles);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (UNSAFE_KEYS.has(k) || IDENTIFYING.test(k)) continue;
      out[k] = /token|password|secret|authorization|apikey|cookie/i.test(k) ? '[removed]' : sanitize(v, titles, depth + 1);
    }
    return out;
  }
  return String(value);
}

function persist(): void {
  try {
    const s = config?.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (queue.length) s?.setItem(QUEUE_KEY(), JSON.stringify(queue.slice(-MAX_QUEUED))); else s?.removeItem(QUEUE_KEY());
  } catch { /* storage full or unavailable: the queue lives in memory only */ }
}

function scheduleFlush(delay = FLUSH_DELAY_MS): void {
  if (!config || flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; void flush(); }, delay);
}

const OFF_KEY = 'streamkit:error-reports-off';

/** Settings: whether problems are reported. On unless the viewer turned it off. */
export function errorReportsOn(): boolean {
  try { return (config?.storage ?? localStorage).getItem(OFF_KEY) !== '1'; } catch { return true; }
}

export function setErrorReportsOn(on: boolean): void {
  try {
    const s = config?.storage ?? localStorage;
    if (on) s.removeItem(OFF_KEY); else s.setItem(OFF_KEY, '1');
  } catch { /* storage unavailable */ }
  if (!on) { queue = []; persist(); }
}

function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).byteLength;
  return text.length * 3;
}

/** Sends what is queued. Called on a timer and when the app goes to the background. */
export async function flush(keepalive = false): Promise<void> {
  const c = config;
  if (!c || flushing || queue.length === 0 || !errorReportsOn()) return;
  const base = (c.url ?? '').replace(/\/+$/, '');
  if (!/^https:\/\//.test(base) || (c.anonKey ?? '').length < 20) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  flushing = true;
  let sent = false;
  const batch = queue.slice(0, 25);
  // The server takes a bulk insert only when every row has the same keys.
  const serialize = (rows: Report[]) => JSON.stringify(rows.map(r => ({ ...r, stack: r.stack ?? null, context: r.context ?? null })));
  let body = serialize(batch);
  let useKeepalive = keepalive;
  if (useKeepalive) {
    while (batch.length > 1 && utf8Bytes(body) > KEEPALIVE_MAX_BYTES) {
      batch.pop();
      body = serialize(batch);
    }
    if (utf8Bytes(body) > KEEPALIVE_MAX_BYTES) useKeepalive = false;
  }
  // Sent, or refused for good (a 4xx other than 401/408/429): either way a row leaves the queue,
  // so one bad report cannot block the rest forever.
  const refused = (status: number) => status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
  const post = async (payload: string, alive: boolean): Promise<Response> => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Raced as well as aborted: CapacitorHttp (Android) ignores the signal.
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error('timeout')); ctl.abort(); }, SEND_TIMEOUT_MS); });
    return Promise.race([timeout, (c.fetchImpl ?? fetch)(`${base}/rest/v1/app_errors`, {
      method: 'POST',
      headers: {
        apikey: c.anonKey!,
        Authorization: `Bearer ${c.anonKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: payload,
      signal: ctl.signal,
      keepalive: alive
    })]).finally(() => clearTimeout(timer));
  };
  const drop = (rows: Report[]) => {
    const gone = new Set(rows);
    queue = queue.filter(item => !gone.has(item));
    persist();
    sent = true;
  };
  try {
    const res = await post(body, useKeepalive);
    if (refused(res.status) && batch.length > 1) {
      // One row the server does not accept fails the whole insert: send them one by one.
      for (const row of batch) {
        const one = await post(serialize([row]), false);
        if (!one.ok && !refused(one.status)) break;
        drop([row]);
      }
    } else if (res.ok || refused(res.status)) {
      drop(batch);
    }
  } catch {
    // offline or the server is down: keep them for later
  } finally {
    flushing = false;
    // Asks less and less often while the server is away.
    retryDelay = sent ? RETRY_MIN_MS : Math.min(retryDelay * 2, RETRY_MAX_MS);
    if (queue.length) scheduleFlush(retryDelay);
  }
}

/**
 * Records a failure. `context` says what was being done (provider, URL...); titles, query strings and
 * secrets are taken out before it leaves the device. Never throws.
 */
export function reportError(kind: ErrorKind, error: unknown, context?: Record<string, unknown>): void {
  try {
    const { message: raw, stack } = describe(error);
    const message = clip(scrubUrls(raw || 'Unknown error'), 2000);
    rememberProblem(kind, message);
    if (!config || !errorReportsOn()) return;
    const titles = [context?.title, context?.name, context?.animeTitle, context?.showName].filter((t): t is string => typeof t === 'string');
    const sent = anonymous(message, titles);
    const fingerprint = fingerprintOf(kind, sent, stack);
    const earlier = seen.get(fingerprint);
    if (earlier) {
      // Already reported this session: count it. Still queued -> the count goes with it.
      earlier.occurrences = Math.min(earlier.occurrences + 1, 100000);
      if (queue.includes(earlier)) persist();
      return;
    }
    if (sentThisSession >= MAX_PER_SESSION) return;
    sentThisSession++;
    const report: Report = {
      occurred_at: new Date().toISOString(),
      app: config.app,
      app_version: config.version,
      device: clip(config.device, 200),
      session_id: sessionId,
      kind,
      message: sent,
      stack: stack ? clip(anonymous(stack, titles), 20000) : undefined,
      context: context ? (sanitize(context, titles) as Record<string, unknown>) : undefined,
      fingerprint,
      occurrences: 1
    };
    seen.set(fingerprint, report);
    queue.push(report);
    if (queue.length > MAX_QUEUED) queue.splice(0, queue.length - MAX_QUEUED);
    persist();
    scheduleFlush(kind === 'crash' ? 1_000 : FLUSH_DELAY_MS);
  } catch {
    // reporting must never break the app
  }
}

// ---- Settings -> Recent problems: the last few failures, kept on the device only (already cleaned
// of links and secrets like the reports), so the viewer can see what went wrong without logs.
const RECENT_KEY = 'streamkit:recent-problems';
const RECENT_MAX = 20;

export interface RecentProblem { at: string; kind: string; message: string; count: number }

function rememberProblem(kind: string, message: string): void {
  try {
    const list = recentProblems();
    const same = list.find(p => p.kind === kind && p.message === message);
    if (same) { same.count += 1; same.at = new Date().toISOString(); }
    else list.unshift({ at: new Date().toISOString(), kind, message: clip(message, 300), count: 1 });
    list.sort((a, b) => b.at.localeCompare(a.at));
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
  } catch { /* best-effort */ }
}

/** Newest first. Never throws. */
export function recentProblems(): RecentProblem[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((p): p is RecentProblem => !!p && typeof p.at === 'string' && typeof p.message === 'string' && typeof p.kind === 'string')
        .map(p => ({ ...p, count: typeof p.count === 'number' ? p.count : 1 }))
      : [];
  } catch { return []; }
}

export function clearRecentProblems(): void {
  try { localStorage.removeItem(RECENT_KEY); } catch { /* blocked */ }
}

/** Starts reporting: restores reports left from an earlier run and sends them. */
export function configureErrorReporter(next: ErrorReporterConfig): void {
  config = next;
  try {
    const s = next.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const saved = JSON.parse(s?.getItem(QUEUE_KEY()) || '[]') as Report[];
    // Reports an earlier app version left behind are cleaned like new ones.
    if (Array.isArray(saved)) {
      const kept = saved.filter(r => r && typeof r.message === 'string').map(r => {
        const titles = typeof r.context?.title === 'string' ? [r.context.title] : [];
        return { ...r, message: anonymous(r.message, titles), stack: r.stack && anonymous(r.stack, titles), context: r.context && (sanitize(r.context, titles) as Record<string, unknown>) };
      });
      queue = [...kept, ...queue].slice(-MAX_QUEUED);
    }
    if (!errorReportsOn()) { queue = []; persist(); }
  } catch { /* nothing saved */ }
  if (queue.length) scheduleFlush(3_000);
}

/** Catches what nothing else catches: uncaught errors and unhandled promise rejections. */
export function installGlobalErrorHandlers(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('error', e => {
    // A resource that failed to load (an <img>) is not a script error.
    if (!(e instanceof ErrorEvent)) return;
    reportError('error', e.error ?? e.message, { source: e.filename ? scrubUrls(e.filename) : undefined, line: e.lineno, column: e.colno });
  });
  window.addEventListener('unhandledrejection', e => {
    const reason = (e as PromiseRejectionEvent).reason;
    // Cancelled requests are not failures.
    if (reason instanceof Error && reason.name === 'AbortError') return;
    reportError('error', reason, { unhandledRejection: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush(true);
  });
  // Android: the page never counts as hidden (KeepAliveWebView); the app says when it is.
  window.addEventListener('streamkit:pause', () => void flush(true));
}

/** For tests. */
export function _resetErrorReporterForTests(): void {
  config = null;
  queue = [];
  seen.clear();
  sentThisSession = 0;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  flushing = false;
  retryDelay = RETRY_MIN_MS;
}
