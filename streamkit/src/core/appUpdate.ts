// appUpdate.ts - One in-app update at a time, shared by the Home banner and Settings.

export interface AvailableUpdate {
  version: string;
  apkUrl: string;
  size?: number;
  releaseNotes?: string;
  publishedAt?: string;
  prerelease?: boolean;
}

/** Downloads the APK and opens Android's installer. `opened: false`: it opens later, by itself. */
export type InstallUpdate = (apkUrl: string, onProgress: (percent: number) => void, size?: number) => Promise<{ opened: boolean } | void>;

export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'downloading'; version: string; percent: number }
  /** Downloaded; the installer waits for the app to be on screen with no video playing. */
  | { phase: 'waiting'; version: string }
  /** Android's installer was opened; it can be opened again if it was dismissed. */
  | { phase: 'confirm'; version: string }
  | { phase: 'failed'; version: string; message: string };

let state: UpdateState = { phase: 'idle' };
const listeners = new Set<() => void>();

function set(next: UpdateState): void {
  state = next;
  listeners.forEach(fn => fn());
}

export const getUpdateState = (): UpdateState => state;

export function subscribeUpdateState(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Starts (or repeats) the update. Does nothing while one is downloading. */
export async function startUpdate(update: AvailableUpdate, install: InstallUpdate): Promise<void> {
  if (state.phase === 'downloading') return;
  const { version } = update;
  set({ phase: 'downloading', version, percent: 0 });
  try {
    const result = await install(update.apkUrl, percent => {
      if (state.phase === 'downloading') set({ phase: 'downloading', version, percent });
    }, update.size);
    set({ phase: result && !result.opened ? 'waiting' : 'confirm', version });
  } catch (err) {
    set({ phase: 'failed', version, message: err instanceof Error ? err.message : 'unknown error' });
  }
}

/** The native side opened an installer that had been waiting. */
export function updateInstallerOpened(): void {
  if (state.phase === 'waiting') set({ phase: 'confirm', version: state.version });
}

export function resetUpdateState(): void {
  set({ phase: 'idle' });
}

// ---- holding the installer back -----------------------------------------------------------

const holds = new Set<symbol>();
const holdListeners = new Set<(held: boolean) => void>();

/** While held, a downloaded update does not open the installer. Call the result to let go. */
export function holdUpdateInstall(): () => void {
  const hold = Symbol('hold');
  holds.add(hold);
  holdListeners.forEach(fn => fn(true));
  return () => {
    if (holds.delete(hold)) holdListeners.forEach(fn => fn(holds.size > 0));
  };
}

/** Told the current answer at once, then every change. */
export function onInstallHoldChange(listener: (held: boolean) => void): () => void {
  holdListeners.add(listener);
  listener(holds.size > 0);
  return () => { holdListeners.delete(listener); };
}
