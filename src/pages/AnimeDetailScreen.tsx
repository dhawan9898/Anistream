import React, { lazy, Suspense, useCallback, useState, useEffect } from 'react';
import { ArrowLeft, ExternalLink, Play, Bookmark, Check, Loader2, ChevronDown } from 'lucide-react';
import { CategoryPicker, type CategorySection } from 'streamkit/ui/CategoryPicker.tsx';
import { Ambient } from 'streamkit/ui/Ambient.tsx';
import { FadeImage } from 'streamkit/ui/FadeImage.tsx';
import { ErrorState } from 'streamkit/ui/ErrorState.tsx';
import { SlowNotice } from 'streamkit/ui/SlowNotice.tsx';
import { type AnimeItem, type EpisodeItem } from '../providers/aniCliCore';
import { getEpisodes } from '../providers/library';
import {
  toggleBookmark,
  getBookmarks,
  isSameTitle,
  getUserPreferences,
  getTitlePreferredMode,
  saveTitlePreferredMode,
  getWatchHistory,
  getEpisodeProgress,
  episodeWatchState,
  isEpisodeFinished,
  type EpisodeProgress,
  subscribeLibraryChanges,
  type WatchHistoryItem
} from '../services/historyService';
import { getEpisodeInfo, getEpisodeSynopsis, type EpisodeInfo } from '../providers/episodeInfoService';
import { getStoryArcs, type StoryArc } from '../providers/arcService';
import { getWatchServices, sameService, SERVICE_KIND, type WatchServices } from '../providers/watchServices.ts';
import { LONG_RUNNING_EPISODES } from '../providers/seasonService';
import { getAnimeDetails, getOfficialSources, hasDub, resolveAnime, type AnimeDetails } from '../providers/catalogService';
import { PosterCard } from '../components/PosterCard';
import { DownloadButton } from '../components/DownloadButton';
import { pressable } from '../components/pressable';
import { downloadsSupported, downloadId, startDownload, removeDownload, downloadEpisodes, episodesToDownload, pauseDownload, resumeDownload } from '../services/downloadService';
import { useDownloads } from '../services/useDownloads';
import { hapticLight, hapticMedium, hapticSuccess, hapticSelection } from '../services/hapticsService';
import { Download as DownloadIcon } from 'lucide-react';
import { EpisodeSkeleton } from 'streamkit/ui/EpisodeSkeleton.tsx';
import { BookOpen } from 'lucide-react';
import { CrossApp, mangaSearchLink } from '../plugins/crossAppPlugin';
import { Capacitor } from '@capacitor/core';
import { saveYouTubePlace, youTubePlace, type OfficialSource } from '../services/officialSources.ts';

const YouTubePlayer = lazy(() => import('streamkit/ui/YouTubePlayer.tsx').then(m => ({ default: m.YouTubePlayer })));

interface AnimeDetailScreenProps {
  anime: AnimeItem;
  onBack: () => void;
  // `anime` is the resolved streaming-site entry, which can differ from the
  // prop when this page was opened from a MyAnimeList-backed suggestion.
  onPlayEpisode: (anime: AnimeItem, episode: EpisodeItem, mode: 'sub' | 'dub') => void;
  onResume: (anime: AnimeItem, history: WatchHistoryItem) => void;
  onSelectAnime: (anime: AnimeItem) => void;
  // Replaces this page with another season of the same show.
  onSwitchSeason: (anime: AnimeItem) => void;
}

type DetailTab = 'episodes' | 'collection' | 'similar';

