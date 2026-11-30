// sourceStatus.ts - Settings -> Source status: whether each source (a site, a server, an API) has
// been answering lately. Fed by the app's own lookups, kept on the device, last day only.

export type SourceState = 'working' | 'slow' | 'failing' | 'unknown';

export interface SourceStatusRow {
  source: string;
  state: SourceState;
  ok: number;
  failed: number;
  medianMs: number;
  lastAt: number;
}

interface Attempt { ok: boolean; ms: number; at: number }

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP = 12;
const SLOW_MS = 8000;

/** The state that `ok` successes and `failed` failures (with a typical time) amount to. */
export function stateFromCounts(ok: number, failed: number, medianMs: number): SourceState {
  const total = ok + failed;
  if (total === 0) return 'unknown';
  if (ok === 0 && failed >= 2) return 'failing';
  if (total >= 3 && ok / total < 0.3) return 'failing';
  if (ok > 0 && medianMs > SLOW_MS) return 'slow';
  return ok > 0 ? 'working' : 'unknown';
}

function readAll(storageKey: string): Record<string, Attempt[]> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, Attempt[]> : {};
  } catch { return {}; }
}

/** Notes one attempt. Never throws; cancelled lookups should not be recorded by the caller. */
export function recordAttempt(storageKey: string, source: string, ok: boolean, ms: number, now = Date.now()): void {
  if (!source) return;
  try {
    const all = readAll(storageKey);
    const list = (Array.isArray(all[source]) ? all[source] : []).filter(a => now - a.at < DAY_MS);
    list.push({ ok, ms: Math.max(0, Math.round(ms)), at: now });
    all[source] = list.slice(-KEEP);
    localStorage.setItem(storageKey, JSON.stringify(all));
  } catch { /* status is best-effort */ }
}

/** One row per source seen in the last day, failing ones first. */
export function readSourceStatus(storageKey: string, now = Date.now()): SourceStatusRow[] {
  const rank: Record<SourceState, number> = { failing: 0, slow: 1, working: 2, unknown: 3 };
  return Object.entries(readAll(storageKey))
    .map(([source, raw]) => {
      const list = (Array.isArray(raw) ? raw : []).filter(a => a && typeof a.at === 'number' && now - a.at < DAY_MS);
      const ok = list.filter(a => a.ok).length;
      const times = list.filter(a => a.ok).map(a => a.ms).sort((a, b) => a - b);
      const medianMs = times.length ? times[Math.floor(times.length / 2)] : 0;
      return { source, state: stateFromCounts(ok, list.length - ok, medianMs), ok, failed: list.length - ok, medianMs, lastAt: Math.max(0, ...list.map(a => a.at)) };
    })
    .filter(r => r.ok + r.failed > 0)
    .sort((a, b) => rank[a.state] - rank[b.state] || a.source.localeCompare(b.source));
}
