// sharedTransition.ts - Says which poster is flying where. A tapped poster flies to its place on the
// title page, and flies home again when that page closes (ui/PosterFlight.tsx draws both).

export interface SharedImage {
  poster?: string;
  banner?: string;
}

export interface CardRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Flight {
  id: number;
  direction: 'open' | 'close';
  image: string;
  from: CardRect;
  /** The poster on the page underneath: hidden while its copy is in the air. */
  card?: HTMLElement;
}

interface Origin { card?: HTMLElement; image: string }

export const TITLE_POSTER_ID = 'detail-poster-target';

let current: Flight | null = null;
let nextId = 0;
const listeners = new Set<(flight: Flight | null) => void>();
// Which element a measured rect came from, so callers only pass the rect around.
const rectOwners = new WeakMap<object, HTMLElement>();
// One entry per open title page (the app's own key for it).
const origins = new Map<string, Origin>();

const emit = (flight: Flight | null) => {
  current = flight;
  listeners.forEach(fn => fn(flight));
};

const toRect = (r: CardRect): CardRect => ({ top: r.top, left: r.left, width: r.width, height: r.height });

export function subscribeFlight(fn: (flight: Flight | null) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => { listeners.delete(fn); };
}

export function endFlight(id: number): void {
  if (current?.id === id) emit(null);
}

/** The card a poster left: hidden while its copy is in the air. */
export function setCardHidden(card: HTMLElement, hidden: boolean): void {
  card.style.visibility = hidden ? 'hidden' : '';
}

/** Measures a poster so it can be flown from (and back to) later. */
export function posterRect(card: HTMLElement): DOMRect {
  const rect = card.getBoundingClientRect();
  rectOwners.set(rect, card);
  return rect;
}

/** Newest title page's poster slot; pages stack, so it is the last one. */
export function findTitlePoster(): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>(`#${TITLE_POSTER_ID}`);
  return all.length ? all[all.length - 1] : null;
}

/**
 * Where an element sits once the screen it is on is back at full size: screens shrink a little while
 * another one covers them.
 */
export function restingRect(el: HTMLElement): CardRect {
  const rect = toRect(el.getBoundingClientRect());
  const screen = el.closest<HTMLElement>('.tab-pane, .overlay');
  const scale = screen ? parseFloat(getComputedStyle(screen).scale) : NaN;
  if (!screen || !Number.isFinite(scale) || scale <= 0 || scale === 1) return rect;
  const s = screen.getBoundingClientRect();
  const cx = s.left + s.width / 2;
  const cy = s.top + s.height / 2;
  return {
    left: cx + (rect.left - cx) / scale,
    top: cy + (rect.top - cy) / scale,
    width: rect.width / scale,
    height: rect.height / scale
  };
}

const onScreen = (r: CardRect) =>
  r.width > 1 && r.height > 1 && r.top + r.height * 0.5 > 0 && r.left + r.width * 0.5 > 0
  && r.top + r.height * 0.5 < window.innerHeight && r.left + r.width * 0.5 < window.innerWidth;

export function startSharedTransition(rect: DOMRect | CardRect, item: SharedImage, pageKey: string): void {
  const image = item.poster || item.banner;
  if (!image) return;
  const card = rectOwners.get(rect);
  origins.set(pageKey, { card, image });
  emit({ id: ++nextId, direction: 'open', image, from: toRect(rect), card });
}

/**
 * Call as a title page starts closing. Flies its poster back to the card it came from; returns false
 * (and does nothing) when either end is not on screen, so the page just closes.
 */
export function returnSharedTransition(pageKey: string): boolean {
  const origin = origins.get(pageKey);
  origins.delete(pageKey);
  const poster = findTitlePoster();
  if (!origin?.card?.isConnected || !poster) return false;
  if (origin.card.closest('[data-active="false"]')) return false;
  const from = toRect(poster.getBoundingClientRect());
  if (!onScreen(from) || !onScreen(restingRect(origin.card))) return false;
  poster.style.visibility = 'hidden';
  emit({ id: ++nextId, direction: 'close', image: origin.image, from, card: origin.card });
  return true;
}

/** Drops a page that went away without closing (a tab switch). */
export function forgetSharedOrigins(): void {
  origins.clear();
}
