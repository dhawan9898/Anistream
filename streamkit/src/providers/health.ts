// health.ts - Remembers which providers keep failing so they sit out for a
// while instead of slowing every lookup, plus which provider last worked for
// a title so it can be tried first next time. Both survive restarts.

interface Health { fails: number; until: number }

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ProviderHealthOptions {
  storageKey: string;
  failsBeforeCooldown?: number;
  cooldownMs?: number;
  store?: KeyValueStore;
  now?: () => number;
}

function defaultStore(): KeyValueStore | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

export class ProviderHealth {
  private readonly health: Map<string, Health>;
  private readonly store: KeyValueStore | undefined;
  private readonly failsBeforeCooldown: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  private readonly opts: ProviderHealthOptions;

  constructor(opts: ProviderHealthOptions) {
    this.opts = opts;
    this.store = opts.store ?? defaultStore();
    this.failsBeforeCooldown = opts.failsBeforeCooldown ?? 3;
    this.cooldownMs = opts.cooldownMs ?? 10 * 60 * 1000;
    this.now = opts.now ?? Date.now;
    this.health = readJsonMap<Health>(this.store, opts.storageKey);
  }

  getRemainingCooldownMs(id: string): number {
    const until = this.health.get(id)?.until ?? 0;
    return until > 0 ? Math.max(0, until - this.now()) : 0;
  }

  isCoolingDown(id: string): boolean {
    return this.getRemainingCooldownMs(id) > 0;
  }

  /** One success brings a provider straight back; repeated failures bench it. */
  record(id: string, ok: boolean): void {
    const now = this.now();
    const h = this.health.get(id) ?? { fails: 0, until: 0 };
    if (ok) {
      if (h.fails === 0 && h.until === 0) return;
      this.health.set(id, { fails: 0, until: 0 });
    } else {
      // Half-open recovery: once cooldown expires, reset prior fail count so one hiccup does not instantly re-bench.
      const baseFails = h.until > 0 && h.until <= now ? 0 : h.fails;
      const fails = baseFails + 1;
      this.health.set(id, { fails, until: fails >= this.failsBeforeCooldown ? now + this.cooldownMs : 0 });
    }
    writeJson(this.store, this.opts.storageKey, mapToObject(this.health));
  }

  reset(id?: string): void {
    if (id !== undefined) {
      if (!this.health.delete(id)) return;
    } else {
      if (this.health.size === 0) return;
      this.health.clear();
    }
    writeJson(this.store, this.opts.storageKey, mapToObject(this.health));
  }

  /** Returns non-cooling-down items first (preserving order), then cooling-down items by soonest expiry. */
  sortByHealth<T>(items: readonly T[], getId: (item: T) => string): T[] {
    const now = this.now();
    const healthy: T[] = [];
    const cooling: Array<{ item: T; until: number; idx: number }> = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const until = this.health.get(getId(item))?.until ?? 0;
      if (until > now) cooling.push({ item, until, idx: i });
      else healthy.push(item);
    }
    cooling.sort((a, b) => a.until - b.until || a.idx - b.idx);
    return [...healthy, ...cooling.map(c => c.item)];
  }
}

export class LastGoodStore {
  private readonly map: Map<string, string>;
  private readonly store: KeyValueStore | undefined;
  private readonly storageKey: string;
  private readonly max: number;

  constructor(storageKey: string, max = 300, store?: KeyValueStore) {
    this.storageKey = storageKey;
    this.max = max;
    this.store = store ?? defaultStore();
    this.map = readJsonMap<string>(this.store, storageKey);
  }

  get(key: string): string | undefined {
    return this.map.get(key);
  }

  remember(key: string, providerId: string | undefined): void {
    if (!providerId) return;
    if (this.map.get(key) === providerId) {
      let lastKey: string | undefined;
      for (const k of this.map.keys()) lastKey = k;
      if (lastKey === key) return;
    }
    this.map.delete(key); // re-insert so the newest entry is last
    this.map.set(key, providerId);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
    writeJson(this.store, this.storageKey, mapToObject(this.map));
  }

  clear(): void {
    this.map.clear();
    writeJson(this.store, this.storageKey, mapToObject(this.map));
  }
}

// Both stores serialize to a plain JSON object. A stored "null", array or number (an interrupted or
// foreign write) is ignored so lookups never throw a TypeError on start.
function readJsonMap<V>(store: KeyValueStore | undefined, key: string): Map<string, V> {
  const out = new Map<string, V>();
  try {
    const raw = store?.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, V>)) {
        out.set(k, v);
      }
    }
  } catch { /* storage unavailable or corrupted */ }
  return out;
}

function mapToObject<V>(map: Map<string, V>): Record<string, V> {
  const out: Record<string, V> = Object.create(null);
  for (const [k, v] of map) out[k] = v;
  return out;
}

function writeJson(store: KeyValueStore | undefined, key: string, value: unknown): void {
  try { store?.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}
