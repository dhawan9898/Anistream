// HeroCarousel.tsx - Netflix-style featured banner: swipe between the top
// titles (native scroll-snap, so it tracks the finger 1:1), with page dots and
// an auto-advance that steps aside while the user is touching, hovering or focusing it, when a
// screen covers it, and when Reduce Motion is on. A press that lands while an auto-advance is
// sliding brings back the slide the user saw, so a button never acts on the next title. The
// picture fills the top of the screen, drifts behind its text as you swipe, and lights the page below.
// Data-agnostic: each app maps its own items to HeroSlide.
import React, { useEffect, useRef, useState } from 'react';
import { Play, Plus, Check, Info } from 'lucide-react';
import { Ambient } from './Ambient.tsx';
import { FadeImage } from './FadeImage.tsx';
import { prefersReducedMotion } from '../core/motion.ts';
import { RAIL_QUERY } from './Dock.tsx';

const AUTO_ADVANCE_MS = 6000;
// After a manual swipe, wait this long before auto-advancing again.
const USER_IDLE_MS = 10000;
// Longer than a smooth scroll to the next slide takes.
const ADVANCE_SLIDE_MS = 700;

export interface HeroSlide {
  key: string;
  title: string;
  image: string;
  /** Facts under the title, e.g. ['TV', '12 eps']. */
  chips: string[];
  /** Follows the chips on the same line, e.g. genres. */
  subline?: string;
  description?: string;
  saved: boolean;
}

export interface HeroCarouselProps {
  slides: HeroSlide[];
  rankLabel: string;
  primaryLabel: string;
  onPrimary: (key: string) => void;
  /** Adds an "Info" button next to the primary one. */
  onSecondary?: (key: string) => void;
  onToggleSaved: (key: string) => void;
  /** Show the words "My List" next to the +/check icon. */
  showListLabel?: boolean;
  /** True while another screen covers this one - no auto-advance then. */
  paused?: boolean;
}

/** The bar is a rail on the left (TV, tablet, desktop). */
const onRail = () => { try { return !!window.matchMedia?.(RAIL_QUERY).matches; } catch { return false; } };

/** Distance from one slide to the next (read from the layout, so any gap counts). */
function slideStep(track: HTMLDivElement): number {
  const first = track.children[0] as HTMLElement | undefined;
  const second = track.children[1] as HTMLElement | undefined;
  return (second && first ? second.offsetLeft - first.offsetLeft : track.clientWidth) || 1;
}

