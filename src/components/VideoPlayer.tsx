// VideoPlayer.tsx - Premium Mobile Video Player with HLS, Gestures, & Ani-cli controls
import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import { focusWhenReady } from 'streamkit/core/pageFocus.ts';
import { RotateCcw, RotateCw, Volume2, VolumeX, Loader2, LockOpen } from 'lucide-react';
import type { StreamSource, EpisodeItem } from '../providers/aniCliCore';
import { getUserPreferences, saveUserPreferences } from '../services/historyService';
import { getEpisodeSkipIntervals, type SkipInterval } from '../providers/aniSkipService';
import {
  resolvePlayableUrl, createHls, defaultSubtitleLabel,
  NEXT_EPISODE_COUNTDOWN_SECS, POST_PLAY_THRESHOLD_SECS
} from 'streamkit/player/playerUtils.ts';
import { PlayerControls, CornerPills } from 'streamkit/player/PlayerControls.tsx';
import { SidePanel, PanelRow, PanelHeading } from 'streamkit/player/SidePanel.tsx';
import { SpeedPanel, EpisodePanel, MorePanel } from 'streamkit/player/PlayerPanels.tsx';
import { PlayerMessage, PlayerPill } from 'streamkit/player/PlayerMessage.tsx';
import { CANT_PLAY_TEXT, OFFLINE_TEXT, isOnline } from 'streamkit/player/playbackProblem.ts';
import { getShowSpeed, saveShowSpeed } from 'streamkit/player/showSpeed.ts';
import { useSleepTimer } from 'streamkit/player/useSleepTimer.ts';
import { playerSleep, SLEEP_END } from 'streamkit/player/sleepTimer.ts';
import { useWakeLock, useFullscreenState } from 'streamkit/player/playerHooks.ts';

// Fatal hls.js network errors are retried this many times with exponential
// backoff (1s, 2s, 4s) before the stream is declared dead.
const MAX_NETWORK_RETRIES = 3;
// How often playback position is persisted while playing (it's also saved
// on pause, on episode change and when the player closes).
const PROGRESS_SAVE_INTERVAL_MS = 5000;

// Referer the dev-server stream proxy uses when a stream carries none of its own.
const DEV_FALLBACK_REFERER = 'https://zokoanime.video/';

/** The viewer's own server allows the app itself, so its addresses are loaded as they are. */
const playableUrl = (url: string, source: StreamSource): string =>
  'direct' in source ? url : resolvePlayableUrl(url, source.referer, DEV_FALLBACK_REFERER);

type Panel = 'audio' | 'quality' | 'speed' | 'episodes' | 'more' | 'sleep';

