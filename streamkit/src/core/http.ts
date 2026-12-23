// http.ts - The one place network requests go through, so every caller gets
// the same resilience instead of each service rolling its own:
//
//  - a hard timeout per attempt (Promise.race rather than an AbortSignal:
//    the native CapacitorHttp fetch ignores signals), with the timer always
//    cleared so finished requests don't leave timers behind. The body has its
//    own limit: a connection that drops halfway through an answer would
//    otherwise leave the caller (and everyone sharing the request) waiting
//    forever;
//  - retries with exponential backoff + jitter, only for failures that can
//    plausibly succeed on a second try (network errors, timeouts, 408/425/
//    429/5xx) - a 404 or 403 fails fast;
//  - a cap on concurrent requests, so a screen that fans out (genre rails,
//    suggestions) can't flood the upstream site and trip its rate limiting;
//  - for GETs: in-flight de-duplication (two screens asking for the same
//    page share one request) and an optional short-lived response cache.

export class HttpError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(status: number, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
  }
}

export interface RequestPolicy {
  // Per-attempt timeout.
  timeoutMs?: number;
  // Extra attempts after the first one, for retryable failures only.
  retries?: number;
}

export interface CachedGetPolicy extends RequestPolicy {
  // How long a successful response is reused. 0 disables caching (in-flight
  // requests are still shared).
  ttlMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_RETRIES = 2;
const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 5000;
const MAX_CONCURRENT = 6;
const CACHE_MAX_ENTRIES = 150;

// ------------------------------------------------------------ concurrency

let active = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(task: () => T | Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) {
    // The finishing request hands its slot straight over (active stays the same), so a request
    // arriving between the hand-over and the waiter resuming cannot take it too and exceed the cap.
    await new Promise<void>(resolve => waiting.push(resolve));
  } else {
    active++;
  }
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}

// ---------------------------------------------------------------- request

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

function abortError(): Error {
  const err = new Error('The request was cancelled');
  err.name = 'AbortError';
  return err;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function backoffDelay(attempt: number, retryAfter: string | null): number {
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  if (isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, BACKOFF_MAX_MS);
  const exp = Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS);
  return exp / 2 + Math.random() * (exp / 2);
}

/** Rejects after `ms`, aborting `controller` so the connection is released on the web as well. */
function withDeadline<T>(work: Promise<T>, ms: number, url: string, controller: AbortController | null): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Rejected first, so the caller sees a timeout and not the abort it causes.
      reject(new Error(`request timed out after ${ms}ms: ${url}`));
      controller?.abort();
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** A controller that also aborts when the caller's own signal does. */
function linkedController(signal?: AbortSignal | null): { controller: AbortController | null; unlink: () => void } {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  if (!controller || !signal) return { controller, unlink: () => undefined };
  const abort = () => controller.abort();
  if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  return { controller, unlink: () => signal.removeEventListener('abort', abort) };
}

// Aborts the underlying request on the web as well; the native fetch ignores signals. Only the wait
// for the response is timed: the caller reads the body (request() times that too).
export function fetchTimed(url: string, init?: RequestInit, ms = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const { controller } = linkedController(init?.signal);
  return withDeadline(fetch(url, { ...init, signal: controller?.signal }), ms, url, controller);
}

const hasNoBody = (status: number) => status === 204 || status === 205 || status === 304;

/** One attempt, body included: what it returns can be read without touching the network again. */
async function fetchWhole(url: string, init: RequestInit | undefined, ms: number): Promise<Response> {
  const { controller, unlink } = linkedController(init?.signal);
  try {
    const res = await withDeadline(fetch(url, { ...init, signal: controller?.signal }), ms, url, controller);
    if (!res.ok || hasNoBody(res.status)) return res;
    const body = await withDeadline(res.arrayBuffer(), ms, url, controller);
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  } finally {
    unlink();
  }
}

/** What the app is told about a request that failed for good (after its retries). */
export interface RequestFailure { url: string; status?: number; message: string; attempts: number }

let failureListener: ((failure: RequestFailure) => void) | null = null;

