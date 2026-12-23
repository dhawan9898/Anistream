// GenreScreen.tsx - Browse one genre: a poster grid that keeps loading more
// as you scroll, with a Netflix-style "Categories" switcher in the header.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Loader2 } from 'lucide-react';
import type { AnimeItem } from '../providers/aniCliCore';
import { getAnimeByGenre, type Genre } from '../providers/catalogService';
import { PosterCard } from '../components/PosterCard';
import { ErrorState } from 'streamkit/ui/ErrorState.tsx';
import { GenrePicker } from '../components/GenrePicker';
import { hapticLight } from '../services/hapticsService';

interface GenreScreenProps {
  genre: Genre;
  onBack: () => void;
  onSelectGenre: (genre: Genre) => void;
  onSelectAnime: (anime: AnimeItem) => void;
}

export const GenreScreen: React.FC<GenreScreenProps> = ({ genre, onBack, onSelectGenre, onSelectAnime }) => {
  const [items, setItems] = useState<AnimeItem[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  // The site's own link to the next page (undefined for AniList-backed
  // listings, which page by number).
  const nextPathRef = useRef<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  // The last page didn't load: the list stays, with a button to try that page again.
  const [failed, setFailed] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const loadingRef = useRef(false);

  const loadNext = useCallback(async () => {
    if (loadingRef.current || !hasMore) return;
    loadingRef.current = true;
    setLoading(true);
    setFailed(false);
    const next = page + 1;
    try {
      const result = await getAnimeByGenre(genre, next, nextPathRef.current);
      // No first page at all is a failure too (the lookup answers empty rather than throwing).
      if (next === 1 && result.items.length === 0) { setFailed(true); return; }
      nextPathRef.current = result.nextPath;
      setItems(prev => {
        const seen = new Set(prev.map(i => i.id));
        return [...prev, ...result.items.filter(i => !seen.has(i.id))];
      });
      setPage(next);
      setHasMore(result.hasMore && result.items.length > 0);
    } catch (err) {
      console.warn('[GenreScreen] page load failed:', err);
      setFailed(true);
    } finally {
      setLoading(false);
      loadingRef.current = false;
    }
  }, [genre, page, hasMore]);

  // First page on mount (App keys this screen by genre, so a genre switch
  // remounts with fresh state).
  useEffect(() => {
    loadNext();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    // After a failure only the button asks again, or every scroll would repeat the request.
    if (!failed && el.scrollHeight - el.scrollTop - el.clientHeight < 600) loadNext();
  };

  return (
    <div onScroll={handleScroll} className="screen-scroll" style={{ paddingBottom: '108px' }}>
      <div className="screen-bar">
        <button
          onClick={() => { hapticLight(); onBack(); }}
          className="interactive btn-ghost round"
          aria-label="Back"
        >
          <ArrowLeft size={20} />
        </button>
        <h1 className="screen-title browse-title" style={{ flex: 1 }}>{genre.name}</h1>
        <button
          onClick={() => { hapticLight(); setPickerOpen(true); }}
          className="interactive btn-ghost sort-btn"
        >
          <span>Categories</span>
          <ChevronDown size={16} />
        </button>
      </div>

      <div className="grid-collection" style={{ padding: '4px 20px' }}>
        {items.map(anime => (
          <PosterCard key={anime.id} anime={anime} onSelect={onSelectAnime} />
        ))}
        {page === 0 && loading && Array.from({ length: 9 }).map((_, i) => (
          <div key={i} className="skeleton tile-skeleton" />
        ))}
      </div>

      {loading && page > 0 && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '20px', color: 'var(--text-secondary)' }}>
          <Loader2 size={22} className="animate-spin" />
        </div>
      )}
      {!loading && failed && (
        <ErrorState
          compact={items.length > 0}
          message={`Couldn't load ${items.length > 0 ? 'more' : genre.name} titles. Check your connection.`}
          onRetry={() => loadNext()}
        />
      )}
      {!loading && !failed && items.length === 0 && (
        <p style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-secondary)', fontSize: '14px' }}>
          No {genre.name} titles found.
        </p>
      )}

      <GenrePicker
        open={pickerOpen}
        selectedSlug={genre.slug}
        onClose={() => setPickerOpen(false)}
        onSelect={(g) => {
          setPickerOpen(false);
          if (g.slug !== genre.slug) onSelectGenre(g);
        }}
      />
    </div>
  );
};
