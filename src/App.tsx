// App.tsx - Main Android Application Controller for AniStream
import { reportError } from './services/errorReporter.ts';
import React, { useState, useEffect, useRef, useMemo, useCallback, Suspense, lazy } from 'react';
import { Capacitor } from '@capacitor/core';
import { ExoPlayerPlugin } from './plugins/exoPlayerPlugin';
import { HomeScreen } from './pages/HomeScreen';
import type { Genre } from './providers/catalogService';
import { ConfirmModal } from 'streamkit/ui/ConfirmModal.tsx';
import { UndoToast } from 'streamkit/ui/UndoToast.tsx';
import { commitRemoval } from 'streamkit/core/undo.ts';
import { userFacingNotes } from './services/releaseNotes.ts';
import { Home as HomeIcon, Search as SearchIcon, Library, Settings as SettingsIcon, Sparkles } from 'lucide-react';
import { Dock, type DockTab } from 'streamkit/ui/Dock.tsx';
import { ScreenBoundary } from 'streamkit/ui/ErrorBoundary.tsx';
import { holdUpdateInstall } from 'streamkit/core/appUpdate.ts';
import { checkForUpdate, fetchReleaseNotes, installUpdate, type UpdateInfo } from './services/updateService';
import { PosterFlight } from 'streamkit/ui/PosterFlight.tsx';
import { QuickPreview } from './components/QuickPreview';
import { forgetSharedOrigins, returnSharedTransition, startSharedTransition } from 'streamkit/core/sharedTransition.ts';
import { focusWhenReady, rememberFocus, restoreFocus, usingKeys } from 'streamkit/core/pageFocus.ts';
import { handlePlaybackProgress as autoDownloadOnProgress, deleteWatchedDownloads } from './services/autoDownload';
import { completedEpisodes, findCompletedDownload, findDownload, initDownloads, sourceFromDownload, subscribeDownloads, type DownloadRecord } from './services/downloadService';
import { episodesOf, nextEpisodeIn, withinMs, withinMsOrLater, type ShowEpisodes } from './services/playerEpisodes';
import { UpdateBanner } from 'streamkit/ui/UpdateBanner.tsx';
import { hapticLight } from './services/hapticsService';
import { saveSessionProgress, applyPreferredQuality, type PlaybackSession } from './services/playbackSession';
import { clearPlayerState, loadPlayerState, pickReloadTarget, reportIsAbout, savePlayerState, type PlayRequest } from './services/playerSession';
import {
  type AnimeItem,
  type EpisodeItem,
  type StreamSource
} from './providers/aniCliCore';
import { getEpisodes, isServerId, resolveStream } from './providers/library';
import type { ServerStream } from './providers/jellyfin';
import { stopServerReport } from './services/serverAccount';
import { peekEpisodeInfo, warmEpisodeInfo } from './providers/episodeInfoService';
import { handleLayerBack, useBackHandler } from 'streamkit/core/backStack.ts';
import { useDialogFocus } from 'streamkit/ui/useDialogFocus.ts';
import {
  getUserPreferences,
  saveUserPreferences,
  subscribeLibraryChanges,
  setPlaybackActive,
  isEpisodeFinished,
  DEFAULT_PREFERENCES,
  saveTitlePreferredMode,
  getEpisodeProgress,
  type UserPreferences,
  getWatchHistory,
  type WatchHistoryItem
} from './services/historyService';
import { getTheme, getStoredThemeSync, setTheme as persistTheme, THEME_META_COLORS, type ThemeMode } from './services/themeService';
import { GenreOnboarding } from 'streamkit/ui/GenreOnboarding.tsx';
import { markOnboardingDone, onboardingDone, setPickedGenres } from 'streamkit/core/onboarding.ts';
import { PICKED_GENRES_KEY } from './services/suggestionPrefs';
import { DEFAULT_GENRES } from './providers/catalogService';
import { OfflineBanner } from 'streamkit/ui/OfflineBanner.tsx';
import { isOnline, playbackProblem, type PlaybackProblem } from 'streamkit/player/playbackProblem.ts';
import { StorageAlert } from 'streamkit/ui/StorageAlert.tsx';
import { CrossApp } from './plugins/crossAppPlugin';
import { AccountSwitchPrompt } from './components/AccountSwitchPrompt';

// Genres offered on first launch (the ones with home rails and broad catalogues).
const ONBOARDING_GENRE_SLUGS = ['action', 'adventure', 'comedy', 'drama', 'fantasy', 'romance', 'isekai', 'slice-of-life', 'sci-fi', 'mystery', 'horror', 'sports', 'supernatural', 'shounen'];
const ONBOARDING_GENRES = ONBOARDING_GENRE_SLUGS
  .map(slug => DEFAULT_GENRES.find(g => g.slug === slug))
  .filter((g): g is (typeof DEFAULT_GENRES)[number] => !!g)
  .map(g => ({ id: g.slug, label: g.name }));

// The web player (and hls.js, the largest dependency) is only needed once
// something actually plays in the browser - on Android the native
// ExoPlayer is used - so it's split out of the startup bundle.
// Everything except Home is split out of the startup bundle and fetched in the
// background once the first screen is up (see the idle preload below), so the
// first paint parses less JavaScript but opening a tab never waits on the network.
const loaders = {
  search: () => import('./pages/SearchScreen'),
  detail: () => import('./pages/AnimeDetailScreen'),
  library: () => import('./pages/HistoryScreen'),
  genre: () => import('./pages/GenreScreen'),
  settings: () => import('./pages/SettingsScreen')
};
const SearchScreen = lazy(() => loaders.search().then(m => ({ default: m.SearchScreen })));
const AnimeDetailScreen = lazy(() => loaders.detail().then(m => ({ default: m.AnimeDetailScreen })));
const HistoryScreen = lazy(() => loaders.library().then(m => ({ default: m.HistoryScreen })));
const GenreScreen = lazy(() => loaders.genre().then(m => ({ default: m.GenreScreen })));
const SettingsScreen = lazy(() => loaders.settings().then(m => ({ default: m.SettingsScreen })));
const VideoPlayer = lazy(() => import('./components/VideoPlayer').then(m => ({ default: m.VideoPlayer })));

type Tab = 'home' | 'search' | 'library' | 'settings';

const TABS: DockTab<Tab>[] = [
  { id: 'home', label: 'Home', icon: HomeIcon },
  { id: 'search', label: 'Search', icon: SearchIcon },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'settings', label: 'Settings', icon: SettingsIcon }
];

// How long a closing screen keeps sliding out before it is removed.
// Matches --dur-leave in stage.css.
const OVERLAY_EXIT_MS = 240;

// A screen that has been popped but is still animating out. It keeps the key
// it had while open, so React reuses the same DOM node and only the class
// changes - the slide-out starts from exactly where the screen was.
interface ClosingOverlay {
  key: string;
  anime?: AnimeItem;
  genre?: Genre;
}

const animeKey = (depth: number, anime: AnimeItem) => `detail-${depth}-${anime.id}`;

const LAST_SEEN_VERSION_KEY = 'anistream_last_seen_version';
// localStorage can throw (blocked or full storage); the "What's new" check must not take the app down.
const readLocal = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const writeLocal = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* not remembered */ } };

