// onboarding.ts - The genres picked on first launch, so suggestions work before there is any history.

export function getPickedGenres(storageKey: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(parsed) ? parsed.filter((g): g is string => typeof g === 'string').slice(0, 8) : [];
  } catch { return []; }
}

/** Fired on window when the picks change, so Home can re-order its rails at once. */
export const PICKED_GENRES_EVENT = 'streamkit:picked-genres';

export function setPickedGenres(storageKey: string, genres: string[]): void {
  try { localStorage.setItem(storageKey, JSON.stringify(genres.slice(0, 8))); } catch { /* not kept */ }
  try { window.dispatchEvent(new Event(PICKED_GENRES_EVENT)); } catch { /* no window (tests) */ }
}

/** True once the picker was answered or skipped. */
export function onboardingDone(storageKey: string): boolean {
  try { return localStorage.getItem(`${storageKey}:done`) === '1'; } catch { return true; }
}

export function markOnboardingDone(storageKey: string): void {
  try { localStorage.setItem(`${storageKey}:done`, '1'); } catch { /* asked again next time */ }
}
