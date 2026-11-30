// motion.ts - Settings -> Reduce motion. On, every animation and transition finishes at once (and
// the poster fly-in is skipped); the system's own "reduce motion" setting counts as on too.

const KEY = 'streamkit:reduce-motion';

function read(): boolean {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1'; } catch { return false; }
}

/** The app's own setting (not the system one). */
export function getReduceMotion(): boolean {
  return read();
}

export function setReduceMotion(on: boolean): void {
  try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* not kept */ }
  applyMotion();
}

/** Puts the setting on <html data-motion>, which shared.css reads. Call once at start-up. */
export function applyMotion(): void {
  if (typeof document === 'undefined') return;
  if (read()) document.documentElement.setAttribute('data-motion', 'reduced');
  else document.documentElement.removeAttribute('data-motion');
}

/** True when motion should be kept to a minimum: the app setting or the system one. */
export function prefersReducedMotion(): boolean {
  if (read()) return true;
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
