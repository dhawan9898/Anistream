import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { DownloadBridge, DownloadCaption, NativeDownloadEvent } from 'streamkit/core/downloadQueue.ts';

export type DownloadSubtitle = DownloadCaption;
export type DownloadChangedEvent = NativeDownloadEvent;

export interface DownloadsPluginInterface extends Omit<DownloadBridge, 'addListener'> {
  /**
   * Downloads a release APK, checks that it is a newer version of this app, and opens Android's installer.
   * `opened: false`: it opens once the app is on screen and nothing holds it.
   */
  installUpdate(options: { url: string; expectedSize?: number }): Promise<{ opened: boolean }>;
  /** true while a video plays, so that the installer does not open over it. */
  setInstallHold(options: { hold: boolean }): Promise<void>;
  /** Opens a release APK in the phone's browser. */
  openUpdate(options: { url: string }): Promise<void>;
  /** Saves a text file where the user can find it (Downloads); resolves with where it went. */
  saveTextFile(options: { name: string; text: string; mimeType?: string }): Promise<{ location: string }>;
  getCrashReport(): Promise<{ report?: string | null }>;
  clearCrashReport(): Promise<void>;
  addListener(
    eventName: 'downloadChanged',
    listenerFunc: (event: DownloadChangedEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'updateProgress',
    listenerFunc: (event: { percent: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'updateInstallerOpened',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;
}

export const DownloadsPlugin = registerPlugin<DownloadsPluginInterface>('DownloadsPlugin');
