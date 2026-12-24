// jellyfin.ts - The viewer's own Jellyfin server: sign-in, their library and its streams, through
// Jellyfin's HTTP API. No app state here (see services/serverAccount.ts and library.ts), so it runs in
// tests against a fake server or a real one.
//
// Ids in the app: `jf-<item id>` for a series (its first season), a movie or an episode, and
// `jf-<series id>-s<number>` for a series' other seasons, so that each season is a title of its own,
// as in the rest of the app. Authorization follows Jellyfin 12: the `MediaBrowser` header, and `ApiKey`
// in media addresses (X-Emby-Token and api_key are gone there).
import { HttpError, request } from 'streamkit/core/http.ts';
import type { AnimeItem, EpisodeItem, StreamSource, SubtitleTrack } from './aniCliCore';

export interface ServerConfig {
  url: string;
  token: string;
  userId: string;
  userName: string;
  serverName: string;
  deviceId: string;
}

export interface ServerStream extends StreamSource {
  /** Where the server says this viewer stopped, in seconds, and when that was (ms, 0 if unknown). */
  resumeSec: number;
  playedAt: number;
  /** Languages the player should pick among the file's audio tracks, e.g. "ja,jpn". */
  preferredAudio: string;
  hasDub: boolean;
  playSessionId: string;
  /** Loaded as it is, never through the web build's stream proxy. */
  direct: true;
}

interface JfStream {
  Type?: string;
  Index?: number;
  Codec?: string;
  Language?: string;
  DisplayTitle?: string;
  IsTextSubtitleStream?: boolean;
}
export interface JfItem {
  Id: string;
  Name?: string;
  Type?: string;
  Overview?: string;
  Genres?: string[];
  ProductionYear?: number;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  LocationType?: string;
  ImageTags?: { Primary?: string };
  BackdropImageTags?: string[];
  MediaSources?: { Id?: string; Container?: string; MediaStreams?: JfStream[] }[];
  UserData?: { PlaybackPositionTicks?: number; LastPlayedDate?: string };
}

const CLIENT = 'AniStream';
const TICKS_PER_SECOND = 10_000_000;

export const isServerId = (id: string | undefined): boolean => !!id && /^jf-[0-9a-f]{32}(-s\d+)?$/i.test(id);

function parseId(id: string): { itemId: string; season?: number } {
  const m = /^jf-([0-9a-f]{32})(?:-s(\d+))?$/i.exec(id);
  if (!m) throw new Error('Not a title from your server');
  return { itemId: m[1], season: m[2] === undefined ? undefined : Number(m[2]) };
}

/** Addresses that stay on the viewer's own network (or VPN), where plain http is acceptable. */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h.includes(':')) return h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return !h.includes('.') || /\.(local|lan|home|internal|home\.arpa|ts\.net)$/.test(h);
}