interface VideoPlayerProps {
  streamSource: StreamSource;
  animeTitle: string;
  episode: EpisodeItem;
  mode: 'sub' | 'dub';
  onBack: () => void;
  onNextEpisode?: () => void;
  hasNextEpisode?: boolean;
  // Reported every few seconds while playing, on pause, and one final time
  // when the stream changes or the player closes. `streamUrl` is the URL
  // the <video> was actually playing, so the caller can drop reports that
  // belong to a stream it has already moved on from.
  onProgressUpdate?: (currentTime: number, duration: number, streamUrl: string) => void;
  initialTime?: number;
  episodeList?: EpisodeItem[];
  onSelectEpisode?: (ep: EpisodeItem) => void;
  // Re-resolves the same episode in the other audio language (sub <-> dub).
  // positionSec: where the current audio is, so the other one continues there.
  onSwitchMode?: (mode: 'sub' | 'dub', positionSec: number) => void;
  // Put focus on Play/Pause (the player was opened with a remote or keyboard).
  focusControls?: boolean;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  streamSource,
  animeTitle,
  episode,
  mode,
  onBack,
  onNextEpisode,
  hasNextEpisode,
  onProgressUpdate,
  initialTime = 0,
  episodeList,
  onSelectEpisode,
  onSwitchMode,
  focusControls
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideControlsTimer = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; x: number }>({ time: 0, x: 0 });

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [buffered, setBuffered] = useState<number>(0);
  const [showControls, setShowControls] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [aspectRatioMode, setAspectRatioMode] = useState<'fit' | 'crop' | 'fill'>('fit');
  const [selectedQuality, setSelectedQuality] = useState<string>(streamSource.quality || '1080p');
  const [panel, setPanel] = useState<Panel | null>(null);
  // The speed picked for this show last time.
  const [playbackRate, setPlaybackRate] = useState<number>(() => getShowSpeed(animeTitle));
  const sleep = useSleepTimer(videoRef);
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [showUnlock, setShowUnlock] = useState<boolean>(false);
  const unlockTimerRef = useRef<number | null>(null);
  // Post-play ("Next Episode" countdown): null while hidden, otherwise 0..1.
  const [postPlayProgress, setPostPlayProgress] = useState<number | null>(null);
  const [inOutro, setInOutro] = useState<boolean>(false);
  const postPlayStartRef = useRef<number | null>(null);
  const postPlayDismissedRef = useRef<boolean>(false);
  const advancedRef = useRef<boolean>(false);
  const [volumeIndicator, setVolumeIndicator] = useState<number | null>(null);
  const dragStartYRef = useRef<number | null>(null);
  const dragStartVolumeRef = useRef<number>(1);
  const isDraggingVolumeRef = useRef<boolean>(false);
  const suppressNextTapRef = useRef<boolean>(false);
  const volumeIndicatorTimerRef = useRef<number | null>(null);
  const [activeSubtitle, setActiveSubtitle] = useState<string | null>(
    () => defaultSubtitleLabel(streamSource.subtitles, mode)
  );
  const [showSkipIntro, setShowSkipIntro] = useState<boolean>(false);
  const [skippedIntroToast, setSkippedIntroToast] = useState<boolean>(false);
  const [showSkipOutro, setShowSkipOutro] = useState<boolean>(false);
  const [doubleTapFeedback, setDoubleTapFeedback] = useState<'left' | 'right' | null>(null);
  const [videoTrackWarning, setVideoTrackWarning] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [autoSkipIntro, setAutoSkipIntro] = useState<boolean>(false);
  const [autoPlayNext, setAutoPlayNext] = useState<boolean>(true);
  const [introInterval, setIntroInterval] = useState<SkipInterval | null>(null);
  const [outroInterval, setOutroInterval] = useState<SkipInterval | null>(null);
  const autoSkippedRef = useRef<boolean>(false);
  const introLookupRef = useRef<string | null>(null);
  // Which stream `duration` currently belongs to - see the AniSkip effect.
  const durationUrlRef = useRef<string | null>(null);
  // Bumped by the error dialog's Retry button to rebuild the stream.
  const [reloadToken, setReloadToken] = useState<number>(0);
  const resumeAtRef = useRef<number | null>(null);
  // Last known position/duration and the URL they belong to, for progress
  // reports and for resuming after a retry.
  const lastPositionRef = useRef<number>(0);
  const lastDurationRef = useRef<number>(0);
  const loadedUrlRef = useRef<string>('');
  // The URL the <video> is actually loading (after a quality switch too).
  const playingUrlRef = useRef<string>('');
  const lastProgressSaveRef = useRef<number>(0);
  const onProgressUpdateRef = useRef(onProgressUpdate);
  // Layout effect so the ref is current before the stream effect below
  // captures it for a new stream.
  useLayoutEffect(() => {
    onProgressUpdateRef.current = onProgressUpdate;
  }, [onProgressUpdate]);

  // Every short-lived UI timeout goes through here so none can fire (and
  // set state) after the player has closed.
  const pendingTimeouts = useRef<Set<number>>(new Set());
  const later = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      pendingTimeouts.current.delete(id);
      fn();
    }, ms);
    pendingTimeouts.current.add(id);
    return id;
  }, []);

  useEffect(() => {
    const timeouts = pendingTimeouts.current;
    return () => {
      timeouts.forEach(id => window.clearTimeout(id));
      timeouts.clear();
      if (hideControlsTimer.current) window.clearTimeout(hideControlsTimer.current);
      if (unlockTimerRef.current) window.clearTimeout(unlockTimerRef.current);
      if (volumeIndicatorTimerRef.current) window.clearTimeout(volumeIndicatorTimerRef.current);
    };
  }, []);

  useWakeLock(isPlaying);
  // The sleep timer lasts from episode to episode, and ends with the player.
  useEffect(() => () => playerSleep.cancel(), []);
  useFullscreenState(setIsFullscreen);

  const reportProgress = useCallback((force: boolean) => {
    const url = loadedUrlRef.current;
    const duration = lastDurationRef.current;
    if (!url || !(duration > 0)) return;
    const now = Date.now();
    if (!force && now - lastProgressSaveRef.current < PROGRESS_SAVE_INTERVAL_MS) return;
    lastProgressSaveRef.current = now;
    onProgressUpdateRef.current?.(lastPositionRef.current, duration, url);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getUserPreferences().then(p => {
      if (cancelled) return;
      setAutoSkipIntro(p.autoSkipIntro);
      setAutoPlayNext(p.autoPlayNext);
      if (p.aspectRatio) setAspectRatioMode(p.aspectRatio);
      if (p.subtitlesEnabled === false) setActiveSubtitle(null);
    });
    return () => { cancelled = true; };
  }, []);

  // A new episode/stream means fresh state: its own duration, intro/outro, quality and captions.
  // The state is reset while rendering (React's "adjust state when a prop changes" pattern) rather
  // than in an effect, so the first frame of the new episode never shows the previous one's
  // progress, skip buttons or post-play card.
  const [shownSource, setShownSource] = useState({ source: streamSource, mode });
  if (shownSource.source !== streamSource || shownSource.mode !== mode) {
    setShownSource({ source: streamSource, mode });
    setDuration(0);
    setCurrentTime(0);
    setBuffered(0);
    setPostPlayProgress(null);
    setInOutro(false);
    setShowSkipIntro(false);
    setShowSkipOutro(false);
    // Markers from the stream's own sources payload (HiAnime-style) are
    // known up front; AniSkip below only fills in whichever half is missing.
    setIntroInterval(streamSource.intro ?? null);
    setOutroInterval(streamSource.outro ?? null);
    setSelectedQuality(streamSource.quality || '1080p');
    setActiveSubtitle(defaultSubtitleLabel(streamSource.subtitles, mode));
  }
  // The refs that go with it (refs are not touched during render).
  useEffect(() => {
    autoSkippedRef.current = false;
    introLookupRef.current = null;
    // The previous episode's duration/position must not leak into this one
    // (it used to be sent to AniSkip as this episode's length).
    durationUrlRef.current = null;
    postPlayStartRef.current = null;
    postPlayDismissedRef.current = false;
    advancedRef.current = false;
  }, [streamSource, mode]);

  // Keep the browser's native text tracks in sync with the chosen caption
  // label - selecting a caption in the menu only updates state, so without
  // this the video would keep whatever track was 'showing' by default.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = video.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      const label = streamSource.subtitles[i]?.label;
      tracks[i].mode = label && label === activeSubtitle ? 'showing' : 'disabled';
    }
  }, [activeSubtitle, streamSource.subtitles]);

  // Real per-episode opening/ending timestamps only become knowable once we
  // have this episode's actual duration (AniSkip needs it to normalize its
  // timestamps) - so look them up as soon as duration is known, once per
  // stream. No result for a half means we genuinely don't know where it is,
  // so no skip button is offered for it rather than guessing.
  useEffect(() => {
    if (!duration || duration <= 0) return;
    // `duration` can still be the previous episode's for one render after a
    // stream change - only trust it once durationchange reported it for
    // this stream.
    const url = streamSource.streamUrl;
    if (durationUrlRef.current !== url) return;
    if (introLookupRef.current === url) return;
    introLookupRef.current = url;
    if (streamSource.intro && streamSource.outro) return;

    getEpisodeSkipIntervals(animeTitle, episode.number, duration).then(({ opening, ending }) => {
      // Moved on to another episode while this was in flight.
      if (introLookupRef.current !== url) return;
      if (!streamSource.intro) setIntroInterval(opening);
      if (!streamSource.outro) setOutroInterval(ending);
    });
  }, [duration, streamSource.streamUrl, streamSource.intro, streamSource.outro, animeTitle, episode.number]);

  // load() resets the speed to the default one, so both are set.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultPlaybackRate = playbackRate;
    video.playbackRate = playbackRate;
  }, [playbackRate]);

  // Initialize Hls / Video stream
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const streamUrl = playableUrl(streamSource.streamUrl, streamSource);
    const referer = streamSource.referer || 'https://zokoanime.video/';
    // A Retry resumes where playback stopped rather than at initialTime.
    const startAt = resumeAtRef.current ?? initialTime;
    resumeAtRef.current = null;
    let disposed = false;
    let retryTimer: number | null = null;

    // Progress is reported under the source's own URL (what the caller knows the
    // session by), not the dev-proxy form of it that the <video> loads.
    const sourceUrl = streamSource.streamUrl;
    loadedUrlRef.current = sourceUrl;
    playingUrlRef.current = streamUrl;
    lastPositionRef.current = startAt;
    lastDurationRef.current = 0;
    lastProgressSaveRef.current = Date.now();
    // Captured now so the final report in the cleanup goes to the handler
    // that belongs to this stream, even after the parent re-rendered with
    // the next episode.
    const reportFinal = onProgressUpdateRef.current;

    setVideoTrackWarning(null);
    setStreamError(null);
    setIsBuffering(true);

    // Only surface no-video-track warning if playback has been running for a few seconds
    // with continuous 0x0 video dimensions (to avoid false alarms during initial frame decoding)
    const checkVideoTrack = () => {
      if (video.videoWidth === 0 && video.videoHeight === 0 && !video.paused && video.currentTime > 2) {
        console.warn('[VideoPlayer] Playback has no video track (videoWidth/videoHeight are 0). streamUrl:', streamUrl);
        setVideoTrackWarning('No video track in this stream (audio only or unsupported codec).');
      } else if (video.videoWidth > 0 && video.videoHeight > 0) {
        setVideoTrackWarning(null);
      }
    };
    video.addEventListener('timeupdate', checkVideoTrack);

    // "waiting" fires whenever playback stalls for lack of data - whether
    // that's the very first load or a mid-episode network hiccup - and
    // "playing"/"canplay" fire the instant it can resume, so a spinner tied
    // to these always reflects "is it actually stuck right now".
    const handleWaiting = () => setIsBuffering(true);
    const handleResumed = () => setIsBuffering(false);
    video.addEventListener('waiting', handleWaiting);
    video.addEventListener('playing', handleResumed);
    video.addEventListener('canplay', handleResumed);

    const startPlayback = () => {
      if (disposed) return;
      if (startAt > 0) video.currentTime = startAt;
      video.play()
        .then(() => { if (!disposed) setIsPlaying(true); })
        .catch(() => { if (!disposed) setIsPlaying(false); });
    };

    const failStream = (message: string) => {
      if (disposed) return;
      advancedRef.current = false;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      setIsPlaying(false);
      setIsBuffering(false);
      setStreamError(message);
    };

    const isMp4 = streamUrl.toLowerCase().split('?')[0].endsWith('.mp4');
    const nativeHls = !Hls.isSupported() && !!video.canPlayType('application/vnd.apple.mpegurl');

    if (isMp4 || nativeHls) {
      // Direct file, or native HLS (Safari/iOS WebView). The listener is
      // removed in the cleanup - it used to stay attached, so after an
      // episode switch the old one seeked the new episode to the old
      // resume point.
      video.addEventListener('loadedmetadata', startPlayback, { once: true });
      video.src = streamUrl;
      video.load();
    } else if (Hls.isSupported()) {
      const hls = createHls(referer);
      hlsRef.current = hls;
      let networkRetries = 0;
      let mediaRecoveries = 0;

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        console.log('[VideoPlayer] Manifest parsed, levels count:', data.levels.length);
        if (data.levels.length > 0 && data.levels.every(l => !l.videoCodec && !l.width)) {
          setVideoTrackWarning('No video track in this stream (audio only or unsupported codec).');
        }
        startPlayback();
      });

      // Healthy again - a later hiccup gets the full retry budget.
      hls.on(Hls.Events.FRAG_LOADED, () => {
        networkRetries = 0;
        mediaRecoveries = 0;
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        console.warn('[VideoPlayer] hls.js error:', data.type, data.details, 'fatal:', data.fatal);
        if (!data.fatal || disposed) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < MAX_NETWORK_RETRIES) {
          const delay = 1000 * 2 ** networkRetries;
          networkRetries++;
          setIsBuffering(true);
          retryTimer = window.setTimeout(() => {
            if (!disposed) hls.startLoad(Math.max(0, video.currentTime));
          }, delay);
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          // Decoder/buffer hiccup: first try a plain MSE recovery, then the
          // audio-codec swap hls.js documents for mismatched AAC signalling.
          mediaRecoveries++;
          if (mediaRecoveries === 2) hls.swapAudioCodec();
          hls.recoverMediaError();
        } else {
          console.warn('[VideoPlayer] HLS stream unrecoverable');
          failStream('This stream failed to load.');
        }
      });

      hls.loadSource(streamUrl);
      hls.attachMedia(video);
    } else {
      failStream("This device can't play this stream format.");
    }

    return () => {
      disposed = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      video.removeEventListener('timeupdate', checkVideoTrack);
      video.removeEventListener('waiting', handleWaiting);
      video.removeEventListener('playing', handleResumed);
      video.removeEventListener('canplay', handleResumed);
      video.removeEventListener('loadedmetadata', startPlayback);
      // Final position of this stream, before anything is torn down.
      if (lastDurationRef.current > 0) {
        reportFinal?.(lastPositionRef.current, lastDurationRef.current, sourceUrl);
      }
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      // Detach the source so the element really stops downloading/decoding
      // (a bare unmount can keep the connection alive until GC).
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [streamSource.streamUrl, streamSource.referer, initialTime, reloadToken]);

  const retryStream = () => {
    advancedRef.current = false;
    resumeAtRef.current = lastPositionRef.current;
    setStreamError(null);
    setReloadToken(t => t + 1);
  };

  // Controls auto-hide logic
  const resetControlsTimer = useCallback(() => {
    setShowControls(true);
    if (hideControlsTimer.current) {
      window.clearTimeout(hideControlsTimer.current);
    }
    if (isPlaying) {
      hideControlsTimer.current = window.setTimeout(() => {
        setShowControls(false);
      }, 3500);
    }
  }, [isPlaying]);

  // Controls fade out on their own once playback actually starts (not only
  // after the first tap), and come back and stay while paused (controlsVisible
  // below shows them whenever playback is paused).
  useEffect(() => {
    if (hideControlsTimer.current) window.clearTimeout(hideControlsTimer.current);
    if (!isPlaying) return;
    hideControlsTimer.current = window.setTimeout(() => setShowControls(false), 3500);
    return () => {
      if (hideControlsTimer.current) window.clearTimeout(hideControlsTimer.current);
    };
  }, [isPlaying]);

  const changeSpeed = (rate: number) => {
    setPlaybackRate(rate);
    saveShowSpeed(animeTitle, rate);
  };

  const lockScreen = () => {
    setIsLocked(true);
    setShowControls(false);
    setPanel(null);
  };

  // The controls come back with the focus that returns to them.
  const closePanel = useCallback(() => {
    setPanel(null);
    resetControlsTimer();
  }, [resetControlsTimer]);

  const unlockScreen = () => {
    setIsLocked(false);
    setShowUnlock(false);
    if (unlockTimerRef.current) window.clearTimeout(unlockTimerRef.current);
    resetControlsTimer();
  };

  const playNextEpisode = () => {
    if (!onNextEpisode || advancedRef.current) return;
    advancedRef.current = true;
    setIsBuffering(true);
    onNextEpisode();
    later(() => {
      advancedRef.current = false;
    }, 6000);
  };

  const dismissPostPlay = () => {
    postPlayDismissedRef.current = true;
    setPostPlayProgress(null);
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      sleep.beforePlay();
      // play() rejects when interrupted or blocked by autoplay policy -
      // onPlay/onPause keep isPlaying in sync with what really happened.
      video.play().catch(() => setIsPlaying(false));
    } else {
      video.pause();
      setIsPlaying(false);
    }
    resetControlsTimer();
  };

  const seekBy = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = Math.max(0, Math.min(video.currentTime + seconds, video.duration || 0));
    resetControlsTimer();
  };

  // Seeks to an absolute timestamp, clamped to the known duration (falls
  // back to just clamping at 0 if duration isn't known yet).
  const seekTo = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const max = video.duration && isFinite(video.duration) ? video.duration : Infinity;
    video.currentTime = Math.max(0, Math.min(seconds, max));
  };

  const skipIntro = () => {
    if (!introInterval) return;
    seekTo(introInterval.end);
    setShowSkipIntro(false);
    resetControlsTimer();
  };

  const skipOutro = () => {
    if (!outroInterval) return;
    seekTo(outroInterval.end);
    setShowSkipOutro(false);
    resetControlsTimer();
  };

  // Switches to a different quality rendition, preserving playback position
  // and play/pause state. Works whether the current/new source is HLS or a
  // direct MP4 (the two are not always the same across qualities).
  const switchQuality = (item: { quality: string; url: string }) => {
    const video = videoRef.current;
    if (!video || !item.url) return;

    setSelectedQuality(item.quality);
    saveUserPreferences({ defaultQuality: item.quality });

    if (hlsRef.current && hlsRef.current.levels && hlsRef.current.levels.length > 0) {
      if (item.quality === 'Auto') {
        hlsRef.current.currentLevel = -1;
      } else {
        const targetHeight = parseInt(item.quality, 10);
        if (isFinite(targetHeight)) {
          const matchIdx = hlsRef.current.levels.findIndex(l => l.height === targetHeight);
          if (matchIdx >= 0) {
            hlsRef.current.currentLevel = matchIdx;
          }
        }
      }
    }

    const newUrl = playableUrl(item.url, streamSource);
    // Same manifest under another label: the level switch above is the whole
    // change. Reloading it restarted playback and threw the chosen level away.
    if (newUrl === playingUrlRef.current) return;
    playingUrlRef.current = newUrl;
    const prevTime = video.currentTime;
    const wasPlaying = !video.paused;
    const isNewMp4 = newUrl.includes('.mp4') || !newUrl.includes('.m3u8');

    const resume = () => {
      video.currentTime = prevTime;
      video.playbackRate = playbackRate;
      if (wasPlaying) video.play().catch(() => {});
    };

    if (isNewMp4) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.src = newUrl;
      video.addEventListener('loadedmetadata', resume, { once: true });
      video.load();
    } else if (hlsRef.current) {
      hlsRef.current.loadSource(newUrl);
      hlsRef.current.once(Hls.Events.MANIFEST_PARSED, resume);
    } else if (Hls.isSupported()) {
      const hls = createHls(streamSource.referer);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          setIsPlaying(false);
          setStreamError('This quality failed to load.');
        }
      });
      hls.loadSource(newUrl);
      hls.attachMedia(video);
      hlsRef.current = hls;
      hls.once(Hls.Events.MANIFEST_PARSED, resume);
    } else {
      video.src = newUrl;
      video.addEventListener('loadedmetadata', resume, { once: true });
    }
  };

  // Double tap to seek (left side: -10s, right side: +10s)
  const handleTap = (e: React.MouseEvent<HTMLDivElement>) => {
    // A volume-swipe gesture just ended on this same touch sequence - the
    // browser still fires a click after touchend, which would otherwise
    // toggle the controls or register as a tap right after dragging.
    if (suppressNextTapRef.current) {
      suppressNextTapRef.current = false;
      return;
    }

    // Locked: taps only reveal the unlock button, nothing else reacts.
    if (isLocked) {
      setShowUnlock(true);
      if (unlockTimerRef.current) window.clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = window.setTimeout(() => setShowUnlock(false), 3000);
      return;
    }

    const now = Date.now();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const width = rect.width;

    if (now - lastTapRef.current.time < 300) {
      // Double tap detected
      if (x < width * 0.4) {
        seekBy(-10);
        setDoubleTapFeedback('left');
        later(() => setDoubleTapFeedback(null), 600);
      } else if (x > width * 0.6) {
        seekBy(10);
        setDoubleTapFeedback('right');
        later(() => setDoubleTapFeedback(null), 600);
      }
    } else {
      // Single tap toggle controls
      setShowControls(prev => !prev);
      resetControlsTimer();
    }
    lastTapRef.current = { time: now, x };
  };

  // Vertical swipe on the right half of the screen adjusts volume (Netflix/
  // native-player-style gesture). Requires a real drag past a small jitter
  // threshold before it takes over, so it never eats an ordinary tap.
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const touch = e.touches[0];
    const rect = e.currentTarget.getBoundingClientRect();
    const x = touch.clientX - rect.left;
    if (isLocked || x < rect.width * 0.5) {
      dragStartYRef.current = null;
      return;
    }
    dragStartYRef.current = touch.clientY;
    dragStartVolumeRef.current = videoRef.current?.volume ?? 1;
    isDraggingVolumeRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const touch = e.touches[0];
    const deltaY = dragStartYRef.current - touch.clientY;
    const rect = e.currentTarget.getBoundingClientRect();

    if (!isDraggingVolumeRef.current) {
      if (Math.abs(deltaY) < 12) return; // jitter guard
      isDraggingVolumeRef.current = true;
    }

    const video = videoRef.current;
    if (!video) return;
    const newVolume = Math.max(0, Math.min(1, dragStartVolumeRef.current + deltaY / rect.height));
    video.volume = newVolume;
    video.muted = newVolume === 0;
    setVolumeIndicator(Math.round(newVolume * 100));
    if (volumeIndicatorTimerRef.current) window.clearTimeout(volumeIndicatorTimerRef.current);
  };

  const handleTouchEnd = () => {
    dragStartYRef.current = null;
    if (isDraggingVolumeRef.current) {
      isDraggingVolumeRef.current = false;
      suppressNextTapRef.current = true;
      volumeIndicatorTimerRef.current = window.setTimeout(() => setVolumeIndicator(null), 500);
    }
  };

  // Time & progress tracker
  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentTime(video.currentTime);

    // Offer the skip (or auto-skip) only inside this episode's real,
    // looked-up opening interval - if we never found one, introInterval
    // stays null and we never show a button or guess a timestamp.
    const inIntroWindow = !!introInterval
      && video.currentTime >= introInterval.start
      && video.currentTime < introInterval.end;

    if (inIntroWindow && autoSkipIntro && !autoSkippedRef.current) {
      autoSkippedRef.current = true;
      seekTo(introInterval!.end);
      setShowSkipIntro(false);
      setSkippedIntroToast(true);
      later(() => setSkippedIntroToast(false), 1800);
    } else {
      setShowSkipIntro(inIntroWindow && !autoSkipIntro);
    }

    // Same idea for the ending - real per-episode data only, manual skip
    // only (there's no "auto-skip outro" preference to honor here).
    const inOutroWindow = !!outroInterval
      && video.currentTime >= outroInterval.start
      && video.currentTime < outroInterval.end;
    setShowSkipOutro(inOutroWindow);
    setInOutro(inOutroWindow);

    // Netflix post-play: once the credits start (or, with no outro marker,
    // near the very end) offer the next episode with a filling countdown
    // that advances on its own when autoplay is on. The countdown runs on
    // playback time, so pausing pauses it too.
    const total = video.duration && isFinite(video.duration) ? video.duration : 0;
    const nearEnd = total > 0 && total - video.currentTime <= POST_PLAY_THRESHOLD_SECS;
    const wantPostPlay = !!hasNextEpisode && !!onNextEpisode && !postPlayDismissedRef.current
      && (inOutroWindow || nearEnd);
    if (wantPostPlay) {
      if (postPlayStartRef.current === null || video.currentTime < postPlayStartRef.current) {
        postPlayStartRef.current = video.currentTime;
      }
      const progress = Math.min(1, (video.currentTime - postPlayStartRef.current) / NEXT_EPISODE_COUNTDOWN_SECS);
      setPostPlayProgress(progress);
      if (progress >= 1 && autoPlayNext && !playerSleep.stopsAtEnd()) playNextEpisode();
    } else {
      postPlayStartRef.current = null;
      setPostPlayProgress(null);
    }

    // Buffer progress
    if (video.buffered.length > 0) {
      setBuffered(video.buffered.end(video.buffered.length - 1));
    }

    sleep.tick();

    lastPositionRef.current = video.currentTime;
    if (total > 0) lastDurationRef.current = total;
    // Throttled: timeupdate fires ~4x a second, and every save is a full
    // read-modify-write of the history list in storage.
    reportProgress(false);
  };

  // HLS/MSE streams can report NaN duration when 'loadedmetadata' first fires
  // (it only fires once); the real duration arrives later via 'durationchange'.
  const handleDurationChange = () => {
    if (videoRef.current && isFinite(videoRef.current.duration)) {
      durationUrlRef.current = streamSource.streamUrl;
      lastDurationRef.current = videoRef.current.duration;
      setDuration(videoRef.current.duration);
    }
  };

  const handleVideoError = () => {
    // With hls.js attached, element errors are MSE hiccups that its own
    // ERROR handler recovers from (or reports) - don't pre-empt it.
    if (hlsRef.current) return;
    // The cleanup detaching the source (removeAttribute + load) is not a
    // playback failure.
    if (!videoRef.current?.getAttribute('src')) return;
    console.warn('[VideoPlayer] Native video playback error');
    setIsPlaying(false);
    setStreamError('This stream failed to load.');
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
      setCurrentTime(time);
    }
    resetControlsTimer();
  };

  // Picture-in-picture (browsers that support it): the video keeps playing in a small window.
  const canPip = typeof document !== 'undefined' && !!document.pictureInPictureEnabled;
  const togglePip = async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch (err) {
      console.warn('[player] picture-in-picture failed:', err);
    }
  };

  const toggleFullscreen = async () => {
    const container = containerRef.current;
    if (!container) return;

    // isFullscreen itself follows the fullscreenchange event.
    try {
      if (!document.fullscreenElement) {
        await container.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen API unavailable/denied (some mobile WebViews) - ignore.
    }
  };

  // Quality choices only when the scraper gave genuinely different URLs -
  // the same URL under several labels is not a real choice.
  const defaultQualities = [
    { quality: 'Auto', url: streamSource.streamUrl },
    { quality: '1080p', url: streamSource.streamUrl },
    { quality: '720p', url: streamSource.streamUrl },
    { quality: '480p', url: streamSource.streamUrl },
    { quality: '360p', url: streamSource.streamUrl }
  ];
  const qualityOptions = streamSource.qualities && streamSource.qualities.length > 1
    ? streamSource.qualities
    : defaultQualities;

  const ASPECT_RATIO_LABELS = { fit: 'Fit', crop: 'Crop', fill: 'Fill' } as const;
  const ASPECT_RATIO_OBJECT_FIT = { fit: 'contain', crop: 'cover', fill: 'fill' } as const;

  const episodeLabel = episode.title && !/^episode\s*\d+/i.test(episode.title)
    ? `E${episode.number} · ${episode.title}`
    : `E${episode.number}`;
  // Paused always shows the controls (Netflix behaviour); while playing they
  // follow the auto-hide timer / taps.
  const controlsVisible = (showControls || !isPlaying) && !isLocked && !panel && !streamError;
  const hasEpisodes = !!episodeList && episodeList.length > 1 && !!onSelectEpisode;
  const subtitle = [episodeLabel, mode === 'dub' ? 'Dub' : '', streamSource.isFallback ? 'DEMO - SOURCE UNAVAILABLE' : '']
    .filter(Boolean).join(' · ');
  const nextAspect = () => {
    const next = aspectRatioMode === 'fit' ? 'crop' : aspectRatioMode === 'crop' ? 'fill' : 'fit';
    setAspectRatioMode(next);
    saveUserPreferences({ aspectRatio: next });
  };
  const pictureSize = { label: ASPECT_RATIO_LABELS[aspectRatioMode], onNext: nextAspect };
  const pickSubtitle = (label: string | null) => {
    setActiveSubtitle(label);
    saveUserPreferences({ subtitlesEnabled: label !== null });
  };

  // Remote / keyboard: Space or Enter toggles play when no control has focus, Left/Right seek 10 s
  // then (with a control focused they move focus, as D-pad navigation expects), F fullscreen,
  // M mute. An open panel handles Escape and Android back itself.
  // Opened with a remote or keyboard: start on Play/Pause.
  useEffect(() => {
    const root = containerRef.current;
    if (!focusControls || !root) return;
    return focusWhenReady(root, '.nf-play');
  }, [focusControls]);

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keyHandlerRef.current = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (panel || isLocked || streamError) return;
      const target = e.target as HTMLElement | null;
      const onControl = !!target && target !== document.body && target !== containerRef.current
        && !!target.closest('button, input, select, textarea, [role="dialog"]');
      switch (e.key) {
        case ' ':
        case 'k':
        case 'MediaPlayPause':
          if (onControl && e.key === ' ') return;
          e.preventDefault();
          togglePlay();
          break;
        case 'Enter':
          if (onControl) return;
          e.preventDefault();
          if (controlsVisible) togglePlay(); else resetControlsTimer();
          break;
        case 'ArrowLeft':
        case 'ArrowRight':
          if (onControl && controlsVisible) return;
          e.preventDefault();
          seekBy(e.key === 'ArrowLeft' ? -10 : 10);
          break;
        case 'ArrowUp':
        case 'ArrowDown':
          if (!controlsVisible) { e.preventDefault(); resetControlsTimer(); }
          break;
        case 'f':
          e.preventDefault();
          void toggleFullscreen();
          break;
        case 'm': {
          const video = videoRef.current;
          if (video) video.muted = !video.muted;
          break;
        }
      }
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div
      ref={containerRef}
      className={`nf-player ${controlsVisible ? 'nf-controls-on' : ''}${isBuffering ? ' nf-buffering' : ''}`}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: '#000',
        zIndex: 9999,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden'
      }}
      onClick={handleTap}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Video Element */}
      <video
        ref={videoRef}
        // Subtitle files on another host load only for a video marked like this.
        crossOrigin={'direct' in streamSource ? 'anonymous' : undefined}
        playsInline
        style={{ width: '100%', height: '100%', objectFit: ASPECT_RATIO_OBJECT_FIT[aspectRatioMode] }}
        onTimeUpdate={handleTimeUpdate}
        onDurationChange={handleDurationChange}
        onError={handleVideoError}
        onPlay={() => setIsPlaying(true)}
        onPause={() => {
          setIsPlaying(false);
          reportProgress(true);
        }}
        onEnded={() => {
          if (sleep.ended()) return;
          if (autoPlayNext && hasNextEpisode) playNextEpisode();
        }}
      >
        {streamSource.subtitles.map((track, i) => (
          <track
            key={i}
            kind="subtitles"
            label={track.label}
            src={playableUrl(track.src, streamSource)}
            default={track.default}
          />
        ))}
      </video>

      {isBuffering && !streamError && <Loader2 size={52} color="#fff" className="nf-spinner animate-spin" />}

      {/* Audio plays, no picture */}
      {videoTrackWarning && !streamError && <div className="nf-note" role="status">This video has sound but no picture.</div>}

      {/* Volume swipe indicator (right-side vertical drag) */}
      {volumeIndicator !== null && (
        <div className="nf-indicator">
          {volumeIndicator === 0 ? <VolumeX size={24} /> : <Volume2 size={24} />}
          <div className="nf-indicator-track">
            <div style={{ height: `${volumeIndicator}%` }} />
          </div>
        </div>
      )}

      {/* Double tap ripple feedback */}
      {doubleTapFeedback && (
        <div
          className="nf-ripple"
          style={doubleTapFeedback === 'left' ? { left: '12%' } : { right: '12%' }}
        >
          <div className="nf-seek-icon">
            {doubleTapFeedback === 'left' ? <RotateCcw size={40} strokeWidth={1.6} /> : <RotateCw size={40} strokeWidth={1.6} />}
            <span>10</span>
          </div>
        </div>
      )}

      <PlayerControls
        visible={controlsVisible}
        title={animeTitle}
        subtitle={subtitle}
        onBack={onBack}
        onFocus={resetControlsTimer}
        sleepLabel={sleep.label}
        onSleep={() => setPanel('sleep')}
        pictureSize={pictureSize}
        onPip={canPip ? () => { void togglePip(); } : undefined}
        onLock={lockScreen}
        isFullscreen={isFullscreen}
        onFullscreen={toggleFullscreen}
        isPlaying={isPlaying}
        onTogglePlay={togglePlay}
        onSeekBy={seekBy}
        currentTime={currentTime}
        duration={duration}
        buffered={buffered}
        onSeek={handleSeek}
        onEpisodes={hasEpisodes ? () => setPanel('episodes') : undefined}
        onAudio={() => setPanel('audio')}
        quality={selectedQuality}
        onQuality={() => setPanel('quality')}
        speed={playbackRate}
        onSpeed={() => setPanel('speed')}
        onMore={() => setPanel('more')}
        onNext={hasNextEpisode && onNextEpisode ? playNextEpisode : undefined}
      />

      {/* Skip and post-play stay reachable with the controls hidden */}
      {!isLocked && !panel && !streamError && (showSkipIntro || showSkipOutro || skippedIntroToast || postPlayProgress !== null) && (
        <CornerPills
          introSkipped={skippedIntroToast}
          onSkipIntro={showSkipIntro ? skipIntro : undefined}
          onSkipOutro={showSkipOutro ? skipOutro : undefined}
          onWatchCredits={postPlayProgress !== null && !inOutro ? dismissPostPlay : undefined}
          next={postPlayProgress !== null
            ? { progress: autoPlayNext && sleep.choice !== SLEEP_END ? postPlayProgress : 0, onClick: playNextEpisode }
            : undefined}
        />
      )}

      {/* ---------- Screen lock ---------- */}
      {isLocked && showUnlock && (
        <div className="nf-unlock" onClick={(e) => e.stopPropagation()}>
          <button onClick={unlockScreen} className="interactive nf-unlock-btn" aria-label="Unlock screen">
            <LockOpen size={26} />
          </button>
          <span>Screen Locked</span>
          <small>Tap to unlock</small>
        </div>
      )}

      {/* The technical reason is in the console only */}
      {streamError && (
        <PlayerMessage text={isOnline() ? CANT_PLAY_TEXT : OFFLINE_TEXT} onBack={onBack} heading={{ title: animeTitle, subtitle }}>
          <PlayerPill first onClick={retryStream}>Try again</PlayerPill>
        </PlayerMessage>
      )}

      {panel === 'speed' && <SpeedPanel rate={playbackRate} onChange={changeSpeed} onClose={closePanel} />}

      {(panel === 'more' || panel === 'sleep') && (
        <MorePanel
          sleep={sleep.choice}
          sleepLabel={sleep.label}
          onSleep={sleep.set}
          isFilm={false}
          pictureSize={pictureSize}
          startOnSleep={panel === 'sleep'}
          onClose={closePanel}
        />
      )}

      {panel === 'audio' && (
        <SidePanel title="Audio & subtitles" onClose={closePanel}>
          <section aria-label="Audio">
            <PanelHeading>Audio</PanelHeading>
            {(['sub', 'dub'] as const).map(m => (
              <PanelRow
                key={m}
                label={m === 'sub' ? 'Japanese [Original]' : 'English (Dub)'}
                checked={m === mode}
                disabled={m !== mode && !onSwitchMode}
                onClick={() => {
                  if (m === mode) return;
                  closePanel();
                  onSwitchMode?.(m, videoRef.current?.currentTime || 0);
                }}
              />
            ))}
          </section>
          <section aria-label="Subtitles">
            <PanelHeading>Subtitles</PanelHeading>
            <PanelRow label="Off" checked={activeSubtitle === null} onClick={() => pickSubtitle(null)} />
            {streamSource.subtitles.map(track => (
              <PanelRow key={track.label} label={track.label} checked={activeSubtitle === track.label} onClick={() => pickSubtitle(track.label)} />
            ))}
          </section>
        </SidePanel>
      )}

      {panel === 'quality' && (
        <SidePanel title="Quality" onClose={closePanel}>
          {qualityOptions.map(item => (
            <PanelRow key={item.quality} label={item.quality} checked={selectedQuality === item.quality} onClick={() => { switchQuality(item); closePanel(); }} />
          ))}
        </SidePanel>
      )}

      {panel === 'episodes' && hasEpisodes && (
        <EpisodePanel
          episodes={episodeList}
          currentId={episode.id}
          onSelect={ep => {
            closePanel();
            onSelectEpisode(ep);
          }}
          onClose={closePanel}
        />
      )}
    </div>
  );
};
