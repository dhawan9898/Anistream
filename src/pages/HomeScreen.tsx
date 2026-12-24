import { SlowNotice } from 'streamkit/ui/SlowNotice.tsx';
import React, { useState, useEffect, useRef, useMemo, useSyncExternalStore } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { getTrendingAnime, refreshBrowsePages, type AnimeItem } from '../providers/aniCliCore';
import { getWatchHistory, isEpisodeFinished, subscribeLibraryChanges, type WatchHistoryItem } from '../services/historyService';
import { usePendingRemovalKey } from 'streamkit/ui/UndoToast.tsx';
import { RailSection, RailSkeleton, ResumeCard } from 'streamkit/ui/Rail.tsx';
import { POPULAR, clearGenrePages, DEFAULT_GENRES, getAnimeByGenre, getAnimeDetails, getGenres, type Genre } from '../providers/catalogService';
import { blendRecommendations } from 'streamkit/core/recommend.ts';
import { genreAffinity, historyEngagement, strongestSeeds } from '../services/forYou';
import { dismissedVersion, getDismissed, subscribeDismissed } from 'streamkit/core/dismissed.ts';
import { getPickedGenres, PICKED_GENRES_EVENT } from 'streamkit/core/onboarding.ts';
import { NOT_INTERESTED_KEY, PICKED_GENRES_KEY } from '../services/suggestionPrefs';
import { PosterCard } from '../components/PosterCard';
import { ServerRail } from '../components/ServerShelf';
import { GenrePicker } from '../components/GenrePicker';
import { HeroCarousel } from '../components/HeroCarousel';
import { AccountAvatarButton } from '../components/AccountAvatarButton.tsx';
import { ErrorState } from 'streamkit/ui/ErrorState.tsx';
import { hapticLight, hapticMedium } from '../services/hapticsService';
import { getEpisodes } from '../providers/library';
import { getUpcomingAnime, type UpcomingAnime } from '../providers/catalogService';
import { checkNewEpisodes, type EpisodeWatermark } from '../services/forYou';
import { openPreview } from '../services/previewService';

// Genres that get their own rail on the home screen, Netflix-style.
// Newest episode seen per show, for New Episodes (see checkNewEpisodes).
const WATERMARK_KEY = 'anistream:episode-watermarks';
const HOME_ROW_GENRES = ['action', 'romance', 'comedy', 'fantasy', 'isekai'];
// Scroll distance after which the hero is mostly gone and the top bar turns solid.
const HERO_SCROLL_PX = 280;
// Poster width in the rows.
const TILE_W = 124;

// One horizontally scrolling genre rail with a "See all" link into the
// full genre page.
const GenreRow: React.FC<{
  genre: Genre;
  onSelectAnime: (anime: AnimeItem) => void;
  onSeeAll: () => void;
  // Bumped by pull to refresh: the rail loads again, keeping its posters until the new ones arrive.
  refreshKey: number;
  // Heading override ("Because You Like Action" for the viewer's favourite genres).
  title?: string;
}> = ({ genre, onSelectAnime, onSeeAll, refreshKey, title }) => {
  const [items, setItems] = useState<AnimeItem[] | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  // Rails are only fetched once they are near the screen, so opening the app
  // doesn't fire a request per rail while most are far below the fold.
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { setNear(true); observer.disconnect(); }
    }, { rootMargin: '600px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    getAnimeByGenre(genre, 1).then(page => {
      if (!cancelled) setItems(prev => (page.items.length === 0 && prev?.length ? prev : page.items.slice(0, 15)));
    }).catch(() => { if (!cancelled) setItems(prev => (prev?.length ? prev : [])); });
    return () => { cancelled = true; };
  }, [genre, near, refreshKey]);

  if (items && items.length === 0) return null;

  return (
    <RailSection ref={rootRef} title={title ?? `${genre.name} Anime`} onSeeAll={() => { hapticLight(); onSeeAll(); }}>
      {items
        ? items.map(anime => <PosterCard key={anime.id} anime={anime} width={TILE_W} onSelect={onSelectAnime} />)
        : <RailSkeleton width={TILE_W} />}
    </RailSection>
  );
};

