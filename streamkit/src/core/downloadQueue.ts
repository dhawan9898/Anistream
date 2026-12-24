// downloadQueue.ts - The app's side of offline downloads, shared by both apps.
//
// The native side (MediaDownloads) owns the video files, runs two at a time in queue order and keeps
// going when the app is closed. This keeps what the screens need about each download, saved on the
// device, and finds each queued video's stream before handing it over: one at a time, because asking a
// source for a whole season at once is how it starts refusing. What has not been handed over yet is
// remembered, so a queued season carries on after a restart.

export type DownloadState = 'queued' | 'downloading' | 'completed' | 'failed' | 'paused' | 'stopped';
/** Why a download is held up: no network, no Wi-Fi, the storage limit, or a full device. */
export type WaitReason = 'network' | 'wifi' | 'limit' | 'space';

export interface DownloadCaption {
  src: string;
  label: string;
  default?: boolean;
}

export interface NativeDownloadEvent {
  id: string;
  state: DownloadState | 'removing' | 'removed';
  reason?: WaitReason;
  percent: number;
  bytes: number;
  error?: string;
}

export interface QueueRecord {
  id: string;
  state: DownloadState;
  reason?: WaitReason;
  percent: number;
  bytes: number;
  createdAt: number;
  /** Its stream has not been handed to the native side yet. */
  pending?: boolean;
  /** Place among the pending ones; lower goes first. */
  order?: number;
  /** "Download next" was pressed while it was still pending. */
  first?: boolean;
  // How to play it back offline.
  streamUrl: string;
  referer: string;
  headers?: Record<string, string>;
  subtitles: DownloadCaption[];
  error?: string;
  /** Retries of a failed download that reused its saved stream link. */
  attempts?: number;
}

export interface DownloadBridge {
  start(options: { id: string; url: string; referer?: string; headers?: Record<string, string>; maxHeight?: number; subtitles?: DownloadCaption[] }): Promise<{ subtitles: DownloadCaption[] }>;
  remove(options: { id: string }): Promise<void>;
  list(): Promise<{ downloads: NativeDownloadEvent[] }>;
  pause(options: { id: string }): Promise<void>;
  resume(options: { id: string }): Promise<void>;
  prioritize(options: { id: string }): Promise<void>;
  setPaused(options: { paused: boolean }): Promise<void>;
  configure(options: { wifiOnly: boolean; maxBytes: number }): Promise<void>;
  addListener(eventName: 'downloadChanged', listener: (event: NativeDownloadEvent) => void): Promise<unknown>;
}

export interface DownloadSettings {
  wifiOnly: boolean;
  /** Most space downloads may take, in GB; 0 for no limit. */
  limitGb: number;
  pausedAll: boolean;
}

export interface ResolvedDownload<R> {
  url: string;
  referer: string;
  headers?: Record<string, string>;
  subtitles: DownloadCaption[];
  /** App-specific fields to keep with the record (skip ranges and the like). */
  extra?: Partial<R>;
}

export interface QueueOptions<R extends QueueRecord> {
  supported: () => boolean;
  bridge: DownloadBridge;
  store: {
    /** Rejects when the list cannot be read: an empty list means there really are no downloads. */
    all: () => Promise<R[]>;
    put: (record: R) => Promise<unknown>;
    delete: (id: string) => Promise<unknown>;
  };
  /** Finds the stream to save; throws with a message for the viewer when there is none. */
  resolve: (record: R, signal?: AbortSignal) => Promise<ResolvedDownload<R>>;
  quality: () => Promise<number>;
  /** localStorage key of this app's download settings (they belong to the device, so they do not sync). */
  settingsKey: string;
  valid?: (record: unknown) => boolean;
  started?: (record: R) => void;
  failed?: (record: R) => void;
  removed?: (record: R, rest: R[]) => Promise<unknown>;
  online?: () => boolean;
}

const DEFAULT_SETTINGS: DownloadSettings = { wifiOnly: false, limitGb: 0, pausedAll: false };
const GB = 1024 ** 3;