export const AnimeDetailScreen: React.FC<AnimeDetailScreenProps> = ({
  anime,
  onBack,
  onPlayEpisode,
  onResume,
  onSelectAnime,
  onSwitchSeason
}) => {
  const [resolved, setResolved] = useState<AnimeItem | null>(/^(al|mal)-/.test(anime.id) ? null : anime);
  const [resolveError, setResolveError] = useState<string | null>(null);
  // The "Default Audio" preference, and the audio chosen or last played for this title.
  const [mode, setMode] = useState<'sub' | 'dub'>('sub');
  const [titleMode, setTitleMode] = useState<'sub' | 'dub' | null>(null);
  const [episodes, setEpisodes] = useState<EpisodeItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [episodesError, setEpisodesError] = useState<boolean>(false);
  const [resolveAttempt, setResolveAttempt] = useState(0);
  const [episodesAttempt, setEpisodesAttempt] = useState<number>(0);
  const [isBookmarked, setIsBookmarked] = useState<boolean>(false);
  // null = not picked by the user yet; see autoRange below.
  const [pickedRange, setActiveRange] = useState<number | null>(null);
  const [details, setDetails] = useState<AnimeDetails | null>(null);
  // Official links and services arrive on their own, before the details.
  const [earlyOfficial, setEarlyOfficial] = useState<OfficialSource[]>([]);
  const [services, setServices] = useState<WatchServices | null>(null);
  useEffect(() => {
    let cancelled = false;
    getOfficialSources(anime).then(found => { if (!cancelled) setEarlyOfficial(found); }).catch(() => undefined);
    getWatchServices(anime).then(found => { if (!cancelled) setServices(found); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [anime]);
  const official = (details?.official?.length ? details.official : earlyOfficial).slice(0, 10);
  // A service AniList links to directly is not repeated.
  const otherServices = (services?.services ?? []).filter(s => !official.some(o => sameService(o.name, s.name))).slice(0, 8);
  // The official YouTube upload or playlist being watched.
  const [watching, setWatching] = useState<OfficialSource | null>(null);
  const closeWatching = useCallback(() => setWatching(null), []);
  const [tab, setTab] = useState<DetailTab>('episodes');
  const [history, setHistory] = useState<WatchHistoryItem | null>(null);
  const [expanded, setExpanded] = useState<boolean>(false);
  const downloads = useDownloads();
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [seasonPickerOpen, setSeasonPickerOpen] = useState<boolean>(false);
  // Synopses fetched on demand for an opened episode (MyAnimeList), by episode number.
  const [extraSynopsis, setExtraSynopsis] = useState<Record<string, string>>({});
  // The one episode tile whose full description is open (accordion).
  const [expandedEp, setExpandedEp] = useState<string | null>(null);
  const [arcs, setArcs] = useState<StoryArc[]>([]);
  // Per-episode thumbnails/synopses (Kitsu), filled in for the visible range.
  const [epInfo, setEpInfo] = useState<Record<string, EpisodeInfo>>({});
  const canDownload = downloadsSupported();
  // A short note when the sibling app is not installed.
  const [crossNote, setCrossNote] = useState<string | null>(null);
  // A season download in progress: how many episodes were handed to the downloader so far.
  // Whether an English dub exists: undefined until known (the option stays
  // visible meanwhile), false hides it everywhere.
  const [dubAvailable, setDubAvailable] = useState<boolean | undefined>(
    anime.dubCount !== undefined ? anime.dubCount > 0 : undefined
  );
  const [progress, setProgress] = useState<Record<string, EpisodeProgress>>({});
  // The page slides in over the previous one; the heavy lower half (episode
  // grid, posters) is built only once that slide has finished, so the
  // animation never competes with layout work.
  const [settled, setSettled] = useState<boolean>(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), 340);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getUserPreferences().then(p => { if (!cancelled) setMode(p.defaultMode); });
    return () => { cancelled = true; };
  }, []);

  // AniList-backed entries (opened from a suggestion) first need their
  // real streaming-site entry. (App keys this screen by anime id, so this
  // runs once per title.)
  useEffect(() => {
    if (resolved) return;
    let cancelled = false;
    resolveAnime(anime)
      .then(item => { if (!cancelled) setResolved(item); })
      .catch(err => {
        if (cancelled) return;
        console.warn('[AnimeDetailScreen] resolve failed:', err);
        setResolveError(navigator.onLine === false
          ? "You're offline. Connect to the internet and try again."
          : `"${anime.title}" isn't available to stream right now.`);
        setLoading(false);
        // Its official links still work: they come from AniList, not from the site.
        getAnimeDetails(anime).then(d => { if (!cancelled) setDetails(d); }).catch(() => undefined);
      });
    return () => { cancelled = true; };
  }, [anime, resolved, resolveAttempt]);

  const retryResolve = () => {
    setResolveError(null);
    setLoading(true);
    setResolveAttempt(n => n + 1);
  };

  useEffect(() => {
    if (!resolved) return;
    let cancelled = false;

    // This page stays mounted under the player, so Resume/My List follow
    // library changes instead of showing what was stored when it opened.
    const loadLibrary = () => {
      getBookmarks().then(bookmarks => {
        if (!cancelled) setIsBookmarked(bookmarks.some(b => isSameTitle(b, [resolved, anime])));
      });
      getWatchHistory().then(list => {
        if (!cancelled) setHistory(list.find(h => h.animeId === resolved.id) || null);
      });
      getEpisodeProgress(resolved.id).then(map => {
        if (!cancelled) setProgress(map);
      });
      // Reread with the rest: the audio can be switched inside the player too. A page opened from a
      // suggestion also has the id it was opened with.
      Promise.all([getTitlePreferredMode(resolved.id), getTitlePreferredMode(anime.id)]).then(([own, opened]) => {
        if (!cancelled) setTitleMode(own ?? opened);
      });
    };
    loadLibrary();
    const unsubscribe = subscribeLibraryChanges(loadLibrary);

    getAnimeDetails(resolved).then(d => {
      if (!cancelled) {
        setDetails(d);
        if (resolved.dubCount !== undefined) {
          setDubAvailable(resolved.dubCount > 0);
        }
      }
    }).catch(err => {
      // Nothing to show: end the "More Like This" skeleton instead of leaving it up for good.
      console.warn('[AnimeDetailScreen] details unavailable:', err);
      if (!cancelled) setDetails({ genres: [], collection: [], seasons: [], suggestions: [] });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [resolved, anime]);

  useEffect(() => {
    if (!resolved) return;
    let cancelled = false;
    hasDub(resolved).then(known => { if (!cancelled && known !== undefined) setDubAvailable(known); });
    return () => { cancelled = true; };
  }, [resolved]);

  // Episodes load on their own so a failure can be retried by itself.
  useEffect(() => {
    if (!resolved) return;
    let cancelled = false;
    // Sort ascending by number so episodes[0] is genuinely episode 1 rather
    // than however the scraper happened to order the page.
    getEpisodes(resolved.id)
      .then((eps) => {
        if (cancelled) return;
        setEpisodes([...eps].sort((a, b) => parseFloat(a.number) - parseFloat(b.number)));
        setEpisodesError(false);
      })
      .catch(err => {
        console.warn('[AnimeDetailScreen] episode list failed:', err);
        if (!cancelled) setEpisodesError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [resolved, episodesAttempt]);

  const retryEpisodes = () => {
    setEpisodesError(false);
    setLoading(true);
    setEpisodesAttempt(n => n + 1);
  };

  const shown = resolved || anime;
  // What Play, episode taps and downloads use: this title's choice, else how it was last watched,
  // else the preference.
  const playMode: 'sub' | 'dub' = dubAvailable === false ? 'sub' : (titleMode ?? history?.mode ?? mode);
  // What the player is told about the title (it hides its own dub option too).
  const playAnime = resolved
    ? { ...resolved, dubCount: dubAvailable === undefined ? resolved.dubCount : dubAvailable ? (resolved.dubCount || 1) : 0 }
    : null;

  const handleBookmarkToggle = async () => {
    if (!resolved) return;
    const nowSaved = await toggleBookmark(resolved, anime);
    setIsBookmarked(nowSaved);
    if (nowSaved) {
      hapticSuccess();
    } else {
      hapticLight();
    }
  };

  const chooseMode = (next: 'sub' | 'dub') => {
    hapticSelection();
    setTitleMode(next);
    void saveTitlePreferredMode(anime.id, next);
    if (resolved) void saveTitlePreferredMode(resolved.id, next);
  };

  const handleBack = () => {
    hapticLight();
    onBack();
  };

  // A finished last-watched episode means "up next" is the following one,
  // not a resume into its end credits.
  const historyIndex = history ? episodes.findIndex(e => e.id === history.episodeId) : -1;
  const upNext = history && isEpisodeFinished(history) && historyIndex >= 0
    ? episodes[historyIndex + 1]
    : undefined;

  const handlePlay = () => {
    if (!resolved) return;
    if (!playAnime) return;
    hapticMedium();
    if (upNext) {
      onPlayEpisode(playAnime, upNext, playMode);
    } else if (history) {
      const item = { ...history, mode: playMode };
      onResume(playAnime, isEpisodeFinished(item) ? { ...item, currentTime: 0 } : item);
    } else if (episodes.length > 0) {
      onPlayEpisode(playAnime, episodes[0], playMode);
    }
  };

  const playLabel = upNext
    ? `Play E${upNext.number}`
    : history
      ? (isEpisodeFinished(history) ? `Rewatch E${history.episodeNumber}` : `Resume E${history.episodeNumber}`)
      : episodes.length > 0 ? `Play E${episodes[0].number}` : 'Play';

  // Story arcs (when TMDB has them for this show) replace the blocks of 50 in the picker.
  useEffect(() => {
    if (!resolved || episodes.length < 2) { setArcs([]); return; }
    let cancelled = false;
    getStoryArcs(resolved, episodes.length).then(found => {
      if (cancelled) return;
      setArcs(found);
      setActiveRange(null); // range indexes changed meaning: follow the episode the viewer is on
    });
    return () => { cancelled = true; };
  }, [resolved, episodes.length]);

  // One picker, never two: a show split into short TV seasons gets the season switcher (seasonService);
  // a long-running one gets its story arcs (arcService) or, without arcs, blocks of 50 episodes.
  // Movies have no episode list at all.
  const isMovie = /^movie$/i.test(shown.type || '');
  const seasons = details?.seasons ?? [];
  const seasonMode = seasons.length > 1 && !isMovie && episodes.length < LONG_RUNNING_EPISODES;
  const chunkSize = 50;
  const rangeLabel = (i: number) => {
    const start = i * chunkSize + 1;
    const end = Math.min(episodes.length, (i + 1) * chunkSize);
    return start === end ? `Episode ${start}` : `Episodes ${start}\u2013${end}`;
  };
  const arcMode = !seasonMode && arcs.length > 1;
  const ranges = seasonMode
    ? [{ name: 'All episodes', start: 0, end: episodes.length }]
    : arcMode
    ? arcs.map(a => ({ name: `${a.name} \u00b7 ${a.start === a.end ? a.start : `${a.start}\u2013${a.end}`}`, start: a.start - 1, end: a.end }))
    : Array.from({ length: Math.max(1, Math.ceil(episodes.length / chunkSize)) }, (_, i) => ({
        name: rangeLabel(i), start: i * chunkSize, end: Math.min(episodes.length, (i + 1) * chunkSize)
      }));
  const rangeCount = ranges.length;

  // Long series: until the user picks a range, show the one holding the
  // episode they're on instead of always the first.
  const upNextIndex = upNext ? historyIndex + 1 : historyIndex;
  const autoRange = upNextIndex >= 0 ? Math.max(0, ranges.findIndex(r => upNextIndex >= r.start && upNextIndex < r.end)) : 0;
  const activeRange = Math.min(pickedRange ?? autoRange, rangeCount - 1);
  const listEpisodes = episodes.slice(ranges[activeRange]?.start ?? 0, ranges[activeRange]?.end ?? chunkSize);
  const chunkKey = listEpisodes.map(e => e.number).join(',');
  useEffect(() => {
    if (!resolved || !chunkKey) return;
    let cancelled = false;
    getEpisodeInfo(resolved, chunkKey.split(','), episodes.length).then(info => {
      if (!cancelled && Object.keys(info).length > 0) setEpInfo(prev => ({ ...prev, ...info }));
    });
    return () => { cancelled = true; };
    // `episodes.length` only guards the match; the visible range drives loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved, chunkKey]);


  const description = shown.description || details?.description;
  const genres = (details?.genres.length ? details.genres : shown.genres) || [];

  const pickerSections: CategorySection[] = [{ items: ranges.map((r, i) => ({ key: `r:${i}`, name: r.name })) }];
  const pickerSelected = `r:${activeRange}`;
  const pickerLabel = ranges[activeRange]?.name ?? '';
  const suggestions = details?.suggestions || [];

  // A movie has one "episode": no Episodes tab, just Play and the rest.
  const currentSeason = seasons.find(x => x.id === shown.id);
  // The rest of the franchise (movies, OVAs, specials, spin-offs); catalogService already leaves
  // out this title and its seasons, which are in the season picker.
  const collection = (details?.collection || []).filter(c => c.id !== shown.id);
  const seasonSections: CategorySection[] = [{ items: seasons.map(x => ({ key: x.id, name: x.seasonLabel || x.title })) }];
  const tabs: { id: DetailTab; label: string }[] = [
    ...(isMovie ? [] : [{ id: 'episodes' as DetailTab, label: 'Episodes' }]),
    ...(collection.length > 0 ? [{ id: 'collection' as DetailTab, label: 'Collection' }] : []),
    { id: 'similar', label: 'More Like This' }
  ];

  const activeTab: DetailTab = isMovie && tab === 'episodes' ? (collection.length > 0 ? 'collection' : 'similar') : tab;

  // Opening an episode whose synopsis Kitsu lacks asks MyAnimeList for it.
  const openEpisode = (ep: { id: string; number: string }, willOpen: boolean) => {
    setExpandedEp(willOpen ? ep.id : null);
    if (willOpen && resolved && !epInfo[ep.number]?.synopsis && extraSynopsis[ep.number] === undefined) {
      getEpisodeSynopsis(resolved, ep.number, episodes.length).then(text => {
        if (text) setExtraSynopsis(prev => ({ ...prev, [ep.number]: text }));
      });
    }
  };

  const metaParts = [
    shown.type || 'TV',
    episodes.length > 0 ? `${episodes.length} Episode${episodes.length === 1 ? '' : 's'}` : null,
    dubAvailable === false ? 'Sub' : shown.dubCount || dubAvailable ? 'Sub | Dub' : 'Sub'
  ].filter(Boolean);

  return (
    <div className="screen-scroll detail-screen">
      <Ambient image={shown.banner || shown.poster} />
      <div className="detail-topbar">
        <button onClick={handleBack} className="interactive detail-icon-btn" aria-label="Back">
          <ArrowLeft size={20} />
        </button>
        {/* Appears once the big title has scrolled away. */}
        <span className="detail-topbar-title" aria-hidden="true" data-title={shown.title} />
        {resolved && Capacitor.isNativePlatform() && (
          // The manga of this title in MangaPill (the sibling app), when it is installed.
          <button
            onClick={() => {
              hapticSelection();
              CrossApp.open({ url: mangaSearchLink(shown.title) })
                .then(r => { if (!r.opened) { setCrossNote('Install MangaPill to read the manga'); window.setTimeout(() => setCrossNote(null), 3500); } })
                .catch(() => undefined);
            }}
            className="interactive detail-icon-btn"
            aria-label="Read the manga in MangaPill"
            title="Read the manga"
          >
            <BookOpen size={20} />
          </button>
        )}
        {resolved && (
          <button
            onClick={handleBookmarkToggle}
            className={`interactive detail-icon-btn${isBookmarked ? ' saved' : ''}`}
            aria-label={isBookmarked ? "In My List" : "Add to My List"}
          >
            <Bookmark size={20} fill={isBookmarked ? 'currentColor' : 'none'} strokeWidth={2} />
          </button>
        )}
        {crossNote && (
          <div role="status" style={{ position: 'absolute', top: 'calc(var(--safe-top) + 66px)', right: '16px', padding: '8px 14px', borderRadius: 'var(--radius-pill)', background: 'var(--bg-surface)', color: 'var(--text-primary)', fontSize: '13px', fontWeight: 600, boxShadow: 'var(--shadow-sm)' }}>
            {crossNote}
          </div>
        )}
      </div>
      <div className="detail-backdrop">
        <FadeImage src={shown.banner || shown.poster} alt="" className="detail-backdrop-img" />
        <div className="detail-backdrop-shade" />
      </div>

      <div className="detail-body">
        <div className="detail-heading">
          <div id="detail-poster-target" className="detail-poster-slot">
            <FadeImage src={shown.poster} alt={shown.title} className="detail-poster" />
          </div>
          <div className="detail-heading-text">
            <h1 className="detail-title">{shown.title}</h1>
            <div className="detail-meta">{metaParts.join(' · ')}</div>
          </div>
        </div>

        {resolveError ? (
          <div className="glass-panel" style={{ borderRadius: 'var(--radius-md)', marginBottom: '18px' }}>
            <ErrorState compact message={resolveError} onRetry={retryResolve} />
          </div>
        ) : (
          <>
            <button
              onClick={handlePlay}
              disabled={!resolved || (episodes.length === 0 && !history)}
              className="interactive btn-light detail-play"
            >
              {loading && !history ? <Loader2 size={20} className="animate-spin" /> : <Play size={20} fill="currentColor" />}
              <span>{playLabel}</span>
            </button>

            {resolved && dubAvailable !== false && (
              <div className="seg-track audio-switch" role="group" aria-label="Audio">
                {(['sub', 'dub'] as const).map(m => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => chooseMode(m)}
                    className={`interactive seg-pill ${playMode === m ? 'active' : ''}`}
                    aria-pressed={playMode === m}
                  >
                    <span>{m === 'sub' ? 'Sub' : 'Dub'}</span>
                  </button>
                ))}
              </div>
            )}

            {history && history.duration > 0 && !upNext && !isEpisodeFinished(history) && (
              <div className="detail-progress">
                <div><i style={{ transform: `scaleX(${Math.min(1, history.currentTime / history.duration)})` }} /></div>
                <span>
                  {Math.max(0, Math.round((history.duration - history.currentTime) / 60))}m remaining
                </span>
              </div>
            )}
          </>
        )}

        {(official.length > 0 || otherServices.length > 0) && (
          // Licensed services. YouTube plays here, in its own player; the others open their app or site.
          <section className="detail-official" aria-label="Watch officially">
            <h2>Watch officially</h2>
            <div>
              {official.map(s => {
                const label = <span>{s.name}{s.note && <small>{s.note}</small>}</span>;
                return s.youTube ? (
                  <button key={s.url} onClick={() => { hapticMedium(); setWatching(s); }} className="interactive">
                    <Play size={15} fill="currentColor" aria-hidden="true" />{label}
                  </button>
                ) : (
                  <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" className="interactive">
                    <ExternalLink size={14} aria-hidden="true" />{label}
                  </a>
                );
              })}
              {otherServices.map(s => (
                <a key={s.name} href={services!.link} target="_blank" rel="noopener noreferrer" className="interactive">
                  <ExternalLink size={14} aria-hidden="true" /><span>{s.name}<small>{SERVICE_KIND[s.kind]}</small></span>
                </a>
              ))}
            </div>
            <p>
              {official.length > 0 && 'Some may not be available in your country.'}
              {otherServices.length > 0 && ' Services in your country: TMDB, with data from JustWatch.'}
              {official.some(s => s.youTube) && <> YouTube videos: <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>YouTube Terms</a>.</>}
            </p>
          </section>
        )}

        {/* Synopsis */}
        {description && (
          <button type="button" onClick={() => { hapticLight(); setExpanded(e => !e); }} className="detail-about-toggle" aria-expanded={expanded}>
            {/* tabIndex: a clamped block scrolls, and Chromium would give it its own focus stop. */}
            <span tabIndex={-1} className={`detail-about${expanded ? ' open' : ''}`}>{description}</span>
          </button>
        )}
        {genres.length > 0 && (
          <p className="detail-genres">{genres.join(', ')}
          </p>
        )}

        <div className="seg-track">
          {tabs.map(t => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => { hapticLight(); setTab(t.id); }}
                className={`interactive seg-pill ${active ? 'active' : ''}`}
                aria-pressed={active}
              >
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {!settled && (
          <div className="grid-episodes">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="skeleton" style={{ height: '62px', borderRadius: 'var(--radius-sm)' }} />
            ))}
          </div>
        )}

        {settled && activeTab === 'episodes' && (
          <>
            {seasonMode && (
              <button
                onClick={() => { hapticLight(); setSeasonPickerOpen(true); }}
                className="interactive picker-btn"
                aria-haspopup="dialog"
              >
                <span>{currentSeason?.seasonLabel || 'Seasons'}</span>
                <ChevronDown size={18} />
              </button>
            )}
            <CategoryPicker
              open={seasonPickerOpen}
              presentation="card"
              title="Seasons"
              sections={seasonSections}
              selectedKey={currentSeason?.id ?? ''}
              onSelect={key => {
                hapticSelection();
                setSeasonPickerOpen(false);
                const next = seasons.find(x => x.id === key);
                // Switching season replaces this page (it is the same show), never stacks another.
                if (next && next.id !== shown.id && next.id !== anime.id) onSwitchSeason(next);
              }}
              onClose={() => { hapticLight(); setSeasonPickerOpen(false); }}
            />
            {rangeCount > 1 && (
              <button
                onClick={() => { hapticLight(); setPickerOpen(true); }}
                className="interactive picker-btn"
                aria-haspopup="dialog"
              >
                <span>{pickerLabel}</span>
                <ChevronDown size={18} />
              </button>
            )}

            <CategoryPicker
              open={pickerOpen}
              presentation="card"
              title={arcMode ? 'Story arcs' : 'Episodes'}
              sections={pickerSections}
              selectedKey={pickerSelected}
              onSelect={key => {
                hapticSelection();
                setPickerOpen(false);
                if (key.startsWith('r:')) setActiveRange(Number(key.slice(2)));
              }}
              onClose={() => { hapticLight(); setPickerOpen(false); }}
            />

            {episodesError && !loading ? (
              <ErrorState compact message="Couldn't load the episode list." onRetry={retryEpisodes} />
            ) : loading ? (
              <>
                <SlowNotice key={`${resolveAttempt}-${episodesAttempt}`} onRetry={resolved ? retryEpisodes : retryResolve} />
                <EpisodeSkeleton />
              </>
            ) : (
              <div className="tab-panel" style={{ display: 'flex', flexDirection: 'column' }}>
                {/* Download the whole season (or the range shown), one episode after another. */}
                {canDownload && playAnime && (() => {
                  const left = episodesToDownload(shown.id, listEpisodes, playMode);
                  if (left === 0) return null;
                  return (
                    <button
                      onClick={() => {
                        hapticSelection();
                        void downloadEpisodes(playAnime, listEpisodes, playMode);
                      }}
                      className="interactive glass-pill"
                      style={{ alignSelf: 'flex-start', marginBottom: '8px', padding: '8px 14px', borderRadius: 'var(--radius-pill)', fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                    >
                      <DownloadIcon size={15} aria-hidden="true" />
                      {`Download ${left} episode${left === 1 ? '' : 's'}`}
                    </button>
                  );
                })()}
                {listEpisodes.map((ep) => {
                  const isLastWatched = history?.episodeId === ep.id;
                  const entry = progress[ep.id];
                  const watchState = episodeWatchState(entry);
                  const pct = entry && entry.duration > 0
                    ? Math.min(100, Math.round((entry.currentTime / entry.duration) * 100))
                    : 0;
                  const dl = downloads.find(d => d.id === downloadId(shown.id, ep.id, playMode));
                  const info = epInfo[ep.number];
                  const siteTitle = !ep.title || ep.title.trim().toLowerCase() === `episode ${ep.number}` ? undefined : ep.title;
                  const epTitle = siteTitle || info?.title;
                  const status = watchState === 'finished' ? 'Watched'
                    : watchState === 'partial' ? `${pct}% watched`
                    : isLastWatched ? 'Last watched' : null;
                  const play = () => {
                    if (!playAnime) return;
                    hapticMedium();
                    // Half-watched: continue where it was left.
                    if (entry && watchState === 'partial') {
                      onResume(playAnime, {
                        animeId: playAnime.id,
                        animeTitle: playAnime.title,
                        poster: playAnime.poster,
                        episodeId: ep.id,
                        episodeNumber: ep.number,
                        currentTime: entry.currentTime,
                        duration: entry.duration,
                        updatedAt: Date.now(),
                        mode: playMode
                      });
                    } else {
                      onPlayEpisode(playAnime, ep, playMode);
                    }
                  };
                  const expanded = expandedEp === ep.id;
                  return (
                    // Tapping the row (or Enter on a remote) plays; the chevron opens the description.
                    <div
                      key={ep.id}
                      {...pressable(`Play episode ${ep.number}${status ? `, ${status}` : ''}`, play)}
                      className={`media-row episode-row${expanded ? ' open' : ''}${watchState === 'finished' && !isLastWatched ? ' done' : ''}`}
                    >
                      <div className="media-row-thumb">
                        <FadeImage src={info?.thumbnail || shown.banner || shown.poster} alt="" loading="lazy" />
                        <span className="play-mark"><Play size={14} fill="currentColor" /></span>
                        {watchState === 'partial' && <span className="bar"><i style={{ transform: `scaleX(${pct / 100})` }} /></span>}
                      </div>

                      <div className="media-row-text">
                        <h3>{ep.number}. {epTitle || `Episode ${ep.number}`}</h3>
                        {status && (
                          <p className={`status${watchState === 'finished' ? '' : ' live'}`}>
                            {watchState === 'finished' && <Check size={12} />}
                            {status}
                          </p>
                        )}
                        {(info?.synopsis || extraSynopsis[ep.number] || expanded) && (
                          <p className="about">{info?.synopsis || extraSynopsis[ep.number] || 'No description available for this episode.'}</p>
                        )}
                      </div>

                      <div className="media-row-actions">
                        {canDownload && playAnime && (
                          <DownloadButton
                            record={dl}
                            onStart={() => { hapticSelection(); startDownload(playAnime, ep, playMode).catch(err => console.warn('[downloads] start failed:', err)); }}
                            onPause={() => { hapticLight(); void pauseDownload(downloadId(shown.id, ep.id, playMode)); }}
                            onResume={() => { hapticLight(); void resumeDownload(downloadId(shown.id, ep.id, playMode)); }}
                            onRemove={() => { hapticLight(); void removeDownload(downloadId(shown.id, ep.id, playMode)); }}
                          />
                        )}
                        <button
                          type="button"
                          className="interactive row-more"
                          aria-expanded={expanded}
                          aria-label={`Description of episode ${ep.number}`}
                          onClick={e => { e.stopPropagation(); hapticSelection(); openEpisode(ep, !expanded); }}
                        >
                          <ChevronDown size={20} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {settled && activeTab === 'collection' && (
          <div className="grid-collection tab-panel">
            {collection.map(item => (
              <PosterCard key={item.id} anime={item} caption={item.title} onSelect={onSelectAnime} />
            ))}
          </div>
        )}

        {settled && activeTab === 'similar' && (
          details === null ? (
            <div className="grid-collection">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="skeleton tile-skeleton" />
              ))}
            </div>
          ) : suggestions.length === 0 ? (
            <p style={{ textAlign: 'center', padding: '30px 0', color: 'var(--text-secondary)', fontSize: '13px' }}>
              No suggestions found for this title.
            </p>
          ) : (
            <div className="grid-collection tab-panel">
              {suggestions.map(item => (
                <PosterCard key={item.id} anime={item} onSelect={onSelectAnime} />
              ))}
            </div>
          )
        )}
      </div>
      {watching?.youTube && (
        <Suspense fallback={null}>
          <YouTubePlayer
            key={watching.url}
            source={watching.youTube}
            title={shown.title}
            subtitle={[watching.note, 'YouTube'].filter(Boolean).join(' • ')}
            start={youTubePlace(watching.youTube)}
            onPosition={at => { if (watching.youTube) saveYouTubePlace(watching.youTube, at); }}
            onClose={closeWatching}
          />
        </Suspense>
      )}
    </div>
  );
};
