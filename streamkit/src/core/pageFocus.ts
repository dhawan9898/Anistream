// pageFocus.ts - Keyboard and TV remote: closing a page puts focus back on what opened it.

const openers = new Map<string, HTMLElement>();

/** Call as a page opens, before it takes over the screen. */
export function rememberFocus(pageKey: string): void {
  const el = document.activeElement;
  if (el instanceof HTMLElement && el !== document.body) openers.set(pageKey, el);
  else openers.delete(pageKey);
}

/** Call as a page closes. The poster may still be hidden for its flight home, so this waits a moment. */
export function restoreFocus(pageKey: string): void {
  const opener = openers.get(pageKey);
  openers.delete(pageKey);
  if (!opener) return;
  window.setTimeout(() => {
    const now = document.activeElement;
    // Something else took focus meanwhile: leave it.
    if (!opener.isConnected || (now && now !== document.body && !now.closest('.leaving'))) return;
    opener.focus({ preventScroll: true });
  }, 450);
}
