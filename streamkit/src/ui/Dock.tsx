// Dock.tsx - The floating liquid-glass bottom bar. Touching it magnifies the
// bar and the selection lens follows the finger across the tabs; lifting
// selects the tab under it. Keyboard / screen-reader activation (a click with
// no pointer, detail 0) is handled separately.
import React, { useEffect, useRef, useState } from 'react';

// Tablets, TVs and desktop browsers: the bar becomes a rail on the left edge (more room for rows,
// reachable with a remote's D-pad). <html data-nav="rail"> lets the screens make room for it.
export const RAIL_QUERY = '(min-width: 900px) and (min-aspect-ratio: 4/3)';

function useRail(): boolean {
  const query = () => { try { return !!window.matchMedia?.(RAIL_QUERY).matches; } catch { return false; } };
  const [rail, setRail] = useState(query);
  useEffect(() => {
    let mq: MediaQueryList | undefined;
    try { mq = window.matchMedia?.(RAIL_QUERY); } catch { mq = undefined; }
    const update = () => setRail(!!mq?.matches);
    mq?.addEventListener?.('change', update);
    return () => mq?.removeEventListener?.('change', update);
  }, []);
  useEffect(() => {
    if (rail) document.documentElement.setAttribute('data-nav', 'rail');
    else document.documentElement.removeAttribute('data-nav');
  }, [rail]);
  return rail;
}

export interface DockTab<T extends string = string> {
  id: T;
  label: string;
  icon: React.ComponentType<{ size?: number }>;
}

interface DockProps<T extends string> {
  tabs: DockTab<T>[];
  currentTab: T;
  // Slides away while a title page or the player is open.
  hidden: boolean;
  // A title/genre page is open: re-selecting the current tab should close it.
  hasOverlay: boolean;
  onSelect: (tab: T) => void;
  // Extra distance from the bottom edge (CSS length); defaults to the stylesheet value.
  bottom?: string;
}

export function Dock<T extends string>({ tabs: TABS, currentTab, hidden, hasOverlay, onSelect, bottom }: DockProps<T>) {
  const dockRef = useRef<HTMLElement | null>(null);
  const [pressIdx, setPressIdx] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const rail = useRail();

  // Scrolling down makes the bar smaller and drops its labels; scrolling up, or changing screen,
  // brings it back. Written straight to the element: a scroll must not re-render anything.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    wrap.dataset.compact = 'false';
    if (rail) return;
    let target: EventTarget | null = null;
    let last = 0;
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || !el.classList.contains('screen-scroll')) return;
      const y = el.scrollTop;
      if (el !== target) { target = el; last = y; return; }
      if (y < 80) wrap.dataset.compact = 'false';
      else if (Math.abs(y - last) < 12) return;
      else wrap.dataset.compact = String(y > last);
      last = y;
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, [rail, currentTab, hasOverlay]);

  // Which tab is under the finger: along the bar, or down the rail.
  const tabIndexAt = (clientX: number, clientY = 0) => {
    const rect = dockRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    const ratio = rail
      ? (clientY - rect.top - 6) / Math.max(1, rect.height - 12)
      : (clientX - rect.left - 6) / Math.max(1, rect.width - 12);
    return Math.max(0, Math.min(TABS.length - 1, Math.floor(ratio * TABS.length)));
  };

  const currentIdx = TABS.findIndex(t => t.id === currentTab);
  const shouldSwitch = (tab: T) => tab !== currentTab || hasOverlay;

  return (
    <div ref={wrapRef} className={`dock-wrap${hidden ? ' hidden' : ''}${rail ? ' rail' : ''}`} style={bottom && !rail ? { bottom } : undefined} aria-hidden={hidden} inert={hidden}>
      <nav
        ref={dockRef}
        className="glass-dock"
        aria-label="Main"
        data-pressed={pressIdx !== null}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setPressIdx(tabIndexAt(e.clientX, e.clientY));
        }}
        onPointerMove={(e) => {
          if (pressIdx !== null) setPressIdx(tabIndexAt(e.clientX, e.clientY));
        }}
        onPointerUp={() => {
          if (pressIdx === null) return;
          const tab = TABS[pressIdx];
          setPressIdx(null);
          if (shouldSwitch(tab.id)) onSelect(tab.id);
        }}
        onPointerCancel={() => setPressIdx(null)}
      >
        <div
          className="dock-indicator"
          style={rail ? {
            height: `calc((100% - 12px) / ${TABS.length})`,
            transform: `translateY(${(pressIdx ?? currentIdx) * 100}%)`
          } : {
            width: `calc((100% - 12px) / ${TABS.length})`,
            transform: `translateX(${(pressIdx ?? currentIdx) * 100}%)`
          }}
        />
        {TABS.map((tab, i) => {
          const Icon = tab.icon;
          const active = (pressIdx ?? currentIdx) === i;
          return (
            <button
              key={tab.id}
              onClick={(e) => {
                // Touch and mouse are handled on pointer up; a click with no
                // pointer (detail 0) is keyboard or screen-reader activation.
                if (e.detail === 0 && shouldSwitch(tab.id)) onSelect(tab.id);
              }}
              className={`dock-item ${active ? 'active' : ''}`}
              aria-label={tab.label}
              aria-current={currentTab === tab.id ? 'page' : undefined}
            >
              <Icon size={20} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
