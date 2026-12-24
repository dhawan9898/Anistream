// pageFocus.ts - Keyboard and TV remote: closing a page puts focus back on what opened it.

const openers = new Map<string, HTMLElement>();
// What had focus before each open dialog: a page opened from inside one returns there.
const dialogOpeners = new WeakMap<Element, HTMLElement>();

export function noteDialogOpener(dialog: Element, opener: HTMLElement): void {
  dialogOpeners.set(dialog, opener);
}

/** True when a remote or keyboard is driving (focus is showing), not a finger or mouse. */
export function usingKeys(): boolean {
  const el = document.activeElement;
  return !!el && el !== document.body && el.matches(':focus-visible');
}

/**
 * Moves focus into a layer that just opened: onto `target` as soon as it exists and is enabled,
 * waiting on `fallback` (Back) until then. Never takes focus the viewer has moved within the layer.
 */
export function focusWhenReady(root: HTMLElement, target: string, fallback?: string, done?: () => void): () => void {
  let parked: HTMLElement | null = null;
  const free = () => {
    const now = document.activeElement;
    return !now || now === parked || !root.contains(now);
  };
  const attempt = () => {
    const el = root.querySelector<HTMLElement>(`:is(${target}):not([disabled])`);
    if (el) {
      if (free()) el.focus({ preventScroll: true });
      stop();
      done?.();
    } else if (fallback && !parked && free()) {
      parked = root.querySelector<HTMLElement>(fallback);
      parked?.focus({ preventScroll: true });
    }
  };
  const observer = new MutationObserver(attempt);
  const stop = () => { observer.disconnect(); window.clearTimeout(timer); };
  const timer = window.setTimeout(() => observer.disconnect(), 20000);
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  attempt();
  return stop;
}

/** Call as a page opens, before it takes over the screen. */
export function rememberFocus(pageKey: string): void {
  let el = document.activeElement;
  for (let node = el; node; node = node.parentElement) {
    const back = dialogOpeners.get(node);
    if (back) { el = back; break; }
  }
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
