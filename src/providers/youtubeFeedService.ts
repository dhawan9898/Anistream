// youtubeFeedService.ts - Zero-key public YouTube Atom playlist RSS loader
// using https://www.youtube.com/feeds/videos.xml?playlist_id=<id>.
import { HttpError, request } from 'streamkit/core/http.ts';
import { isOffline, readPersistedJson, writePersistedJson } from '../services/persistentCache.ts';
import { trimOldest } from './boundedCache.ts';

const FEED_ENDPOINT = 'https://www.youtube.com/feeds/videos.xml';
const PLAYLIST_ID_RE = /^(PL|UU|OL)[\w-]{10,}$/;
const VIDEO_ID_RE = /^[\w-]{11}$/;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_CACHE_ENTRIES = 50;
const FEED_TTL_MS = 60 * 60 * 1000; // 1h

export interface YouTubeFeedEntry {
  videoId: string;
  title: string;
  published?: string;
  thumbnail?: string;
  url: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

function stripCdata(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('<![CDATA[') && trimmed.endsWith(']]>')) {
    return trimmed.slice(9, -3).trim();
  }
  return decodeXmlEntities(trimmed);
}

/** Finds the inner text of the first `<tag ...>...</tag>` inside `block` using linear indexOf scanning. */
function extractTagText(block: string, tagName: string): string | undefined {
  const openPrefix = `<${tagName}`;
  let searchFrom = 0;
  while (searchFrom < block.length) {
    const start = block.indexOf(openPrefix, searchFrom);
    if (start === -1) return undefined;
    const afterName = block[start + openPrefix.length];
    if (afterName !== '>' && afterName !== ' ' && afterName !== '\t' && afterName !== '\n' && afterName !== '\r' && afterName !== '/') {
      searchFrom = start + openPrefix.length;
      continue;
    }
    const gt = block.indexOf('>', start + openPrefix.length);
    if (gt === -1) return undefined;
    if (block[gt - 1] === '/') return undefined; // self-closing
    const closeTag = `</${tagName}>`;
    const end = block.indexOf(closeTag, gt + 1);
    if (end === -1) return undefined;
    const value = stripCdata(block.slice(gt + 1, end));
    return value || undefined;
  }
  return undefined;
}

/** Reads `attrName` from the first `<tagName ...>` opening tag in `block` without regex backtracking. */
function extractTagAttr(block: string, tagName: string, attrName: string, matchAttr?: [string, string]): string | undefined {
  const openPrefix = `<${tagName}`;
  let searchFrom = 0;
  while (searchFrom < block.length) {
    const start = block.indexOf(openPrefix, searchFrom);
    if (start === -1) return undefined;
    const afterName = block[start + openPrefix.length];
    if (afterName !== '>' && afterName !== ' ' && afterName !== '\t' && afterName !== '\n' && afterName !== '\r' && afterName !== '/') {
      searchFrom = start + openPrefix.length;
      continue;
    }
    const gt = block.indexOf('>', start + openPrefix.length);
    if (gt === -1) return undefined;
    const attrs = block.slice(start + openPrefix.length, gt);
    searchFrom = gt + 1;

    if (matchAttr) {
      const actual = readAttr(attrs, matchAttr[0]);
      if (actual !== matchAttr[1]) continue;
    }
    const val = readAttr(attrs, attrName);
    if (val !== undefined) return decodeXmlEntities(val.trim()) || undefined;
  }
  return undefined;
}

function readAttr(attrs: string, name: string): string | undefined {
  let pos = 0;
  while (pos < attrs.length) {
    const idx = attrs.indexOf(name, pos);
    if (idx === -1) return undefined;
    const prev = idx === 0 ? ' ' : attrs[idx - 1];
    if (prev !== ' ' && prev !== '\t' && prev !== '\n' && prev !== '\r') {
      pos = idx + name.length;
      continue;
    }
    let eq = idx + name.length;
    while (eq < attrs.length && (attrs[eq] === ' ' || attrs[eq] === '\t')) eq++;
    if (attrs[eq] !== '=') {
      pos = idx + name.length;
      continue;
    }
    let qStart = eq + 1;
    while (qStart < attrs.length && (attrs[qStart] === ' ' || attrs[qStart] === '\t')) qStart++;
    const quote = attrs[qStart];
    if (quote !== '"' && quote !== "'") {
      pos = qStart;
      continue;
    }
    const qEnd = attrs.indexOf(quote, qStart + 1);
    if (qEnd === -1) return undefined;
    return attrs.slice(qStart + 1, qEnd);
  }
  return undefined;
}

