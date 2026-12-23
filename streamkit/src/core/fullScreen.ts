// fullScreen.ts - Landscape without system bars while a video plays inside the page (android: FullScreenPlugin.java).
// In a browser every call does nothing: the player's own full-screen button works there.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

interface FullScreenPluginApi {
  enter(): Promise<void>;
  exit(): Promise<void>;
  addListener(event: 'background', fn: () => void): Promise<PluginListenerHandle>;
}

const plugin = registerPlugin<FullScreenPluginApi>('FullScreen');

/** The app can turn the phone and hide its bars. */
export const canTurnScreen = (): boolean => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('FullScreen');

export function enterFullScreen(): void {
  if (canTurnScreen()) void plugin.enter().catch(() => undefined);
}

export function exitFullScreen(): void {
  if (canTurnScreen()) void plugin.exit().catch(() => undefined);
}

/** Calls `fn` when the app or tab leaves the screen. Returns the way to stop listening. */
export function onLeavingScreen(fn: () => void): () => void {
  const onHidden = () => { if (document.hidden) fn(); };
  document.addEventListener('visibilitychange', onHidden);
  const handle = canTurnScreen() ? plugin.addListener('background', fn) : null;
  return () => {
    document.removeEventListener('visibilitychange', onHidden);
    void handle?.then(h => h.remove()).catch(() => undefined);
  };
}