/** What the viewer typed, as the server's base address. Throws with a message to show. */
export function normalizeServerUrl(input: string): string {
  const typed = input.trim().replace(/\/+$/, '');
  if (!typed) throw new Error("Enter your server's address.");
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed);
  let url: URL;
  try {
    url = new URL(hasScheme ? typed : `https://${typed}`);
    // A home server typed without a scheme almost always speaks plain http.
    if (!hasScheme && isLocalHost(url.hostname)) url = new URL(`http://${typed}`);
  } catch {
    throw new Error("That doesn't look like a server address.");
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The address must start with http:// or https://.');
  if (url.username || url.password || url.search || url.hash) throw new Error('Enter only the address, without a name, password or "?".');
  if (url.protocol === 'http:' && !isLocalHost(url.hostname)) {
    throw new Error('A server outside your home network must use https://, or your password would travel unprotected.');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

const authHeader = (deviceId: string, version: string, token?: string) =>
  `MediaBrowser Client="${CLIENT}", Device="Android", DeviceId="${encodeURIComponent(deviceId)}", Version="${encodeURIComponent(version)}"`
  + (token ? `, Token="${token}"` : '');

export async function signIn(address: string, username: string, password: string, deviceId: string, version: string): Promise<ServerConfig> {
  const url = normalizeServerUrl(address);
  const notFound = `Couldn't reach a Jellyfin server at ${url}.`;
  let info: { ProductName?: string; ServerName?: string };
  try {
    info = await (await request(`${url}/System/Info/Public`, undefined, { timeoutMs: 10_000, retries: 1 })).json();
  } catch {
    throw new Error(notFound);
  }
  if (!/jellyfin/i.test(info.ProductName ?? '')) throw new Error(notFound);
  let auth: { AccessToken?: string; User?: { Id?: string; Name?: string } };
  try {
    auth = await (await request(`${url}/Users/AuthenticateByName`, {
      method: 'POST',
      headers: { Authorization: authHeader(deviceId, version), 'Content-Type': 'application/json' },
      body: JSON.stringify({ Username: username.trim(), Pw: password })
    }, { timeoutMs: 15_000, retries: 0 })).json();
  } catch (e) {
    throw new Error(e instanceof HttpError && (e.status === 401 || e.status === 403)
      ? 'Wrong user name or password.'
      : 'The server did not accept the sign-in. Try again.');
  }
  if (!auth.AccessToken || !auth.User?.Id) throw new Error('The server did not accept the sign-in. Try again.');
  return { url, token: auth.AccessToken, userId: auth.User.Id, userName: auth.User.Name ?? username, serverName: info.ServerName ?? 'Jellyfin', deviceId };
}

const seasonName = (n: number) => (n === 0 ? 'Specials' : `Season ${n}`);
const LANGUAGES = { sub: ['jpn', 'ja'], dub: ['eng', 'en'] } as const;
const speaks = (s: JfStream, mode: 'sub' | 'dub') => (LANGUAGES[mode] as readonly string[]).includes((s.Language ?? '').toLowerCase());

export function createJellyfin(cfg: ServerConfig, version: string) {
  const headers = () => ({ Authorization: authHeader(cfg.deviceId, version, cfg.token), Accept: 'application/json' });
  const get = async <T,>(path: string): Promise<T> =>
    (await request(`${cfg.url}${path}`, { headers: headers() }, { timeoutMs: 10_000, retries: 1 })).json() as Promise<T>;
  const items = async (path: string) => (await get<{ Items?: JfItem[] }>(path)).Items ?? [];
  const user = encodeURIComponent(cfg.userId);

  const image = (itemId: string, kind: 'Primary' | 'Backdrop', width: number) => `${cfg.url}/Items/${itemId}/Images/${kind}?maxWidth=${width}`;

  function title(item: JfItem): AnimeItem {
    return {
      id: `jf-${item.Id}`,
      title: item.Name ?? 'Untitled',
      poster: item.ImageTags?.Primary ? image(item.Id, 'Primary', 400) : '',
      banner: item.BackdropImageTags?.length ? image(item.Id, 'Backdrop', 1280) : undefined,
      description: item.Overview,
      genres: item.Genres,
      type: item.Type === 'Movie' ? 'Movie' : 'TV'
    };
  }

  const LIST = `/Items?userId=${user}&recursive=true&includeItemTypes=Series,Movie&fields=Overview,Genres`;

  const titles = async (query: string, limit = 24) => (await items(`${LIST}&searchTerm=${encodeURIComponent(query)}&limit=${limit}`)).map(title);
  const recent = async (limit = 20) => (await items(`${LIST}&sortBy=DateCreated&sortOrder=Descending&limit=${limit}`)).map(title);

  const item = async (itemId: string, fields = ''): Promise<JfItem> => {
    const found = (await items(`/Items?userId=${user}&ids=${itemId}&fields=Overview,Genres${fields}`))[0];
    if (!found) throw new Error('This is no longer on your server.');
    return found;
  };

  /** A series' episodes that have a file, by season number. */
  async function seasonsOf(seriesId: string): Promise<Map<number, JfItem[]>> {
    const all = await items(`/Shows/${seriesId}/Episodes?userId=${user}`);
    const seasons = new Map<number, JfItem[]>();
    for (const e of all) {
      if (e.LocationType === 'Virtual') continue; // listed by the metadata, not on the disk
      const n = e.ParentIndexNumber ?? 1;
      (seasons.get(n) ?? seasons.set(n, []).get(n)!).push(e);
    }
    return new Map([...seasons].sort(([a], [b]) => a - b));
  }

  /** The season a plain `jf-<series id>` stands for: the first real one. */
  const mainSeason = (numbers: number[]) => numbers.find(n => n > 0) ?? numbers[0] ?? 1;

  async function episodes(titleId: string): Promise<EpisodeItem[]> {
    const { itemId, season } = parseId(titleId);
    const found = await item(itemId);
    if (found.Type !== 'Series') return [{ id: `jf-${found.Id}`, number: '1', title: found.Name }];
    const seasons = await seasonsOf(itemId);
    const list = seasons.get(season ?? mainSeason([...seasons.keys()])) ?? [];
    const used = new Set<string>();
    return list.map((e, i) => {
      // Numbers are how the app and the player tell episodes apart, so two files never share one.
      let number = String(e.IndexNumber ?? i + 1);
      for (let k = 2; used.has(number); k++) number = `${e.IndexNumber ?? i + 1}.${k}`;
      used.add(number);
      return { id: `jf-${e.Id}`, number, title: e.Name };
    });
  }

  /** The seasons of the series a title belongs to, when there are two or more. */
  async function seasons(titleId: string): Promise<AnimeItem[]> {
    const { itemId } = parseId(titleId);
    const series = await item(itemId);
    if (series.Type !== 'Series') return [];
    const numbers = [...(await seasonsOf(itemId)).keys()];
    if (numbers.length < 2) return [];
    const main = mainSeason(numbers);
    const base = title(series);
    return numbers.map(n => ({
      ...base,
      id: n === main ? base.id : `${base.id}-s${n}`,
      title: n === main ? base.title : `${base.title} ${seasonName(n)}`,
      seasonLabel: seasonName(n)
    }));
  }

  /**
   * The stream of one episode. The file as it is for the Android player (it reads MKV and picks the audio
   * track itself); a transcode the server makes (`transcode`) for the web player, unusual containers, and
   * after the file itself failed to play.
   */
  async function stream(episodeId: string, mode: 'sub' | 'dub', options: { native: boolean; transcode?: boolean }): Promise<ServerStream> {
    const { itemId } = parseId(episodeId);
    const found = await item(itemId, ',MediaSources');
    const source = found.MediaSources?.[0];
    if (!source) throw new Error('Your server has no file for this.');
    const sourceId = source.Id ?? found.Id;
    const tracks = source.MediaStreams ?? [];
    const audio = tracks.filter(s => s.Type === 'Audio');
    const wanted = audio.find(s => speaks(s, mode)) ?? audio[0];
    const key = `ApiKey=${encodeURIComponent(cfg.token)}`;
    const labels = new Set<string>();
    const subtitles: SubtitleTrack[] = tracks
      .filter(s => s.Type === 'Subtitle' && s.Index !== undefined && s.IsTextSubtitleStream)
      .map(s => {
        const name = s.DisplayTitle ?? s.Language ?? 'Subtitles';
        const label = labels.has(name) ? `${name} (${s.Index})` : name;
        labels.add(label);
        return { src: `${cfg.url}/Videos/${found.Id}/${sourceId}/Subtitles/${s.Index}/0/Stream.vtt?${key}`, label };
      });
    const english = tracks.filter(s => s.Type === 'Subtitle' && s.IsTextSubtitleStream).findIndex(s => speaks(s, 'dub'));
    if (subtitles.length) subtitles[Math.max(0, english)].default = true;

    const first = (source.Container ?? '').split(',')[0].trim().toLowerCase();
    const container = first === 'matroska' ? 'mkv' : first === 'mov' ? 'mp4' : first;
    const direct = options.native && !options.transcode && ['mp4', 'mkv', 'webm'].includes(container);
    const playSessionId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const streamUrl = direct
      // `mode` means nothing to the server: it gives the Sub and the Dub download a saved copy each, so that
      // removing one does not take the other's file with it (the player stores files by address).
      ? `${cfg.url}/Videos/${found.Id}/stream.${container}?static=true&MediaSourceId=${sourceId}&mode=${mode}&${key}`
      : `${cfg.url}/Videos/${found.Id}/master.m3u8?MediaSourceId=${sourceId}&VideoCodec=h264&AudioCodec=aac,mp3`
        + (wanted?.Index === undefined ? '' : `&AudioStreamIndex=${wanted.Index}`)
        + `&TranscodingMaxAudioChannels=2&SegmentContainer=ts&DeviceId=${encodeURIComponent(cfg.deviceId)}&PlaySessionId=${playSessionId}&${key}`;
    return {
      streamUrl,
      quality: direct ? 'Original' : 'Auto',
      subtitles,
      referer: `${cfg.url}/`,
      resumeSec: (found.UserData?.PlaybackPositionTicks ?? 0) / TICKS_PER_SECOND,
      playedAt: Date.parse(found.UserData?.LastPlayedDate ?? '') || 0,
      preferredAudio: LANGUAGES[mode].join(','),
      hasDub: audio.some(s => speaks(s, 'dub')),
      playSessionId,
      direct: true
    };
  }

  /** Tells the server how far the viewer is, so its other apps continue from there. */
  async function report(event: 'start' | 'progress' | 'stop', episodeId: string, playSessionId: string, seconds: number): Promise<void> {
    const path = event === 'start' ? '/Sessions/Playing' : event === 'progress' ? '/Sessions/Playing/Progress' : '/Sessions/Playing/Stopped';
    await request(`${cfg.url}${path}`, {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ItemId: parseId(episodeId).itemId, PlaySessionId: playSessionId, PositionTicks: Math.round(seconds * TICKS_PER_SECOND), CanSeek: true })
    }, { timeoutMs: 8_000, retries: 0 });
  }

  const hasDub = async (titleId: string): Promise<boolean> => {
    const first = (await episodes(titleId))[0];
    return first ? (await stream(first.id, 'sub', { native: true })).hasDub : false;
  };

  const signOut = () => request(`${cfg.url}/Sessions/Logout`, { method: 'POST', headers: headers() }, { timeoutMs: 8_000, retries: 0 }).then(() => undefined);

  return { titles, recent, episodes, seasons, stream, report, hasDub, signOut };
}

export type Jellyfin = ReturnType<typeof createJellyfin>;