/** The line under a download's name. */
export function downloadStatus(rec: QueueRecord, size: (bytes: number) => string): string {
  const pct = Math.round(rec.percent);
  if (rec.state === 'completed') return size(rec.bytes);
  if (rec.state === 'failed') return rec.error ? `Failed - ${rec.error}` : 'Failed - tap retry';
  if (rec.state === 'paused') return pct > 0 ? `Paused at ${pct}%` : 'Paused';
  if (rec.state === 'queued') return 'Waiting…';
  if (rec.state === 'downloading') return `${pct}%`;
  const why = rec.reason === 'wifi' ? 'waiting for Wi-Fi'
    : rec.reason === 'limit' ? 'storage limit reached'
    : rec.reason === 'space' ? 'not enough free space'
    : 'waiting for a connection';
  return pct > 0 ? `Paused at ${pct}% - ${why}` : `${why.charAt(0).toUpperCase()}${why.slice(1)}`;
}

/** The choices for "Storage Limit" in Settings, in GB. */
export const STORAGE_LIMITS = [{ id: '0', label: 'No limit' }, { id: '2', label: '2 GB' }, { id: '5', label: '5 GB' }, { id: '10', label: '10 GB' }, { id: '20', label: '20 GB' }] as const;

export function createDownloadQueue<R extends QueueRecord>(options: QueueOptions<R>) {
  const { bridge, store } = options;
  const online = options.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);

  let records = new Map<string, R>();
  let snapshot: R[] = [];
  let ready: Promise<void> | null = null;
  /** The saved list has been read: until then, what is in memory is not all there is. */
  let loaded = false;
  let following = false;
  let pumping = false;
  const listeners = new Set<() => void>();
  const waiters = new Map<string, { resolve: () => void; reject: (err: unknown) => void }[]>();
  const resolving = new Map<string, AbortController>();
  const abortResolve = (id: string) => {
    const ctl = resolving.get(id);
    if (!ctl) return;
    resolving.delete(id);
    ctl.abort();
  };

  const publish = () => {
    snapshot = [...records.values()].sort((a, b) => b.createdAt - a.createdAt);
    listeners.forEach(fn => fn());
  };

  const save = (record: R) => {
    records.set(record.id, record);
    publish();
    return store.put(record).catch(() => undefined);
  };

  const settle = (id: string, error?: unknown) => {
    for (const w of waiters.get(id) ?? []) {
      if (error) w.reject(error);
      else w.resolve();
    }
    waiters.delete(id);
  };

  // ---------------------------------------------------------------- settings

  // Kept in memory too, so that a device that cannot store them still follows them until restarted.
  let settings: DownloadSettings | null = null;

  function getSettings(): DownloadSettings {
    if (settings) return settings;
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem(options.settingsKey) || '{}') as Partial<DownloadSettings>;
      settings = {
        wifiOnly: saved.wifiOnly === true,
        limitGb: typeof saved.limitGb === 'number' && saved.limitGb > 0 ? saved.limitGb : 0,
        pausedAll: saved.pausedAll === true
      };
    } catch {
      settings = { ...DEFAULT_SETTINGS };
    }
    return settings;
  }

  function writeSettings(next: DownloadSettings) {
    settings = next;
    try { globalThis.localStorage?.setItem(options.settingsKey, JSON.stringify(next)); } catch { /* storage unavailable */ }
    publish();
  }

  const configureNative = () => {
    const { wifiOnly, limitGb } = getSettings();
    return bridge.configure({ wifiOnly, maxBytes: limitGb * GB }).catch(() => undefined);
  };

  async function setSettings(patch: Partial<Pick<DownloadSettings, 'wifiOnly' | 'limitGb'>>): Promise<void> {
    writeSettings({ ...getSettings(), ...patch });
    if (!options.supported()) return;
    await configureNative();
    // A higher limit may let the waiting ones start again.
    unblock('space');
  }

  // ---------------------------------------------------------------- the pump

  const nextPending = (): R | undefined => [...records.values()]
    .filter(r => r.pending && r.state === 'queued')
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt)[0];

  const orders = () => [...records.values()].filter(r => r.pending).map(r => r.order ?? 0);

  /** Hands pending downloads to the native side, one after another. */
  async function pump(): Promise<void> {
    if (pumping || !options.supported()) return;
    pumping = true;
    try {
      for (let next = nextPending(); next && !getSettings().pausedAll; next = nextPending()) {
        if (!online()) {
          hold('network');
          break;
        }
        await handOver(next.id);
      }
    } finally {
      pumping = false;
    }
  }

  /** Marks every pending download as waiting for something. */
  function hold(reason: WaitReason) {
    for (const rec of [...records.values()]) {
      if (rec.pending && rec.state === 'queued') {
        void save({ ...rec, state: 'stopped', reason });
        settle(rec.id);
      }
    }
  }

  function unblock(reason: WaitReason) {
    for (const rec of [...records.values()]) {
      if (rec.pending && rec.state === 'stopped' && rec.reason === reason) {
        void save({ ...rec, state: 'queued', reason: undefined });
      }
    }
    void pump();
  }

  async function handOver(id: string): Promise<void> {
    const wanted = records.get(id);
    if (!wanted) return;
    let ctl: AbortController | undefined;
    try {
      // A saved link is kept from a failed attempt: the part already downloaded is cached under it.
      let source: ResolvedDownload<R>;
      if (wanted.streamUrl) {
        source = { url: wanted.streamUrl, referer: wanted.referer, headers: wanted.headers, subtitles: [] };
      } else {
        ctl = new AbortController();
        resolving.set(id, ctl);
        try {
          source = await options.resolve(wanted, ctl.signal);
        } finally {
          if (resolving.get(id) === ctl) resolving.delete(id);
        }
      }
      const before = records.get(id);
      // Removed or paused while its stream was being looked up.
      if (!before?.pending || before.state !== 'queued') {
        settle(id);
        return;
      }
      // Saved first: the app can be swiped away while the native side takes it over, and a finished
      // file without its link could not be played.
      await save({
        ...before,
        ...source.extra,
        streamUrl: source.url,
        referer: source.referer,
        headers: source.headers,
        subtitles: before.subtitles.length ? before.subtitles : source.subtitles
      });
      const { subtitles } = await bridge.start({
        id,
        url: source.url,
        referer: source.referer,
        headers: source.headers,
        maxHeight: await options.quality(),
        subtitles: source.subtitles
      });
      // The native events may already have advanced it, or it may be gone.
      const current = records.get(id);
      if (!current) {
        await bridge.remove({ id }).catch(() => undefined);
        settle(id);
        return;
      }
      const paused = current.state === 'paused';
      const started: R = {
        ...current,
        ...source.extra,
        pending: false,
        first: false,
        reason: current.reason,
        streamUrl: source.url,
        referer: source.referer,
        headers: source.headers,
        // Captions saved on an earlier attempt are kept.
        subtitles: subtitles?.length ? subtitles : wanted.subtitles
      };
      await save(started);
      if (paused) await bridge.pause({ id }).catch(() => undefined);
      if (current.first) await bridge.prioritize({ id }).catch(() => undefined);
      options.started?.(started);
      settle(id);
    } catch (err) {
      const current = records.get(id);
      if (!current || ctl?.signal.aborted) {
        settle(id);
        return;
      }
      if (!online()) {
        hold('network');
        return;
      }
      options.failed?.(current);
      // A link that was never taken over is not reused by a retry.
      const unused = !wanted.streamUrl ? { streamUrl: '', subtitles: [] } : {};
      await save({ ...current, ...unused, pending: false, state: 'failed', reason: undefined, error: err instanceof Error ? err.message : String(err) });
      settle(id, err);
      // The device is full: the rest would fail the same way. They wait for space.
      if ((err as { code?: string } | null)?.code === 'NO_SPACE') hold('space');
    }
  }

  // ---------------------------------------------------------------- loading

  function apply(event: NativeDownloadEvent) {
    const rec = records.get(event.id);
    if (!rec || event.state === 'removing' || event.state === 'removed') return;
    // While it waits for a fresh link, the old failed entry underneath says nothing.
    if (rec.pending && event.state === 'failed') return;
    const changed = rec.state !== event.state || rec.reason !== event.reason;
    const next: R = {
      ...rec,
      state: event.state,
      reason: event.reason,
      percent: event.state === 'completed' ? 100 : event.state === 'failed' && event.percent >= 99 ? 0 : event.percent,
      bytes: event.bytes,
      error: event.error ?? rec.error
    };
    records.set(rec.id, next);
    if (changed) void store.put(next).catch(() => undefined);
    publish();
  }

  /**
   * Loads saved downloads and starts following the native side. Safe to call repeatedly. When the
   * saved list cannot be read, nothing is compared or removed, and the next call tries again.
   */
  function init(): Promise<void> {
    if (ready) return ready;
    ready = load().then(ok => { if (!ok) ready = null; });
    return ready;
  }

  async function load(): Promise<boolean> {
    let stored: R[];
    try {
      stored = await store.all();
    } catch (err) {
      console.warn('[downloads] the saved list cannot be read:', err);
      return false;
    }
    // What was added while the list could not be read is newer than what it says.
    const added = new Set(records.keys());
    const saved = stored.filter(r => !added.has(r.id) && (!options.valid || options.valid(r)));
    records = new Map([...saved.map(r => [r.id, r] as const), ...records]);
    loaded = true;
    publish();
    if (!options.supported()) return true;
    try {
      if (!following) {
        await bridge.addListener('downloadChanged', apply);
        following = true;
      }
      await configureNative();
      const { downloads } = await bridge.list();
      const native = new Map(downloads.map(d => [d.id, d]));
      for (const id of added) {
        const found = native.get(id);
        if (found && !records.get(id)?.pending) apply(found);
      }
      for (const rec of saved) {
        const found = native.get(rec.id);
        if (rec.pending) {
          // Handed over just before the app closed.
          if (found && found.state !== 'failed' && rec.streamUrl) {
            records.set(rec.id, { ...rec, pending: false });
            apply(found);
          } else {
            // What it waited for is looked at afresh, and a link nothing was downloaded with may be old.
            records.set(rec.id, {
              ...rec,
              ...(rec.attempts ? {} : { streamUrl: '', subtitles: [] }),
              state: rec.state === 'paused' ? 'paused' : 'queued',
              reason: undefined
            });
          }
        } else if (found) {
          apply(found);
        } else if (rec.state !== 'completed' && rec.state !== 'failed') {
          // Unfinished with nothing behind it natively (e.g. app data cleared mid-way).
          records.delete(rec.id);
          void store.delete(rec.id).catch(() => undefined);
        }
      }
      // Files without metadata can't be shown or played: free them.
      for (const n of downloads) if (!records.has(n.id)) bridge.remove({ id: n.id }).catch(() => undefined);
      publish();
      globalThis.addEventListener?.('online', () => unblock('network'));
      void pump();
    } catch (err) {
      console.warn('[downloads] native side unavailable:', err);
    }
    return true;
  }

  // ---------------------------------------------------------------- actions

  /**
   * Queues downloads. Ones already done or on their way are left alone. A single tap (`front`) is
   * looked up before a season already waiting. One the app queues by itself (`auto`) never lifts a
   * pause. The returned promises settle once each was handed over (or failed).
   */
  async function add(wanted: R[], { front = false, auto = false } = {}): Promise<Promise<void>[]> {
    await init();
    const handedOver: Promise<void>[] = [];
    let order = front ? Math.min(0, ...orders()) - wanted.length : Math.max(0, ...orders()) + 1;
    const added: string[] = [];
    const heldByPause = auto && getSettings().pausedAll;
    for (const fresh of wanted) {
      const existing = records.get(fresh.id);
      if (existing && existing.state !== 'failed') continue;
      // A failed download is retried once on the same link, if it failed early: after that, or near
      // the end, the link has probably expired or is broken.
      const reuse = !!existing?.streamUrl && existing.percent < 90 && (existing.attempts ?? 0) < 1;
      if (existing && !reuse) await bridge.remove({ id: fresh.id }).catch(() => undefined);
      const record: R = reuse
        ? { ...existing, state: 'queued', reason: undefined, error: undefined, pending: true, order: order++, attempts: (existing.attempts ?? 0) + 1 }
        : { ...fresh, state: 'queued', pending: true, order: order++, percent: 0, bytes: 0, streamUrl: '', referer: '', subtitles: [], attempts: 0, createdAt: existing?.createdAt ?? fresh.createdAt };
      added.push(record.id);
      if (heldByPause) {
        await save({ ...record, state: 'paused' });
        continue;
      }
      handedOver.push(new Promise<void>((resolve, reject) => {
        waiters.set(record.id, [...(waiters.get(record.id) ?? []), { resolve, reject }]);
      }));
      await save(record);
    }
    // Asking for a download under "pause all" starts that one; the others stay paused.
    if (added.length && !auto && getSettings().pausedAll) {
      await liftPauseAll(new Set(added));
      await bridge.resume({ id: added[0] }).catch(() => undefined);
    }
    void pump();
    return handedOver;
  }

  /** Queues one download and resolves once it was handed over; rejects when it cannot be downloaded. */
  async function start(record: R, { auto = false } = {}): Promise<void> {
    const [handedOver] = await add([record], { front: !auto, auto });
    await handedOver;
  }

  /** Turns "pause all" into a pause on each unfinished download except `except`. */
  async function liftPauseAll(except: Set<string>): Promise<void> {
    writeSettings({ ...getSettings(), pausedAll: false });
    for (const rec of [...records.values()]) {
      if (except.has(rec.id) || rec.state === 'completed' || rec.state === 'failed') continue;
      await save({ ...rec, state: 'paused', reason: undefined });
      if (!rec.pending) await bridge.pause({ id: rec.id }).catch(() => undefined);
    }
  }

  async function remove(id: string): Promise<void> {
    await init();
    const rec = records.get(id);
    records.delete(id);
    abortResolve(id);
    publish();
    settle(id);
    await store.delete(id).catch(() => undefined);
    if (options.supported()) await bridge.remove({ id }).catch(() => undefined);
    // Without the whole list, what else needs what it shared is not known.
    if (rec && loaded) await options.removed?.(rec, [...records.values()]);
    // Space was freed.
    unblock('space');
  }

  async function removeAll(): Promise<void> {
    await init();
    // Pending ones first, so that the pump does not hand them over meanwhile.
    const ids = [...records.values()].sort((a, b) => Number(!!b.pending) - Number(!!a.pending)).map(r => r.id);
    for (const id of ids) await remove(id);
  }

  async function pause(id: string): Promise<void> {
    const rec = records.get(id);
    if (!rec || rec.state === 'completed' || rec.state === 'failed') return;
    if (rec.pending) abortResolve(id);
    await save({ ...rec, state: 'paused', reason: undefined });
    if (rec.pending) settle(id);
    else await bridge.pause({ id }).catch(() => undefined);
  }

  async function resume(id: string): Promise<void> {
    const rec = records.get(id);
    if (!rec) return;
    if (getSettings().pausedAll) await liftPauseAll(new Set([id]));
    await save({ ...rec, state: 'queued', reason: undefined });
    // Also for a pending one: the native side may still be pausing everything.
    await bridge.resume({ id }).catch(() => undefined);
    void pump();
  }

  /** Moves a download to the front of the queue. */
  async function downloadNext(id: string): Promise<void> {
    const rec = records.get(id);
    if (!rec) return;
    if (rec.pending) await save({ ...rec, order: Math.min(0, ...orders()) - 1, first: true });
    else await bridge.prioritize({ id }).catch(() => undefined);
  }

  async function pauseAll(paused: boolean): Promise<void> {
    writeSettings({ ...getSettings(), pausedAll: paused });
    await bridge.setPaused({ paused }).catch(() => undefined);
    for (const rec of [...records.values()]) {
      if (!rec.pending) continue;
      if (paused) {
        abortResolve(rec.id);
        void save({ ...rec, state: 'paused', reason: undefined });
        settle(rec.id);
      } else if (rec.state === 'paused' || rec.state === 'stopped') {
        void save({ ...rec, state: 'queued', reason: undefined });
      }
    }
    if (!paused) void pump();
  }

  return {
    init,
    subscribe: (fn: () => void): (() => void) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    snapshot: (): R[] => snapshot,
    get: (id: string): R | undefined => records.get(id),
    add,
    start,
    remove,
    removeAll,
    pause,
    resume,
    downloadNext,
    pauseAll,
    getSettings,
    setSettings
  };
}