// How long "next episode" waits for a show's episode list, and how long an episode that is already
// on the phone does before it plays with just the saved episodes in the list.
const EPISODE_LIST_WAIT_MS = 6000;
const SAVED_COPY_LIST_WAIT_MS = 800;
// How long a resolved stream waits for that list. Below the player's 30 s loading limit; longer than
// the 6 s above because a list that arrives after playback starts does not reach the player.
const STREAM_LIST_WAIT_MS = 12_000;
/** The finished download of this episode in this audio. */
const savedCopy = (animeId: string, episodeId: string, mode: 'sub' | 'dub'): DownloadRecord | undefined => {
  const found = findCompletedDownload(animeId, episodeId, mode);
  return found?.mode === mode ? found : undefined;
};
const genreKey = (genre: Genre) => `genre-${genre.slug}`;

export const App: React.FC = () => {
  const [currentTab, setCurrentTab] = useState<Tab>('home');
  const [tabDir, setTabDir] = useState(0);
  // Tabs are mounted the first time they are visited and then kept alive
  // (hidden, not destroyed), so coming back to one keeps its scroll position
  // and loaded content instead of rebuilding and refetching it.
  const [mountedTabs, setMountedTabs] = useState<Record<Tab, boolean>>({
    home: true, search: false, library: false, settings: false
  });
  // Title pages stack up (opening a suggestion from a title page and backing
  // out returns to the previous title, like Netflix); a genre page sits
  // underneath them. Both slide over the tabs instead of replacing them.
  const [animeStack, setAnimeStack] = useState<AnimeItem[]>([]);
  const [selectedGenre, setSelectedGenre] = useState<Genre | null>(null);
  const [closing, setClosing] = useState<ClosingOverlay[]>([]);
  const animeStackRef = useRef<AnimeItem[]>([]);
  const selectedGenreRef = useRef<Genre | null>(null);
  const currentTabRef = useRef<Tab>('home');

  // Overlay keys of title pages opened by a poster flight (they fade in; see stage.css), and of
  // those closing while their poster flies home (they fade out).
  const sharedOpenKeys = useRef<Set<string>>(new Set());
  const sharedBackKeys = useRef<Set<string>>(new Set());
  const closingTimers = useRef<number[]>([]);
  // The layer to move focus into, when a remote or keyboard opened it.
  const focusLayerRef = useRef<string | null>(null);
  useEffect(() => () => closingTimers.current.forEach(t => window.clearTimeout(t)), []);

  const updateStack = (next: AnimeItem[]) => {
    animeStackRef.current = next;
    setAnimeStack(next);
  };
  const updateGenre = (next: Genre | null) => {
    selectedGenreRef.current = next;
    setSelectedGenre(next);
  };
  const startClosing = (overlay: ClosingOverlay) => {
    setClosing(list => [...list.filter(c => c.key !== overlay.key), overlay]);
    closingTimers.current.push(window.setTimeout(() => {
      setClosing(list => list.filter(c => c.key !== overlay.key));
      sharedOpenKeys.current.delete(overlay.key);
      sharedBackKeys.current.delete(overlay.key);
    }, OVERLAY_EXIT_MS + 60));
  };

  // Stable identity (it only touches refs and state setters), so memoized
  // poster cards that receive it as onSelect don't re-render on every App render.
  const pushAnime = useCallback((anime: AnimeItem, rect?: DOMRect) => {
    const stack = animeStackRef.current;
    const key = animeKey(stack.length, anime);
    if (rect) {
      startSharedTransition(rect, anime, key);
      sharedOpenKeys.current.add(key);
    } else {
      sharedOpenKeys.current.delete(key);
    }
    rememberFocus(key);
    focusLayerRef.current = usingKeys() ? key : null;
    setClosing(list => list.filter(c => c.key !== key));
    updateStack([...stack, anime]);
  }, []);
  // Another season of the title on top: swap that page in place (same depth) instead of stacking
  // a page per season pick, which grew the stack on every switch.
  const replaceTopAnime = useCallback((anime: AnimeItem) => {
    const stack = animeStackRef.current;
    if (stack.length === 0) { updateStack([anime]); return; }
    const top = stack[stack.length - 1];
    if (top.id === anime.id) return;
    sharedOpenKeys.current.delete(animeKey(stack.length - 1, anime));
    focusLayerRef.current = usingKeys() ? animeKey(stack.length - 1, anime) : null;
    updateStack([...stack.slice(0, -1), anime]);
  }, []);
  const popAnime = () => {
    const stack = animeStackRef.current;
    if (stack.length === 0) return;
    const top = stack[stack.length - 1];
    const key = animeKey(stack.length - 1, top);
    if (sharedOpenKeys.current.has(key) && returnSharedTransition(key)) sharedBackKeys.current.add(key);
    restoreFocus(key);
    startClosing({ key, anime: top });
    updateStack(stack.slice(0, -1));
  };
  const openGenre = useCallback((genre: Genre) => {
    hapticLight();
    // Remember what opened the list (not when switching category inside it), for the way back.
    if (!selectedGenreRef.current) rememberFocus('genre');
    focusLayerRef.current = usingKeys() ? genreKey(genre) : null;
    updateStack([]);
    setClosing([]);
    updateGenre(genre);
  }, []);
  const closeGenre = () => {
    hapticLight();
    const genre = selectedGenreRef.current;
    if (!genre) return;
    restoreFocus('genre');
    startClosing({ key: genreKey(genre), genre });
    updateGenre(null);
  };
  const switchTab = (tab: Tab) => {
    hapticLight();
    forgetSharedOrigins();
    // The new screen comes in from the side its tab is on.
    setTabDir(Math.sign(TABS.findIndex(t => t.id === tab) - TABS.findIndex(t => t.id === currentTabRef.current)));
    updateStack([]);
    updateGenre(null);
    setClosing([]);
    currentTabRef.current = tab;
    setCurrentTab(tab);
    setMountedTabs(prev => (prev[tab] ? prev : { ...prev, [tab]: true }));
  };
  // For effects that subscribe once (a link opening the app) and must call the current switchTab.
  const switchTabRef = useRef(switchTab);
  // Library on its Downloads list: what still plays without a connection.
  const openDownloads = () => { switchTab('library'); setShowDownloads(n => n + 1); };
  const openDownloadsRef = useRef(openDownloads);
  useEffect(() => { switchTabRef.current = switchTab; openDownloadsRef.current = openDownloads; });
  const pushAnimeRef = useRef(pushAnime);
  useEffect(() => { pushAnimeRef.current = pushAnime; });
  const [theme, setThemeState] = useState<ThemeMode>(getStoredThemeSync());

  // Apply the theme to <html> (index.html already set an initial value
  // synchronously pre-paint) and reconcile it with the persisted preference,
  // which may live in native storage and not match the localStorage guess.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_META_COLORS[theme]);
  }, [theme]);

  useEffect(() => {
    getTheme().then(setThemeState);
  }, []);

  const handleSetTheme = (next: ThemeMode) => {
    setThemeState(next);
    void persistTheme(next);
  };

  // Warm the split screens once the app is idle (they are local files, so this
  // is just a parse), so the first tap on a tab or poster is instant.
  useEffect(() => {
    const warm = () => Object.values(loaders).forEach(load => { load().catch(() => undefined); });
    // Older WebViews have no requestIdleCallback (the DOM typings say it always exists).
    const w = window as unknown as { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    const idle = typeof w.requestIdleCallback === 'function';
    const handle = idle ? w.requestIdleCallback!(warm) : window.setTimeout(warm, 1500);
    return () => { if (idle) w.cancelIdleCallback?.(handle); else window.clearTimeout(handle); };
  }, []);

  // Android can restart the page under a playing native player: what it was playing is read back,
  // so its progress and requests are still understood (see playerSession.ts).
  const [restored] = useState(() => (Capacitor.isNativePlatform() ? loadPlayerState() : null));
  // True until the player is heard from: only then is it known to be still open.
  const restoredPlayerRef = useRef(restored !== null);
  // Active player state
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  // The native player is open (also while it is still resolving a stream).
  const [nativeOpen, setNativeOpen] = useState<boolean>(false);
  const [playingAnime, setPlayingAnime] = useState<AnimeItem | null>((restored?.request ?? restored?.session)?.anime ?? null);
  const [playingEpisode, setPlayingEpisode] = useState<EpisodeItem | null>((restored?.request ?? restored?.session)?.episode ?? null);
  const [playingMode, setPlayingMode] = useState<'sub' | 'dub'>((restored?.request ?? restored?.session)?.mode ?? 'sub');
  const [streamLoading, setStreamLoading] = useState<boolean>(false);
  // What the player is *actually* playing. playingAnime/Episode/Mode above
  // flip as soon as a new episode is requested (so next/prev taps chain
  // correctly), but the old stream keeps playing until the new one
  // resolves - progress must be saved against this committed session, or
  // the old episode's position ends up recorded under the new episode.
  const [nowPlaying, setNowPlaying] = useState<PlaybackSession | null>(restored?.session ?? null);
  const nowPlayingRef = useRef<PlaybackSession | null>(null);
  // The latest play request, kept even when it failed before a stream existed (so Retry can repeat it).
  const lastPlayRequestRef = useRef<PlayRequest | null>(restored?.request ?? null);
  nowPlayingRef.current = nowPlaying;
  // The episode list the native player was last given (it shows and counts by this one), and its show.
  const playerListRef = useRef<ShowEpisodes | null>(restored?.list ?? null);
  const rememberPlayer = () => {
    if (Capacitor.isNativePlatform()) savePlayerState({ session: nowPlayingRef.current, request: lastPlayRequestRef.current, list: playerListRef.current });
  };
  const [streamProblem, setStreamProblem] = useState<PlaybackProblem | null>(null);
  // Bumped on every play request and whenever the native player is closed,
  // so a slow stream resolution that finishes after the user moved on (or
  // backed out of the player) is dropped instead of reopening the player.
  const playRequestRef = useRef<number>(0);

  // While anything plays, screens underneath don't react to each progress
  // save (see historyService.setPlaybackActive).
  useEffect(() => {
    setPlaybackActive(nativeOpen || isPlaying);
    // Nothing is playing: downloads watched to the end can be deleted now.
    if (!nativeOpen && !isPlaying) void deleteWatchedDownloads().catch(err => console.warn('[App] downloads unavailable:', err));
  }, [nativeOpen, isPlaying]);
  // A downloaded app update waits for the video to close.
  useEffect(() => (nativeOpen || isPlaying ? holdUpdateInstall() : undefined), [nativeOpen, isPlaying]);
  // Downloads still waiting when the app was last closed carry on.
  useEffect(() => { void initDownloads().catch(err => console.warn('[App] downloads unavailable:', err)); }, []);

  // Launch update check & What's new modal
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [showUpdateBanner, setShowUpdateBanner] = useState(true);
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  // Opened from MangaPill's "Watch the anime" (anistream://search?q=...): show that search.
  const [requestedSearch, setRequestedSearch] = useState<{ text: string; nonce: number } | null>(null);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const show = (q?: string) => {
      if (!q) return;
      setRequestedSearch({ text: q, nonce: Date.now() });
      switchTabRef.current('search');
    };
    CrossApp.takeLaunchSearch().then(r => show(r.query)).catch(() => undefined);
    const handle = CrossApp.addListener('launchSearch', e => show(e.query));
    // A Continue watching widget row: open that show's page.
    const openTitle = (t: { id?: string; title?: string; poster?: string }) => {
      if (!t.id) return;
      pushAnimeRef.current({ id: t.id, title: t.title || '', poster: t.poster || '', type: 'TV' });
    };
    CrossApp.takeLaunchTitle().then(openTitle).catch(() => undefined);
    const titleHandle = CrossApp.addListener('launchTitle', openTitle);
    return () => {
      void handle.then(h => h.remove()).catch(() => undefined);
      void titleHandle.then(h => h.remove()).catch(() => undefined);
    };
  }, []);

  // First launch with no history: ask which genres the viewer likes (skippable, asked once).
  const [askGenres, setAskGenres] = useState(false);
  useEffect(() => {
    if (onboardingDone(PICKED_GENRES_KEY)) return;
    let cancelled = false;
    getWatchHistory().then(list => {
      if (cancelled) return;
      if (list.length > 0) markOnboardingDone(PICKED_GENRES_KEY);
      else setAskGenres(true);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  // Counts requests to open Library on its Downloads section.
  const [showDownloads, setShowDownloads] = useState(0);
  const [whatsNewNotes, setWhatsNewNotes] = useState<string | null>(null);
  const currentVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '10.15.0';

  useEffect(() => {
    checkForUpdate('dhawan9898/Anistream').then(info => {
      if (info) setAvailableUpdate(info);
    }).catch(() => {});

    const lastVersion = readLocal(LAST_SEEN_VERSION_KEY);
    if (!lastVersion) {
      writeLocal(LAST_SEEN_VERSION_KEY, currentVersion);
    } else if (lastVersion !== currentVersion) {
      setShowWhatsNew(true);
      fetchReleaseNotes(currentVersion).then(setWhatsNewNotes).catch(() => undefined);
    }
  }, [currentVersion]);

  const whatsNew = userFacingNotes(whatsNewNotes);
  const dismissWhatsNew = () => {
    writeLocal(LAST_SEEN_VERSION_KEY, currentVersion);
    setShowWhatsNew(false);
  };
  useBackHandler(showWhatsNew, dismissWhatsNew);
  const whatsNewRef = useDialogFocus<HTMLDivElement>(showWhatsNew);

  const prefsRef = useRef<UserPreferences>(DEFAULT_PREFERENCES);
  const updatePrefs = useCallback((partial: Partial<UserPreferences>) => {
    prefsRef.current = { ...prefsRef.current, ...partial };
    saveUserPreferences(partial);
  }, []);
  useEffect(() => {
    const load = () => { void getUserPreferences().then(p => { prefsRef.current = p; }); };
    load();
    // They can also change in Settings or on another device.
    return subscribeLibraryChanges(load);
  }, []);

  // The real episode list for whichever anime is currently playing - used to
  // find the actual next episode (real id/title) instead of guessing one,
  // and to know for certain whether a next episode even exists.
  const [episodeList, setEpisodeList] = useState<EpisodeItem[]>([]);
  const loadedEpisodeListAnimeId = useRef<string | null>(null);

  // Kept in refs so the native mode-switch listener (subscribed once) always
  // sees the currently playing anime/episode without re-subscribing.
  const playingAnimeRef = useRef<AnimeItem | null>(null);
  const playingEpisodeRef = useRef<EpisodeItem | null>(null);
  const playingModeRef = useRef<'sub' | 'dub'>('sub');
  const episodeListRef = useRef<EpisodeItem[]>([]);
  playingAnimeRef.current = playingAnime;
  playingEpisodeRef.current = playingEpisode;
  playingModeRef.current = playingMode;
  episodeListRef.current = episodeList;

  // Every episode of a show: the list already loaded for it, else fetched, else (offline) the saved
  // episodes. Never the list of the show played before.
  const showEpisodes = async (anime: AnimeItem, mode: 'sub' | 'dub'): Promise<EpisodeItem[]> => {
    if (loadedEpisodeListAnimeId.current === anime.id && episodeListRef.current.length > 0) return episodeListRef.current;
    const list = await withinMs(getEpisodes(anime.id || anime.title), EPISODE_LIST_WAIT_MS);
    if (!list || list.length === 0) return completedEpisodes(anime.id, mode);
    if (playingAnimeRef.current?.id === anime.id) commitEpisodeList(anime.id, list);
    return list;
  };
  const commitEpisodeList = (animeId: string, list: EpisodeItem[]) => {
    loadedEpisodeListAnimeId.current = animeId;
    episodeListRef.current = list;
    setEpisodeList(list);
  };

  // The native ExoPlayer's Sub/Dub button and "Next Episode" card can't
  // re-resolve a stream themselves - they notify us here so we can resolve
  // again and hand the player the new stream. Read anime/episode from
  // refs, not state: this effect subscribes once (empty deps), so closing
  // over the state variables directly would only ever see their initial
  // (null) values.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    // Every request from the native player must end in play() or fail():
    // a silent return here used to leave the player spinning on its
    // loading screen until it was closed.
    const failInPlayer = (message: string) => {
      console.warn('[App] native request could not be served:', message);
      reportError('error', message, { where: 'native player request', title: playingAnimeRef.current?.title, episode: playingEpisodeRef.current?.number });
      ExoPlayerPlugin.fail({ message }).catch(() => undefined);
    };
    const modeHandle = ExoPlayerPlugin.addListener('modeSwitchRequested', ({ mode, positionMs }) => {
      heardFromPlayer();
      const anime = playingAnimeRef.current;
      const episode = playingEpisodeRef.current;
      if (!anime || !episode) {
        failInPlayer("This episode can't switch audio right now.");
        return;
      }
      updatePrefs({ defaultMode: mode });
      // Continue from the same point in the other audio track.
      handlePlayEpisode(anime, episode, mode, Math.max(0, (positionMs || 0) / 1000));
    });
    const subHandle = ExoPlayerPlugin.addListener('subtitleToggled', ({ subtitlesEnabled }) => {
      updatePrefs({ subtitlesEnabled });
    });
    const qualityHandle = ExoPlayerPlugin.addListener('qualitySelected', ({ quality }) => {
      if (quality) updatePrefs({ defaultQuality: quality });
    });
    const arHandle = ExoPlayerPlugin.addListener('aspectRatioChanged', ({ aspectRatio }) => {
      if (aspectRatio) updatePrefs({ aspectRatio: aspectRatio as 'fit' | 'crop' | 'fill' });
    });
    // The player started the prefetched next episode itself. Record it as
    // the playing episode (progress reports for it are matched against
    // nowPlaying) and prefetch the one after it.
    // The first word from a player that outlived the previous page: it is open.
    const heardFromPlayer = () => {
      if (!restoredPlayerRef.current) return;
      restoredPlayerRef.current = false;
      setNativeOpen(true);
    };
    const nextStartedHandle = ExoPlayerPlugin.addListener('nextEpisodeStarted', ({ title, episode: number, mode }) => {
      const anime = playingAnimeRef.current;
      if (!anime || (title && anime.title && title !== anime.title)) return;
      heardFromPlayer();
      // The audio was switched inside the player: that is the choice to remember.
      if (mode && mode !== playingModeRef.current) {
        void saveTitlePreferredMode(anime.id, mode);
        updatePrefs({ defaultMode: mode });
      }
      const list = [episodesOf(playerListRef.current, anime.id), episodeListRef.current].find(l => l.some(e => e.number === number)) ?? [];
      const episode = list.find(e => e.number === number);
      if (!episode) return; // already playing natively; nothing to sync
      const requestId = ++playRequestRef.current; // supersede anything in flight
      const prefetched = prefetchedNextRef.current;
      prefetchedNextRef.current = null;
      setStreamLoading(false);
      setPlayingEpisode(episode);
      setPlayingMode(mode);
      playingEpisodeRef.current = episode;
      playingModeRef.current = mode;
      // Progress for the new episode is only saved against a committed
      // session. Without the prefetched source (it should always be there)
      // reuse the previous one just to carry the "not a demo clip" fact.
      const matching = prefetched && prefetched.animeId === anime.id
        && prefetched.episode.id === episode.id && prefetched.mode === mode;
      const source = matching ? prefetched.source : nowPlayingRef.current?.source;
      if (source) {
        const session = { anime, episode, mode, source, startTime: 0 };
        nowPlayingRef.current = session;
        setNowPlaying(session);
        lastPlayRequestRef.current = { anime, episode, mode, startTime: 0 };
        rememberPlayer();
      }
      prefetchNext(anime, episode, mode, list, requestId);
    });
    const nextEpHandle = ExoPlayerPlugin.addListener('nextEpisodeRequested', async ({ episode: currentNumber }) => {
      heardFromPlayer();
      const anime = playingAnimeRef.current;
      const requestId = playRequestRef.current;
      // The number the player was showing is the authority on what is on screen, and the list it was
      // given on what follows; the show's own list covers a player that was started without one.
      const next = anime && (nextEpisodeIn(episodesOf(playerListRef.current, anime.id), { number: currentNumber })
        ?? nextEpisodeIn(await showEpisodes(anime, playingModeRef.current), { number: currentNumber }));
      if (requestId !== playRequestRef.current) return; // closed, or something else picked, while the list loaded
      if (!anime || !next) {
        failInPlayer("The next episode isn't available right now.");
        return;
      }
      handlePlayEpisode(anime, next, playingModeRef.current, 0);
    });
    const episodeSelectedHandle = ExoPlayerPlugin.addListener('episodeSelected', async ({ selectedNumber }) => {
      heardFromPlayer();
      const anime = playingAnimeRef.current;
      const requestId = playRequestRef.current;
      const find = (list: EpisodeItem[]) => list.find(e => e.number === selectedNumber);
      const selected = anime && (find(episodesOf(playerListRef.current, anime.id)) ?? find(await showEpisodes(anime, playingModeRef.current)));
      if (requestId !== playRequestRef.current) return;
      if (!anime || !selected) {
        failInPlayer(`Episode ${selectedNumber} isn't available right now.`);
        return;
      }
      // Re-picking the episode that is already showing is the player's
      // "Retry" - that must not reuse a stream that just stalled.
      const retry = selectedNumber === playingEpisodeRef.current?.number;
      handlePlayEpisode(anime, selected, playingModeRef.current, 0, { fresh: retry });
    });
    // The stream hit an HTTP error (e.g. 404): look the same episode up
    // again - exactly what closing and reopening it does - and resume.
    const reloadHandle = ExoPlayerPlugin.addListener('reloadRequested', report => {
      heardFromPlayer();
      const target = pickReloadTarget(nowPlayingRef.current, lastPlayRequestRef.current, playingAnimeRef.current?.id, report);
      if (!target) {
        failInPlayer("This episode can't be played right now.");
        return;
      }
      console.warn(`[App] reloading ${target.anime.title} E${report.episode} after a stream error`);
      handlePlayEpisode(target.anime, target.episode, target.mode, target.startTime, { fresh: true, afterError: true });
    });
    // The native player is the only place playback position lives - unlike
    // the web <VideoPlayer>, which reports progress via its own
    // onProgressUpdate prop, native has no such prop path (it isn't even
    // mounted while native plays), so watch history only gets saved if we
    // save it here, from this bridged event.
    const closedHandle = ExoPlayerPlugin.addListener('playerClosed', () => {
      playRequestRef.current++;
      prefetchedNextRef.current = null;
      restoredPlayerRef.current = false;
      // Kept in memory: the player's last progress report may still be on its way.
      clearPlayerState();
      window.setTimeout(stopServerReport, 2000);
      setStreamLoading(false);
      setNativeOpen(false);
    });
    const downloadsHandle = ExoPlayerPlugin.addListener('openDownloads', () => openDownloadsRef.current());
    const progressHandle = ExoPlayerPlugin.addListener('progressUpdate', report => {
      const { positionMs, durationMs } = report;
      // The native player sends its final report for episode N *after* it
      // asked for N+1, so match the report to the session it describes
      // rather than to whatever was requested last.
      const session = nowPlayingRef.current;
      if (!session || durationMs <= 0 || !reportIsAbout(session, report)) return;
      heardFromPlayer();
      saveSessionProgress(session, positionMs / 1000, durationMs / 1000);
      void autoDownloadOnProgress(session.anime, session.episode, session.mode, episodesOf(playerListRef.current, session.anime.id), positionMs / 1000, durationMs / 1000)
        .catch(err => console.warn('[App] auto-download unavailable:', err));
    });
    return () => {
      modeHandle.then(h => h.remove());
      subHandle.then(h => h.remove());
      qualityHandle.then(h => h.remove());
      arHandle.then(h => h.remove());
      nextStartedHandle.then(h => h.remove());
      nextEpHandle.then(h => h.remove());
      episodeSelectedHandle.then(h => h.remove());
      reloadHandle.then(h => h.remove());
      progressHandle.then(h => h.remove());
      downloadsHandle.then(h => h.remove());
      closedHandle.then(h => h.remove());
    };
  }, []);

  const nativePlayOptions = (
    anime: AnimeItem,
    episode: EpisodeItem,
    mode: 'sub' | 'dub',
    source: StreamSource,
    episodes: EpisodeItem[],
    startTime: number,
    prefs: UserPreferences
  ) => {
    playerListRef.current = { animeId: anime.id, episodes };
    return {
    url: source.streamUrl,
    title: anime.title,
    art: anime.banner || anime.poster,
    episode: episode.number,
    referer: source.referer,
    mode,
    subtitles: source.subtitles,
    qualities: source.qualities,
    episodes: episodes.map(e => {
      const info = peekEpisodeInfo(anime, e.number);
      const siteTitle = e.title && e.title.trim().toLowerCase() !== `episode ${e.number}` ? e.title : undefined;
      return {
        // The player looks episodes up by id on the streaming site itself: not ones from a server.
        id: isServerId(e.id) ? '' : e.id,
        number: e.number,
        title: siteTitle || info?.title,
        synopsis: info?.synopsis,
        // The same picture the title page shows: the episode still, else the show's banner or poster
        // (the player's episode list showed empty grey boxes while the stills were still loading).
        thumbnail: info?.thumbnail || anime.banner || anime.poster || undefined,
        // The audio this episode is downloaded in: the player then asks for it here instead of
        // looking a stream up itself.
        saved: (['sub', 'dub'] as const).filter(m => findDownload(anime.id, e.id, m)?.state === 'completed').join(',') || undefined
      };
    }),
    isFallback: source.isFallback,
    intro: source.intro,
    outro: source.outro,
    spriteVtt: source.spriteVtt,
    startPositionMs: Math.max(0, Math.round(startTime * 1000)),
    autoSkipIntro: prefs.autoSkipIntro,
    autoPlayNext: prefs.autoPlayNext,
    // A server's file says itself which languages it has, and the player picks the audio track.
    ...(isServerId(anime.id) && 'preferredAudio' in source
      ? { hasDub: (source as ServerStream).hasDub, preferredAudio: (source as ServerStream).preferredAudio }
      : { hasDub: anime.dubCount === undefined ? true : anime.dubCount > 0 }),
    subtitlesEnabled: prefs.subtitlesEnabled !== false,
    defaultQuality: prefs.defaultQuality,
    aspectRatio: prefs.aspectRatio || 'fit',
    offline: source.quality === 'Offline'
  };
  };

  // The next episode's stream, resolved ahead of time and handed to the
  // native player, which starts it by itself when Next Episode is pressed
  // (or the countdown ends). Best effort - without a prefetched stream the
  // player falls back to asking JS (nextEpisodeRequested), which joins this
  // same resolution if it is still running (see streamResolver).
  const prefetchedNextRef = useRef<{ animeId: string; episode: EpisodeItem; mode: 'sub' | 'dub'; source: StreamSource } | null>(null);
  const prefetchNext = async (
    anime: AnimeItem,
    current: EpisodeItem,
    mode: 'sub' | 'dub',
    episodes: EpisodeItem[],
    requestId: number
  ) => {
    const next = nextEpisodeIn(episodes, current);
    if (!next) return;
    try {
      const prefs = prefsRef.current;
      const saved = savedCopy(anime.id, next.id, mode);
      if (!saved && navigator.onLine === false) return;
      const source = saved ? sourceFromDownload(saved) : applyPreferredQuality(await resolveStream(anime, next, mode), prefs);
      // Moved on meanwhile, or nothing real to hand over.
      if (requestId !== playRequestRef.current || source.isFallback) return;
      prefetchedNextRef.current = { animeId: anime.id, episode: next, mode, source };
      await ExoPlayerPlugin.setNextEpisode({
        ...nativePlayOptions(anime, next, mode, source, episodes, 0, prefs),
        afterEpisode: current.number
      });
      console.log(`[App] prefetched E${next.number} (${mode}) for the player`);
    } catch (err) {
      console.warn('[App] next-episode prefetch failed (player will ask when needed):', err);
    }
  };

  // The next episode finished downloading while this one plays (auto-download): hand the player the
  // saved copy in place of the stream it was given.
  const refreshPrefetchRef = useRef<() => void>(() => undefined);
  refreshPrefetchRef.current = () => {
    const session = nowPlayingRef.current;
    if (!session || !nativeOpen) return;
    const list = episodesOf(playerListRef.current, session.anime.id);
    const next = nextEpisodeIn(list, session.episode);
    if (!next || !savedCopy(session.anime.id, next.id, session.mode)) return;
    const given = prefetchedNextRef.current;
    if (given && given.episode.id === next.id && given.mode === session.mode && given.source.quality === 'Offline') return;
    void prefetchNext(session.anime, session.episode, session.mode, list, playRequestRef.current);
  };
  useEffect(() => subscribeDownloads(() => refreshPrefetchRef.current()), []);

  // Play an episode
  const playerByKeysRef = useRef(false);
  const handlePlayEpisode = async (
    anime: AnimeItem,
    episode: EpisodeItem,
    mode: 'sub' | 'dub' = 'sub',
    startTime = 0,
    options: { fresh?: boolean; afterError?: boolean } = {}
  ) => {
    // A history removal still waiting for Undo is done first, so it can't wipe what is about to play.
    commitRemoval();
    const requestId = ++playRequestRef.current;
    lastPlayRequestRef.current = { anime, episode, mode, startTime };
    restoredPlayerRef.current = false;
    rememberPlayer();
    const isNative = Capacitor.isNativePlatform();
    // Web player: note what to give focus back to, before the screens behind it go inert.
    if (!isNative && !document.activeElement?.closest('.nf-player')) {
      rememberFocus('player');
      playerByKeysRef.current = usingKeys();
    }
    setStreamLoading(true);
    // Native: open the player right away in its loading state (title +
    // spinner) instead of a blocking overlay here; the stream is handed to
    // that same player once resolved. For next episode / audio switch the
    // player is already open and simply shows its spinner again.
    if (isNative) {
      setNativeOpen(true);
      ExoPlayerPlugin.open({ title: anime.title, episode: episode.number, mode, art: anime.banner || anime.poster }).catch(err =>
        console.warn('[App] ExoPlayer open failed:', err));
    }
    setPlayingAnime(anime);
    setPlayingEpisode(episode);
    setPlayingMode(mode);
    void saveTitlePreferredMode(anime.id, mode);
    playingAnimeRef.current = anime;
    playingEpisodeRef.current = episode;
    playingModeRef.current = mode;

    // Real episode list for this anime, used for hasNextEpisode/next-episode
    // lookups and the native player's episode picker - only re-fetched when
    // the anime actually changes (advancing to the next episode of the same
    // anime reuses what's already loaded). Fetched in parallel with the
    // stream itself but awaited before use, so the very first episode
    // played for a given anime doesn't race a stale/empty list into the
    // native "Episodes" button.
    // A downloaded copy plays offline, with no network round trip at all.
    // Never throws today, but this runs before the try below: a rejection here used to leave the
    // loading bar (or the native player's spinner) up for good.
    await initDownloads().catch(err => console.warn('[App] downloads unavailable:', err));
    const download = options.fresh ? undefined : savedCopy(anime.id, episode.id, mode);
    const offline = navigator.onLine === false;

    const needsEpisodeList = loadedEpisodeListAnimeId.current !== anime.id;
    const fetchEpisodeList = () => getEpisodes(anime.id || anime.title).catch(err => {
      console.warn('[App] episode list unavailable, playing without it:', err);
      return null;
    });
    const episodeListPromise: Promise<EpisodeItem[] | null> = !needsEpisodeList
      ? Promise.resolve(episodeListRef.current)
      // The list only powers next/episode picker - if it fails or is slow, still play
      // the episode that was asked for (a slow one is taken when it arrives).
      : !download ? withinMsOrLater(fetchEpisodeList(), STREAM_LIST_WAIT_MS, list => {
        if (playingAnimeRef.current?.id === anime.id) commitEpisodeList(anime.id, list);
      })
      // A saved copy starts at once: online it gives the full list a moment, offline there is none to wait for.
      : offline ? Promise.resolve(null)
      : withinMs(fetchEpisodeList(), SAVED_COPY_LIST_WAIT_MS);

    // Titles, descriptions and thumbnails for the native player's episode list.
    // Warmed while the stream resolves (it only needs the list), not after
    // it: waiting for it afterwards added up to 1.5 s before playback began.
    const episodeInfoWarm: Promise<unknown> = isNative && !download
      ? episodeListPromise
          .then(list => (list && list.length > 0 ? warmEpisodeInfo(anime, list, episode.number) : undefined))
          .catch(() => undefined)
      : Promise.resolve();

    try {
      const [rawSource, resolvedEpisodeList, prefs] = await Promise.all([
        download ? Promise.resolve(sourceFromDownload(download)) : resolveStream(anime, episode, mode, { fresh: options.fresh, afterError: options.afterError }),
        episodeListPromise,
        getUserPreferences()
      ]);
      prefsRef.current = prefs;

      // The user picked something else meanwhile, or closed the player.
      if (requestId !== playRequestRef.current) return;

      // (A list that came in late, while the stream was still resolving, is already in place.)
      const lateList = !resolvedEpisodeList && loadedEpisodeListAnimeId.current === anime.id ? episodeListRef.current : null;
      if (needsEpisodeList && !lateList) {
        commitEpisodeList(anime.id, resolvedEpisodeList ?? []);
        if (!resolvedEpisodeList) loadedEpisodeListAnimeId.current = null;
      }
      // Offline the player lists what can be played: the saved episodes.
      const episodesForPlayer = download && (offline || !resolvedEpisodeList?.length)
        ? completedEpisodes(anime.id, mode)
        : resolvedEpisodeList ?? lateList ?? [];

      // Already running since the list arrived; capped at its own short wait.
      await episodeInfoWarm;
      if (requestId !== playRequestRef.current) return;

      const source = applyPreferredQuality(rawSource, prefs);
      // Not watched on this device yet: go on where the viewer's other apps left their server's copy.
      if (startTime === 0 && 'resumeSec' in source && (source as ServerStream).resumeSec > 30
          && !(await getEpisodeProgress(anime.id))[episode.number]) {
        startTime = (source as ServerStream).resumeSec;
        if (requestId !== playRequestRef.current) return;
      }
      const session: PlaybackSession = { anime, episode, mode, source, startTime };
      nowPlayingRef.current = session;
      setNowPlaying(session);

      if (isNative) {
        try {
          console.log("[App] Launching Android Native ExoPlayer...");
          const playOptions = nativePlayOptions(anime, episode, mode, source, episodesForPlayer, startTime, prefs);
          rememberPlayer();
          await ExoPlayerPlugin.play(playOptions);
          // Resolve the following episode now and hand it to the player
          // (see prefetchNext).
          if (!source.isFallback) prefetchNext(anime, episode, mode, episodesForPlayer, requestId);
        } catch (e) {
          console.warn("[App] ExoPlayer plugin call failed:", e);
          // The native player is already open on its loading screen: report
          // the failure there rather than starting a second, hidden player.
          const problem: PlaybackProblem = { text: "The player didn't start.", offline: false };
          ExoPlayerPlugin.fail({ message: problem.text })
            .catch(() => { setNativeOpen(false); setStreamProblem(problem); });
        }
      } else {
        setIsPlaying(true);
      }
    } catch (err) {
      console.error("Failed to load stream:", err);
      if (requestId !== playRequestRef.current) return;
      reportError('provider', err, { title: anime.title, animeId: anime.id, episode: episode.number, episodeId: episode.id, mode, online: typeof navigator !== 'undefined' ? navigator.onLine : undefined });
      const problem = playbackProblem(err, isOnline(), 'episode');
      if (isNative) {
        ExoPlayerPlugin.fail({ message: problem.text }).catch(() => { setNativeOpen(false); setStreamProblem(problem); });
      } else {
        setStreamProblem(problem);
      }
    } finally {
      if (requestId === playRequestRef.current) setStreamLoading(false);
    }
  };

  // Continue Watching / Library history: open the title page (with its
  // Resume button, episode list, etc.) rather than starting playback.
  const handleOpenFromHistory = (historyItem: WatchHistoryItem, rect?: DOMRect) => {
    const anime: AnimeItem = {
      id: historyItem.animeId,
      title: historyItem.animeTitle,
      poster: historyItem.poster,
      type: 'TV'
    };
    pushAnime(anime, rect);
  };

  // Library: play that very episode, continuing where it was left.
  // A finished episode goes on to the next one (and plays again when it is the last).
  const handlePlayFromHistory = async (item: WatchHistoryItem) => {
    const anime: AnimeItem = { id: item.animeId, title: item.animeTitle, poster: item.poster, type: 'TV' };
    const watched: EpisodeItem = { id: item.episodeId, number: item.episodeNumber, title: `Episode ${item.episodeNumber}` };
    if (!isEpisodeFinished(item)) {
      handlePlayEpisode(anime, watched, item.mode, item.currentTime);
      return;
    }
    const requestId = ++playRequestRef.current;
    setStreamLoading(true);
    // The player opens on the tap, not once the list is there.
    if (Capacitor.isNativePlatform()) {
      setNativeOpen(true);
      ExoPlayerPlugin.open({ title: anime.title, episode: watched.number, mode: item.mode, art: anime.poster }).catch(() => undefined);
    }
    const next = nextEpisodeIn(await showEpisodes(anime, item.mode), watched);
    if (requestId !== playRequestRef.current) return; // something else was picked meanwhile
    handlePlayEpisode(anime, next ?? watched, item.mode, 0);
  };

  // Library > Downloads: play the saved copy (handlePlayEpisode finds it).
  const handlePlayDownload = (rec: DownloadRecord) => {
    handlePlayEpisode(rec.anime, rec.episode, rec.mode, 0);
  };

  // Progress handler bound to one committed session: the player captures it
  // per stream, so its final report on an episode change still lands on
  // the episode that was actually playing.
  const handleProgressUpdate = useMemo(() => {
    if (!nowPlaying) return undefined;
    const session = nowPlaying;
    return (time: number, dur: number, streamUrl: string) => {
      if (streamUrl !== session.source.streamUrl) return;
      saveSessionProgress(session, time, dur);
    };
  }, [nowPlaying]);

  const closeWebPlayer = () => {
    restoreFocus('player');
    // Also drop any stream still resolving, so it can't reopen the player
    // a moment after the user backed out.
    playRequestRef.current++;
    setStreamLoading(false);
    setIsPlaying(false);
    stopServerReport();
  };

  // Next episode handler (manual "Next" tap) - always honored regardless of
  // the autoplay preference, which only governs auto-advance on onEnded.
  const handleNextEpisode = () => {
    if (!playingEpisode || !playingAnime) return;
    const next = nextEpisodeIn(episodeList, playingEpisode);
    if (!next) return;
    handlePlayEpisode(playingAnime, next, playingMode, 0);
  };

  const hasNextEpisode = nextEpisodeIn(episodeList, playingEpisode) !== undefined;

  // ---- Android back gesture / button ----
  // Screens are in-memory state, not URLs. MainActivity asks the web layer
  // what "back" should do by calling window.__anistreamBack(): it closes the
  // top-most thing - an open dialog/picker, the web player, a title page, a
  // genre page, then any tab other than Home (-> Home) - and answers true.
  // On plain Home it answers false and Android sends the app to the
  // background (like pressing Home) rather than closing it.
  const backStepRef = useRef<() => boolean>(() => false);
  backStepRef.current = () => {
    if (handleLayerBack()) return true;
    if (isPlaying) { closeWebPlayer(); return true; }
    if (animeStackRef.current.length > 0) { popAnime(); return true; }
    if (selectedGenreRef.current) { closeGenre(); return true; }
    if (currentTabRef.current !== 'home') { switchTab('home'); return true; }
    return false;
  };

  // Escape closes the topmost open layer (Categories, quick preview, account menu, player panels),
  // the keyboard twin of the Android back gesture. Typing in a field keeps Escape for itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (handleLayerBack()) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const w = window as unknown as { __anistreamBack?: () => boolean };
    w.__anistreamBack = () => backStepRef.current();
    return () => { delete w.__anistreamBack; };
  }, []);

  // In a regular browser (dev / web build) the browser's own Back button is
  // the only back action, so one history "guard" entry is kept while
  // anything is open on top of Home and popstate steps back through it.
  const atRoot = !isPlaying && streamProblem === null && animeStack.length === 0
    && !selectedGenre && currentTab === 'home';
  const backGuardRef = useRef(false);
  const ignoredPopsRef = useRef(0);
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    if (!atRoot && !backGuardRef.current) {
      window.history.pushState({ anistreamBackGuard: true }, '');
      backGuardRef.current = true;
    } else if (atRoot && backGuardRef.current) {
      backGuardRef.current = false;
      ignoredPopsRef.current++;
      window.history.back();
    }
  });
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    const onPopState = () => {
      if (ignoredPopsRef.current > 0) {
        ignoredPopsRef.current--;
        return;
      }
      backGuardRef.current = false;
      backStepRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Screens underneath a covering layer (or player) stop animating/polling.
  const covered = isPlaying || nativeOpen || animeStack.length > 0 || !!selectedGenre;
  const atHome = currentTab === 'home' && !covered;
  const dockHidden = isPlaying || animeStack.length > 0;

  const topLayer = animeStack.length > 0
    ? animeKey(animeStack.length - 1, animeStack[animeStack.length - 1])
    : selectedGenre ? genreKey(selectedGenre) : null;
  useEffect(() => {
    if (!topLayer || focusLayerRef.current !== topLayer) return;
    const root = document.querySelector<HTMLElement>(`[data-layer="${CSS.escape(topLayer)}"]`);
    if (!root) return;
    const target = animeStackRef.current.length > 0 ? '.detail-play, [role="alert"] button' : '.tile, [role="alert"] button';
    return focusWhenReady(root, target, '[aria-label="Back"]', () => { focusLayerRef.current = null; });
  }, [topLayer]);

  const renderOverlays = () => {
    const nodes: React.ReactNode[] = [];
    const push = (key: string, leaving: boolean, node: React.ReactNode, onBack?: () => void) => {
      nodes.push(<div key={key} data-layer={key} inert={leaving || isPlaying || key !== topLayer} className={`overlay${leaving ? ' leaving' : ''}${sharedOpenKeys.current.has(key) ? ' shared-open' : ''}${sharedBackKeys.current.has(key) ? ' shared-back' : ''}`}><ScreenBoundary onBack={onBack}><Suspense fallback={null}>{node}</Suspense></ScreenBoundary></div>);
    };

    // Genre page (open, or sliding out)
    if (selectedGenre) {
      push(genreKey(selectedGenre), false, (
        <GenreScreen
          genre={selectedGenre}
          onBack={closeGenre}
          onSelectGenre={openGenre}
          onSelectAnime={pushAnime}
        />
      ), closeGenre);
    }
    closing.filter(c => c.genre).forEach(c => push(c.key, true, (
      <GenreScreen genre={c.genre!} onBack={() => undefined} onSelectGenre={() => undefined} onSelectAnime={() => undefined} />
    )));

    // Title pages, bottom to top, then the ones sliding out above them.
    animeStack.forEach((anime, depth) => {
      push(animeKey(depth, anime), false, (
        <AnimeDetailScreen
          anime={anime}
          onBack={popAnime}
          onPlayEpisode={(a, ep, mode) => handlePlayEpisode(a, ep, mode)}
          onResume={(a, item) => handlePlayEpisode(
            a,
            { id: item.episodeId, number: item.episodeNumber, title: `Episode ${item.episodeNumber}` },
            item.mode,
            item.currentTime
          )}
          onSelectAnime={pushAnime}
          onSwitchSeason={replaceTopAnime}
        />
      ), popAnime);
    });
    closing.filter(c => c.anime).forEach(c => push(c.key, true, (
      <AnimeDetailScreen
        anime={c.anime!}
        onBack={() => undefined}
        onPlayEpisode={() => undefined}
        onResume={() => undefined}
        onSelectAnime={() => undefined}
        onSwitchSeason={() => undefined}
      />
    )));
    return nodes;
  };

  const tabPane = (tab: Tab, node: React.ReactNode) => (
    mountedTabs[tab] ? (
      <main key={tab} className="tab-pane" data-active={currentTab === tab} aria-hidden={currentTab !== tab} inert={currentTab !== tab || topLayer !== null || isPlaying}>
        <ScreenBoundary><Suspense fallback={null}>{node}</Suspense></ScreenBoundary>
      </main>
    ) : null
  );

  return (
    <div style={{
      width: '100%',
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      backgroundColor: 'var(--bg-main)',
      overflow: 'hidden',
      position: 'relative'
    }}>
      {/* Update available: a slim card above the dock on Home only. It used to float over the top
          of every screen, covering the back button and header of title, genre and search pages. */}
      {availableUpdate && showUpdateBanner && atHome && (
        <UpdateBanner
          update={availableUpdate}
          install={installUpdate}
          onDetails={() => switchTab('settings')}
          onDismiss={() => setShowUpdateBanner(false)}
        />
      )}

      <div data-covered={animeStack.length > 0 || !!selectedGenre} style={{ flex: 1, position: 'relative', minHeight: 0, '--tab-dir': tabDir } as React.CSSProperties}>
        {tabPane('home', (
          <HomeScreen
            onSelectAnime={pushAnime}
            onResumeEpisode={handleOpenFromHistory}
            onSelectGenre={openGenre}
            paused={covered || currentTab !== 'home'}
          />
        ))}
        {tabPane('search', (
          <SearchScreen
            requestedQuery={requestedSearch}
            active={currentTab === 'search' && !covered}
            onBack={() => switchTab('home')}
            onSelectAnime={pushAnime}
          />
        ))}
        {tabPane('library', (
          <HistoryScreen
            active={currentTab === 'library' && !covered}
            onPlayHistoryItem={handlePlayFromHistory}
            onPlayDownload={handlePlayDownload}
            onSelectAnime={pushAnime}
            onBrowse={() => switchTab('home')}
            showDownloads={showDownloads}
          />
        ))}
        {tabPane('settings', (
          <SettingsScreen active={currentTab === 'settings' && !covered} theme={theme} onChangeTheme={handleSetTheme} />
        ))}

        {renderOverlays()}
        <PosterFlight />
        <QuickPreview onOpenDetails={anime => pushAnime(anime)} />
      </div>

      {/* Stream loading: a slim, non-blocking bar at the top (the native
          player shows its own spinner, so this only matters on web). */}
      {streamLoading && !Capacitor.isNativePlatform() && (
        <div className="stream-loading-bar" role="progressbar" aria-label="Loading episode" />
      )}

      <ConfirmModal
        open={streamProblem !== null}
        title="This didn't play"
        message={streamProblem?.text ?? ''}
        confirmLabel={streamProblem?.offline ? 'Open Downloads' : 'Try again'}
        cancelLabel="Close"
        onConfirm={() => {
          const offline = streamProblem?.offline;
          const last = lastPlayRequestRef.current;
          setStreamProblem(null);
          if (offline) openDownloads();
          else if (last) handlePlayEpisode(last.anime, last.episode, last.mode, last.startTime);
        }}
        onCancel={() => setStreamProblem(null)}
      />

      {/* Fullscreen Cinema Player */}
      {isPlaying && nowPlaying && (
        <ScreenBoundary fullScreen onBack={closeWebPlayer} resetKey={nowPlaying.episode.id}>
        <Suspense fallback={<div style={{ position: 'fixed', inset: 0, background: '#000', zIndex: 9999 }} />}>
        <VideoPlayer
          streamSource={nowPlaying.source}
          animeTitle={nowPlaying.anime.title}
          episode={nowPlaying.episode}
          mode={nowPlaying.mode}
          initialTime={nowPlaying.startTime}
          onBack={closeWebPlayer}
          focusControls={playerByKeysRef.current}
          onNextEpisode={handleNextEpisode}
          hasNextEpisode={hasNextEpisode}
          episodeList={episodeList}
          onSelectEpisode={(ep) => handlePlayEpisode(nowPlaying.anime, ep, playingMode, 0)}
          onSwitchMode={(newMode, positionSec) => {
            updatePrefs({ defaultMode: newMode });
            handlePlayEpisode(nowPlaying.anime, nowPlaying.episode, newMode, positionSec);
          }}
          onProgressUpdate={handleProgressUpdate}
        />
        </Suspense>
        </ScreenBoundary>
      )}

      {/* Bottom bar (slides away while a title page or the player is open). */}
      <Dock
        tabs={TABS}
        currentTab={currentTab}
        hidden={dockHidden}
        hasOverlay={animeStack.length > 0 || !!selectedGenre}
        onSelect={switchTab}
      />

      {!isPlaying && !nativeOpen && <UndoToast />}
      {!isPlaying && !nativeOpen && <AccountSwitchPrompt />}

      {/* What's new dialog once after update */}
      {/* No connection: say so, and point at what still works. */}
      {!isPlaying && !nativeOpen && <OfflineBanner onOpenDownloads={openDownloads} />}
      {/* The phone is full: downloads are what takes the room. */}
      {!isPlaying && !nativeOpen && <StorageAlert onFreeSpace={openDownloads} />}

      <GenreOnboarding
        open={askGenres && !showWhatsNew}
        appName="AniStream"
        genres={ONBOARDING_GENRES}
        onDone={picked => {
          if (picked.length > 0) setPickedGenres(PICKED_GENRES_KEY, picked);
          markOnboardingDone(PICKED_GENRES_KEY);
          setAskGenres(false);
        }}
      />

      {showWhatsNew && (
        <div
          className="whats-new-scrim"
          role="dialog"
          aria-modal="true"
          data-modal-root="true"
          aria-labelledby="whats-new-title"
          onClick={dismissWhatsNew}
        >
          <div ref={whatsNewRef} className="glass-panel animate-pop-in whats-new-card" onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
              <Sparkles size={22} color="var(--accent-primary)" aria-hidden="true" />
              <h3 id="whats-new-title" style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>
                What's New in v{currentVersion}
              </h3>
            </div>
            {whatsNew.items.length > 0 ? (
              <ul className="whats-new-list">
                {whatsNew.items.map(item => <li key={item}>{item}</li>)}
                {whatsNew.more > 0 && <li className="whats-new-more">…and {whatsNew.more} more {whatsNew.more === 1 ? 'change' : 'changes'}</li>}
              </ul>
            ) : (
              <p className="whats-new-list whats-new-empty">This version includes fixes and improvements.</p>
            )}
            <button
              onClick={dismissWhatsNew}
              data-autofocus
              className="interactive btn-primary"
              style={{ width: '100%', minHeight: '44px', padding: '12px', borderRadius: '10px', fontSize: '14px', fontWeight: 700 }}
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
