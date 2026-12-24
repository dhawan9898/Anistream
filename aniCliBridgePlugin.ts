// aniCliBridgePlugin.ts - Vite dev plugin bridging stream resolution & streaming proxy.
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { pipeline } from 'node:stream';
import { URL } from 'node:url';
import { parseHTML } from 'linkedom';

const DEFAULT_HOST = 'https://hianime.at';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 10_000;
const PROXY_DEADLINE_MS = 25_000;
const MAX_M3U8_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const STREAM_CACHE_TTL_MS = 3 * 60 * 1000;
const STREAM_CACHE_MAX = 64;

interface SiteConfig {
  host: string;
  disabledServers: string[];
}

function parseHttpsOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 200) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return null;
    if (!isPublicHostname(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function parseDisabledServers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const labelRe = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
  return value
    .filter((h): h is string => typeof h === 'string' && h.length <= 100 && labelRe.test(h))
    .map(h => h.toLowerCase())
    .slice(0, 50);
}

function readSiteConfig(): SiteConfig {
  try {
    const raw = JSON.parse(readFileSync(new URL('./site-config.json', import.meta.url), 'utf8')) as {
      host?: unknown;
      disabledServers?: unknown;
    };
    return {
      host: parseHttpsOrigin(raw?.host) ?? DEFAULT_HOST,
      disabledServers: parseDisabledServers(raw?.disabledServers)
    };
  } catch {
    return { host: DEFAULT_HOST, disabledServers: [] };
  }
}

function isServerDisabled(host: string, disabled: string[]): boolean {
  const h = host.toLowerCase();
  return disabled.some(d => h === d || h.endsWith(`.${d}`));
}

function decryptToken(enc: string): string {
  try {
    const base64 = enc.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4;
    const fullBase64 = pad ? base64 + '='.repeat(4 - pad) : base64;
    const encryptedBuf = Buffer.from(fullBase64, 'base64');

    const keyStr = 'i?LMTAx0Q6,:}50U';
    const keyBuf = Buffer.alloc(32);
    keyBuf.write(keyStr);

    const ivBuf = Buffer.from("W0;27ToaUpl_P%'c");

    const decipher = crypto.createDecipheriv('aes-256-cbc', keyBuf, ivBuf);
    let decrypted = decipher.update(encryptedBuf, undefined, 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return '';
  }
}

// ---- SSRF & DNS-rebinding guards -----------------------------------------------------------------

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function expandIPv6(addr: string): number[] | null {
  const clean = addr.toLowerCase().split('%')[0];
  // Handle trailing dotted-quad (e.g. ::ffff:127.0.0.1)
  const v4Match = clean.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  let work = clean;
  if (v4Match) {
    const octets = v4Match[2].split('.').map(Number);
    if (octets.length !== 4 || octets.some(o => o < 0 || o > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${v4Match[1]}${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const full = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (full.length !== 8) return null;
  const nums = full.map(h => parseInt(h, 16));
  if (nums.some(n => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

function isPrivateIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return true;
  const allZero = g.every(x => x === 0);
  if (allZero) return true; // ::
  if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return true; // ::1
  // IPv4-compatible (::a.b.c.d, normalized e.g. ::7f00:1)
  if (g.slice(0, 6).every(x => x === 0)) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isPrivateIPv4(v4);
  }
  // IPv4-mapped (::ffff:a.b.c.d)
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isPrivateIPv4(v4);
  }
  // Discard prefix 100::/64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // NAT64 well-known 64:ff9b::/96
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0)) return true;
  // 6to4 2002::/16
  if (g[0] === 0x2002) return true;
  // Unique-local fc00::/7
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10, site-local fec0::/10
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

function isPublicIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !isPrivateIPv4(address);
  if (family === 6) return !isPrivateIPv6(address);
  return false;
}

function isPublicHostname(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  if (net.isIP(host)) return isPublicIp(host);
  return true;
}

function isPublicHttpUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  return isPublicHostname(url.hostname);
}

// Custom DNS lookup passed to http/https.request to block DNS rebinding at connect time.
const safeLookup: NonNullable<https.RequestOptions['lookup']> = (hostname, options, callback) => {
  const cb = (typeof options === 'function' ? options : callback) as (
    err: NodeJS.ErrnoException | null,
    address: string | dns.LookupAddress[],
    family?: number
  ) => void;
  const opts = typeof options === 'object' && options !== null ? options : {};
  const wantAll = Boolean((opts as dns.LookupAllOptions).all);
  if (net.isIP(hostname)) {
    if (!isPublicIp(hostname)) {
      cb(new Error('Refusing private IP target'), '', 4);
      return;
    }
    const family = net.isIP(hostname);
    if (wantAll) {
      cb(null, [{ address: hostname, family }]);
    } else {
      cb(null, hostname, family);
    }
    return;
  }
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) {
      cb(err, '', 4);
      return;
    }
    if (!addresses.length || addresses.some(a => !isPublicIp(a.address))) {
      cb(new Error('Refusing non-public resolved address'), '', 4);
      return;
    }
    if (wantAll) {
      cb(null, addresses);
    } else {
      cb(null, addresses[0].address, addresses[0].family);
    }
  });
};