export const HeroCarousel: React.FC<HeroCarouselProps> = ({
  slides, rankLabel, primaryLabel, onPrimary, onSecondary, onToggleSaved, showListLabel = false, paused = false
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lastTouchRef = useRef<number>(0);
  // Pointer over the carousel, or focus inside it (keyboard, TV remote, screen reader).
  const holdRef = useRef(false);
  // While an auto-advance slides: the slide it left, and until when.
  const advancingRef = useRef<{ from: number; until: number } | null>(null);
  const [index, setIndex] = useState<number>(0);
  // Android keeps the page "visible" in the background, so the app says when it is left.
  const appHiddenRef = useRef(false);
  // Left/Right moved to another slide: which button gets focus once that slide is live.
  const focusSideRef = useRef<'first' | 'last' | null>(null);
  const ready = slides.length > 0;

  useEffect(() => {
    const hide = () => { appHiddenRef.current = true; };
    const show = () => { appHiddenRef.current = false; lastTouchRef.current = Date.now(); };
    window.addEventListener('streamkit:pause', hide);
    window.addEventListener('streamkit:resume', show);
    return () => {
      window.removeEventListener('streamkit:pause', hide);
      window.removeEventListener('streamkit:resume', show);
    };
  }, []);

  // A TV (rail, no touch screen) starts on the main button, where the remote expects to be.
  useEffect(() => {
    if (!ready || paused || !onRail() || navigator.maxTouchPoints > 0) return;
    if (document.activeElement !== document.body || document.querySelector('[data-modal-root]')) return;
    trackRef.current?.querySelector<HTMLElement>('.hero-play')?.focus({ preventScroll: true });
    // Only when the slides first arrive: later renders must not pull focus back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    const side = focusSideRef.current;
    if (!side) return;
    focusSideRef.current = null;
    const buttons = trackRef.current?.children[index]?.querySelectorAll<HTMLElement>('.hero-actions button');
    buttons?.[side === 'first' ? 0 : buttons.length - 1]?.focus({ preventScroll: true });
  }, [index]);

  // On the rail the dots are off the remote's path: Right past the last button (or Left before the
  // first) changes the title instead. Left on the first title still reaches the rail.
  const onActionKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onRail() || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const forward = e.key === 'ArrowRight';
    const edge = forward ? e.currentTarget.lastElementChild : e.currentTarget.firstElementChild;
    const next = index + (forward ? 1 : -1);
    if (e.target !== edge || next < 0 || next >= slides.length) return;
    e.preventDefault();
    focusSideRef.current = forward ? 'first' : 'last';
    choose(next);
  };

  // Current slide follows the scroll position (rAF-throttled).
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setIndex(Math.max(0, Math.min(slides.length - 1, Math.round(track.scrollLeft / slideStep(track)))));
      });
    };
    track.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      track.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [slides.length]);

  /** A title chosen by hand. It ends an auto-advance on its way, or the next press would undo the choice. */
  const choose = (i: number) => {
    markTouched();
    advancingRef.current = null;
    goTo(i);
  };

  const goTo = (i: number) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollTo({ left: i * slideStep(track), behavior: 'smooth' });
  };

  // Auto-advance; skipped while hidden, covered, or recently touched.
  useEffect(() => {
    if (slides.length < 2 || paused) return;
    const timer = window.setInterval(() => {
      if (document.hidden || appHiddenRef.current || holdRef.current || prefersReducedMotion() || Date.now() - lastTouchRef.current < USER_IDLE_MS) return;
      const track = trackRef.current;
      if (!track) return;
      const current = Math.round(track.scrollLeft / slideStep(track));
      advancingRef.current = { from: current, until: Date.now() + ADVANCE_SLIDE_MS };
      goTo((current + 1) % slides.length);
    }, AUTO_ADVANCE_MS);
    return () => window.clearInterval(timer);
  }, [slides.length, paused]);

  const markTouched = () => { lastTouchRef.current = Date.now(); };

  // A press during an auto-advance: put back the slide that was on screen when the finger came down.
  const onPress = () => {
    markTouched();
    const advancing = advancingRef.current;
    advancingRef.current = null;
    const track = trackRef.current;
    if (!advancing || !track || Date.now() > advancing.until) return;
    track.scrollTo({ left: advancing.from * slideStep(track), behavior: 'instant' });
  };

  if (slides.length === 0) return <div className="skeleton hero-stage hero-loading" />;

  return (
    <section className="hero-stage" aria-label="Featured">
      <Ambient image={slides[Math.min(index, slides.length - 1)].image} />
      <div
        ref={trackRef}
        className="hero-track"
        onTouchStart={onPress}
        onPointerDown={onPress}
        onWheel={markTouched}
        onPointerEnter={e => { if (e.pointerType === 'mouse') holdRef.current = true; }}
        onPointerLeave={e => { if (e.pointerType === 'mouse') holdRef.current = false; }}
        onFocus={() => { holdRef.current = true; }}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) holdRef.current = false; }}
      >
        {slides.map((slide, i) => (
          <article key={slide.key} className="hero-slide">
            <div className="hero-art">
              <FadeImage src={slide.image} alt="" loading={i < 2 ? 'eager' : 'lazy'} fetchPriority={i === 0 ? 'high' : 'auto'} className="hero-img" />
            </div>
            <div className="hero-shade" />
            <div className="hero-copy">
              <p className="hero-kicker"><b>{i + 1}</b> {rankLabel}</p>
              <h1 className="hero-title">{slide.title}</h1>
              <p className="hero-meta">{[...slide.chips, slide.subline].filter(Boolean).join(' · ')}</p>
              {slide.description && <p className="hero-desc">{slide.description}</p>}
              {/* Only the slide on screen takes focus; swiping still works over the others. */}
              <div className="hero-actions" inert={i !== index} onKeyDown={onActionKey}>
                <button onClick={() => onPrimary(slide.key)} className="interactive btn-light hero-play">
                  <Play size={18} fill="currentColor" aria-hidden="true" />
                  <span>{primaryLabel}</span>
                </button>
                {onSecondary && (
                  <button onClick={() => onSecondary(slide.key)} className="interactive btn-ghost" aria-label="More info">
                    <Info size={18} aria-hidden="true" />
                    <span>Info</span>
                  </button>
                )}
                <button
                  onClick={() => onToggleSaved(slide.key)}
                  className={`interactive btn-ghost${showListLabel ? '' : ' round'}`}
                  aria-label={slide.saved ? 'Remove from My List' : 'Add to My List'}
                  aria-pressed={slide.saved}
                >
                  {slide.saved ? <Check size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
                  {showListLabel && <span>My List</span>}
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>

      {slides.length > 1 && (
        <div className="hero-dots" role="tablist" aria-label="Featured titles">
          {slides.map((slide, i) => (
            <button
              key={slide.key}
              role="tab"
              tabIndex={onRail() ? -1 : undefined}
              aria-selected={i === index}
              aria-label={`Show ${slide.title}`}
              onClick={() => choose(i)}
              className={`hero-dot${i === index ? ' active' : ''}${paused ? ' still' : ''}`}
            />
          ))}
        </div>
      )}
    </section>
  );
};