// A rail of titles picked from the viewer's history (Because You Watched, Top Picks for You).
const PersonalRail: React.FC<{ title: string; items: AnimeItem[]; onSelectAnime: (anime: AnimeItem) => void; badgeOf?: (anime: AnimeItem) => string | undefined }> = ({ title, items, onSelectAnime, badgeOf }) => (
  <RailSection title={title}>
    {items.map(anime => <PosterCard key={anime.id} anime={anime} width={TILE_W} onSelect={onSelectAnime} badge={badgeOf?.(anime)} />)}
  </RailSection>
);

interface ForYou {
  because?: { title: string; items: AnimeItem[] };
  picks: AnimeItem[];
  // Genre names the viewer watches most, strongest first.
  topGenres: string[];
}

interface HomeScreenProps {
  onSelectAnime: (anime: AnimeItem) => void;
  onResumeEpisode: (history: WatchHistoryItem, rect?: DOMRect) => void;
  onSelectGenre: (genre: Genre) => void;
  // True while a player covers this screen.
  paused?: boolean;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  onSelectAnime,
  onResumeEpisode,
  onSelectGenre,
  paused = false
}) => {
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [rowGenres, setRowGenres] = useState<Genre[]>([]);

  useEffect(() => {
    getGenres().then(all => {
      setRowGenres(HOME_ROW_GENRES.map(slug => all.find(g => g.slug === slug)).filter(Boolean) as Genre[]);
    });
  }, []);

  const [history, setHistory] = useState<WatchHistoryItem[]>([]);
  // An entry removed in the Library stays out of Continue Watching while Undo is still offered.
  const removing = usePendingRemovalKey();
  const shownHistory = history.filter(h => h.animeId !== removing);
  const [trending, setTrending] = useState<AnimeItem[]>([]);
  const [loadingTrending, setLoadingTrending] = useState<boolean>(true);
  const [trendingError, setTrendingError] = useState<boolean>(false);
  const [trendingAttempt, setTrendingAttempt] = useState<number>(0);

  // Pull down from the top to refresh, as on CineStream: the home feed and every genre rail load
  // again. What is on screen stays until the new lists arrive; the bubble spins until the feed answers.
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const pullStart = useRef<number | null>(null);
  const PULL_TRIGGER = 64;

  // The top bar is clear over the hero art, and takes the page's background once that has scrolled away.
  const [barSolid, setBarSolid] = useState(false);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const solid = e.currentTarget.scrollTop > HERO_SCROLL_PX;
    setBarSolid(prev => (prev === solid ? prev : solid));
  };

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    // Two fingers, or a zoomed-in screen being moved around, are not a pull.
    const zooming = e.touches.length > 1 || (window.visualViewport?.scale ?? 1) > 1.01;
    pullStart.current = !zooming && e.currentTarget.scrollTop <= 0 && !refreshing ? e.touches[0].clientY : null;
  };
  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (pullStart.current === null) return;
    if (e.touches.length > 1) { pullStart.current = null; setPull(0); return; }
    const dy = e.touches[0].clientY - pullStart.current;
    if (dy <= 0 || e.currentTarget.scrollTop > 0) { if (pull) setPull(0); return; }
    setPull(Math.min(dy * 0.5, 96));
  };
  const onTouchEnd = () => {
    const shouldRefresh = pullStart.current !== null && pull >= PULL_TRIGGER;
    pullStart.current = null;
    setPull(0);
    if (!shouldRefresh) return;
    hapticMedium();
    setRefreshing(true);
    refreshBrowsePages();
    clearGenrePages();
    setTrendingError(false);
    setTrendingAttempt(n => n + 1);
    setRefreshKey(k => k + 1);
  };

  useEffect(() => {
    let cancelled = false;
    getTrendingAnime()
      .then(list => {
        if (cancelled) return;
        setTrending(list);
        setTrendingError(false);
      })
      .catch(err => {
        console.warn('[HomeScreen] trending feed failed:', err);
        if (!cancelled) setTrendingError(true);
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTrending(false);
          setRefreshing(false);
        }
      });
    return () => { cancelled = true; };
  }, [trendingAttempt]);

  const retryTrending = () => {
    setTrendingError(false);
    setLoadingTrending(true);
    setTrendingAttempt(n => n + 1);
  };

  // Continue Watching stays current: it follows library changes while this
  // screen is visible, and reloads once when the player covering it closes
  // (not on every progress save during playback, which would re-render the
  // whole feed under the video every few seconds).
  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    const load = () => getWatchHistory().then(list => { if (!cancelled) setHistory(list); });
    load();
    const unsubscribe = subscribeLibraryChanges(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [paused]);

  // Personal rails from the viewer's history: the related titles of the shows they watched most
  // (AniList recommendations, cached with each title's details), blended so what several shows
  // agree on comes first; never something already in history. Starts a moment after Home settles,
  // so it does not compete with the feed above it.
  const [forYou, setForYou] = useState<ForYou>({ picks: [], topGenres: [] });
  const historyKey = history.slice(0, 15).map(h => `${h.animeId}:${h.episodeNumber}`).join(',');
  // A cleared history takes its rails with it.
  useEffect(() => {
    if (history.length > 0) return;
    setForYou(prev => (prev.because || prev.picks.length || prev.topGenres.length ? { picks: [], topGenres: [] } : prev));
    setNewEpisodes(prev => (prev.length ? [] : prev));
  }, [history.length]);
  useEffect(() => {
    if (paused || history.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const seeds = strongestSeeds(history, 4);
      const results = await Promise.allSettled(seeds.map(s =>
        getAnimeDetails({ id: s.item.animeId, title: s.item.animeTitle, poster: s.item.poster, type: 'TV' })));
      if (cancelled) return;
      const watched = new Set(history.map(h => h.animeId));
      const lists = results.flatMap((r, i) => (r.status === 'fulfilled' ? [{ seed: seeds[i], details: r.value }] : []));
      // Because You Watched: the most recent show actually watched (not just opened).
      const recent = history.find(h => historyEngagement(h) >= 5);
      const recentDetails = recent ? lists.find(l => l.seed.item.animeId === recent.animeId)?.details : undefined;
      const becauseItems = (recentDetails?.suggestions ?? []).filter(a => !watched.has(a.id));
      const because = recent && becauseItems.length >= 4 ? { title: recent.animeTitle, items: becauseItems.slice(0, 15) } : undefined;
      const picks = blendRecommendations(
        lists.filter(l => l.seed.item.animeId !== recent?.animeId || !because).map(l => ({ weight: l.seed.weight, items: l.details.suggestions })),
        { keyOf: a => a.id, exclude: new Set([...watched, ...getDismissed(NOT_INTERESTED_KEY), ...(because?.items.map(a => a.id) ?? [])]), limit: 24 }
      );
      setForYou({
        because,
        picks: picks.length >= 4 ? picks : [],
        topGenres: genreAffinity(lists.map(l => ({ weight: l.seed.weight, genres: l.details.genres })), 3)
      });
    }, 1200);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyKey, paused, refreshKey]);

  // "Not interested" titles leave the personal rails at once (and stay out).
  const dismissedTick = useSyncExternalStore(subscribeDismissed, dismissedVersion);
  const shownForYou = useMemo(() => {
    const out = getDismissed(NOT_INTERESTED_KEY);
    const because = forYou.because ? { ...forYou.because, items: forYou.because.items.filter(a => !out.has(a.id)) } : undefined;
    return { because: because && because.items.length >= 4 ? because : undefined, picks: forYou.picks.filter(a => !out.has(a.id)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forYou, dismissedTick]);

  // New Episodes: shows the viewer had caught up with that now have more (see checkNewEpisodes).
  const [newEpisodes, setNewEpisodes] = useState<{ anime: AnimeItem; count: number }[]>([]);
  useEffect(() => {
    if (paused || history.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      let marks: Record<string, EpisodeWatermark> = {};
      try { marks = JSON.parse(localStorage.getItem(WATERMARK_KEY) || '{}') ?? {}; } catch { marks = {}; }
      const shows = history.slice(0, 8);
      const lists = await Promise.allSettled(shows.map(h => getEpisodes(h.animeId)));
      if (cancelled) return;
      const found: { anime: AnimeItem; count: number }[] = [];
      lists.forEach((r, i) => {
        if (r.status !== 'fulfilled' || r.value.length === 0) return;
        const h = shows[i];
        const latest = Math.max(...r.value.map(e => parseFloat(e.number)).filter(Number.isFinite));
        const ep = parseFloat(h.episodeNumber);
        const watched = isEpisodeFinished(h) ? ep : ep - 1;
        const { newCount, next } = checkNewEpisodes(watched, latest, marks[h.animeId]);
        marks[h.animeId] = next;
        if (newCount > 0) found.push({ anime: { id: h.animeId, title: h.animeTitle, poster: h.poster, type: 'TV' }, count: newCount });
      });
      try { localStorage.setItem(WATERMARK_KEY, JSON.stringify(marks)); } catch { /* recorded next time */ }
      setNewEpisodes(found);
    }, 1500);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyKey, paused, refreshKey]);

  // Coming Soon: the most anticipated unaired titles, in the viewer's favourite genre when known.
  const [upcoming, setUpcoming] = useState<UpcomingAnime[]>([]);
  const upcomingGenre = forYou.topGenres[0];
  useEffect(() => {
    if (paused) return;
    let cancelled = false;
    getUpcomingAnime(upcomingGenre).then(list => { if (!cancelled) setUpcoming(list); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [upcomingGenre, paused, refreshKey]);

  // The viewer's favourite genres lead the genre rails ("Because You Like ..."), then the usual ones.
  // Before there is any history, the genres picked on first launch stand in.
  const [picked, setPicked] = useState<string[]>(() => getPickedGenres(PICKED_GENRES_KEY));
  useEffect(() => {
    const onPick = () => setPicked(getPickedGenres(PICKED_GENRES_KEY));
    window.addEventListener(PICKED_GENRES_EVENT, onPick);
    return () => window.removeEventListener(PICKED_GENRES_EVENT, onPick);
  }, []);
  const genreRails = useMemo(() => {
    const names = forYou.topGenres.length > 0
      ? forYou.topGenres
      : picked.map(slug => DEFAULT_GENRES.find(g => g.slug === slug)?.name ?? '');
    const favourite = names
      .map(name => DEFAULT_GENRES.find(g => g.name.toLowerCase() === name.toLowerCase()))
      .filter((g): g is Genre => !!g);
    const rest = rowGenres.filter(g => !favourite.some(f => f.slug === g.slug));
    return [...favourite.map(g => ({ genre: g, title: `Because You Like ${g.name}` })), ...rest.map(g => ({ genre: g, title: undefined }))].slice(0, 7);
  }, [forYou.topGenres, rowGenres, picked]);

  return (
    <div
      className="screen-scroll"
      style={{ paddingBottom: '108px', position: 'relative' }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      onScroll={onScroll}
    >
      <div
        className={`ptr-indicator${refreshing ? ' spinning' : ''}`}
        aria-hidden
        style={{
          transform: `translate3d(-50%, ${refreshing ? 56 : pull - 40}px, 0) rotate(${refreshing ? 0 : pull * 4}deg)`,
          opacity: refreshing ? 1 : Math.min(1, pull / PULL_TRIGGER)
        }}
      >
        <RefreshCw size={18} />
      </div>
      {/* No blur here: a blurred sticky bar re-renders the whole feed under it on every scroll frame. */}
      <header className={`home-bar${barSolid ? ' solid' : ''}`}>
        <span className="wordmark"><b>ANI</b>STREAM</span>
        <div className="home-bar-actions">
          <button onClick={() => { hapticLight(); setPickerOpen(true); }} className="interactive btn-ghost">
            <span>Categories</span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          <AccountAvatarButton size={40} />
        </div>
      </header>

      {/* Featured titles - swipeable, auto-advancing (Netflix hero) */}
      {trendingError && trending.length === 0 ? (
        <div style={{ paddingTop: 'calc(var(--safe-top) + 40px)' }}>
          <ErrorState
            message="Couldn't reach the streaming site. Check your connection and try again."
            onRetry={retryTrending}
          />
        </div>
      ) : (
        <HeroCarousel items={trending} onSelect={onSelectAnime} paused={paused} />
      )}
      {loadingTrending && trending.length === 0 && (
        <SlowNotice
          key={trendingAttempt}
          onRetry={() => { refreshBrowsePages(); retryTrending(); }}
          style={{ position: 'absolute', top: '38vh', left: 'var(--nav-w, 0px)', right: 0, zIndex: 3 }}
        />
      )}

      {shownHistory.length > 0 && (
        <RailSection title="Continue Watching">
          {shownHistory.slice(0, 30).map(item => {
            const minutesLeft = Math.max(1, Math.round((item.duration - item.currentTime) / 60));
            return (
              <ResumeCard
                key={`${item.animeId}-${item.episodeId}`}
                title={item.animeTitle}
                meta={isEpisodeFinished(item) ? `Finished E${item.episodeNumber} · Up next` : `E${item.episodeNumber} · ${minutesLeft}m left`}
                percent={(item.currentTime / (item.duration || 1)) * 100}
                image={{ src: item.poster }}
                label={`Resume ${item.animeTitle}, episode ${item.episodeNumber}`}
                onOpen={rect => { hapticMedium(); onResumeEpisode(item, rect); }}
              />
            );
          })}
        </RailSection>
      )}

      {/* The viewer's own server, when signed in; a pull to refresh asks it again. */}
      <ServerRail width={TILE_W} onSelect={onSelectAnime} refreshKey={trendingAttempt} />

      {(loadingTrending || trending.length > 0) && (
        <RailSection title="Popular Anime" onSeeAll={() => { hapticLight(); onSelectGenre(POPULAR); }}>
          {loadingTrending
            ? <RailSkeleton width={TILE_W} />
            : trending.map(anime => <PosterCard key={anime.id} anime={anime} width={TILE_W} onSelect={onSelectAnime} />)}
        </RailSection>
      )}

      {newEpisodes.length > 0 && (
        <PersonalRail
          title="New Episodes"
          items={newEpisodes.map(n => n.anime)}
          onSelectAnime={onSelectAnime}
          badgeOf={a => { const n = newEpisodes.find(x => x.anime.id === a.id)?.count ?? 0; return n > 0 ? `${n} new` : undefined; }}
        />
      )}

      {shownForYou.because && (
        <PersonalRail title={`Because You Watched ${shownForYou.because.title}`} items={shownForYou.because.items} onSelectAnime={onSelectAnime} />
      )}
      {shownForYou.picks.length >= 4 && <PersonalRail title="Top Picks for You" items={shownForYou.picks} onSelectAnime={onSelectAnime} />}

      {upcoming.length >= 4 && (
        <PersonalRail
          title={upcomingGenre ? `Coming Soon in ${upcomingGenre}` : 'Coming Soon'}
          items={upcoming.map(u => u.anime).filter(a => !getDismissed(NOT_INTERESTED_KEY).has(a.id))}
          // Not on the streaming site yet: the quick preview shows the story and My List.
          onSelectAnime={a => openPreview(a)}
          badgeOf={a => upcoming.find(u => u.anime.id === a.id)?.starts || 'Soon'}
        />
      )}

      {/* Genre rails */}
      {genreRails.map(({ genre, title }) => (
        <GenreRow
          key={genre.slug}
          title={title}
          genre={genre}
          onSelectAnime={onSelectAnime}
          onSeeAll={() => onSelectGenre(genre)}
          refreshKey={refreshKey}
        />
      ))}

      <GenrePicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(genre) => {
          setPickerOpen(false);
          onSelectGenre(genre);
        }}
      />
    </div>
  );
};
