// updateService.ts - Finds newer versions on GitHub releases and installs them
import { Capacitor } from '@capacitor/core';
import { DownloadsPlugin } from '../plugins/downloadsPlugin';
import { userFacingNotes } from './releaseNotes.ts';
import { onInstallHoldChange, updateInstallerOpened } from 'streamkit/core/appUpdate.ts';

declare const __APP_VERSION__: string;

/** The release's changes as "• " lines for the update card in Settings. */
function notesForUpdateCard(body: string | undefined): string {
  const { items, more } = userFacingNotes(body);
  return [...items.map(i => `• ${i}`), ...(more ? [`…and ${more} more`] : [])].join('\n');
}

export interface UpdateInfo {
  version: string;
  tagName: string;
  releaseName: string;
  releaseNotes: string;
  apkUrl: string;
  size?: number;
  publishedAt: string;
  htmlUrl: string;
}

/**
 * Normalizes version strings ("v10.15" -> [10, 15]) and compares them.
 * Returns > 0 if candidate is newer than current, < 0 if older, 0 if equal.
 */
export function compareSemver(candidate: string, current: string): number {
  const parse = (v: string) =>
    v.replace(/^v/i, '')
      .split(/[-+.]/)
      .map(part => {
        const num = parseInt(part, 10);
        return isNaN(num) ? 0 : num;
      });

  const p1 = parse(candidate);
  const p2 = parse(current);
  const len = Math.max(p1.length, p2.length);

  for (let i = 0; i < len; i++) {
    const a = p1[i] ?? 0;
    const b = p2[i] ?? 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

/** The release notes say "Requires Android 8.0 or later": true when this phone is older, so Android would refuse the file. */
export function needsNewerAndroid(notes: string | undefined, userAgent: string): boolean {
  const needed = /Requires Android (\d+)/i.exec(notes ?? '')?.[1];
  const own = /Android (\d+)/.exec(userAgent)?.[1];
  return !!needed && !!own && Number(own) < Number(needed);
}

/**
 * Queries GitHub releases API for the latest release asset and returns UpdateInfo
 * if a newer release is published with an APK asset.
 */
export async function checkForUpdate(
  repo = 'dhawan9898/Anistream',
  currentVersion = (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0')
): Promise<UpdateInfo | null> {
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'AniStream-App'
    },
    // Without a limit a stalled connection left the update check pending forever.
    signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined
  });

  if (!res.ok) {
    throw new Error(`GitHub update check failed with HTTP ${res.status}`);
  }

  const data = await res.json();
  const tagName = data.tag_name || '';
  const version = tagName.replace(/^v/i, '');

  if (compareSemver(version, currentVersion) <= 0) {
    return null; // Already up to date
  }
  if (needsNewerAndroid(data.body, typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : '')) return null;

  // Find APK asset
  const assets: Array<{ name: string; browser_download_url: string; size?: number }> = data.assets || [];
  const apkAsset = assets.find(a => a.name.toLowerCase().endsWith('.apk'));

  if (!apkAsset) {
    return null; // Release exists but no APK asset
  }

  return {
    version,
    tagName,
    releaseName: data.name || tagName,
    releaseNotes: notesForUpdateCard(data.body),
    apkUrl: apkAsset.browser_download_url,
    size: apkAsset.size,
    publishedAt: data.published_at || '',
    htmlUrl: data.html_url || `https://github.com/${repo}/releases`
  };
}

/**
 * Downloads the new version inside the app and opens Android's installer, which asks to confirm. The
 * native side refuses a file that is not a newer version of this app from the same developer.
 */
export async function installUpdate(apkUrl: string, onProgress: (percent: number) => void, expectedSize?: number): Promise<{ opened: boolean }> {
  if (!Capacitor.isNativePlatform()) {
    await openUpdate(apkUrl);
    return { opened: true };
  }
  const progress = await DownloadsPlugin.addListener('updateProgress', e => onProgress(e.percent));
  watchInstaller ??= DownloadsPlugin.addListener('updateInstallerOpened', updateInstallerOpened);
  try {
    return await DownloadsPlugin.installUpdate({ url: apkUrl, expectedSize });
  } finally {
    void progress.remove();
  }
}
let watchInstaller: Promise<unknown> | undefined;

// While a video plays (see holdUpdateInstall) a downloaded update does not open the installer.
if (Capacitor.isNativePlatform()) {
  onInstallHoldChange(hold => { DownloadsPlugin.setInstallHold({ hold }).catch(() => undefined); });
}

/** Opens the new version's APK in the phone's browser: the way out when the in-app update fails. */
export async function openUpdate(apkUrl: string): Promise<void> {
  if (Capacitor.isNativePlatform()) await DownloadsPlugin.openUpdate({ url: apkUrl });
  else window.open(apkUrl, '_blank');
}

/**
 * The notes of the release that is installed (for "What's new" after an update), or null when they
 * cannot be fetched or the release has none.
 */
export async function fetchReleaseNotes(version: string, repo = 'dhawan9898/Anistream'): Promise<string | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${version.replace(/^v/i, '')}`, {
      headers: { Accept: 'application/vnd.github.v3+json' },
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined
    });
    if (!res.ok) return null;
    const body = ((await res.json()) as { body?: unknown }).body;
    return typeof body === 'string' && body.trim() ? body.trim() : null;
  } catch {
    return null;
  }
}
