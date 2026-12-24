// ServerShelf.tsx - Titles from the viewer's own server: a rail on Home, a grid in Search. Nothing is
// shown without a signed-in server.
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { RailSection, RailSkeleton } from 'streamkit/ui/Rail.tsx';
import { PosterCard } from './PosterCard';
import type { AnimeItem } from '../providers/aniCliCore';
import { getServer, serverClient, subscribeServer } from '../services/serverAccount.ts';

type Select = (anime: AnimeItem, rect?: DOMRect) => void;

/** What `load` answers for the signed-in server, or why it could not. */
function useServerTitles(key: string | null, load: () => Promise<AnimeItem[]>, delayMs: number) {
  const server = useSyncExternalStore(subscribeServer, getServer);
  const [state, setState] = useState<{ items: AnimeItem[] | null; failed: boolean }>({ items: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  const wanted = server && key !== null ? `${server.url}|${server.userId}|${key}` : null;
  useEffect(() => {
    setState({ items: null, failed: false });
    if (wanted === null) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      load().then(
        items => { if (!cancelled) setState({ items, failed: false }); },
        () => { if (!cancelled) setState({ items: [], failed: true }); }
      );
    }, delayMs);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // `wanted` names everything `load` depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, attempt]);
  return { server: wanted === null ? null : server, ...state, retry: () => setAttempt(n => n + 1) };
}

const Unreachable: React.FC<{ name: string; onRetry: () => void }> = ({ name, onRetry }) => (
  <p role="status" style={{ padding: '0 20px', fontSize: '13px', color: 'var(--text-secondary)' }}>
    Couldn't reach {name}.{' '}
    <button type="button" className="interactive" onClick={onRetry} style={{ minHeight: 44, background: 'none', border: 'none', color: 'var(--accent-text, var(--accent-primary))', fontWeight: 700 }}>
      Try again
    </button>
  </p>
);

export const ServerRail: React.FC<{ width: number; onSelect: Select; refreshKey?: unknown }> = ({ width, onSelect, refreshKey }) => {
  const { server, items, failed, retry } = useServerTitles(`recent|${String(refreshKey ?? '')}`, () => serverClient()!.recent(), 0);
  if (!server || (items && items.length === 0 && !failed)) return null;
  if (failed) return <Unreachable name={server.serverName} onRetry={retry} />;
  return (
    <RailSection title={`On ${server.serverName}`}>
      {items ? items.map(anime => <PosterCard key={anime.id} anime={anime} width={width} onSelect={onSelect} />) : <RailSkeleton width={width} />}
    </RailSection>
  );
};

export const ServerResults: React.FC<{ query: string; onSelect: Select; onCount: (count: number) => void }> = ({ query, onSelect, onCount }) => {
  const term = query.trim();
  const { server, items, failed, retry } = useServerTitles(term ? `search|${term}` : null, () => serverClient()!.titles(term), 300);
  const count = items?.length ?? 0;
  useEffect(() => { onCount(count); }, [count, onCount]);
  if (!server || (!failed && count === 0)) return null;
  if (failed) return <Unreachable name={server.serverName} onRetry={retry} />;
  return (
    <div style={{ padding: '16px 20px 0 20px' }}>
      <h2 className="section-title">On {server.serverName} ({count})</h2>
      <div className="grid-collection">
        {items!.map(anime => <PosterCard key={anime.id} anime={anime} onSelect={onSelect} />)}
      </div>
    </div>
  );
};