/** Pure parser for YouTube Atom playlist RSS XML (`feeds/videos.xml`). */
export function parseYouTubeFeedXml(xml: string): YouTubeFeedEntry[] {
  if (typeof xml !== 'string' || !xml) return [];
  const entries: YouTubeFeedEntry[] = [];
  const seen = new Set<string>();
  let pos = 0;

  while (pos < xml.length) {
    const open = xml.indexOf('<entry', pos);
    if (open === -1) break;
    const nextChar = xml[open + 6];
    if (nextChar !== '>' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\n' && nextChar !== '\r') {
      pos = open + 6;
      continue;
    }
    const gt = xml.indexOf('>', open + 6);
    if (gt === -1) break;
    const close = xml.indexOf('</entry>', gt + 1);
    if (close === -1) break;

    const block = xml.slice(gt + 1, close);
    pos = close + 8;

    let videoId = extractTagText(block, 'yt:videoId');
    if (!videoId) {
      const atomId = extractTagText(block, 'id');
      if (atomId?.startsWith('yt:video:')) videoId = atomId.slice('yt:video:'.length).trim();
    }
    if (!videoId || !VIDEO_ID_RE.test(videoId) || seen.has(videoId)) continue;
    seen.add(videoId);

    const title = extractTagText(block, 'title') ?? extractTagText(block, 'media:title') ?? '';
    if (!title) continue;

    const published = extractTagText(block, 'published');
    const thumbnail = extractTagAttr(block, 'media:thumbnail', 'url');
    const linkHref =
      extractTagAttr(block, 'link', 'href', ['rel', 'alternate']) ??
      extractTagAttr(block, 'link', 'href');
    const url = linkHref && /^https?:\/\//i.test(linkHref)
      ? linkHref
      : `https://www.youtube.com/watch?v=${videoId}`;

    const entry: YouTubeFeedEntry = { videoId, title, url };
    if (published !== undefined) entry.published = published;
    if (thumbnail !== undefined) entry.thumbnail = thumbnail;
    entries.push(entry);
  }

  return entries;
}

interface MemoryEntry {
  entries: YouTubeFeedEntry[];
  cachedAt: number;
}

const memoryCache = new Map<string, MemoryEntry>();
const inFlight = new Map<string, Promise<YouTubeFeedEntry[]>>();

function readMemory(key: string): YouTubeFeedEntry[] | undefined {
  const entry = memoryCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.cachedAt >= FEED_TTL_MS) {
    memoryCache.delete(key);
    return undefined;
  }
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.entries;
}

function writeMemory(key: string, entries: YouTubeFeedEntry[]): void {
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, { entries, cachedAt: Date.now() });
  trimOldest(memoryCache, MAX_CACHE_ENTRIES);
}

export async function getYouTubePlaylistFeed(playlistId: string): Promise<YouTubeFeedEntry[]> {
  if (typeof playlistId !== 'string' || !PLAYLIST_ID_RE.test(playlistId)) return [];

  const mem = readMemory(playlistId);
  if (mem !== undefined) return mem;

  const pending = inFlight.get(playlistId);
  if (pending) return pending;

  const persistKey = `ytfeed:${playlistId}`;
  const task = (async (): Promise<YouTubeFeedEntry[]> => {
    const saved = await readPersistedJson<YouTubeFeedEntry[]>(persistKey);
    if (saved && (Date.now() - saved.savedAt < FEED_TTL_MS || (isOffline() && saved.value.length > 0))) {
      writeMemory(playlistId, saved.value);
      return saved.value;
    }

    if (isOffline()) return [];

    const url = `${FEED_ENDPOINT}?playlist_id=${encodeURIComponent(playlistId)}`;
    try {
      const res = await request(url, undefined, { timeoutMs: REQUEST_TIMEOUT_MS, retries: 1 });
      const xml = await res.text();
      const entries = parseYouTubeFeedXml(xml);
      writeMemory(playlistId, entries);
      writePersistedJson(persistKey, entries);
      return entries;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        writeMemory(playlistId, []);
        writePersistedJson(persistKey, []);
        return [];
      }
      if (saved?.value?.length) return saved.value;
      return [];
    }
  })().finally(() => {
    if (inFlight.get(playlistId) === task) inFlight.delete(playlistId);
  });

  inFlight.set(playlistId, task);
  return task;
}