/** Lets the app record requests that failed for good (error reporting). One listener; null removes it. */
export function setRequestFailureListener(listener: ((failure: RequestFailure) => void) | null): void {
  failureListener = listener;
}

function notifyFailure(url: string, failure: unknown, attempts: number): void {
  if (!failureListener) return;
  // A request the caller cancelled did not fail.
  if (failure instanceof Error && failure.name === 'AbortError') return;
  try {
    failureListener({
      url,
      status: failure instanceof HttpError ? failure.status : undefined,
      message: failure instanceof Error ? failure.message : String(failure),
      attempts
    });
  } catch { /* a listener must not change the result */ }
}

// Resolves with an ok Response, its body already received, or throws (HttpError for a non-ok status).
export async function request(url: string, init?: RequestInit, policy: RequestPolicy = {}): Promise<Response> {
  const timeoutMs = policy.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = policy.retries ?? DEFAULT_RETRIES;

  const signal = init?.signal;
  for (let attempt = 0; ; attempt++) {
    // A caller that cancelled (screen closed, newer search) gets no further attempts.
    if (signal?.aborted) throw abortError();
    let retryAfter: string | null = null;
    let failure: unknown;
    try {
      const res = await withSlot(() => {
        // Cancelled while waiting for a slot: do not send it.
        if (signal?.aborted) throw abortError();
        return fetchWhole(url, init, timeoutMs);
      });
      if (res.ok) return res;
      failure = new HttpError(res.status, url);
      if (!isRetryableStatus(res.status)) throw failure;
      retryAfter = res.headers.get('Retry-After');
    } catch (err) {
      if (err instanceof HttpError && !isRetryableStatus(err.status)) {
        notifyFailure(url, err, attempt + 1);
        throw err;
      }
      failure = err;
    }
    if (signal?.aborted) throw abortError();
    if (attempt >= retries) {
      notifyFailure(url, failure, attempt + 1);
      throw failure;
    }
    await sleep(backoffDelay(attempt, retryAfter), signal);
  }
}

// ------------------------------------------------------------ cached GETs

interface CacheEntry {
  value: unknown;
  expires: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

function readCache<T>(key: string): T | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expires <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  // Refresh recency so the Map's insertion order works as an LRU.
  cache.delete(key);
  cache.set(key, entry);
  return entry.value as T;
}

function writeCache(key: string, value: unknown, ttlMs: number): void {
  if (ttlMs <= 0) return;
  cache.set(key, { value, expires: Date.now() + ttlMs });
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function cachedGet<T>(
  kind: string,
  url: string,
  init: RequestInit | undefined,
  policy: CachedGetPolicy,
  read: (res: Response) => Promise<T>
): Promise<T> {
  const key = `${kind} ${url}`;
  const hit = readCache<T>(key);
  if (hit !== undefined) return Promise.resolve(hit);
  // A request with its own abort signal is not shared: cancelling it would also fail every other
  // caller that joined it.
  const shareable = !init?.signal;
  const pending = shareable ? inFlight.get(key) : undefined;
  if (pending) return pending as Promise<T>;

  const run = request(url, init, policy)
    .then(read)
    .then(value => {
      writeCache(key, value, policy.ttlMs ?? 0);
      return value;
    })
    .finally(() => { if (inFlight.get(key) === run) inFlight.delete(key); });
  if (shareable) inFlight.set(key, run);
  return run;
}

export function getText(url: string, init?: RequestInit, policy: CachedGetPolicy = {}): Promise<string> {
  return cachedGet('text', url, init, policy, res => res.text());
}

export function getJson<T = any>(url: string, init?: RequestInit, policy: CachedGetPolicy = {}): Promise<T> {
  return cachedGet('json', url, init, policy, res => res.json() as Promise<T>);
}

// Drops cached responses whose URL contains `fragment` (e.g. after the user
// explicitly asks to retry, so they get a fresh answer, not the cached one).
export function invalidateCache(fragment: string): void {
  for (const key of Array.from(cache.keys())) {
    if (key.includes(fragment)) cache.delete(key);
  }
}
