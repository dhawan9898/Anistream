// PosterFlight.tsx - Draws the poster in the air between a card and a title page (core/sharedTransition.ts).
//
//  - The copy is laid out once at its destination and moved with a compositor-only transform.
//  - Opening waits until the (lazy) title page has mounted and stopped moving, then flies. The page
//    only fades in meanwhile (.shared-open), so the target holds still.
//  - The copy is removed with no fade, exactly on top of the real poster, so nothing pops.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { endFlight, findTitlePoster, restingRect, setCardHidden, subscribeFlight, type CardRect, type Flight } from '../core/sharedTransition.ts';
import { prefersReducedMotion } from '../core/motion.ts';

const OPEN_MS = 460;
const CLOSE_MS = 380;
const EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
// Give up waiting for the title page after this long.
const TARGET_TIMEOUT_MS = 900;

// A wide card (Continue Watching) shows different artwork: the poster then grows out of its middle
// instead of being squashed into its shape.
function fit(rect: CardRect, aspect: number): CardRect {
  const width = Math.min(rect.width, rect.height * aspect);
  return { top: rect.top, height: rect.height, width, left: rect.left + (rect.width - width) / 2 };
}
const isWide = (r: CardRect) => r.width > r.height;

export const PosterFlight: React.FC = () => {
  const [flight, setFlight] = useState<Flight | null>(null);
  const proxyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => subscribeFlight(setFlight), []);

  useLayoutEffect(() => {
    if (!flight) return;
    const { card } = flight;
    let from = flight.from;
    // Only a matching poster leaves a gap behind; a wide card stays where it is.
    const hides = !!card && card.offsetWidth <= card.offsetHeight;
    if (hides) setCardHidden(card, true);
    const started = performance.now();
    let raf = 0;
    let animation: Animation | null = null;
    let lastKey = '';
    let stableFrames = 0;
    // The title page's own poster, hidden until its copy lands on it.
    let slot: HTMLElement | null = null;
    const end = () => endFlight(flight.id);

    const fly = (dest: CardRect, page?: HTMLElement) => {
      const proxy = proxyRef.current;
      const fadeIn = isWide(from);
      const fadeOut = isWide(dest);
      const to = fadeOut ? fit(dest, from.width / from.height) : dest;
      if (fadeIn) from = fit(from, to.width / to.height);
      if (page) { slot = page; setCardHidden(page, true); }
      if (!proxy || to.width < 1 || to.height < 1 || prefersReducedMotion()) return end();
      Object.assign(proxy.style, { top: `${to.top}px`, left: `${to.left}px`, width: `${to.width}px`, height: `${to.height}px` });
      const start = `translate3d(${from.left - to.left}px, ${from.top - to.top}px, 0) scale(${from.width / to.width}, ${from.height / to.height})`;
      animation = proxy.animate(
        [{ transform: start, opacity: fadeIn ? 0 : 1 }, { opacity: 1, offset: 0.3 }, { opacity: 1, offset: 0.7 }, { transform: 'none', opacity: fadeOut ? 0 : 1 }],
        { duration: flight.direction === 'open' ? OPEN_MS : CLOSE_MS, easing: EASING, fill: 'both' }
      );
      animation.onfinish = () => {
        // Hand over only once the page's own poster has painted.
        const img = page?.querySelector('img');
        if (!img || img.complete) return end();
        img.addEventListener('load', end, { once: true });
        img.addEventListener('error', end, { once: true });
        window.setTimeout(end, 500);
      };
    };

    const waitForPage = () => {
      const target = findTitlePoster();
      if (target) {
        const r = target.getBoundingClientRect();
        const key = [r.top, r.left, r.width, r.height].map(Math.round).join('|');
        stableFrames = key === lastKey ? stableFrames + 1 : 0;
        lastKey = key;
        if (stableFrames >= 2) return fly(r, target);
      }
      if (performance.now() - started > TARGET_TIMEOUT_MS) return end();
      raf = requestAnimationFrame(waitForPage);
    };

    if (flight.direction === 'open') raf = requestAnimationFrame(waitForPage);
    else if (card) fly(restingRect(card));
    else end();

    return () => {
      cancelAnimationFrame(raf);
      animation?.cancel();
      if (hides) setCardHidden(card, false);
      if (slot) setCardHidden(slot, false);
    };
  }, [flight]);

  if (!flight) return null;
  const { top, left, width, height } = flight.from;
  return (
    <div ref={proxyRef} key={flight.id} aria-hidden="true" className="poster-flight" style={{ top, left, width, height, opacity: width > height ? 0 : 1 }}>
      <img src={flight.image} alt="" draggable={false} />
    </div>
  );
};
