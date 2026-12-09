import type { KeyboardEvent } from 'react';

/** Props that make a non-button element (a card) behave like a button for keyboards and screen readers. */
export const pressable = (label: string, onPress: () => void) => ({
  role: 'button' as const,
  tabIndex: 0,
  'aria-label': label,
  onClick: onPress,
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
    // Ignore keys pressed on nested controls (e.g. the Remove button inside a card).
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onPress();
    }
  }
});
