// serverAccount.ts - The viewer's sign-in to their own Jellyfin server, and telling it how far they
// are. The token stays on this device: it is not part of backups or of the cloud sync.
import { createJellyfin, signIn, type Jellyfin, type ServerConfig } from '../providers/jellyfin.ts';

const KEY = 'anistream_server';
const DEVICE_KEY = 'anistream_server_device';
const REPORT_EVERY_MS = 10_000;

const appVersion = (): string => (typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '1.0');

const read = (): ServerConfig | null => {
  try {
    const c = JSON.parse(globalThis.localStorage?.getItem(KEY) || 'null') as Partial<ServerConfig> | null;
    return c && typeof c.url === 'string' && typeof c.token === 'string' && typeof c.userId === 'string' ? c as ServerConfig : null;
  } catch {
    return null;
  }
};

let config: ServerConfig | null | undefined;
const listeners = new Set<() => void>();

export function getServer(): ServerConfig | null {
  if (config === undefined) config = read();
  return config;
}

export function subscribeServer(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function set(next: ServerConfig | null): void {
  config = next;
  try {
    if (next) globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
    else globalThis.localStorage?.removeItem(KEY);
  } catch { /* blocked: signed in for this run only */ }
  listeners.forEach(l => l());
}

/** The signed-in server's library, or null. */
export function serverClient(): Jellyfin | null {
  const c = getServer();
  return c ? createJellyfin(c, appVersion()) : null;
}

function deviceId(): string {
  let id = '';
  try { id = globalThis.localStorage?.getItem(DEVICE_KEY) || ''; } catch { /* blocked */ }
  if (!id) {
    id = `anistream-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    try { globalThis.localStorage?.setItem(DEVICE_KEY, id); } catch { /* blocked */ }
  }
  return id;
}

export async function connectServer(address: string, username: string, password: string): Promise<void> {
  set(await signIn(address, username, password, deviceId(), appVersion()));
}

/** Forgets the sign-in here; the server is told as well when it can be reached. */
export function disconnectServer(): void {
  const client = serverClient();
  set(null);
  void client?.signOut().catch(() => undefined);
}

// ---- how far the viewer is

/**
 * Where to start a server title, in seconds. The server's position wins when this device has none of its
 * own, or when the viewer has watched further on since, on another device.
 */
export function resumePoint(
  asked: number,
  server: { resumeSec: number; playedAt: number },
  local?: { updatedAt?: number }
): number {
  if (server.resumeSec <= 30) return asked;
  if (!local) return asked === 0 ? server.resumeSec : asked;
  // A minute's margin: this device's own reports reach the server a moment after it saves them itself.
  return server.playedAt > (local.updatedAt ?? 0) + 60_000 ? server.resumeSec : asked;
}

interface Playing { episodeId: string; session: string; seconds: number; sentAt: number }
let playing: Playing | null = null;
/** The session just ended: the closing player still saves its position once, which must not restart it. */
let ended: { session: string; at: number } | null = null;
const LATE_SAVE_MS = 5_000;

/** Called with every progress tick of a server title; sends one every few seconds. */
export function reportServerProgress(episodeId: string, playSessionId: string, seconds: number): void {
  const client = serverClient();
  if (!client) return;
  const now = Date.now();
  if (ended?.session === playSessionId && now - ended.at < LATE_SAVE_MS) return;
  if (playing?.session !== playSessionId) {
    stopServerReport();
    playing = { episodeId, session: playSessionId, seconds, sentAt: now };
    void client.report('start', episodeId, playSessionId, seconds).catch(() => undefined);
    return;
  }
  playing.seconds = seconds;
  if (now - playing.sentAt < REPORT_EVERY_MS) return;
  playing.sentAt = now;
  void client.report('progress', episodeId, playSessionId, seconds).catch(() => undefined);
}

/** Playback ended or moved on: the last position reached. */
export function stopServerReport(): void {
  const last = playing;
  playing = null;
  if (last) ended = { session: last.session, at: Date.now() };
  if (last) void serverClient()?.report('stop', last.episodeId, last.session, last.seconds).catch(() => undefined);
}
