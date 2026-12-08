import React, { useState, useEffect, useRef, useMemo, useSyncExternalStore } from 'react';
import { Play, ChevronRight, ChevronDown, RefreshCw } from 'lucide-react';
import { getTrendingAnime, refreshBrowsePages, type AnimeItem } from '../providers/aniCliCore';
import { getWatchHistory, isEpisodeFinished, subscribeLibraryChanges, type WatchHistoryItem } from '../services/historyService';
import { FadeImage } from 'streamkit/ui/FadeImage.tsx';
import { clearGenrePages, DEFAULT_GENRES, getAnimeByGenre, getAnimeDetails, getGenres, type Genre } from '../providers/catalogService';
import { blendRecommendations } from 'streamkit/core/recommend.ts';
import { genreAffinity, historyEngagement, strongestSeeds } from '../services/forYou';
import { dismissedVersion, getDismissed, subscribeDismissed } from 'streamkit/core/dismissed.ts';
import { getPickedGenres, PICKED_GENRES_EVENT } from 'streamkit/core/onboarding.ts';
import { NOT_INTERESTED_KEY, PICKED_GENRES_KEY } from '../services/suggestionPrefs';
import { PosterCard } from '../components/PosterCard';
import { GenrePicker } from '../components/GenrePicker';
import { HeroCarousel } from '../components/HeroCarousel';
import { AccountAvatarButton } from '../components/AccountAvatarButton.tsx';
import { ErrorState } from 'streamkit/ui/ErrorState.tsx';
import { hapticLight, hapticMedium } from '../services/hapticsService';
import { getEpisodes } from '../providers/aniCliCore';
import { getUpcomingAnime, type UpcomingAnime } from '../providers/catalogService';
import { checkNewEpisodes, type EpisodeWatermark } from '../services/forYou';
import { openPreview } from '../services/previewService';
import { pressable } from '../components/pressable';

// Genres that get their own rail on the home screen, Netflix-style.
// Newest episode seen per show, for New Episodes (see checkNewEpisodes).
const WATERMARK_KEY = 'anistream:episode-watermarks';
const HOME_ROW_GENRES = ['action', 'romance', 'comedy', 'fantasy', 'isekai'];
// Scroll distance after which the hero is mostly gone and the top bar turns solid.
const HERO_SCROLL_PX = 280;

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
  const rootRef = useRef<HTMLDivElement | null>(null);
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
    <div ref={rootRef} style={{ padding: '18px 0 4px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px', marginBottom: '10px' }}>
        <h2 style={{ fontSize: '17px', fontWeight: 700, color: 'var(--text-primary)' }}>{title ?? `${genre.name} Anime`}</h2>
        <button
          onClick={() => { hapticLight(); onSeeAll(); }}
          aria-label={`See all ${title ?? `${genre.name} Anime`}`}
          className="interactive"
          style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', fontSize: '13px', fontWeight: 600, display: 'flex', alignItems: 'center' }}
        >
          <span>See all</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="rail" style={{ gap: '12px', padding: '0 20px 8px 20px' }}>
        {items
          ? items.map(anime => (
              <PosterCard key={anime.id} anime={anime} width={118} onSelect={onSelectAnime} />
            ))
          : Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="skeleton" style={{ flex: '0 0 118px', height: '168px', borderRadius: 'var(--radius-md)' }} />
            ))}
      </div>
    </div>
  );
};

