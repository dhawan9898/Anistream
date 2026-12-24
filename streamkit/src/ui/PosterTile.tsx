// PosterTile.tsx - One poster in a rail or grid: tap opens the title (the poster flies there), holding
// it (or the context-menu key) opens the quick preview. Each app maps its own item onto it.
import React, { useEffect, useRef } from 'react';
import { FadeImage } from './FadeImage.tsx';
import { posterRect } from '../core/sharedTransition.ts';

const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE_PX = 10;

export interface PosterTileProps {
  title: string;
  /** Image attributes (src, srcSet); nothing when the title has no poster. */
  image?: React.ImgHTMLAttributes<HTMLImageElement>;
  /** Fixed width inside a rail; omit to fill a grid cell. */
  width?: number;
  /** Text under the poster. */
  caption?: string;
  /** Top corner: something new or unusual about this title. */
  badge?: string;
  /** Bottom corner: a rating, a language. */
  note?: string;
  highlighted?: boolean;
  onSelect: (rect?: DOMRect) => void;
  onPreview: () => void;
  /** The title is likely to be opened next (hover, focus). */
  onWarm?: () => void;
  onPress?: () => void;
}

export const PosterTile: React.FC<PosterTileProps> = ({ title, image, width, caption, badge, note, highlighted, onSelect, onPreview, onWarm, onPress }) => {
  const posterRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef(0);
  const origin = useRef({ x: 0, y: 0 });
  // Set when a long press fired, so the click that follows the release is ignored.
  const held = useRef(false);
  const cancel = () => { window.clearTimeout(timer.current); timer.current = 0; };
  useEffect(() => cancel, []);
  // OK / Enter held down on a remote: a tap opens on release, a hold shows the preview.
  const keyDown = useRef(false);

  const holdEnter = () => {
    keyDown.current = true;
    held.current = false;
    cancel();
    timer.current = window.setTimeout(() => {
      held.current = true;
      // The key is still down: its repeats must not press whatever the preview focuses.
      const swallow = (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.type === 'keyup') { window.removeEventListener('keydown', swallow, true); window.removeEventListener('keyup', swallow, true); }
      };
      window.addEventListener('keydown', swallow, true);
      window.addEventListener('keyup', swallow, true);
      preview();
    }, LONG_PRESS_MS);
  };

  const select = () => {
    onPress?.();
    onSelect(posterRef.current ? posterRect(posterRef.current) : undefined);
  };
  const preview = () => { onPress?.(); onPreview(); };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={caption && caption !== title ? `${title} - ${caption}` : title}
      className={`tile poster-card${highlighted ? ' highlighted' : ''}`}
      style={width ? { flex: `0 0 ${width}px`, width } : undefined}
      onClick={() => {
        if (held.current) { held.current = false; return; }
        select();
      }}
      onPointerDown={e => {
        held.current = false;
        origin.current = { x: e.clientX, y: e.clientY };
        cancel();
        timer.current = window.setTimeout(() => { held.current = true; preview(); }, LONG_PRESS_MS);
      }}
      onPointerMove={e => {
        if (timer.current && Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > MOVE_TOLERANCE_PX) cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onContextMenu={e => e.preventDefault()}
      onMouseEnter={onWarm}
      onFocus={onWarm}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) holdEnter(); }
        else if (e.key === ' ') { e.preventDefault(); select(); }
        else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); preview(); }
      }}
      onKeyUp={e => {
        if (e.key !== 'Enter' || !keyDown.current) return;
        keyDown.current = false;
        cancel();
        if (!held.current) select();
        held.current = false;
      }}
      onBlur={() => { if (keyDown.current) { keyDown.current = false; cancel(); } }}
    >
      <div ref={posterRef} className="tile-poster">
        {image?.src
          ? <FadeImage sizes={width ? `${width}px` : '(max-width: 600px) 33vw, 180px'} {...image} alt="" loading="lazy" />
          : <span className="tile-noart">{title}</span>}
        {badge && <span className="tile-badge">{badge}</span>}
        {note && <span className="tile-note">{note}</span>}
      </div>
      {caption && <div className="tile-caption">{caption}</div>}
    </div>
  );
};