async function assertPublicTarget(urlStr: string): Promise<URL> {
  const url = new URL(urlStr);
  if (!isPublicHttpUrl(url)) throw new Error('Blocked non-public URL');
  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  if (!net.isIP(bareHost)) {
    const addrs = await dns.promises.lookup(bareHost, { all: true });
    if (!addrs.length || addrs.some(a => !isPublicIp(a.address))) {
      throw new Error('Blocked non-public resolved host');
    }
  }
  return url;
}

async function safeFetch(urlStr: string, headers: Record<string, string>, callerSignal?: AbortSignal): Promise<Response> {
  let current = urlStr;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicTarget(current);
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    const res = await fetch(current, { headers, redirect: 'manual', signal });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      res.body?.cancel().catch(() => undefined);
      if (!location) throw new Error(`Redirect without location (${res.status})`);
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects');
}

function sanitizeReferer(raw: string | null, fallback: string): string {
  if (!raw || /[\r\n\0]/.test(raw)) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    if (!isPublicHostname(parsed.hostname)) return fallback;
    return parsed.origin + '/';
  } catch {
    return fallback;
  }
}

function setDevCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (!origin) return;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    const isLan = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (isLocal || isLan)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  } catch {
    // ignore malformed Origin
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
}

// ---- Inline payload & subtitle parsing -----------------------------------------------------------

interface InlinePayload {
  src?: string;
  backup_src?: string;
  subtitles?: Array<{ file?: string; src?: string; label?: string; lang?: string; kind?: string; default?: boolean }>;
  skip?: { intro?: unknown; outro?: unknown };
  sprite_vtt?: string;
}

