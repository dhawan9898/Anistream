// siteConfig.ts - Where the streaming site lives, changeable without an app release.
//
// The site has moved address before, and an app that only knows the old one cannot load anything
// until a new APK is installed. So the address is also read from a small JSON file in the
// repository (site-config.json: { "host": "https://example.tv", "disabledServers": ["bad.host"] }):
// the last good copy is saved and
// applies at once on the next start, and a fresh one is fetched in the background. Only a plain
// https origin is accepted; anything else leaves the built-in address in use.
import { Capacitor } from '@capacitor/core';
import { DEFAULT_REMOTE_HOST, REMOTE_HOST, setRemoteHost } from './aniCliCore.ts';
import { ExoPlayerPlugin } from '../plugins/exoPlayerPlugin.ts';
import { parseDisabledServers, setDisabledServers } from './serverSwitch.ts';

const CONFIG_URL = 'https://raw.githubusercontent.com/dhawan9898/Anistream/main/site-config.json';
const STORAGE_KEY = 'anistream_site_config';
const REFRESH_MS = 3 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = nums;
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function parseIpv6Hextets(raw: string): number[] | null {
  if (!raw || raw.includes('%')) return null;
  let ip = raw;
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.includes('.')) {
    const tail = ip.slice(lastColon + 1);
    const parts = tail.split('.');
    if (parts.length !== 4) return null;
    const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
    if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;
  const zeros = new Array<string>(8 - left.length - right.length).fill('0');
  const groups = halves.length === 2 ? [...left, ...zeros, ...right] : left;
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const h = parseIpv6Hextets(host);
  if (!h) return true;
  if (h.every(v => v === 0)) return true; // ::
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true; // ::1 and ::0.0.0.0/96
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) return true; // ::ffff:0:0/96
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) return true; // ::ffff:0:0:0/96
  if (h[0] === 0x0064 && h[1] === 0xff9b && ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 1)) return true; // NAT64
  if (h[0] === 0x2002) return true; // 6to4
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8
  return false;
}

/** The origin in `value` when it is a plain public https address on port 443 (no credentials, path or query), else null. */
export function parseSiteHost(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 200) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (url.port !== '' && url.port !== '443') return null;
    if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return null;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host.endsWith('.')) return null;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (isPrivateOrReservedIpv4(host)) return null;
    if (host.includes(':') && isPrivateOrReservedIpv6(host)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

let nativeSyncedHost: string | null = null;
let lastNativeRequestedHost: string | null = null;

function apply(host: string): void {
  if (host !== REMOTE_HOST) {
    setRemoteHost(host);
  }
  // The player resolves next episodes natively, with its own copy of the address.
  if (Capacitor.isNativePlatform() && nativeSyncedHost !== host) {
    nativeSyncedHost = null;
    lastNativeRequestedHost = host;
    ExoPlayerPlugin.setSiteHost({ host })
      .then(() => {
        if (lastNativeRequestedHost === host) nativeSyncedHost = host;
      })
      .catch(() => {
        // Leave nativeSyncedHost cleared so a subsequent apply() retries.
      });
  }
}

/** Applies the saved address, then refreshes it when the saved copy is a few hours old. Never throws. */
export async function loadSiteConfig(url: string = CONFIG_URL, fetchImpl: typeof fetch = fetch): Promise<void> {
  let fetchedAt = 0;
  let savedHost: string | null = null;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as { host?: unknown; fetchedAt?: unknown; disabledServers?: unknown } | null;
    setDisabledServers(parseDisabledServers(saved?.disabledServers));
    const host = parseSiteHost(saved?.host);
    if (host) {
      savedHost = host;
      apply(host);
      const rawFetchedAt = Number(saved?.fetchedAt);
      const now = Date.now();
      fetchedAt = Number.isFinite(rawFetchedAt) && rawFetchedAt <= now ? rawFetchedAt : 0;
    }
  } catch {
    // no saved copy
  }
  if (Date.now() - fetchedAt < REFRESH_MS) return;
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`site config fetch timed out after ${FETCH_TIMEOUT_MS}ms`));
        ctl.abort();
      }, FETCH_TIMEOUT_MS);
    });
    const fetchPromise = Promise.resolve().then(() => fetchImpl(url, { signal: ctl.signal, cache: 'no-store' }));
    fetchPromise.catch(() => undefined);
    const res = await Promise.race([fetchPromise, timeout]);
    if (!res.ok) return;
    const jsonPromise = res.json();
    jsonPromise.catch(() => undefined);
    const body = (await Promise.race([jsonPromise, timeout])) as { host?: unknown; disabledServers?: unknown } | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return;
    const host = parseSiteHost(body.host) ?? savedHost ?? DEFAULT_REMOTE_HOST;
    // Remote kill switch: servers that broke are skipped by every installed app at once.
    const disabledServers = parseDisabledServers(body.disabledServers);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ host, fetchedAt: Date.now(), disabledServers })); } catch { /* storage unavailable */ }
    setDisabledServers(disabledServers);
    apply(host);
  } catch {
    // offline or unreachable: keep what we have
  } finally {
    clearTimeout(timer);
  }
}
