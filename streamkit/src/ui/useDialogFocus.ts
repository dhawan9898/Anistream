// useDialogFocus.ts - Focus handling for modal layers (dialogs, pickers, player panels).
//
// When a layer opens, keyboard / D-pad / screen-reader focus moves into it (the preferred element,
// else the first focusable one, else the container), so the next key press does not land on the
// screen hidden behind it. Tab and Shift+Tab stay inside the layer. When it closes, focus goes
// back to whatever had it before (usually the button that opened it), so a TV remote user is not
// dropped at the top of the page.
import { useEffect, useRef, type RefObject } from 'react';
import { noteDialogOpener } from '../core/pageFocus.ts';

const FOCUSABLE = 'button:not([disabled]), [href], iframe, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialogFocus<T extends HTMLElement>(open: boolean): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;
    if (root && previous) noteDialogOpener(root, previous);
    if (root) {
      const preferred = root.querySelector<HTMLElement>('[data-autofocus]:not([disabled])')
        ?? root.querySelector<HTMLElement>('[aria-current="true"], [aria-pressed="true"], [aria-checked="true"]')
        ?? root.querySelector<HTMLElement>(FOCUSABLE);
      const target = preferred ?? root;
      if (target === root && !root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
      // preventScroll: a long list must not jump; the browser still scrolls the item into view
      // once the user moves with the keys.
      try { target.focus({ preventScroll: true }); } catch { target.focus(); }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !ref.current) return;
      const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      // Only when focus is still inside the closing layer (or was lost to <body>).
      const active = document.activeElement;
      if (previous && previous.isConnected && (!active || active === document.body || root?.contains(active))) {
        try { previous.focus({ preventScroll: true }); } catch { /* element gone */ }
      }
    };
  }, [open]);
  return ref;
}