function parseInlinePayload(html: string): InlinePayload | null {
  const match = html.match(/window\.__P\s*=\s*(["'])([^"']+)\1/);
  if (!match) return null;
  try {
    const clean = match[2].replace(/-/g, '+').replace(/_/g, '/');
    const pad = clean.length % 4;
    const full = pad ? clean + '='.repeat(4 - pad) : clean;
    const raw = Buffer.from(full, 'base64');
    const key = Buffer.from('otaku-embed-v1', 'utf8');
    const decoded = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      decoded[i] = raw[i] ^ key[i % key.length];
    }
    return JSON.parse(new TextDecoder('utf-8').decode(decoded)) as InlinePayload;
  } catch {
    return null;
  }
}

function toAbsUrl(candidate: string | undefined, base: string): string | undefined {
  if (!candidate || typeof candidate !== 'string') return undefined;
  try {
    const abs = new URL(candidate, base).toString();
    return /^https?:\/\//i.test(abs) ? abs : undefined;
  } catch {
    return undefined;
  }
}

function mapSubtitles(
  tracks: Array<{ file?: string; src?: string; label?: string; lang?: string; kind?: string; default?: boolean }> | undefined,
  embedOrigin: string
) {
  return (tracks ?? [])
    .filter(t => {
      const kind = (t.kind ?? '').toLowerCase();
      if (kind === 'thumbnails' || kind === 'thumbnail' || kind === 'metadata') return false;
      return !!(t.file || t.src);
    })
    .map(sub => {
      const abs = toAbsUrl(sub.file || sub.src, embedOrigin + '/');
      if (!abs) return null;
      return {
        src: `/stream-proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(embedOrigin + '/')}`,
        label: sub.label || sub.lang || 'English',
        default: sub.default === true
      };
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);
}

interface ResolvedStreamPayload {
  streamUrl: string;
  rawStreamUrl: string;
  backupStreamUrl?: string;
  subtitles: Array<{ src: string; label: string; default: boolean }>;
  qualities: Array<{ quality: string; url: string }>;
  referer: string;
  intro?: unknown;
  outro?: unknown;
  spriteVtt?: string;
}

function extractNumericAnimeId(raw: string): string {
  const s = raw.trim();
  if (/^\d+$/.test(s)) return s;
  const m = s.match(/-(\d+)$/);
  return m ? m[1] : '';
}

async function resolveStream(
  query: string,
  ep: string,
  mode: string,
  animeId: string,
  episodeId: string,
  signal?: AbortSignal
): Promise<ResolvedStreamPayload> {
  const { host: remoteHost, disabledServers } = readSiteConfig();
  const baseHeaders: Record<string, string> = {
    'User-Agent': UA,
    Referer: `${remoteHost}/`
  };

  let numericAnimeId = extractNumericAnimeId(animeId || query);

  if (!numericAnimeId) {
    const cleanKeyword = query.replace(/(^|\s)-+(\w)/g, '$1$2').trim();
    const searchRes = await safeFetch(`${remoteHost}/search?keyword=${encodeURIComponent(cleanKeyword)}`, baseHeaders, signal);
    if (!searchRes.ok) throw new Error(`Search failed: HTTP ${searchRes.status}`);
    const searchHtml = await searchRes.text();
    const { document } = parseHTML(searchHtml);
    document.querySelector('#main-sidebar')?.remove();
    const items = Array.from(document.querySelectorAll('.flw-item .film-name a[href], .film-name a[href]')) as Array<{
      getAttribute(name: string): string | null;
      textContent: string | null;
    }>;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const targetNorm = norm(cleanKeyword);
    const chosen =
      items.find(a => norm(a.getAttribute('title') || a.textContent || '') === targetNorm) ??
      items[0];
    const href = chosen?.getAttribute('href') ?? '';
    const lastSeg = href.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
    numericAnimeId = extractNumericAnimeId(lastSeg);
  }
  if (!numericAnimeId) throw new Error(`No anime found for query "${query}"`);

  // Resolve target episodeId without falling back silently to episode 1.
  let targetEpId = /^\d+$/.test(episodeId) ? episodeId : '';
  if (!targetEpId) {
    const epRes = await safeFetch(`${remoteHost}/api/theme/episode/list/${numericAnimeId}`, baseHeaders, signal);
    if (!epRes.ok) throw new Error(`Episodes failed: HTTP ${epRes.status}`);
    const epData = (await epRes.json()) as { html?: string };
    if (!epData.html) throw new Error('Episode list returned no HTML');
    const { document } = parseHTML(epData.html);
    const epEls = Array.from(document.querySelectorAll('[data-id]')) as Array<{
      getAttribute(name: string): string | null;
    }>;
    const match = epEls.find(el => el.getAttribute('data-number') === String(ep))
      ?? epEls.find(el => el.getAttribute('data-id') === String(ep));
    targetEpId = match?.getAttribute('data-id') ?? '';
  }
  if (!targetEpId) throw new Error(`Episode ${ep} not found`);

  const serversRes = await safeFetch(`${remoteHost}/api/theme/episode/servers?episodeId=${targetEpId}`, baseHeaders, signal);
  if (!serversRes.ok) throw new Error(`Servers failed: HTTP ${serversRes.status}`);
  const serversData = (await serversRes.json()) as { html?: string };
  if (!serversData.html) throw new Error('Servers returned no HTML');

  const { document: srvDoc } = parseHTML(serversData.html);
  const serverEls = Array.from(srvDoc.querySelectorAll('[data-hash]')) as Array<{
    getAttribute(name: string): string | null;
    textContent: string | null;
  }>;
  const allServers = serverEls
    .map(el => {
      const hash = el.getAttribute('data-hash') ?? '';
      let embedUrl = '';
      try { embedUrl = Buffer.from(hash, 'base64').toString('utf8').trim(); } catch { embedUrl = ''; }
      return {
        type: (el.getAttribute('data-type') ?? '').toLowerCase(),
        name: el.getAttribute('data-server-name') ?? el.textContent?.trim() ?? 'server',
        embedUrl
      };
    })
    .filter(s => {
      if (!s.embedUrl) return false;
      try {
        const u = new URL(s.embedUrl);
        return isPublicHttpUrl(u) && !isServerDisabled(u.hostname, disabledServers);
      } catch {
        return false;
      }
    });

  const targetServers = allServers.filter(s => s.type === mode.toLowerCase());
  const candidates = targetServers.length > 0 ? targetServers : allServers;
  if (candidates.length === 0) throw new Error('No enabled server embed URL found');

  for (const s of candidates) {
    if (signal?.aborted) throw new Error('Request cancelled');
    try {
      const embedRes = await safeFetch(s.embedUrl, { ...baseHeaders, Referer: `${remoteHost}/` }, signal);
      if (!embedRes.ok) continue;
      const embedHtml = await embedRes.text();
      const embedOrigin = new URL(embedRes.url || s.embedUrl).origin;
      const refParam = encodeURIComponent(embedOrigin + '/');

      const inline = parseInlinePayload(embedHtml);
      const inlineSrc = toAbsUrl(inline?.src, embedOrigin + '/') ?? toAbsUrl(inline?.backup_src, embedOrigin + '/');
      if (inline && inlineSrc) {
        const backup = inline.src && inline.backup_src ? toAbsUrl(inline.backup_src, embedOrigin + '/') : undefined;
        const proxiedStreamUrl = `/stream-proxy?url=${encodeURIComponent(inlineSrc)}&ref=${refParam}`;
        const spriteVtt = toAbsUrl(inline.sprite_vtt, embedOrigin + '/');
        return {
          streamUrl: proxiedStreamUrl,
          rawStreamUrl: inlineSrc,
          backupStreamUrl: backup && backup !== inlineSrc ? `/stream-proxy?url=${encodeURIComponent(backup)}&ref=${refParam}` : undefined,
          subtitles: mapSubtitles(inline.subtitles, embedOrigin),
          qualities: [{ quality: 'Auto', url: proxiedStreamUrl }],
          referer: `${embedOrigin}/`,
          intro: inline.skip?.intro,
          outro: inline.skip?.outro,
          spriteVtt
        };
      }

      const idMatch = embedHtml.match(/data-id\s*=\s*["'](\d+)["']/i);
      if (idMatch) {
        const sourcesUrl = `${embedOrigin}/stream/getSourcesNew?id=${idMatch[1]}`;
        const sourcesRes = await safeFetch(
          sourcesUrl,
          { ...baseHeaders, Referer: embedRes.url || s.embedUrl, 'X-Requested-With': 'XMLHttpRequest' },
          signal
        );
        if (sourcesRes.ok) {
          const sourcesJson = (await sourcesRes.json().catch(() => null)) as {
            sources?: Array<{ file?: string }>;
            enc?: string;
            tracks?: Array<{ file?: string; src?: string; label?: string; lang?: string; kind?: string; default?: boolean }>;
            intro?: unknown;
            outro?: unknown;
          } | null;
          if (!sourcesJson) continue;
          let rawVideoLink = toAbsUrl(sourcesJson.sources?.[0]?.file, embedOrigin + '/');
          let intro = sourcesJson.intro;
          let outro = sourcesJson.outro;
          if (!rawVideoLink && sourcesJson.enc) {
            const decStr = decryptToken(sourcesJson.enc);
            if (decStr) {
              const dec = JSON.parse(decStr) as { file?: string; src?: string; intro?: unknown; outro?: unknown };
              rawVideoLink = toAbsUrl(dec.file || dec.src, embedOrigin + '/');
              intro = intro ?? dec.intro;
              outro = outro ?? dec.outro;
            }
          }
          if (rawVideoLink) {
            const proxiedStreamUrl = `/stream-proxy?url=${encodeURIComponent(rawVideoLink)}&ref=${refParam}`;
            return {
              streamUrl: proxiedStreamUrl,
              rawStreamUrl: rawVideoLink,
              subtitles: mapSubtitles(sourcesJson.tracks, embedOrigin),
              qualities: [{ quality: 'Auto', url: proxiedStreamUrl }],
              referer: `${embedOrigin}/`,
              intro,
              outro
            };
          }
        }
      }
    } catch {
      // try next server
    }
  }

  throw new Error(`All servers failed to resolve stream for ${query} ep ${ep}`);
}

// ---- Small TTL + in-flight dedup cache for /api/ani-cli/stream -----------------------------------

const streamCache = new Map<string, { value: ResolvedStreamPayload; expires: number }>();
const streamInFlight = new Map<string, Promise<ResolvedStreamPayload>>();

function getCachedStream(key: string): ResolvedStreamPayload | undefined {
  const entry = streamCache.get(key);
  if (!entry) return undefined;
  if (entry.expires <= Date.now()) {
    streamCache.delete(key);
    return undefined;
  }
  streamCache.delete(key);
  streamCache.set(key, entry);
  return entry.value;
}

function setCachedStream(key: string, value: ResolvedStreamPayload): void {
  streamCache.delete(key);
  streamCache.set(key, { value, expires: Date.now() + STREAM_CACHE_TTL_MS });
  while (streamCache.size > STREAM_CACHE_MAX) {
    const oldest = streamCache.keys().next().value;
    if (oldest === undefined) break;
    streamCache.delete(oldest);
  }
}

export function aniCliBridgePlugin(): Plugin {
  return {
    name: 'ani-cli-bridge',
    configureServer(server) {
      // 1. Endpoint: /api/ani-cli/stream?query=...&ep=1&mode=sub&animeId=...&episodeId=...
      server.middlewares.use(async (req, res, next) => {
        let reqUrl: URL;
        try {
          reqUrl = new URL(req.url ?? '/', 'http://localhost:3000');
        } catch {
          return next();
        }
        if (reqUrl.pathname !== '/api/ani-cli/stream') return next();

        setDevCors(req, res);
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }

        const query = reqUrl.searchParams.get('query') || '';
        const ep = reqUrl.searchParams.get('ep') || '1';
        const mode = reqUrl.searchParams.get('mode') || 'sub';
        const animeId = reqUrl.searchParams.get('animeId') || '';
        const episodeId = reqUrl.searchParams.get('episodeId') || '';
        if (!query && !animeId) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Missing query or animeId' }));
          return;
        }

        const cacheKey = `${animeId}|${query.toLowerCase()}|${episodeId || ep}|${mode.toLowerCase()}`;
        const hit = getCachedStream(cacheKey);
        if (hit) {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(hit));
          return;
        }

        const ctl = new AbortController();
        const onClose = () => { if (!res.writableEnded) ctl.abort(); };
        res.on('close', onClose);

        try {
          let pending = streamInFlight.get(cacheKey);
          if (!pending) {
            pending = resolveStream(query, ep, mode, animeId, episodeId, ctl.signal);
            streamInFlight.set(cacheKey, pending);
            pending.finally(() => {
              if (streamInFlight.get(cacheKey) === pending) streamInFlight.delete(cacheKey);
            });
          }
          const result = await pending;
          setCachedStream(cacheKey, result);
          if (!res.writableEnded) {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(result));
          }
        } catch (err: unknown) {
          if (!res.writableEnded) {
            const message = err instanceof Error ? err.message : 'Failed to resolve stream';
            res.statusCode = 502;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: message }));
          }
        } finally {
          res.removeListener('close', onClose);
        }
      });

      // 2. Stream Proxy: /stream-proxy?url=...&ref=...
      server.middlewares.use((req, res, next) => {
        let reqUrl: URL;
        try {
          reqUrl = new URL(req.url ?? '/', 'http://localhost:3000');
        } catch {
          return next();
        }
        if (reqUrl.pathname !== '/stream-proxy') return next();

        setDevCors(req, res);
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405;
          res.end('Method not allowed');
          return;
        }

        const targetUrl = reqUrl.searchParams.get('url');
        const defaultRef = readSiteConfig().host + '/';
        const referer = sanitizeReferer(reqUrl.searchParams.get('ref'), defaultRef);

        if (!targetUrl) {
          res.statusCode = 400;
          res.end('Missing url query parameter');
          return;
        }

        const ctl = new AbortController();
        let activeReq: http.ClientRequest | null = null;
        let activeRes: IncomingMessage | null = null;
        const deadline = setTimeout(() => ctl.abort(new Error('upstream deadline exceeded')), PROXY_DEADLINE_MS);
        const cleanup = () => {
          clearTimeout(deadline);
          res.removeListener('close', onClientClose);
        };
        const onAbort = () => {
          activeReq?.destroy();
          activeRes?.destroy();
        };
        const onClientClose = () => {
          if (!res.writableEnded) ctl.abort();
        };
        ctl.signal.addEventListener('abort', onAbort, { once: true });
        res.on('close', onClientClose);

        const proxyTo = (target: string, hops: number) => {
          if (ctl.signal.aborted) { cleanup(); return; }
          let parsedTarget: URL;
          try {
            parsedTarget = new URL(target);
          } catch (err: unknown) {
            cleanup();
            if (!res.writableEnded) {
              res.statusCode = 400;
              res.end('Invalid URL: ' + (err instanceof Error ? err.message : String(err)));
            }
            return;
          }
          if (!isPublicHttpUrl(parsedTarget)) {
            cleanup();
            if (!res.writableEnded) {
              res.statusCode = 403;
              res.end('Refusing to proxy this URL');
            }
            return;
          }

          const isHttps = parsedTarget.protocol === 'https:';
          const client = isHttps ? https : http;
          const upstreamHeaders: Record<string, string> = {
            'User-Agent': UA,
            Referer: referer,
            Origin: referer.replace(/\/$/, '')
          };
          if (typeof req.headers.range === 'string') {
            upstreamHeaders.Range = req.headers.range;
          }

          const options: https.RequestOptions = {
            hostname: parsedTarget.hostname,
            port: parsedTarget.port || (isHttps ? 443 : 80),
            path: parsedTarget.pathname + parsedTarget.search,
            method: req.method === 'HEAD' ? 'HEAD' : 'GET',
            timeout: 20_000,
            lookup: safeLookup,
            headers: upstreamHeaders
          };

          let proxyReq: http.ClientRequest;
          try {
            proxyReq = client.request(options, (proxyRes) => {
              activeRes = proxyRes;
              const status = proxyRes.statusCode || 200;
              const location = proxyRes.headers.location;
              if (status >= 300 && status < 400 && location && hops < MAX_REDIRECTS) {
                proxyRes.resume();
                if (ctl.signal.aborted) { cleanup(); return; }
                let nextUrl = '';
                try { nextUrl = new URL(location, target).toString(); } catch { nextUrl = ''; }
                if (nextUrl) { proxyTo(nextUrl, hops + 1); return; }
              }

              res.statusCode = status;
              if (status >= 300 && status < 400 && location) {
                res.setHeader('Location', `/stream-proxy?url=${encodeURIComponent(new URL(location, target).toString())}&ref=${encodeURIComponent(referer)}`);
              }

              const contentType = (proxyRes.headers['content-type'] || '').toLowerCase();
              for (const hdr of ['content-length', 'accept-ranges', 'content-range'] as const) {
                const val = proxyRes.headers[hdr];
                if (val !== undefined) res.setHeader(hdr, val);
              }

              const isM3U8 = req.method !== 'HEAD' && status >= 200 && status < 300
                && (parsedTarget.pathname.toLowerCase().endsWith('.m3u8') || contentType.includes('mpegurl'));

              if (isM3U8) {
                const chunks: Buffer[] = [];
                let total = 0;
                let failed = false;
                proxyRes.on('data', (chunk: Buffer) => {
                  total += chunk.length;
                  if (total > MAX_M3U8_BYTES) {
                    failed = true;
                    proxyRes.destroy();
                    cleanup();
                    if (!res.headersSent && !res.writableEnded) {
                      res.statusCode = 502;
                      res.end('Playlist exceeds maximum allowed size');
                    } else if (!res.writableEnded) {
                      res.end();
                    }
                    return;
                  }
                  chunks.push(chunk);
                });
                proxyRes.on('end', () => {
                  cleanup();
                  if (failed || res.writableEnded) return;
                  const body = Buffer.concat(chunks).toString('utf8');
                  const proxied = (uri: string) => {
                    try {
                      return `/stream-proxy?url=${encodeURIComponent(new URL(uri, target).toString())}&ref=${encodeURIComponent(referer)}`;
                    } catch {
                      return uri;
                    }
                  };
                  const rewritten = body.split('\n').map(line => {
                    const trimmed = line.trim();
                    if (!trimmed) return line;
                    if (trimmed.startsWith('#')) {
                      if (trimmed.includes('URI=')) {
                        return line.replace(/URI=(["'])([^"']+)\1/g, (_m, q, uri) => `URI=${q}${proxied(uri)}${q}`);
                      }
                      return line;
                    }
                    return proxied(trimmed);
                  }).join('\n');

                  res.removeHeader('content-length');
                  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                  res.end(rewritten);
                });
                proxyRes.on('error', () => {
                  cleanup();
                  if (!res.writableEnded) res.end();
                });
              } else {
                if (contentType) res.setHeader('Content-Type', contentType);
                pipeline(proxyRes, res, () => cleanup());
              }
            });
          } catch (err: unknown) {
            cleanup();
            if (!res.headersSent && !res.writableEnded) {
              res.statusCode = 502;
              res.end('Proxy setup error: ' + (err instanceof Error ? err.message : String(err)));
            }
            return;
          }

          activeReq = proxyReq;
          proxyReq.on('timeout', () => proxyReq.destroy(new Error('upstream timed out')));
          proxyReq.on('error', (err) => {
            cleanup();
            if (res.headersSent) {
              if (!res.writableEnded) res.end();
              return;
            }
            res.statusCode = 502;
            res.end('Proxy error: ' + err.message);
          });
          proxyReq.end();
        };

        proxyTo(targetUrl, 0);
      });
    }
  };
}