// A rail of titles picked from the viewer's history (Because You Watched, Top Picks for You).
const PersonalRail: React.FC<{ title: string; items: AnimeItem[]; onSelectAnime: (anime: AnimeItem) => void; badgeOf?: (anime: AnimeItem) => string | undefined }> = ({ title, items, onSelectAnime, badgeOf }) => (
  <div style={{ padding: '18px 0 4px 0' }}>
    <h2 style={{ fontSize: '17px', fontWeight: 700, color: 'var(--text-primary)', padding: '0 20px', marginBottom: '10px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h2>
    <div className="rail" style={{ gap: '12px', padding: '0 20px 8px 20px' }}>
      {items.map(anime => <PosterCard key={anime.id} anime={anime} width={118} onSelect={onSelectAnime} badge={badgeOf?.(anime)} />)}
    </div>
  </div>
);

interface ForYou {
  because?: { title: string; items: AnimeItem[] };
  picks: AnimeItem[];
  // Genre names the viewer watches most, strongest first.
  topGenres: string[];
}

interface HomeScreenProps {
  onSelectAnime: (anime: AnimeItem) => void;
  onResumeEpisode: (history: WatchHistoryItem) => void;
  onOpenSearch: () => void;
  onSelectGenre: (genre: Genre) => void;
  // True while a player covers this screen.
  paused?: boolean;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  onSelectAnime,
  onResumeEpisode,
  onOpenSearch,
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

  // The top bar is a dark fade while it sits over the hero art; once the hero has scrolled away it
  // takes the theme's own background, so the Light theme gets a light bar (and readable wordmark).
  const [barSolid, setBarSolid] = useState(false);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const solid = e.currentTarget.scrollTop > HERO_SCROLL_PX;
    setBarSolid(prev => (prev === solid ? prev : solid));
  };

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    pullStart.current = e.currentTarget.scrollTop <= 0 && !refreshing ? e.touches[0].clientY : null;
  };
  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (pullStart.current === null) return;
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
      {/* Top Mobile Bar */}
      <div 
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          // Gradient only, no blur (same bar as CineStream): a blurred sticky bar re-renders the
          // whole feed under it on every scroll frame.
          background: barSolid ? 'rgba(var(--bg-main-rgb), 0.96)' : 'linear-gradient(180deg, rgba(9,9,15,0.94) 0%, rgba(9,9,15,0.72) 70%, transparent 100%)',
          boxShadow: barSolid ? '0 1px 0 var(--border-subtle)' : 'none',
          padding: 'calc(var(--safe-top) + 12px) 20px 8px 20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between'
        }}
      >
        <span style={{ fontSize: '24px', fontWeight: 900, letterSpacing: '-0.8px', textShadow: barSolid ? 'none' : '0 2px 14px rgba(0,0,0,0.7)', userSelect: 'none' }}>
          <span style={{ color: '#ff2d3b' }}>ANI</span>
          <span style={{ color: barSolid ? 'var(--text-primary)' : '#ffffff' }}>STREAM</span>
        </span>

        {/* Sits on the hero banner image, so it keeps the dark look regardless
            of app theme (same reasoning as the hero text below). */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            onClick={() => { hapticLight(); setPickerOpen(true); }}
            className={`interactive ${barSolid ? 'glass-pill' : 'glass-pill-dark'}`}
            style={{
              padding: '8px 14px',
              borderRadius: 'var(--radius-pill)',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              color: barSolid ? 'var(--text-primary)' : '#fff',
              fontSize: '13px',
              fontWeight: 600,
              boxShadow: '0 4px 14px rgba(0,0,0,0.35)'
            }}
          >
            <span>Categories</span>
            <ChevronDown size={15} />
          </button>
          <AccountAvatarButton size={40} />
        </div>
      </div>

      {/* Featured titles - swipeable, auto-advancing (Netflix hero) */}
      {trendingError ? (
        <div style={{ paddingTop: 'calc(var(--safe-top) + 40px)' }}>
          <ErrorState
            message="Couldn't reach the streaming site. Check your connection and try again."
            onRetry={retryTrending}
          />
        </div>
      ) : (
        <HeroCarousel items={trending} onSelect={onSelectAnime} paused={paused} />
      )}

      {/* Continue Watching Section */}
      {history.length > 0 && (
        <div style={{ padding: '24px 20px 8px 20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.3px' }}>Continue Watching</h2>
            <span style={{ fontSize: '12px', color: 'var(--text-secondary)', fontWeight: 600 }}>{history.length} {history.length === 1 ? 'title' : 'titles'}</span>
          </div>

          <div className="rail" style={{ gap: '14px', paddingBottom: '12px' }}>
            {history.map((item) => {
              const progressPct = Math.min(100, Math.round((item.currentTime / (item.duration || 1)) * 100));
              const finished = isEpisodeFinished(item);
              const minutesLeft = Math.max(1, Math.round((item.duration - item.currentTime) / 60));
              return (
                <div
                  key={`${item.animeId}-${item.episodeId}`}
                  {...pressable(`Resume ${item.animeTitle}, episode ${item.episodeNumber}`, () => { hapticMedium(); onResumeEpisode(item); })}
                  className="interactive card-bouncy glass-panel"
                  style={{
                    flex: '0 0 214px',
                    borderRadius: 'var(--radius-md)',
                    overflow: 'hidden',
                    position: 'relative'
                  }}
                >
                  <div style={{ position: 'relative', height: '116px' }}>
                    <FadeImage
                      src={item.poster}
                      alt={item.animeTitle}
                      loading="lazy"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                    <div style={{
                      position: 'absolute',
                      inset: 0,
                      background: 'linear-gradient(180deg, rgba(0,0,0,0.1) 0%, rgba(0,0,0,0.78) 100%)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}>
                      <div style={{
                        width: '38px',
                        height: '38px',
                        borderRadius: '50%',
                        backgroundColor: 'rgba(15,15,20,0.7)',
                        WebkitBackdropFilter: 'blur(10px)',
                        backdropFilter: 'blur(10px)',
                        border: '1.5px solid rgba(255,255,255,0.3)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.45)'
                      }}>
                        <Play size={16} fill="#fff" color="#fff" style={{ marginLeft: '2px' }} />
                      </div>
                    </div>
                  </div>

                  {/* Sleek Apple-style progress bar */}
                  <div style={{ width: '100%', height: '3.5px', backgroundColor: 'rgba(255,255,255,0.15)' }}>
                    <div style={{
                      width: `${progressPct}%`,
                      height: '100%',
                      background: 'var(--accent-bar)',
                      boxShadow: '0 0 8px var(--accent-shadow)'
                    }} />
                  </div>

                  <div style={{ padding: '12px 14px' }}>
                    <h4 style={{
                      fontSize: '13px',
                      fontWeight: 700,
                      color: 'var(--text-primary)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis'
                    }}>
                      {item.animeTitle}
                    </h4>
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                      {finished
                        ? `Finished E${item.episodeNumber} · Up next`
                        : `E${item.episodeNumber} · ${minutesLeft}m left`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Popular Anime - first rail, same horizontal row style as the
          genre rails below it */}
      {(loadingTrending || trending.length > 0) && (
        <div style={{ padding: '18px 0 4px 0' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px', marginBottom: '10px' }}>
            <h2 style={{ fontSize: '17px', fontWeight: 700, color: 'var(--text-primary)' }}>Popular Anime</h2>
            <button
              onClick={onOpenSearch}
              className="interactive"
              style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', fontSize: '13px', fontWeight: 600, display: 'flex', alignItems: 'center' }}
            >
              <span>See all</span>
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="rail" style={{ gap: '10px', padding: '0 20px 6px 20px' }}>
            {loadingTrending
              ? Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="skeleton" style={{ flex: '0 0 112px', height: '162px', borderRadius: '4px' }} />
                ))
              : trending.map(anime => (
                  <PosterCard key={anime.id} anime={anime} width={112} onSelect={onSelectAnime} />
                ))}
          </div>
        </div>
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
