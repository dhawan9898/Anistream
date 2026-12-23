package com.anicli.stream;

import android.app.Dialog;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.SeekParameters;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.ui.CaptionStyleCompat;
import androidx.media3.ui.PlayerView;
import androidx.media3.ui.SubtitleView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

@UnstableApi
public class ExoPlayerActivity extends AppCompatActivity {
    private static final String TAG = "ExoPlayerActivity";
    private static final long SEEK_STEP_MS = 10_000;
    private static final long CONTROLS_HIDE_DELAY_MS = 3_500;
    // Without an outro marker, post-play ("Next Episode") appears this close
    // to the end; its button then fills up over NEXT_EPISODE_COUNTDOWN_MS of
    // playback before advancing on its own, Netflix-style.
    private static final long NEXT_EPISODE_THRESHOLD_MS = 20_000;
    private static final long NEXT_EPISODE_COUNTDOWN_MS = 10_000;
    private static final long UNLOCK_HINT_MS = 3_000;
    private static final float[] PLAYBACK_SPEEDS = {0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f};
    private static final long PROGRESS_REPORT_INTERVAL_MS = 5_000;

    // Larger than ExoPlayer's own defaults (15s/50s/2.5s/5s) - trades a
    // little extra memory and a slightly slower initial join for a much
    // bigger cushion against mid-playback stalls on the flaky/proxied CDNs
    // this app streams from.
    private static final int MIN_BUFFER_MS = 30_000;
    private static final int MAX_BUFFER_MS = 60_000;
    // A short start threshold keeps the first frame (and every seek) quick; the
    // longer one after a stall avoids rebuffering again straight away.
    private static final int BUFFER_FOR_PLAYBACK_MS = 1_500;
    private static final int BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS = 5_000;
    // Already-played media kept in memory so short seeks back don't refetch.
    private static final int BACK_BUFFER_MS = 30_000;

    private static androidx.media3.exoplayer.upstream.DefaultBandwidthMeter bandwidthMeter;

    // One bandwidth meter for every player instance: the next episode, a retry or
    // an audio switch starts at the throughput already measured instead of going
    // back to the initial guess and climbing up to full quality again.
    private static synchronized androidx.media3.exoplayer.upstream.DefaultBandwidthMeter getBandwidthMeter(android.content.Context appCtx) {
        if (bandwidthMeter == null) {
            bandwidthMeter = new androidx.media3.exoplayer.upstream.DefaultBandwidthMeter.Builder(appCtx).build();
        }
        return bandwidthMeter;
    }
    // A stalled CDN connection is abandoned after this long and the load
    // retried (was 45 s - the player sat "buffering" that whole time).
    private static final int CONNECT_TIMEOUT_MS = 8_000;
    private static final int READ_TIMEOUT_MS = 8_000;
    // Mid-playback stall recovery (see checkStall): buffering this long with the buffer not growing
    // at all means a dead connection or CDN node, not a slow one.
    private static final long STALL_RECOVER_MS = 10_000;
    // Adaptive quality: switch up only after this much steady bandwidth, and keep a safety margin.
    // Fewer switches means fewer of the 1-2 s repeats that unaligned renditions cause on a switch,
    // and the margin means fewer stalls when the connection dips.
    private static final int ABR_MIN_UP_MS = 20_000;
    private static final int ABR_MAX_DOWN_MS = 25_000;
    private static final int ABR_RETAIN_MS = 25_000;
    private static final float ABR_BANDWIDTH_FRACTION = 0.65f;
    // Retries per playlist/segment load before it becomes a player error
    // (ExoPlayer's default is 3) - these CDNs drop requests now and then.
    private static final int LOAD_RETRY_COUNT = 6;

    private PlayerView playerView;
    private ExoPlayer player;

    private View controlsRoot;
    private View scrimTop;
    private View scrimBottom;
    private ImageView btnPlayPause;
    private ImageView btnBack;
    private View btnRewind;
    private View btnForward;
    private View btnSpeed;
    private TextView textSpeedLabel;
    private View btnLock;
    private View btnEpisodes;
    private View btnAudioSubs;
    private View btnNextEp;
    private TextView btnAspectRatio;
    private TextView btnPip;
    private TextView btnQuality;
    private TextView btnEnhance;
    // GPU video enhancement (VideoEnhance): sharpening / line restoration and the blurred ambient fill.
    private static final boolean ENHANCE_ANIME_APP = true;
    private final VideoEnhance.Live enhanceLive = new VideoEnhance.Live();
    private boolean enhanceEffectsOn = false;     // some effect is attached to the current player
    private boolean enhanceAmbientOn = false;     // the fill shader owns the aspect-ratio handling
    private final Runnable enhanceRebuildRunnable = this::rebuildPlayerForEnhance;
    private VideoEnhance.AudioFx enhanceAudio;
    private AudioSync.Delay enhanceDelay;
    private PlaybackTuner enhanceTuner;
    private PlaybackTuner.StatsBadge enhanceStats;
    private boolean longPressSpeed = false;
    private int enhanceTab = 0;
    private final Runnable hideGestureRunnable = this::hideGestureIndicatorNow;
    private int aspectRatioMode = 0; // 0 = Fit, 1 = Crop, 2 = Fill
    private static final String[] ASPECT_RATIO_LABELS = new String[]{"Fit", "Crop", "Fill"};
    private static final int[] ASPECT_RATIO_MODES = new int[]{
            androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT,
            androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_ZOOM,
            androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FILL
    };
    private TextView btnSkipIntro;
    private TextView btnSkipOutro;
    private TextView btnWatchCredits;
    private View btnNextEpisode;
    private View nextEpisodeFill;
    private View postPlayContainer;
    private View unlockContainer;
    private View btnUnlock;
    private TextView textTitle;
    private TextView textEpisode;
    private TextView textRemainingTime;
    private TextView gestureIndicator;
    private View bufferingSpinner;
    private SeekBar seekBar;
    private SeekBar sliderBrightness;
    private SeekBar sliderVolume;

    // Scrubbing: the video itself seeks live (throttled) while the seek bar
    // is dragged, with a time bubble over the thumb.
    private View seekPreviewContainer;
    private View seekPreviewCard;
    private ImageView seekPreviewImage;
    private android.view.TextureView seekPreviewVideo;
    private TextView seekPreviewTime;
    private ThumbnailSprites sprites;
    private long scrubTargetMs = -1;
    private boolean scrubSeekQueued = false;
    private boolean scrubWasPlaying = false;
    private static final long SCRUB_SEEK_INTERVAL_MS = 80;

    // Native stream resolution (see NativeStreamResolver): bumped per request
    // so a slow answer for something the viewer has moved on from is dropped.
    private int resolveToken = 0;
    private boolean nativePrefetchStarted = false;
    private static final long NATIVE_PREFETCH_REMAINING_MS = 180_000;
    // A stream the app resolved this long ago may have expired; resolve anew.
    private static final long PREFETCH_MAX_AGE_MS = 15 * 60 * 1000;
    private long prefetchedAtMs = 0;

    // True from the moment a new stream is asked for until it arrives; the
    // old player (if any) stays on screen, paused, meanwhile.
    private boolean awaitingStream = false;

    // Whether this title has an English dub (the audio panel offers it only then).
    private boolean hasDub = true;

    // Text tracks the player actually reports (side-loaded or embedded), by
    // the label shown in the Subtitles column.
    private final java.util.List<TextTrackOption> textTracks = new java.util.ArrayList<>();

    // Settings (Playback) handed over with each stream.
    private boolean autoSkipIntro = false;
    private boolean autoPlayNext = true;
    private boolean introAutoSkipped = false;

    // Where playback has to continue after a stream swap (audio switch,
    // re-resolve after an HTTP error). Remembered here, in the player, so the
    // position survives no matter what the JS round trip passes back.
    private long pendingResumeMs = -1;
    private String pendingResumeEpisode;
    // Position the freshly prepared stream must be at once it is ready; if the
    // player reports it started elsewhere (e.g. 0:00) it is seeked there.
    private long resumeGuardMs = -1;
    private long resumeGuardSince = 0;
    private static final long RESUME_GUARD_WINDOW_MS = 20_000;

    private boolean nextEpisodeTriggered = false;
    // Post-play: playback position (ms) at which the "Next Episode" countdown
    // started, or -1 while it isn't showing. "Watch Credits" dismisses it
    // for the rest of the episode.
    private long postPlayStartMs = -1;
    private boolean postPlayDismissed = false;

    private float playbackSpeed = 1f;
    // Settings -> Default Quality as a height cap (0 = Auto): adaptive streams stay at or below it.
    // The value was passed in by ExoPlayerPlugin but never read, so the setting did nothing here.
    private int maxQualityHeight = 0;
    private boolean screenLocked = false;
    private final Runnable hideUnlockRunnable = () -> {
        if (unlockContainer != null) unlockContainer.setVisibility(View.GONE);
    };

    private LinearLayout errorOverlay;
    private TextView textErrorMessage;
    private TextView btnRetry;
    private String pendingVideoUrl;
    private String pendingReferer;
    private String pendingSubtitlesJson;

    // Every subtitle label found in the current stream's subtitle list, in
    // order - used to build the CC picker. currentSubtitleLabel is null when
    // captions are off, otherwise the label of the track that should be
    // showing (matched against Format.id, which parseSubtitles() sets to the
    // same label, once ExoPlayer reports its track groups).
    private final java.util.List<String> subtitleLabels = new java.util.ArrayList<>();
    // Subtitle timing (see SubtitleSync): each side-loaded track's file, the automatic dub offset
    // (positive = later, see autoSyncDubSubtitles), and the layer that draws the shifted lines while
    // the offset is not zero.
    private final java.util.Map<String, String> subtitleUrlByLabel = new java.util.HashMap<>();
    private long subtitleOffsetMs = 0;
    private SubtitleSync subtitleSync;
    private SubtitleView syncSubtitleView;
    private String subtitleReferer;
    private String shownSyncText = "";
    private final Runnable subtitleSyncTicker = new Runnable() {
        @Override
        public void run() {
            renderSyncedSubtitles();
            handler.postDelayed(this, 100);
        }
    };
    private String defaultSubtitleLabel;
    private String currentSubtitleLabel;
    private boolean subtitleSelectionInitialized = false;

    // Quality can come from two places, preferred in this order:
    //
    // 1. Adaptive renditions ExoPlayer itself reports for the manifest
    //    (real, verified - only set once tracks actually resolve to more
    //    than one video Format in the same group). Selecting one applies a
    //    TrackSelectionOverride in place, no reload needed.
    // 2. The "qualities" list the JS side supplied (from the scraper), used
    //    only as a fallback, and only when it actually contains more than
    //    one distinct URL - the current scraper often lists the same URL
    //    under several fake quality labels, which is not a real choice and
    //    must not be offered as one.
    private boolean useAdaptiveQualityMenu = false;
    private androidx.media3.common.TrackGroup adaptiveVideoGroup;
    private final java.util.List<VideoQualityOption> videoQualityOptions = new java.util.ArrayList<>();
    private int currentVideoTrackIndex = -1; // -1 == Auto (adaptive)

    private final java.util.List<QualityOption> qualityOptions = new java.util.ArrayList<>();
    private String currentQualityLabel;

    // Real episode list for this anime (id + number only, enough to render a
    // picker and report a selection back to JS) - only populated when the JS
    // side actually supplied one, never guessed.
    private final java.util.List<EpisodeOption> episodeOptions = new java.util.ArrayList<>();

    // Real per-episode intro/ending timestamps from AniSkip, fetched once the
    // player reports a duration - null means no real data was found for that
    // half, so its button never shows (never a guessed range).
    private AniSkipClient.SkipInterval introInterval;
    private AniSkipClient.SkipInterval recapInterval;
    private boolean recapShowing = false;
    private AniSkipClient.SkipInterval outroInterval;
    private boolean skipTimesFetched = false;
    // A lookup that failed (busy service, no connection) is asked again for this episode, a few times.
    private int skipTimesRetries = 0;
    private static final int MAX_SKIP_TIMES_RETRIES = 3;
    private static final long SKIP_TIMES_RETRY_MS = 20_000;

    private boolean userSeeking = false;
    private String currentMode = "sub";
    private String animeTitle;
    private String episodeNumber;

    private static final class QualityOption {
        final String label;
        final String url;

        QualityOption(String label, String url) {
            this.label = label;
            this.url = url;
        }
    }

    private static final class TextTrackOption {
        final String label;
        final androidx.media3.common.TrackGroup group;
        final int index;

        TextTrackOption(String label, androidx.media3.common.TrackGroup group, int index) {
            this.label = label;
            this.group = group;
            this.index = index;
        }
    }

    private static final class EpisodeOption {
        final String id;
        final String number;
        final String title;
        final String synopsis;
        final String thumbnail;
        /** The audio this episode is downloaded in: "sub", "dub", "sub,dub" or "". */
        final String saved;

        EpisodeOption(String id, String number, String title, String synopsis, String thumbnail, String saved) {
            this.id = id;
            this.number = number;
            this.title = title;
            this.synopsis = synopsis;
            this.thumbnail = thumbnail;
            this.saved = saved;
        }
    }

    // Episode thumbnails for the list, decoded once and shared (a few MB at most).
    // Bounded by memory (12 MB), not by count: a full-size thumbnail is close to a megabyte.
    private final android.util.LruCache<String, android.graphics.Bitmap> thumbCache =
            new android.util.LruCache<String, android.graphics.Bitmap>(12 * 1024 * 1024) {
                @Override
                protected int sizeOf(String key, android.graphics.Bitmap value) {
                    return value.getAllocationByteCount();
                }
            };
    private final java.util.concurrent.ExecutorService thumbLoader = java.util.concurrent.Executors.newFixedThreadPool(3);

    private static final class VideoQualityOption {
        final String label;
        final int trackIndex;

        VideoQualityOption(String label, int trackIndex) {
            this.label = label;
            this.trackIndex = trackIndex;
        }
    }

    private AudioManager audioManager;
    private float currentBrightness = 0.5f;
    private GestureDetector gestureDetector;

    private final Runnable progressTicker = new Runnable() {
        @Override
        public void run() {
            updateProgress();
            handler.postDelayed(this, 500);
        }
    };

    private final Runnable hideControlsRunnable = () -> setControlsVisible(false);

    // Transient network failures (dropped Wi-Fi, CDN hiccup, 5xx) are
    // retried automatically with exponential backoff (1s, 2s, 4s) before the
    // error overlay is shown; every retry resumes at the last position
    // instead of restarting the episode from 0:00.
    private static final int MAX_AUTO_RETRIES = 3;
    private int autoRetryCount = 0;
    private long lastKnownPositionMs = 0;
    private long stallSinceMs = -1;
    private long stallBufferedMs = -1;
    private int stallRecoveries = 0;
    private long lastStallRecoveryAt = 0;
    private final Runnable autoRetryRunnable = this::retryPlayback;
    // Loading watchdog: if no stream arrives this long after the player went
    // into its loading state (next episode, episode pick, audio switch), show
    // a Retry instead of spinning forever.
    private static final long LOADING_WATCHDOG_MS = 30_000;
    private final Runnable loadingWatchdog = this::showLoadingStalled;

    // HTTP failures (e.g. a 404 that a fresh lookup doesn't hit) get one
    // automatic re-resolve of the same episode per episode/audio, the same
    // thing closing and reopening the episode does. Key = "episode|mode".
    private String reloadAttemptedKey;
    // Position of the last automatic re-resolve: a later failure well past it
    // (an expired link on a long episode) gets another one.
    private long reloadedAtMs;

    // Next episode's stream, resolved ahead of time by JS (setNextEpisode).
    // Valid only while the episode/audio it was resolved after is playing.
    private Intent prefetchedNextIntent;
    private String prefetchedAfterEpisode;
    private String prefetchedMode;

    // A retry that fires while the app is in the background must not start
    // playing audio there (onStop paused the player on purpose).
    private boolean activityStopped = false;

    // True while the current episode is a download (see MediaDownloads).
    private boolean offlinePlayback = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setFlags(
                WindowManager.LayoutParams.FLAG_FULLSCREEN,
                WindowManager.LayoutParams.FLAG_FULLSCREEN
        );
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN |
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION |
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        );

        setContentView(R.layout.activity_exoplayer);
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);

        bindViews();
        styleGlassChrome();
        readInitialBrightness();
        setupGestures();
        setupControlListeners();
        setupLevelSliders();

        currentActivity = new java.lang.ref.WeakReference<>(this);

        // Back gesture/button closes the player like the top-left arrow,
        // except while the screen is locked: then it only reveals the unlock
        // button (an accidental swipe must not end the episode).
        getOnBackPressedDispatcher().addCallback(this, new androidx.activity.OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (screenLocked) {
                    flashUnlockButton();
                } else {
                    finish();
                }
            }
        });

        loadFromIntent(getIntent());
    }

    // The open player, if any - lets ExoPlayerPlugin.fail() report a stream
    // resolution failure into it.
    private static java.lang.ref.WeakReference<ExoPlayerActivity> currentActivity;

    static ExoPlayerActivity current() {
        ExoPlayerActivity activity = currentActivity != null ? currentActivity.get() : null;
        return activity != null && !activity.isFinishing() ? activity : null;
    }

    // singleTask: the JS side re-launches this activity with the resolved
    // stream (or with a new episode after next/dub/episode picks) - load it
    // into the same player instead of stacking a new one.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        loadFromIntent(intent);
    }

    // An intent either carries a stream ("url") or only the title/episode
    // to show while JS resolves one (ExoPlayerPlugin.open), in which case
    // the player sits in its loading state until the stream arrives.
    private void loadFromIntent(Intent intent) {
        String videoUrl = intent.getStringExtra("url");
        boolean hasStream = videoUrl != null && !videoUrl.isEmpty();
        // The app fetching the other audio announces it first: the current one plays on until it is here.
        if (!hasStream && awaitedMode != null && canHandOver() && awaitedMode.equals(intent.getStringExtra("mode"))
                && episodeNumbersMatch(intent.getStringExtra("episode"), episodeNumber)) return;
        if (hasStream && handOverTo(intent, videoUrl, null, null)) return;
        String referer = intent.getStringExtra("referer");
        String subtitlesJson = intent.getStringExtra("subtitles");
        String qualitiesJson = intent.getStringExtra("qualities");
        String episodesJson = intent.getStringExtra("episodes");
        boolean isFallback = intent.getBooleanExtra("isFallback", false);
        // Playing a downloaded episode: read it from the offline store.
        offlinePlayback = intent.getBooleanExtra("offline", false);
        if (intent.hasExtra("hasDub")) hasDub = intent.getBooleanExtra("hasDub", true);
        if (intent.hasExtra("autoSkipIntro")) autoSkipIntro = intent.getBooleanExtra("autoSkipIntro", false);
        if (intent.hasExtra("autoPlayNext")) autoPlayNext = intent.getBooleanExtra("autoPlayNext", true);
        if (intent.hasExtra("aspectRatio")) {
            String ar = intent.getStringExtra("aspectRatio");
            if ("crop".equals(ar)) aspectRatioMode = 1;
            else if ("fill".equals(ar)) aspectRatioMode = 2;
            else aspectRatioMode = 0;
            applyAspectMode(false);
            if (btnAspectRatio != null) btnAspectRatio.setText(ASPECT_RATIO_LABELS[aspectRatioMode]);
        }
        if (intent.hasExtra("subtitlesEnabled")) {
            boolean subEnabled = intent.getBooleanExtra("subtitlesEnabled", true);
            if (!subEnabled) {
                currentSubtitleLabel = null;
                subtitleSelectionInitialized = true;
            }
        }
        String title = intent.getStringExtra("title");
        if (title != null) animeTitle = title;
        String episode = intent.getStringExtra("episode");
        if (episode != null) episodeNumber = episode;
        if (intent.hasExtra("defaultQuality")) maxQualityHeight = qualityHeight(intent.getStringExtra("defaultQuality"));
        String mode = intent.getStringExtra("mode");
        if (mode != null && !mode.isEmpty()) currentMode = mode;
        if (currentMode == null || currentMode.isEmpty()) currentMode = "sub";

        if (referer == null || referer.isEmpty()) {
            referer = "https://zokoanime.video/";
        }

        textTitle.setText(animeTitle != null ? animeTitle : "AniStream");
        // isFallback means every real source failed and this is the app's
        // built-in demo clip, not the real episode - never let that look
        // like real content.
        textEpisode.setText("E" + (episodeNumber != null ? episodeNumber : "1")
                + ("dub".equals(currentMode) ? " · Dub" : "")
                + (isFallback ? " · DEMO - SOURCE UNAVAILABLE" : ""));

        if (episodesJson != null) parseEpisodes(episodesJson);
        btnEpisodes.setVisibility(episodeOptions.size() > 1 ? View.VISIBLE : View.GONE);
        btnNextEp.setVisibility(nextEpisodeNumber() != null ? View.VISIBLE : View.GONE);

        if (videoUrl == null || videoUrl.isEmpty()) {
            showLoadingState();
            return;
        }
        handler.removeCallbacks(loadingWatchdog);
        awaitingStream = false;

        // Fresh episode: reset everything that belonged to the previous one.
        errorOverlay.setVisibility(View.GONE);
        nextEpisodeTriggered = false;
        postPlayDismissed = false;
        introAutoSkipped = false;
        skipTimesRetries = 0;
        nativePrefetchStarted = false;
        hidePostPlay();
        btnSkipIntro.setVisibility(View.GONE);
        btnSkipOutro.setVisibility(View.GONE);
        skipTimesFetched = false;
        subtitleSelectionInitialized = false;

        // Quality choices (when there's a real one) live in the Audio &
        // Subtitles panel, like the rest of Netflix's track selection.
        parseQualities(qualitiesJson, videoUrl);

        // Markers served alongside the stream (HiAnime-style) win; AniSkip
        // only fills in a half the server didn't tag - see maybeFetchSkipTimes().
        introInterval = readSkipRange(intent, "intro");
        outroInterval = readSkipRange(intent, "outro");
        recapInterval = null;
        recapShowing = false;

        releasePlayer();
        pendingVideoUrl = videoUrl;
        pendingReferer = referer;
        pendingSubtitlesJson = subtitlesJson;
        if (sprites != null) sprites.release();
        String spriteVtt = intent.getStringExtra("spriteVtt");
        sprites = spriteVtt != null && !spriteVtt.isEmpty() ? ThumbnailSprites.load(spriteVtt, referer) : null;
        long startPositionMs = intent.getLongExtra("startPositionMs", 0L);
        // Same episode coming back after an audio switch / re-resolve: the
        // position remembered by the player wins over whatever came back.
        // (it may have played on since the app was asked).
        if (pendingResumeMs > 0 && startPositionMs < pendingResumeMs
                && episodeNumber != null && episodeNumber.equals(pendingResumeEpisode)) {
            startPositionMs = pendingResumeMs;
        }
        pendingResumeMs = -1;
        pendingResumeEpisode = null;
        resumeGuardMs = startPositionMs > 2_000 ? startPositionMs : -1;
        resumeGuardSince = android.os.SystemClock.elapsedRealtime();
        autoRetryCount = 0;
        lastKnownPositionMs = Math.max(0L, startPositionMs);
        initializePlayer(videoUrl, referer, subtitlesJson, Math.max(0L, startPositionMs), true);
    }

    // The screen must not time out while an episode is playing (or briefly
    // buffering with play intended); once paused, ended or failed the
    // normal screen timeout applies again.
    private void updateKeepScreenOn() {
        boolean keepOn = player != null
                && player.getPlayWhenReady()
                && player.getPlaybackState() != Player.STATE_ENDED
                && player.getPlaybackState() != Player.STATE_IDLE;
        if (keepOn) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }

    // Earbud (in-ear detection), headset and lock-screen play/pause (PlayerSession).
    private final PlayerSession playerSession = new PlayerSession();

    private void releasePlayer() {
        cancelHandover();
        playerSession.release();
        handler.removeCallbacks(subtitleSyncTicker);
        handler.removeCallbacks(progressTicker);
        handler.removeCallbacks(autoRetryRunnable);
        if (player != null) {
            player.release();
            player = null;
        }
        updateKeepScreenOn();
    }

    // Black screen + spinner + title while JS resolves a stream - replaces
    // the old full-screen "Resolving..." overlay in the app.
    private void showLoadingState() {
        cancelHandover();
        awaitingStream = true;
        // The old stream (if any) stays on screen, paused, until the new one
        // replaces it - a switch of audio or episode must not tear the whole
        // player down to black and back.
        if (player != null) {
            player.pause();
        } else {
            seekBar.setProgress(0);
            seekBar.setSecondaryProgress(0);
            textRemainingTime.setText("");
            btnPlayPause.setImageResource(R.drawable.ic_play);
        }
        errorOverlay.setVisibility(View.GONE);
        hidePostPlay();
        btnSkipIntro.setVisibility(View.GONE);
        btnSkipOutro.setVisibility(View.GONE);
        bufferingSpinner.setVisibility(View.VISIBLE);
        setControlsVisible(true);
        handler.removeCallbacks(hideControlsRunnable);
        handler.removeCallbacks(loadingWatchdog);
        handler.postDelayed(loadingWatchdog, LOADING_WATCHDOG_MS);
    }

    // The app never answered the loading state with a stream. Retry asks it
    // for this same episode again (as if it had been picked from the list).
    private void showLoadingStalled() {
        if (!awaitingStream) return; // a stream did arrive
        nextEpisodeTriggered = false;
        final String episode = episodeNumber;
        bufferingSpinner.setVisibility(View.GONE);
        textErrorMessage.setText("This episode is taking too long to load.");
        btnRetry.setText("Retry");
        btnRetry.setOnClickListener(v -> retryFresh(() -> {
            // Native lookup failed too: ask the app, as if picked from the list.
            ExoPlayerPlugin.notifyEpisodeSelected(animeTitle, episode, episode);
            showLoadingState();
        }));
        errorOverlay.setVisibility(View.VISIBLE);
        setControlsVisible(true);
    }

    // Next episode / audio switch / episode pick: JS re-resolves the stream
    // and hands it back via onNewIntent - stay open, show the spinner.
    private void enterLoading(String newEpisodeNumber, String newMode) {
        reloadAttemptedKey = null;
        pendingResumeMs = -1;
        pendingResumeEpisode = null;
        reportProgressNow();
        if (newEpisodeNumber != null) episodeNumber = newEpisodeNumber;
        if (newMode != null) currentMode = newMode;
        textEpisode.setText("E" + (episodeNumber != null ? episodeNumber : "1")
                + ("dub".equals(currentMode) ? " · Dub" : ""));
        btnNextEp.setVisibility(nextEpisodeNumber() != null ? View.VISIBLE : View.GONE);
        showLoadingState();
    }

    private static boolean episodeNumbersMatch(String a, String b) {
        if (a == null || b == null) return false;
        if (a.equals(b) || a.trim().equalsIgnoreCase(b.trim())) return true;
        try {
            return Double.parseDouble(a.trim()) == Double.parseDouble(b.trim());
        } catch (Exception ignored) {
            return false;
        }
    }

    private String episodeIdFor(String number) {
        if (number == null) return null;
        for (EpisodeOption option : episodeOptions) {
            if (episodeNumbersMatch(option.number, number)) return option.id;
        }
        return null;
    }

    // Resolves `number` in `mode` inside the player and starts it, continuing
    // at resumeMs. When that can't be done (no episode id, no server answers)
    // `fallback` hands the request to the app's JavaScript as before.
    // `announce` tells JS which episode/audio is now playing, so watch
    // history and its own bookkeeping follow.
    // Downloaded in this audio: the app has the file, so nothing is looked up on the network for it.
    private boolean isSaved(String number, String mode) {
        for (EpisodeOption option : episodeOptions) {
            if (episodeNumbersMatch(option.number, number)) return ("," + option.saved + ",").contains("," + mode + ",");
        }
        return false;
    }

    private void resolveNatively(final String number, final String mode, final long resumeMs,
                                 final boolean fresh, final boolean announce, final Runnable fallback) {
        final int token = ++resolveToken;
        final String episodeId = episodeIdFor(number);
        // `fresh` means the saved copy (or the last link) just failed: that one does go to the network.
        if (episodeId == null || (!fresh && isSaved(number, mode))) {
            fallback.run();
            return;
        }
        NativeStreamResolver.runAsync(() -> {
            NativeStreamResolver.Result result = null;
            try {
                result = NativeStreamResolver.resolve(episodeId, mode, fresh);
            } catch (Exception e) {
                Log.w(TAG, "Native resolve failed for E" + number + " (" + mode + "): " + e);
            }
            final NativeStreamResolver.Result resolved = result;
            handler.post(() -> {
                if (token != resolveToken || isFinishing() || isDestroyed()) return;
                if (resolved == null) {
                    fallback.run();
                    return;
                }
                // A remembered link can be dead: when it does not open, look the episode up afresh, once.
                startResolved(number, mode, resumeMs, resolved, announce, fresh ? null : () -> {
                    NativeStreamResolver.forget(episodeId, mode);
                    handler.postDelayed(awaitedModeTimeout, LOADING_WATCHDOG_MS + 5_000);
                    resolveNatively(number, mode, resumeMs, true, announce, fallback);
                });
            });
        });
    }

    private void startResolved(String number, String mode, long resumeMs,
                               NativeStreamResolver.Result r, boolean announce, final Runnable retry) {
        Intent intent = new Intent(this, ExoPlayerActivity.class);
        intent.putExtra("url", r.url);
        intent.putExtra("title", animeTitle);
        intent.putExtra("episode", number);
        intent.putExtra("referer", r.referer);
        intent.putExtra("mode", mode);
        intent.putExtra("subtitles", r.subtitlesJson);
        if (r.spriteVtt != null && !r.spriteVtt.isEmpty()) intent.putExtra("spriteVtt", r.spriteVtt);
        intent.putExtra("isFallback", false);
        intent.putExtra("autoSkipIntro", autoSkipIntro);
        intent.putExtra("autoPlayNext", autoPlayNext);
        intent.putExtra("hasDub", hasDub);
        if (resumeMs > 0) intent.putExtra("startPositionMs", resumeMs);
        if (r.introStartMs >= 0) {
            intent.putExtra("introStartMs", r.introStartMs);
            intent.putExtra("introEndMs", r.introEndMs);
        }
        if (r.outroStartMs >= 0) {
            intent.putExtra("outroStartMs", r.outroStartMs);
            intent.putExtra("outroEndMs", r.outroEndMs);
        }
        final Runnable tellApp = () -> {
            if (announce) ExoPlayerPlugin.notifyNextEpisodeStarted(animeTitle, number, mode, r.url);
        };
        if (handOverTo(intent, r.url, tellApp, retry)) return;
        tellApp.run();
        setIntent(intent);
        loadFromIntent(intent);
    }

    // Warms the next episode's stream shortly before the current one ends,
    // so Next / the countdown starts it at once with a fresh link.
    private void maybePrefetchNextNatively(long duration, long position) {
        if (nativePrefetchStarted || duration <= 0 || duration - position > NATIVE_PREFETCH_REMAINING_MS) return;
        String next = nextEpisodeNumber();
        String id = episodeIdFor(next);
        if (id == null || isSaved(next, currentMode)) return;
        nativePrefetchStarted = true;
        final String mode = currentMode;
        NativeStreamResolver.runAsync(() -> {
            try {
                NativeStreamResolver.resolve(id, mode, false);
                Log.i(TAG, "Prefetched E" + next + " natively");
            } catch (Exception e) {
                Log.w(TAG, "Native prefetch failed (will resolve on demand): " + e);
            }
        });
    }

    // Retry that really starts over: a fresh lookup (an old link may be dead)
    // at the position reached, falling back to the app's lookup.
    private void retryFresh(final Runnable fallback) {
        nextEpisodeTriggered = false;
        final long resumeAt = Math.max(lastKnownPositionMs, player != null ? player.getCurrentPosition() : 0);
        final String number = episodeNumber;
        final String mode = currentMode;
        errorOverlay.setVisibility(View.GONE);
        showLoadingState();
        resolveNatively(number, mode, resumeAt, true, true, fallback);
    }

    // JS couldn't resolve a stream for the requested episode.
    void showLoadFailure(String message) {
        // Only the other audio is missing: what is playing plays on.
        if (canHandOver()) {
            if (awaitedMode != null) {
                handover.cancel();
                handoverCommit = null;
                endAwaitedMode(true);
            }
            return;
        }
        handler.removeCallbacks(loadingWatchdog);
        awaitingStream = false;
        nextEpisodeTriggered = false;
        releasePlayer();
        playerView.setPlayer(null);
        bufferingSpinner.setVisibility(View.GONE);
        textErrorMessage.setText(message);
        // Retry asks the app to look this episode up again; the back arrow at the top still leaves.
        btnRetry.setText("Retry");
        btnRetry.setOnClickListener(v -> {
            final String number = episodeNumber;
            final String mode = currentMode;
            final String title = animeTitle;
            final long resumeAt = Math.max(0L, lastKnownPositionMs);
            showLoadingState();
            if (!ExoPlayerPlugin.notifyReloadRequested(title, number, mode, resumeAt)) {
                finish(); // the app is not listening any more: nothing to retry with
            }
        });
        errorOverlay.setVisibility(View.VISIBLE);
        setControlsVisible(true);
    }

    private void bindViews() {
        playerView = findViewById(R.id.player_view);
        controlsRoot = findViewById(R.id.controls_root);
        scrimTop = findViewById(R.id.scrim_top);
        scrimBottom = findViewById(R.id.scrim_bottom);
        btnPlayPause = findViewById(R.id.btn_play_pause);
        btnBack = findViewById(R.id.btn_back);
        btnRewind = findViewById(R.id.btn_rewind);
        btnForward = findViewById(R.id.btn_forward);
        btnSpeed = findViewById(R.id.btn_speed);
        textSpeedLabel = findViewById(R.id.text_speed_label);
        btnLock = findViewById(R.id.btn_lock);
        btnEpisodes = findViewById(R.id.btn_episodes);
        btnAudioSubs = findViewById(R.id.btn_audio_subs);
        btnNextEp = findViewById(R.id.btn_next_ep);
        btnAspectRatio = findViewById(R.id.btn_aspect_ratio);
        btnPip = findViewById(R.id.btn_pip);
        btnQuality = findViewById(R.id.btn_quality);
        btnEnhance = findViewById(R.id.btn_enhance);
        if (playerView != null) {
            playerView.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
                if (r - l != or - ol || b - t != ob - ot) updateEnhanceViewMetrics();
            });
        }
        btnSkipIntro = findViewById(R.id.btn_skip_intro);
        btnSkipOutro = findViewById(R.id.btn_skip_outro);
        btnWatchCredits = findViewById(R.id.btn_watch_credits);
        btnNextEpisode = findViewById(R.id.btn_next_episode);
        nextEpisodeFill = findViewById(R.id.next_episode_fill);
        postPlayContainer = findViewById(R.id.post_play_container);
        unlockContainer = findViewById(R.id.unlock_container);
        btnUnlock = findViewById(R.id.btn_unlock);
        textTitle = findViewById(R.id.text_title);
        textEpisode = findViewById(R.id.text_episode);
        textRemainingTime = findViewById(R.id.text_remaining_time);
        gestureIndicator = findViewById(R.id.gesture_indicator);
        bufferingSpinner = findViewById(R.id.buffering_spinner);
        seekBar = findViewById(R.id.seek_bar);
        sliderBrightness = findViewById(R.id.slider_brightness);
        sliderVolume = findViewById(R.id.slider_volume);
        errorOverlay = findViewById(R.id.error_overlay);
        textErrorMessage = findViewById(R.id.text_error_message);
        btnRetry = findViewById(R.id.btn_retry);
        seekPreviewContainer = findViewById(R.id.seek_preview_container);
        seekPreviewCard = findViewById(R.id.seek_preview_card);
        seekPreviewImage = findViewById(R.id.seek_preview_image);
        seekPreviewVideo = findViewById(R.id.seek_preview_video);
        seekPreviewTime = findViewById(R.id.seek_preview_time);
    }

    // Netflix look: bare white icons over bounded top/bottom scrims, square-
    // cornered outlined skip buttons, a white "Next Episode" button that
    // fills up as it counts down, and a red seek bar (tinted in the layout).
    private void styleGlassChrome() {
        float density = getResources().getDisplayMetrics().density;

        for (TextView btn : new TextView[]{btnSkipIntro, btnSkipOutro, btnWatchCredits, btnPip, btnAspectRatio, btnQuality, btnEnhance}) {
            if (btn == null) continue;
            GradientDrawable bg = new GradientDrawable();
            bg.setCornerRadius(4f * density);
            bg.setColor(Color.argb(165, 20, 20, 20));
            bg.setStroke(Math.round(1.5f * density), Color.argb(220, 255, 255, 255));
            btn.setBackground(bg);
        }

        // "Next Episode" is the same glass pill as Skip Intro / Skip Outro (set in applyLiquidGlass);
        // its countdown is a soft white fill that sweeps across the pill, clipped to its shape.
        btnNextEpisode.setClipToOutline(true);
        nextEpisodeFill.setBackgroundColor(Color.argb(70, 255, 255, 255));
        nextEpisodeFill.setPivotX(0f);
        nextEpisodeFill.setScaleX(0f);


        GradientDrawable unlockBg = new GradientDrawable();
        unlockBg.setShape(GradientDrawable.OVAL);
        unlockBg.setColor(Color.argb(128, 0, 0, 0));
        unlockBg.setStroke(Math.round(2 * density), Color.WHITE);
        btnUnlock.setBackground(unlockBg);

        darkPanel(gestureIndicator, 24f, 0.6f);
        darkPanel(errorOverlay, 6f, 0.92f);
        GradientDrawable retryBg = new GradientDrawable();
        retryBg.setCornerRadius(4f * density);
        retryBg.setColor(Color.WHITE);
        btnRetry.setBackground(retryBg);

        darkPanel(seekPreviewTime, 18f, 0.8f);
        GradientDrawable previewBg = new GradientDrawable();
        previewBg.setCornerRadius(8f * density);
        previewBg.setColor(Color.BLACK);
        previewBg.setStroke(Math.round(1.5f * density), Color.argb(200, 255, 255, 255));
        seekPreviewCard.setBackground(previewBg);
        seekPreviewCard.setClipToOutline(true);

        // Captions: white with a black outline reads on any scene.
        // Keep the last frame on screen while a new stream replaces the player
        // (audio switch, next episode) instead of flashing black.
        playerView.setKeepContentOnPlayerReset(true);
        SubtitleView subtitleView = playerView.getSubtitleView();
        if (subtitleView != null) {
            VideoEnhance.applySubtitleStyle(this, subtitleView);
        }

        // A light dim over the whole picture while the controls show (it fades with them): the
        // white controls stayed unreadable over bright scenes with only the edge gradients.
        controlsRoot.setBackgroundColor(Color.argb(80, 0, 0, 0));
        scrimTop.setBackground(edgeScrim(GradientDrawable.Orientation.TOP_BOTTOM));
        scrimBottom.setBackground(edgeScrim(GradientDrawable.Orientation.BOTTOM_TOP));
        // Chrome starts out visible, so start the skip buttons above it.
        postPlayContainer.setTranslationY(-dp(84));
        applyLiquidGlass();
    }

    // ---- Liquid glass -------------------------------------------------------------------------
    // The same look as the apps' own buttons: a translucent pane, brighter at the top like light on
    // curved glass, over a faint dark base (readable on bright scenes), with a bright hairline rim.

    private android.graphics.drawable.Drawable glass(boolean round, float radiusDp, boolean strong) {
        float d = getResources().getDisplayMetrics().density;
        GradientDrawable base = new GradientDrawable();
        GradientDrawable pane = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[]{
                Color.argb(strong ? 46 : 34, 255, 255, 255), Color.argb(strong ? 14 : 8, 255, 255, 255)});
        if (round) {
            base.setShape(GradientDrawable.OVAL);
            pane.setShape(GradientDrawable.OVAL);
        } else {
            base.setCornerRadius(radiusDp * d);
            pane.setCornerRadius(radiusDp * d);
        }
        base.setColor(Color.argb(strong ? 40 : 28, 0, 0, 0));
        pane.setStroke(Math.max(1, Math.round(d)), Color.argb(strong ? 150 : 110, 255, 255, 255));
        return new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[]{base, pane});
    }

    private void applyLiquidGlass() {
        // Round glass behind the transport controls and the icon buttons.
        for (View v : new View[]{btnPlayPause, btnRewind, btnForward, btnBack, btnUnlock}) {
            if (v != null) v.setBackground(glass(true, 0, v == btnPlayPause));
        }
        if (btnPlayPause != null) btnPlayPause.setPadding(dp(18), dp(18), dp(18), dp(18));
        if (btnBack != null) btnBack.setPadding(dp(8), dp(8), dp(8), dp(8));
        // Pills for the labelled buttons: top bar, bottom action row, skip / credits.
        for (View v : new View[]{btnPip, btnAspectRatio, btnQuality, btnEnhance}) {
            if (v == null) continue;
            v.setBackground(glass(false, 22, false));
            v.setPadding(Math.max(v.getPaddingLeft(), dp(14)), Math.max(v.getPaddingTop(), dp(8)), Math.max(v.getPaddingRight(), dp(14)), Math.max(v.getPaddingBottom(), dp(8)));
        }
        for (TextView v : new TextView[]{btnSkipIntro, btnSkipOutro, btnWatchCredits}) {
            if (v != null) v.setBackground(glass(false, 22, true));
        }
        if (btnNextEpisode != null) btnNextEpisode.setBackground(glass(false, 22, true));
        // Bottom action row: no glass until tapped (see highlightAction).
        for (View v : new View[]{btnSpeed, btnLock, btnEpisodes, btnAudioSubs, btnNextEp}) {
            if (v == null) continue;
            v.setBackground(null);
            v.setPadding(dp(14), dp(8), dp(14), dp(8));
        }
        if (gestureIndicator != null) gestureIndicator.setBackground(glass(false, 24, true));
    }

    // ---- Subtitle timing ----------------------------------------------------------------------

    /** Offset 0: the player draws subtitles itself. Otherwise the shifted lines are drawn here. */
    /**
     * Dubs often start their story a different number of seconds in than the subbed episode, while the
     * provider serves the same caption file for both. When the dub's captions are literally the sub's
     * files, shift them by how far the provider's own intro marker moved between the two streams, so the
     * subtitles follow the dub without any manual setting. Nothing happens when the files differ (the
     * provider already timed them for this stream) or a marker is missing.
     */
    private void autoSyncDubSubtitles() {
        final String number = episodeNumber;
        final String id = episodeIdFor(number);
        if (!"dub".equals(currentMode) || id == null || subtitleUrlByLabel.isEmpty()
                || introInterval == null || introInterval.startMs < 0) return;
        final long dubIntroStart = introInterval.startMs;
        final java.util.Set<String> dubFiles = new java.util.HashSet<>(subtitleUrlByLabel.values());
        NativeStreamResolver.runAsync(() -> {
            long offset = 0;
            try {
                NativeStreamResolver.Result sub = NativeStreamResolver.resolve(id, "sub", false);
                if (sub.introStartMs < 0 || sub.subtitlesJson == null) return;
                boolean shared = false;
                JSONArray tracks = new JSONArray(sub.subtitlesJson);
                for (int i = 0; i < tracks.length(); i++) {
                    if (dubFiles.contains(tracks.getJSONObject(i).optString("src", ""))) shared = true;
                }
                if (!shared) return;
                offset = dubIntroStart - sub.introStartMs;
            } catch (Exception e) {
                Log.w(TAG, "Dub subtitle sync unavailable: " + e);
                return;
            }
            final long shift = Math.abs(offset) >= 300 && Math.abs(offset) <= 45_000 ? offset : 0;
            if (shift == 0) return;
            handler.post(() -> {
                if (isFinishing() || isDestroyed() || !number.equals(episodeNumber) || !"dub".equals(currentMode)) return;
                subtitleOffsetMs = shift;
                updateSubtitleSync();
            });
        });
    }

    private void updateSubtitleSync() {
        String url = currentSubtitleLabel != null ? subtitleUrlByLabel.get(currentSubtitleLabel) : null;
        SubtitleView nativeView = playerView != null ? playerView.getSubtitleView() : null;
        handler.removeCallbacks(subtitleSyncTicker);
        if (subtitleOffsetMs == 0 || url == null) {
            if (syncSubtitleView != null) {
                syncSubtitleView.setCues(java.util.Collections.emptyList());
                syncSubtitleView.setVisibility(View.GONE);
            }
            shownSyncText = "";
            if (nativeView != null) nativeView.setAlpha(1f);
            return;
        }
        ensureSyncSubtitleView();
        if (nativeView != null) nativeView.setAlpha(0f);
        syncSubtitleView.setVisibility(View.VISIBLE);
        if (subtitleSync == null || !subtitleSync.url.equals(url)) {
            final SubtitleSync sync = new SubtitleSync(url);
            subtitleSync = sync;
            shownSyncText = "";
            sync.load(subtitleRequestHeaders(), handler, () -> {
                if (isDestroyed() || subtitleSync != sync || !sync.isFailed()) return;
                // Not a file this layer can read: back to the player's own subtitles.
                subtitleOffsetMs = 0;
                updateSubtitleSync();
            });
        }
        handler.post(subtitleSyncTicker);
    }

    private void renderSyncedSubtitles() {
        if (player == null || syncSubtitleView == null || subtitleSync == null || !subtitleSync.isReady()) return;
        java.util.List<CharSequence> lines = subtitleSync.textAt(player.getCurrentPosition() - subtitleOffsetMs);
        android.text.SpannableStringBuilder text = new android.text.SpannableStringBuilder();
        for (CharSequence line : lines) {
            if (text.length() > 0) text.append('\n');
            text.append(line);
        }
        if (text.toString().equals(shownSyncText)) return;
        shownSyncText = text.toString();
        java.util.List<androidx.media3.common.text.Cue> cues = new java.util.ArrayList<>();
        if (text.length() > 0) cues.add(new androidx.media3.common.text.Cue.Builder().setText(text).build());
        syncSubtitleView.setCues(cues);
    }

    private void ensureSyncSubtitleView() {
        if (syncSubtitleView != null) return;
        syncSubtitleView = new SubtitleView(this);
        VideoEnhance.applySubtitleStyle(this, syncSubtitleView);
        playerView.addView(syncSubtitleView, new android.widget.FrameLayout.LayoutParams(
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT, android.widget.FrameLayout.LayoutParams.MATCH_PARENT));
    }

    private Map<String, String> subtitleRequestHeaders() {
        Map<String, String> headers = new HashMap<>();
        headers.put("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36");
        if (subtitleReferer != null && !subtitleReferer.isEmpty()) {
            headers.put("Referer", subtitleReferer);
            try {
                Uri u = Uri.parse(subtitleReferer);
                if (u.getScheme() != null && u.getHost() != null) headers.put("Origin", u.getScheme() + "://" + u.getHost());
            } catch (Exception ignored) {
            }
        }
        return headers;
    }

    private View activeAction;

    /** Tapped bottom option: glass highlight + slight magnification, then its popup opens. */
    private void highlightAction(View v, Runnable action) {
        clearActiveAction();
        activeAction = v;
        v.setBackground(glass(false, 22, true));
        v.animate().scaleX(1.12f).scaleY(1.12f).setDuration(140).start();
        handler.postDelayed(() -> {
            if (isFinishing() || isDestroyed()) return;
            action.run();
            // Actions that open no popup (Lock, Next Ep.) just flash the highlight.
            handler.postDelayed(() -> { if (activeAction == v && !panelOpen) clearActiveAction(); }, 350);
        }, 120);
    }

    private void clearActiveAction() {
        if (activeAction == null) return;
        activeAction.animate().scaleX(1f).scaleY(1f).setDuration(140).start();
        activeAction.setBackground(null);
        activeAction = null;
    }

    private boolean panelOpen = false;
    // The panel or episode list on screen, dismissed in onDestroy so its window never leaks.
    private Dialog openPanel;

    private void darkPanel(View view, float radiusDp, float alpha) {
        float density = getResources().getDisplayMetrics().density;
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(radiusDp * density);
        bg.setColor(Color.argb(Math.round(alpha * 255), 20, 20, 20));
        view.setBackground(bg);
    }

    private GradientDrawable edgeScrim(GradientDrawable.Orientation orientation) {
        return new GradientDrawable(orientation, new int[]{Color.argb(190, 0, 0, 0), Color.argb(90, 0, 0, 0), Color.argb(0, 0, 0, 0)});
    }

    private void readInitialBrightness() {
        try {
            int sys = Settings.System.getInt(getContentResolver(), Settings.System.SCREEN_BRIGHTNESS);
            currentBrightness = sys / 255f;
        } catch (Exception e) {
            currentBrightness = 0.5f;
        }
    }

    private void setupControlListeners() {
        btnBack.setOnClickListener(v -> finish());
        btnPlayPause.setOnClickListener(v -> togglePlayPause());
        btnRewind.setOnClickListener(v -> seekBy(-SEEK_STEP_MS));
        btnForward.setOnClickListener(v -> seekBy(SEEK_STEP_MS));
        btnSkipIntro.setOnClickListener(v -> {
            resumeGuardMs = -1;
            if (player != null && recapShowing && recapInterval != null) {
                player.seekTo(Math.max(0, recapInterval.endMs));
            } else if (player != null && introInterval != null) {
                player.seekTo(Math.max(0, introInterval.endMs));
            }
            btnSkipIntro.setVisibility(View.GONE);
        });
        btnSkipOutro.setOnClickListener(v -> {
            resumeGuardMs = -1;
            if (player != null && outroInterval != null) {
                player.seekTo(Math.max(0, outroInterval.endMs));
            }
            btnSkipOutro.setVisibility(View.GONE);
        });
        btnWatchCredits.setOnClickListener(v -> {
            postPlayDismissed = true;
            hidePostPlay();
        });
        btnNextEpisode.setOnClickListener(v -> triggerNextEpisode());
        btnSpeed.setOnClickListener(v -> highlightAction(v, () -> showSpeedPanel()));
        btnLock.setOnClickListener(v -> highlightAction(v, () -> lockScreen()));
        btnUnlock.setOnClickListener(v -> unlockScreen());
        btnAudioSubs.setOnClickListener(v -> highlightAction(v, () -> showAudioSubtitlesMenu(v)));
        btnEpisodes.setOnClickListener(v -> highlightAction(v, () -> showEpisodeMenu(v)));
        btnNextEp.setOnClickListener(v -> highlightAction(v, () -> triggerNextEpisode()));
        btnRetry.setOnClickListener(v -> retryPlayback());
        if (btnAspectRatio != null) btnAspectRatio.setOnClickListener(v -> toggleAspectRatio());
        if (btnEnhance != null) {
            btnEnhance.setOnClickListener(this::showEnhanceMenu);
            // Long-press: instant before/after, settings stay as they are.
            btnEnhance.setOnLongClickListener(v -> {
                boolean off = !VideoEnhance.isBypassed();
                VideoEnhance.setBypass(off);
                android.widget.Toast.makeText(this, off
                        ? "Enhancement off - long-press Enhance to turn it back on"
                        : "Enhancement on", android.widget.Toast.LENGTH_SHORT).show();
                postEnhanceRebuild();
                return true;
            });
        }
        registerEnhanceThermalGuard();
        if (btnPip != null) {
            btnPip.setVisibility(pipSupported() ? View.VISIBLE : View.GONE);
            btnPip.setOnClickListener(v -> enterPip());
        }
        if (btnQuality != null) btnQuality.setOnClickListener(this::showQualityMenu);
        styleQualityButton();

        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                if (fromUser && player != null && player.getDuration() > 0) {
                    long target = (long) ((progress / 1000.0) * player.getDuration());
                    textRemainingTime.setText(timeLabel(target, player.getDuration()));
                    updateScrub(progress, target);
                }
            }

            @Override
            public void onStartTrackingTouch(SeekBar sb) {
                userSeeking = true;
                showControls();
                handler.removeCallbacks(hideControlsRunnable);
                startScrub();
            }

            @Override
            public void onStopTrackingTouch(SeekBar sb) {
                endScrub(sb.getProgress());
                userSeeking = false;
                scheduleAutoHide();
            }
        });
    }

    // ---- Scrubbing ---------------------------------------------------------
    //
    // While the seek bar is dragged the video seeks along (to the nearest
    // keyframe, throttled), so the picture behind the thumb is the frame you
    // would land on; a bubble shows the time. Playback is paused meanwhile
    // and resumes, exactly positioned, on release.

    private void startScrub() {
        if (player == null || player.getDuration() <= 0) return;
        scrubWasPlaying = player.getPlayWhenReady();
        player.setPlayWhenReady(false);
        player.setSeekParameters(SeekParameters.CLOSEST_SYNC);
        seekPreviewContainer.animate().cancel();
        seekPreviewContainer.setAlpha(0f);
        seekPreviewContainer.setVisibility(View.VISIBLE);
        // Frame source: the stream's thumbnail sprites when it has them,
        // otherwise a small muted second player that decodes the frame.
        handler.removeCallbacks(releasePreviewRunnable);
        if (sprites == null) ensurePreviewPlayer();
        boolean showFrame = sprites != null || previewPlayer != null;
        seekPreviewCard.setVisibility(showFrame ? View.VISIBLE : View.GONE);
        seekPreviewVideo.setVisibility(sprites == null && previewPlayer != null ? View.VISIBLE : View.GONE);
        float aspect = sprites != null ? sprites.aspect() : 0f;
        if (aspect <= 0) {
            androidx.media3.common.VideoSize vs = player.getVideoSize();
            aspect = vs.width > 0 && vs.height > 0 ? (float) vs.width / vs.height : 16f / 9f;
        }
        aspect = Math.max(1f, Math.min(2.4f, aspect));
        android.view.ViewGroup.LayoutParams lp = seekPreviewCard.getLayoutParams();
        lp.height = Math.round(lp.width / aspect);
        seekPreviewCard.setLayoutParams(lp);
        seekPreviewImage.setImageDrawable(null);
        long target = (long) ((seekBar.getProgress() / 1000.0) * player.getDuration());
        updateScrub(seekBar.getProgress(), target);
        seekPreviewContainer.animate().alpha(1f).setDuration(100).start();
    }

    private void updateScrub(int progress, long targetMs) {
        if (seekPreviewContainer.getVisibility() != View.VISIBLE) return;
        seekPreviewTime.setText(formatTime(Math.max(targetMs, 0)));
        showSpriteFrame(targetMs);

        // Follow the thumb, kept on screen.
        int[] seekLoc = new int[2];
        int[] rootLoc = new int[2];
        View root = findViewById(R.id.root_container);
        seekBar.getLocationInWindow(seekLoc);
        root.getLocationInWindow(rootLoc);
        int trackWidth = seekBar.getWidth() - seekBar.getPaddingLeft() - seekBar.getPaddingRight();
        float thumbX = seekLoc[0] - rootLoc[0] + seekBar.getPaddingLeft() + trackWidth * (progress / 1000f);
        int width = dp(168); // fixed (see the layout): the popup never changes size while it follows the thumb
        float x = Math.max(dp(8), Math.min(root.getWidth() - width - dp(8), thumbX - width / 2f));
        seekPreviewContainer.setTranslationX(x);

        scrubTargetMs = targetMs;
        if (sprites == null && previewPlayer != null) {
            // Frames come from the preview player's cache of thumbnails; the
            // main video stays put until the finger lifts.
            previewWantedBucket = bucketOf(targetMs);
            showPreviewFrameFor(previewWantedBucket);
            pumpPreviewSeek();
        } else if (player != null && !scrubSeekQueued) {
            scrubSeekQueued = true;
            handler.postDelayed(scrubSeekRunnable, SCRUB_SEEK_INTERVAL_MS);
        }
    }

    // The thumbnail for the scrub position (when the stream has sprites);
    // if its sheet is still downloading, it appears the moment it arrives.
    private void showSpriteFrame(long targetMs) {
        if (sprites == null) return;
        android.graphics.Bitmap frame = sprites.frameAt(targetMs,
                () -> handler.post(() -> {
                    if (userSeeking && scrubTargetMs >= 0) showSpriteFrame(scrubTargetMs);
                }));
        if (frame != null) seekPreviewImage.setImageBitmap(frame);
    }

    // Seeks are coalesced: while the finger moves quickly only the latest
    // target is decoded, instead of queueing a seek per pixel.
    private final Runnable scrubSeekRunnable = new Runnable() {
        @Override
        public void run() {
            scrubSeekQueued = false;
            if (player != null && scrubTargetMs >= 0) player.seekTo(scrubTargetMs);
        }
    };

    // ---- Scrub preview player ----------------------------------------------
    //
    // For streams without thumbnail sprites: a second, muted ExoPlayer on the
    // same stream (lowest rendition) that decodes frames for the seek bar.
    //
    // Seeking a streaming player on every finger move is slow and flickers, so:
    //  - the preview player is warmed up as soon as the controls show, so the
    //    first drag does not wait for the manifest and first segment;
    //  - positions are snapped to buckets (5 s offline, 10 s online) and only
    //    ONE seek is in flight at a time; when it finishes the next wanted
    //    bucket is requested;
    //  - every decoded frame is captured into a small bitmap cache. The popup
    //    always shows a picture instantly: the exact bucket if it is cached,
    //    else the nearest cached one, else the previous frame - never blank.

    private static final int PREVIEW_THUMB_W = 192;
    private static final int PREVIEW_THUMB_H = 108;
    private ExoPlayer previewPlayer;
    private MediaItem previewMediaItem;
    private androidx.media3.exoplayer.source.MediaSource.Factory previewSourceFactory;
    private final android.util.LruCache<Integer, android.graphics.Bitmap> previewThumbs = new android.util.LruCache<>(90);
    private final java.util.Set<Integer> previewFailedBuckets = new java.util.HashSet<>();
    private long previewBucketMs = 10_000;
    private int previewWantedBucket = -1;
    private int previewInFlightBucket = -1;
    private final Runnable releasePreviewRunnable = this::releasePreviewPlayer;
    private final Runnable previewTimeoutRunnable = () -> {
        // A seek that never produced a frame: don't ask for that spot again.
        if (previewInFlightBucket >= 0) previewFailedBuckets.add(previewInFlightBucket);
        previewInFlightBucket = -1;
        pumpPreviewSeek();
    };

    private int bucketOf(long ms) {
        return (int) (Math.max(0L, ms) / previewBucketMs);
    }

    private void ensurePreviewPlayer() {
        if (previewPlayer != null || previewMediaItem == null || previewSourceFactory == null || player == null) return;
        try {
            DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                    .setBufferDurationsMs(2000, 6000, 500, 1000)
                    .build();
            DefaultTrackSelector.Parameters.Builder pb = DefaultTrackSelector.Parameters.getDefaults(this).buildUpon();
            pb.setMaxVideoSize(426, 240);
            pb.setForceLowestBitrate(true);
            pb.setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true);
            pb.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
            ExoPlayer preview = new ExoPlayer.Builder(this)
                    .setMediaSourceFactory(previewSourceFactory)
                    .setLoadControl(loadControl)
                    .setTrackSelector(new DefaultTrackSelector(this, pb.build()))
                    .build();
            preview.setVolume(0f);
            preview.setSeekParameters(SeekParameters.CLOSEST_SYNC);
            preview.setVideoTextureView(seekPreviewVideo);
            preview.addListener(new Player.Listener() {
                // Fires for the first frame after every seek (the renderer
                // resets its "first frame" state when the position is reset).
                @Override
                public void onRenderedFirstFrame() {
                    onPreviewFrameRendered();
                }

                @Override
                public void onPlayerError(androidx.media3.common.PlaybackException error) {
                    // Without a preview the scrub falls back to moving the main video.
                    Log.w("ExoPlayerActivity", "scrub preview failed", error);
                    handler.post(ExoPlayerActivity.this::releasePreviewPlayer);
                }
            });
            preview.setMediaItem(previewMediaItem, Math.max(0L, player.getCurrentPosition()));
            preview.setPlayWhenReady(false);
            preview.prepare();
            previewPlayer = preview;
            previewBucketMs = offlinePlayback ? 5_000 : 10_000;
        } catch (RuntimeException e) {
            Log.w("ExoPlayerActivity", "scrub preview unavailable", e);
            releasePreviewPlayer();
        }
    }

    // Requests the bucket the finger is on, unless one is already being
    // decoded (it chains to the newest wanted bucket when it completes).
    private void pumpPreviewSeek() {
        if (previewPlayer == null || previewInFlightBucket >= 0 || previewWantedBucket < 0) return;
        int bucket = previewWantedBucket;
        if (previewThumbs.get(bucket) != null || previewFailedBuckets.contains(bucket)) return;
        previewInFlightBucket = bucket;
        previewPlayer.seekTo(bucket * previewBucketMs + previewBucketMs / 2);
        handler.removeCallbacks(previewTimeoutRunnable);
        handler.postDelayed(previewTimeoutRunnable, 3000);
    }

    // A frame of the in-flight seek reached the surface: keep it.
    private void onPreviewFrameRendered() {
        final int bucket = previewInFlightBucket;
        if (bucket < 0) return;
        // The surface shows the frame a moment after it is released.
        handler.postDelayed(() -> {
            if (previewPlayer == null || previewInFlightBucket != bucket) return;
            android.graphics.Bitmap bmp = seekPreviewVideo.isAvailable()
                    ? seekPreviewVideo.getBitmap(PREVIEW_THUMB_W, PREVIEW_THUMB_H) : null;
            handler.removeCallbacks(previewTimeoutRunnable);
            previewInFlightBucket = -1;
            if (bmp != null) {
                previewThumbs.put(bucket, bmp);
                if (userSeeking && previewWantedBucket >= 0) showPreviewFrameFor(previewWantedBucket);
            } else {
                previewFailedBuckets.add(bucket);
            }
            pumpPreviewSeek();
        }, 60);
    }

    private void showPreviewFrameFor(int bucket) {
        android.graphics.Bitmap b = previewThumbs.get(bucket);
        for (int d = 1; b == null && d <= 8; d++) {
            b = previewThumbs.get(bucket - d);
            if (b == null) b = previewThumbs.get(bucket + d);
        }
        if (b != null) seekPreviewImage.setImageBitmap(b);
    }

    private void releasePreviewPlayer() {
        handler.removeCallbacks(releasePreviewRunnable);
        handler.removeCallbacks(previewTimeoutRunnable);
        previewInFlightBucket = -1;
        if (previewPlayer != null) {
            previewPlayer.release();
            previewPlayer = null;
        }
    }

    private void clearPreviewFrames() {
        previewThumbs.evictAll();
        previewFailedBuckets.clear();
        previewWantedBucket = -1;
    }

    private void endScrub(int progress) {
        resumeGuardMs = -1;
        handler.removeCallbacks(scrubSeekRunnable);
        scrubSeekQueued = false;
        if (player != null && player.getDuration() > 0) {
            long target = (long) ((progress / 1000.0) * player.getDuration());
            player.setSeekParameters(SeekParameters.EXACT);
            player.seekTo(target);
            lastKnownPositionMs = target;
            if (scrubWasPlaying) player.setPlayWhenReady(true);
        }
        scrubTargetMs = -1;
        // Kept briefly for a quick second drag, then its decoder is freed.
        previewWantedBucket = -1;
        if (previewPlayer != null) {
            handler.removeCallbacks(releasePreviewRunnable);
            handler.postDelayed(releasePreviewRunnable, 30_000);
        }
        seekPreviewContainer.animate().cancel();
        seekPreviewContainer.animate().alpha(0f).setDuration(140)
                .withEndAction(() -> seekPreviewContainer.setVisibility(View.GONE))
                .start();
    }

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    // Full-screen, near-black Netflix panel with a close "X" in the top-right
    // corner. The caller fills `content`; the returned dialog is already
    // showing.
    // Floating card over the video (Speed, Audio & Subtitles, Quality): a dark translucent rounded
    // card with a hairline rim, centred, with the video still visible around it. [compact] cards
    // (Speed) are only as tall as their content; the others take most of the height for their lists.
    private Dialog showPanel(View content, boolean compact) {
        // A window can't be added while the player is closing (BadTokenException).
        if (isFinishing() || isDestroyed()) return null;
        Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.argb(230, 20, 20, 20));
        bg.setCornerRadius(dp(16));
        bg.setStroke(Math.max(1, dp(1)), Color.argb(60, 255, 255, 255));
        root.setBackground(bg);
        root.setPadding(dp(24), dp(16), dp(16), dp(compact ? 24 : 12));

        root.addView(content, new android.widget.FrameLayout.LayoutParams(
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                compact ? android.widget.FrameLayout.LayoutParams.WRAP_CONTENT : android.widget.FrameLayout.LayoutParams.MATCH_PARENT));

        ImageView close = new ImageView(this);
        close.setImageResource(R.drawable.ic_close);
        close.setPadding(dp(8), dp(8), dp(8), dp(8));
        close.setContentDescription("Close");
        close.setOnClickListener(v -> dialog.dismiss());
        root.addView(close, new android.widget.FrameLayout.LayoutParams(dp(40), dp(40), Gravity.TOP | Gravity.END));

        dialog.setContentView(root);
        dialog.setCanceledOnTouchOutside(true);
        Window window = dialog.getWindow();
        if (window != null) {
            int screenW = getResources().getDisplayMetrics().widthPixels;
            int screenH = getResources().getDisplayMetrics().heightPixels;
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.setLayout(Math.min(dp(compact ? 640 : 760), Math.round(screenW * 0.86f)),
                    compact ? WindowManager.LayoutParams.WRAP_CONTENT : Math.round(screenH * 0.8f));
            window.setGravity(Gravity.CENTER);
            window.setDimAmount(0.45f);
            // Show without taking focus first so the system bars don't pop
            // back in over the immersive player.
            window.setFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
            window.getDecorView().setSystemUiVisibility(getWindow().getDecorView().getSystemUiVisibility());
        }
        handler.removeCallbacks(hideControlsRunnable);
        panelOpen = true;
        openPanel = dialog;
        dialog.setOnDismissListener(d -> {
            panelOpen = false;
            if (openPanel == dialog) openPanel = null;
            clearActiveAction();
            scheduleAutoHide();
        });
        dialog.show();
        if (window != null) window.clearFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
        return dialog;
    }

    // One selectable column ("Audio", "Subtitles", "Video Quality"): white
    // bold + checkmark for the active row, grey for the rest. Picking a row
    // runs its action and moves the checkmark there.
    private View buildOptionColumn(String title, java.util.List<MenuRow> rows) {
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);

        TextView header = new TextView(this);
        header.setText(title);
        header.setTextColor(Color.WHITE);
        header.setTextSize(18);
        header.setTypeface(header.getTypeface(), android.graphics.Typeface.BOLD);
        header.setPadding(0, 0, 0, dp(12));
        column.addView(header);

        java.util.List<ImageView> checks = new java.util.ArrayList<>();
        java.util.List<TextView> labels = new java.util.ArrayList<>();
        for (int i = 0; i < rows.size(); i++) {
            MenuRow row = rows.get(i);
            LinearLayout rowView = new LinearLayout(this);
            rowView.setOrientation(LinearLayout.HORIZONTAL);
            rowView.setGravity(Gravity.CENTER_VERTICAL);
            rowView.setPadding(0, dp(9), dp(8), dp(9));
            rowView.setClickable(true);

            ImageView check = new ImageView(this);
            check.setImageResource(R.drawable.ic_check);
            check.setVisibility(row.selected ? View.VISIBLE : View.INVISIBLE);
            LinearLayout.LayoutParams checkParams = new LinearLayout.LayoutParams(dp(20), dp(20));
            checkParams.setMarginEnd(dp(8));
            rowView.addView(check, checkParams);

            TextView label = new TextView(this);
            label.setText(row.label);
            label.setTextSize(15);
            styleOptionLabel(label, row.selected);
            rowView.addView(label);

            checks.add(check);
            labels.add(label);
            final int index = i;
            rowView.setOnClickListener(v -> {
                for (int j = 0; j < checks.size(); j++) {
                    checks.get(j).setVisibility(j == index ? View.VISIBLE : View.INVISIBLE);
                    styleOptionLabel(labels.get(j), j == index);
                }
                row.onSelect.run();
            });
            column.addView(rowView);
        }

        android.widget.ScrollView scroll = new android.widget.ScrollView(this);
        scroll.addView(column);
        return scroll;
    }

    private void styleOptionLabel(TextView label, boolean selected) {
        label.setTextColor(selected ? Color.WHITE : Color.parseColor("#A3A3A3"));
        label.setTypeface(null, selected ? android.graphics.Typeface.BOLD : android.graphics.Typeface.NORMAL);
    }

    // Netflix's "Audio & Subtitles" screen: side-by-side columns. Audio is
    // the sub/dub choice (re-resolved by JS), Subtitles lists "Off" plus
    // every track this stream really has, and a Video Quality column
    // appears only when there's a genuine choice of renditions.
    private void showAudioSubtitlesMenu(View anchor) {
        LinearLayout columns = new LinearLayout(this);
        columns.setOrientation(LinearLayout.HORIZONTAL);
        columns.setPadding(0, dp(8), dp(40), 0);
        final Dialog[] dialogRef = new Dialog[1];

        java.util.List<MenuRow> audioRows = new java.util.ArrayList<>();
        boolean isSub = "sub".equals(currentMode);
        // Switching audio re-resolves the stream in JS and closes the player.
        audioRows.add(new MenuRow("Japanese [Original]", isSub, () -> {
            if (isSub) return;
            if (dialogRef[0] != null) dialogRef[0].dismiss();
            requestModeSwitch();
        }));
        if (hasDub || !isSub) {
            audioRows.add(new MenuRow("English (Dub)", !isSub, () -> {
                if (!isSub) return;
                if (dialogRef[0] != null) dialogRef[0].dismiss();
                requestModeSwitch();
            }));
        }
        columns.addView(buildOptionColumn("Audio", audioRows), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f));

        java.util.List<MenuRow> subtitleRows = new java.util.ArrayList<>();
        subtitleRows.add(new MenuRow("Off", currentSubtitleLabel == null, () -> selectSubtitle(null)));
        // The tracks the player really reports win; the labels from the
        // stream's own list are only used before it has reported any.
        java.util.List<String> menuLabels = new java.util.ArrayList<>();
        for (TextTrackOption option : textTracks) menuLabels.add(option.label);
        if (menuLabels.isEmpty()) menuLabels.addAll(subtitleLabels);
        for (String label : menuLabels) {
            subtitleRows.add(new MenuRow(label, label.equals(currentSubtitleLabel), () -> selectSubtitle(label)));
        }
        columns.addView(buildOptionColumn("Subtitles", subtitleRows), new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f));

        dialogRef[0] = showPanel(columns, false);
    }

    private static final String[] ASPECT_RATIO_KEYS = new String[]{"fit", "crop", "fill"};

    // ---- Video enhancement (GPU shaders, see VideoEnhance) ----------------------------------------

    private void updateEnhanceViewMetrics() {
        int w = playerView != null ? playerView.getWidth() : 0;
        int h = playerView != null ? playerView.getHeight() : 0;
        if (w <= 0 || h <= 0) {
            android.util.DisplayMetrics m = getResources().getDisplayMetrics();
            w = Math.max(m.widthPixels, m.heightPixels);
            h = Math.min(m.widthPixels, m.heightPixels);
        }
        enhanceLive.viewW = w;
        enhanceLive.viewH = h;
        enhanceLive.viewAspect = w / (float) h;
        if (!inPip()) enhanceLive.fullAspect = enhanceLive.viewAspect;
    }

    // Attaches the shader chain to the player that was just built (before prepare()). Any failure
    // here just means no effects: playback itself must never depend on them.
    private void applyVideoEffects() {
        enhanceEffectsOn = false;
        enhanceAmbientOn = false;
        if (enhanceAudio != null) enhanceAudio.release();
        enhanceAudio = null;
        if (player != null) {
            try {
                final VideoEnhance.AudioFx audioFx = new VideoEnhance.AudioFx(VideoEnhance.getAudio(this, animeTitle), VideoEnhance.getSpatial(this, animeTitle));
                if (audioFx.wanted()) {
                    enhanceAudio = audioFx;
                    player.addListener(new Player.Listener() {
                        @Override
                        public void onAudioSessionIdChanged(int audioSessionId) {
                            audioFx.attach(audioSessionId);
                        }
                    });
                    audioFx.attach(player.getAudioSessionId());
                }
            } catch (Throwable t) {
                Log.w(TAG, "Audio enhancement unavailable", t);
            }
            try {
                updateEnhanceViewMetrics();
                java.util.List<androidx.media3.common.Effect> effects =
                        VideoEnhance.buildEffects(this, ENHANCE_ANIME_APP, enhanceLive, animeTitle);
                if (!effects.isEmpty()) {
                    player.setVideoEffects(effects);
                    enhanceEffectsOn = true;
                    enhanceAmbientOn = VideoEnhance.ambientActive(this, animeTitle);
                }
            } catch (Throwable t) {
                Log.w(TAG, "Video effects unavailable", t);
                enhanceEffectsOn = false;
                enhanceAmbientOn = false;
            }
        }
        try {
            if (enhanceTuner != null) enhanceTuner.release();
            enhanceTuner = null;
            if (player != null) {
                enhanceTuner = new PlaybackTuner(player, handler, enhanceLive);
                if (enhanceStats == null) {
                    enhanceStats = new PlaybackTuner.StatsBadge(this, (android.view.ViewGroup) findViewById(R.id.root_container));
                }
                enhanceStats.attach(player, () -> streamHost() + "\n" + VideoEnhance.statusLine(this, animeTitle, enhanceLive));
                enhanceStats.setEnabled(VideoEnhance.getStats(this));
            }
        } catch (Throwable t) {
            Log.w(TAG, "Playback tuner unavailable", t);
        }
        applyAspectMode(false);
    }

    private String streamHost() {
        try {
            String h = android.net.Uri.parse(pendingVideoUrl).getHost();
            return h != null ? h : "?";
        } catch (Exception e) {
            return "?";
        }
    }

    // Fit / Crop / Fill. With the ambient fill the shader lays the picture out inside a frame shaped
    // like the screen, so the PlayerView just stretches that frame to its size.
    private void applyAspectMode(boolean userChanged) {
        enhanceLive.fitMode = aspectRatioMode;
        if (playerView != null) {
            playerView.setResizeMode(enhanceAmbientOn
                    ? androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FILL
                    : ASPECT_RATIO_MODES[aspectRatioMode]);
        }
        // A paused frame is only redrawn by the shader when a frame is rendered again.
        if (userChanged && enhanceAmbientOn && player != null && !player.isPlaying()
                && player.getPlaybackState() == Player.STATE_READY) {
            player.seekTo(player.getCurrentPosition());
        }
    }

    private void rebuildPlayerForEnhance() {
        if (player == null || pendingVideoUrl == null || isFinishing() || isDestroyed()) return;
        long resumeAt = Math.max(player.getCurrentPosition(), 0);
        boolean wasPlaying = player.getPlayWhenReady();
        player.release();
        player = null;
        initializePlayer(pendingVideoUrl, pendingReferer, pendingSubtitlesJson, resumeAt, wasPlaying);
    }

    // Changing a setting rebuilds the player in place (same position, same play state), debounced so
    // tapping through the options costs one rebuild.
    private void scheduleEnhanceRebuild() {
        VideoEnhance.setBypass(false);   // picking an option means "use it"
        postEnhanceRebuild();
    }

    private void postEnhanceRebuild() {
        handler.removeCallbacks(enhanceRebuildRunnable);
        handler.postDelayed(enhanceRebuildRunnable, 450);
    }

    // A hot phone throttles the GPU and the video starts to stutter: past "severe" the effects pause
    // by themselves (long-press Enhance or pick an option to bring them back).
    private Object enhanceThermalListener;

    private void registerEnhanceThermalGuard() {
        if (android.os.Build.VERSION.SDK_INT < 29 || enhanceThermalListener != null) return;
        try {
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            android.os.PowerManager.OnThermalStatusChangedListener l = status -> {
                if (status >= android.os.PowerManager.THERMAL_STATUS_SEVERE && enhanceEffectsOn && !VideoEnhance.isBypassed()) {
                    VideoEnhance.setBypass(true);
                    handler.post(() -> {
                        android.widget.Toast.makeText(this, "Phone is hot - video enhancement paused",
                                android.widget.Toast.LENGTH_LONG).show();
                        postEnhanceRebuild();
                    });
                }
            };
            pm.addThermalStatusListener(getMainExecutor(), l);
            enhanceThermalListener = l;
        } catch (Throwable t) {
            Log.w(TAG, "Thermal guard unavailable", t);
        }
    }

    private void unregisterEnhanceThermalGuard() {
        if (android.os.Build.VERSION.SDK_INT < 29 || enhanceThermalListener == null) return;
        try {
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) pm.removeThermalStatusListener((android.os.PowerManager.OnThermalStatusChangedListener) enhanceThermalListener);
        } catch (Throwable ignored) { }
        enhanceThermalListener = null;
    }

    private void applySubtitleLook() {
        VideoEnhance.applySubtitleStyle(this, playerView != null ? playerView.getSubtitleView() : null);
        if (syncSubtitleView != null) VideoEnhance.applySubtitleStyle(this, syncSubtitleView);
    }

    private View buildEnhanceTab(int tab) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(0, dp(4), dp(40), 0);
        LinearLayout.LayoutParams weight = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f);
        if (tab == 0) {
            int sharpen = VideoEnhance.getSharpen(this, animeTitle);
            java.util.List<MenuRow> sharp = new java.util.ArrayList<>();
            sharp.add(new MenuRow("On (automatic)", sharpen != VideoEnhance.SHARP_OFF, () -> {
                VideoEnhance.setSharpen(this, animeTitle, VideoEnhance.SHARP_AUTO);
                scheduleEnhanceRebuild();
            }));
            sharp.add(new MenuRow("Off", sharpen == VideoEnhance.SHARP_OFF, () -> {
                VideoEnhance.setSharpen(this, animeTitle, VideoEnhance.SHARP_OFF);
                scheduleEnhanceRebuild();
            }));
            row.addView(buildOptionColumn("Sharpening", sharp), weight);

            boolean ambient = VideoEnhance.getAmbient(this, animeTitle);
            java.util.List<MenuRow> fill = new java.util.ArrayList<>();
            fill.add(new MenuRow("Glow", ambient, () -> {
                VideoEnhance.setAmbient(this, animeTitle, true);
                scheduleEnhanceRebuild();
            }));
            fill.add(new MenuRow("Black", !ambient, () -> {
                VideoEnhance.setAmbient(this, animeTitle, false);
                scheduleEnhanceRebuild();
            }));
            row.addView(buildOptionColumn("Side bars", fill), weight);

            boolean vivid = VideoEnhance.getVivid(this, animeTitle);
            java.util.List<MenuRow> colour = new java.util.ArrayList<>();
            colour.add(new MenuRow("Natural", !vivid, () -> {
                VideoEnhance.setVivid(this, animeTitle, false);
                scheduleEnhanceRebuild();
            }));
            colour.add(new MenuRow("Vivid", vivid, () -> {
                VideoEnhance.setVivid(this, animeTitle, true);
                scheduleEnhanceRebuild();
            }));
            row.addView(buildOptionColumn("Colour", colour), weight);
        } else if (tab == 1) {
            int audio = VideoEnhance.getAudio(this, animeTitle);
            String[] names = {"Normal", "Boost", "Night", "Dialogue"};
            java.util.List<MenuRow> audioRows = new java.util.ArrayList<>();
            for (int i = 0; i < names.length; i++) {
                final int mode = i;
                audioRows.add(new MenuRow(names[i], audio == mode, () -> {
                    VideoEnhance.setAudio(this, animeTitle, mode);
                    scheduleEnhanceRebuild();
                }));
            }
            row.addView(buildOptionColumn("Audio", audioRows), weight);

            boolean spatial = VideoEnhance.getSpatial(this, animeTitle);
            java.util.List<MenuRow> spatialRows = new java.util.ArrayList<>();
            spatialRows.add(new MenuRow("Off", !spatial, () -> {
                VideoEnhance.setSpatial(this, animeTitle, false);
                scheduleEnhanceRebuild();
            }));
            spatialRows.add(new MenuRow("Surround", spatial, () -> {
                VideoEnhance.setSpatial(this, animeTitle, true);
                scheduleEnhanceRebuild();
            }));
            row.addView(buildOptionColumn("Spatial", spatialRows), weight);

            // Wireless audio usually lags the picture; the fix is remembered per output (earbuds, wired, speaker).
            int offset = AudioSync.getOffsetMs(this);
            java.util.List<MenuRow> syncRows = new java.util.ArrayList<>();
            for (int step : AudioSync.STEPS_MS) {
                String label = step == 0 ? "In sync" : (step > 0 ? "+" : "") + step + " ms";
                syncRows.add(new MenuRow(label, offset == step, () -> {
                    AudioSync.setOffsetMs(this, step);
                    if (enhanceDelay != null) enhanceDelay.setOffsetMs(step);
                }));
            }
            row.addView(buildOptionColumn("Sync (" + AudioSync.route(this) + ")", syncRows), weight);
        } else if (tab == 2) {
            String[] sizes = {"Small", "Medium", "Large"};
            java.util.List<MenuRow> sizeRows = new java.util.ArrayList<>();
            for (int i = 0; i < sizes.length; i++) {
                final int v = i;
                sizeRows.add(new MenuRow(sizes[i], VideoEnhance.getSubSize(this) == v, () -> {
                    VideoEnhance.setSubSize(this, v);
                    applySubtitleLook();
                }));
            }
            row.addView(buildOptionColumn("Size", sizeRows), weight);

            String[] styles = {"Outline", "Box", "Shadow"};
            java.util.List<MenuRow> styleRows = new java.util.ArrayList<>();
            for (int i = 0; i < styles.length; i++) {
                final int v = i;
                styleRows.add(new MenuRow(styles[i], VideoEnhance.getSubStyle(this) == v, () -> {
                    VideoEnhance.setSubStyle(this, v);
                    applySubtitleLook();
                }));
            }
            row.addView(buildOptionColumn("Style", styleRows), weight);

            String[] positions = {"Low", "Normal", "High"};
            java.util.List<MenuRow> posRows = new java.util.ArrayList<>();
            for (int i = 0; i < positions.length; i++) {
                final int v = i;
                posRows.add(new MenuRow(positions[i], VideoEnhance.getSubPos(this) == v, () -> {
                    VideoEnhance.setSubPos(this, v);
                    applySubtitleLook();
                }));
            }
            row.addView(buildOptionColumn("Position", posRows), weight);

            // Subtitle timing, remembered per show: positive values show the text later.
            long[] shifts = {-1000, -500, -250, 0, 250, 500, 1000};
            java.util.List<MenuRow> timing = new java.util.ArrayList<>();
            for (long shift : shifts) {
                String label = shift == 0 ? "In sync" : (shift > 0 ? "+" : "") + (shift / 1000f) + " s";
                timing.add(new MenuRow(label, subtitleOffsetMs == shift, () -> {
                    subtitleOffsetMs = shift;
                    VideoEnhance.setSubOffset(this, animeTitle, shift);
                    updateSubtitleSync();
                }));
            }
            row.addView(buildOptionColumn("Timing", timing), weight);
        } else {
            boolean stats = VideoEnhance.getStats(this);
            java.util.List<MenuRow> statRows = new java.util.ArrayList<>();
            statRows.add(new MenuRow("Off", !stats, () -> {
                VideoEnhance.setStats(this, false);
                if (enhanceStats != null) enhanceStats.setEnabled(false);
            }));
            statRows.add(new MenuRow("On", stats, () -> {
                VideoEnhance.setStats(this, true);
                if (enhanceStats != null) enhanceStats.setEnabled(true);
            }));
            row.addView(buildOptionColumn("Stats overlay", statRows), weight);

            TextView info = new TextView(this);
            info.setText("Tip: long-press Enhance for an instant before / after.\n\n"
                    + VideoEnhance.diagnostics(this, ENHANCE_ANIME_APP, animeTitle).replace(" ", "\n"));
            info.setTextColor(Color.parseColor("#A3A3A3"));
            info.setTextSize(12);
            android.widget.ScrollView scroll = new android.widget.ScrollView(this);
            scroll.addView(info);
            row.addView(scroll, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 2f));
        }
        return row;
    }

    private void showEnhanceMenu(View anchor) {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setPadding(0, dp(2), dp(48), dp(6));
        final android.widget.FrameLayout body = new android.widget.FrameLayout(this);
        final String[] names = {"Picture", "Sound", "Subtitles", "Info"};
        final TextView[] tabViews = new TextView[names.length];
        final Runnable[] show = new Runnable[1];
        show[0] = () -> {
            body.removeAllViews();
            for (int i = 0; i < tabViews.length; i++) {
                boolean active = i == enhanceTab;
                tabViews[i].setTextColor(active ? Color.WHITE : Color.parseColor("#A3A3A3"));
                tabViews[i].setTypeface(null, active ? android.graphics.Typeface.BOLD : android.graphics.Typeface.NORMAL);
            }
            body.addView(buildEnhanceTab(enhanceTab), new android.widget.FrameLayout.LayoutParams(
                    android.widget.FrameLayout.LayoutParams.MATCH_PARENT, android.widget.FrameLayout.LayoutParams.MATCH_PARENT));
        };
        for (int i = 0; i < names.length; i++) {
            final int index = i;
            TextView tab = new TextView(this);
            tab.setText(names[i]);
            tab.setTextSize(16);
            tab.setPadding(0, dp(6), dp(22), dp(6));
            tab.setOnClickListener(v -> {
                enhanceTab = index;
                show[0].run();
            });
            tabViews[i] = tab;
            tabs.addView(tab);
        }
        root.addView(tabs);
        root.addView(body, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        show[0].run();
        showPanel(root, false);
    }

    private void toggleAspectRatio() {
        aspectRatioMode = (aspectRatioMode + 1) % 3;
        applyAspectMode(true);
        if (btnAspectRatio != null) {
            btnAspectRatio.setText(ASPECT_RATIO_LABELS[aspectRatioMode]);
        }
        ExoPlayerPlugin.notifyAspectRatioChanged(ASPECT_RATIO_KEYS[aspectRatioMode]);
    }

    // The quality button carries the quality icon beside its label ("Auto", "1080p").
    private void styleQualityButton() {
        if (btnQuality == null) return;
        android.graphics.drawable.Drawable icon = getDrawable(R.drawable.ic_quality);
        if (icon == null) return;
        icon = icon.mutate();
        icon.setTint(Color.WHITE);
        icon.setBounds(0, 0, dp(16), dp(16));
        btnQuality.setCompoundDrawablesRelative(icon, null, null, null);
        btnQuality.setCompoundDrawablePadding(dp(6));
    }

    private void updateQualityButtonText() {
        if (btnQuality == null) return;
        String label = "Auto";
        if (useAdaptiveQualityMenu) {
            if (currentVideoTrackIndex >= 0 && currentVideoTrackIndex < videoQualityOptions.size()) {
                label = videoQualityOptions.get(currentVideoTrackIndex).label;
            } else {
                label = "Auto";
            }
        } else if (currentQualityLabel != null && !currentQualityLabel.isEmpty()) {
            label = currentQualityLabel;
        }
        btnQuality.setText(label);
    }

    private void showQualityMenu(View anchor) {
        LinearLayout columns = new LinearLayout(this);
        columns.setOrientation(LinearLayout.HORIZONTAL);
        columns.setPadding(0, dp(8), dp(40), 0);
        columns.setGravity(Gravity.CENTER_HORIZONTAL);
        final Dialog[] dialogRef = new Dialog[1];

        java.util.List<MenuRow> qualityRows = new java.util.ArrayList<>();
        if (useAdaptiveQualityMenu && !videoQualityOptions.isEmpty()) {
            qualityRows.add(new MenuRow("Auto", currentVideoTrackIndex == -1, () -> {
                selectVideoQuality(-1);
                updateQualityButtonText();
                if (dialogRef[0] != null) dialogRef[0].dismiss();
            }));
            for (VideoQualityOption option : videoQualityOptions) {
                qualityRows.add(new MenuRow(option.label, option.trackIndex == currentVideoTrackIndex, () -> {
                    selectVideoQuality(option.trackIndex);
                    updateQualityButtonText();
                    if (dialogRef[0] != null) dialogRef[0].dismiss();
                }));
            }
        } else if (qualityOptions.size() > 1) {
            for (QualityOption option : qualityOptions) {
                qualityRows.add(new MenuRow(option.label, option.label.equals(currentQualityLabel), () -> {
                    if (dialogRef[0] != null) dialogRef[0].dismiss();
                    switchQuality(option);
                    updateQualityButtonText();
                }));
            }
        } else {
            String[] fallbackQualities = new String[]{"Auto", "1080p", "720p", "480p", "360p"};
            for (String q : fallbackQualities) {
                boolean active = q.equals(currentQualityLabel != null ? currentQualityLabel : "Auto");
                qualityRows.add(new MenuRow(q, active, () -> {
                    currentQualityLabel = q;
                    updateQualityButtonText();
                    ExoPlayerPlugin.notifyQualitySelected(q);
                    if (dialogRef[0] != null) dialogRef[0].dismiss();
                }));
            }
        }

        columns.addView(buildOptionColumn("Video Quality", qualityRows), new LinearLayout.LayoutParams(dp(220), LinearLayout.LayoutParams.MATCH_PARENT));
        dialogRef[0] = showPanel(columns, false);
    }

    // Netflix "Playback Speed": five stops on a line, the active one a big
    // white dot, applied instantly.
    private void showSpeedPanel() {
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER);

        TextView title = new TextView(this);
        title.setText("Playback Speed");
        title.setTextColor(Color.WHITE);
        title.setTextSize(20);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        content.addView(title);

        android.widget.FrameLayout track = new android.widget.FrameLayout(this);
        LinearLayout.LayoutParams trackParams = new LinearLayout.LayoutParams(Math.min(dp(560),
                getResources().getDisplayMetrics().widthPixels - dp(80)), LinearLayout.LayoutParams.WRAP_CONTENT);
        trackParams.topMargin = dp(32);
        content.addView(track, trackParams);

        // Rail through the dot centers (10% inset = half of one of the five stops).
        View rail = new View(this);
        rail.setBackgroundColor(Color.argb(128, 255, 255, 255));
        android.widget.FrameLayout.LayoutParams railParams =
                new android.widget.FrameLayout.LayoutParams(android.widget.FrameLayout.LayoutParams.MATCH_PARENT, dp(2));
        railParams.topMargin = dp(13);
        track.addView(rail, railParams);
        track.post(() -> {
            int inset = track.getWidth() / 10;
            android.widget.FrameLayout.LayoutParams lp = (android.widget.FrameLayout.LayoutParams) rail.getLayoutParams();
            lp.leftMargin = inset;
            lp.rightMargin = inset;
            rail.setLayoutParams(lp);
        });

        LinearLayout stops = new LinearLayout(this);
        stops.setOrientation(LinearLayout.HORIZONTAL);
        track.addView(stops, new android.widget.FrameLayout.LayoutParams(
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT, android.widget.FrameLayout.LayoutParams.WRAP_CONTENT));

        java.util.List<View> dots = new java.util.ArrayList<>();
        java.util.List<TextView> labels = new java.util.ArrayList<>();
        for (float speed : PLAYBACK_SPEEDS) {
            LinearLayout stop = new LinearLayout(this);
            stop.setOrientation(LinearLayout.VERTICAL);
            stop.setGravity(Gravity.CENTER_HORIZONTAL);
            stop.setClickable(true);

            android.widget.FrameLayout dotBox = new android.widget.FrameLayout(this);
            View dot = new View(this);
            dotBox.addView(dot, new android.widget.FrameLayout.LayoutParams(dp(12), dp(12), Gravity.CENTER));
            stop.addView(dotBox, new LinearLayout.LayoutParams(dp(28), dp(28)));

            TextView label = new TextView(this);
            label.setText(formatSpeed(speed) + (speed == 1f ? " (Normal)" : ""));
            label.setTextSize(13);
            label.setGravity(Gravity.CENTER);
            label.setPadding(0, dp(12), 0, 0);
            stop.addView(label);

            dots.add(dot);
            labels.add(label);
            stop.setOnClickListener(v -> {
                setPlaybackSpeed(speed);
                for (int i = 0; i < dots.size(); i++) styleSpeedStop(dots.get(i), labels.get(i), PLAYBACK_SPEEDS[i] == speed);
            });
            stops.addView(stop, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            styleSpeedStop(dot, label, speed == playbackSpeed);
        }

        showPanel(content, true);
    }

    private void styleSpeedStop(View dot, TextView label, boolean active) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(active ? Color.WHITE : Color.parseColor("#A3A3A3"));
        dot.setBackground(bg);
        int size = active ? dp(24) : dp(12);
        android.view.ViewGroup.LayoutParams lp = dot.getLayoutParams();
        lp.width = size;
        lp.height = size;
        dot.setLayoutParams(lp);
        label.setTextColor(active ? Color.WHITE : Color.parseColor("#A3A3A3"));
        label.setTypeface(null, active ? android.graphics.Typeface.BOLD : android.graphics.Typeface.NORMAL);
    }

    private static String formatSpeed(float speed) {
        return (speed == Math.round(speed) ? String.valueOf(Math.round(speed)) : String.valueOf(speed)) + "x";
    }

    private void setPlaybackSpeed(float speed) {
        playbackSpeed = speed;
        if (player != null) player.setPlaybackSpeed(speed);
        textSpeedLabel.setText("Speed (" + formatSpeed(speed) + ")");
    }

    // Netflix screen lock: hides every control and ignores gestures; a tap
    // only reveals the unlock button for a few seconds.
    private void lockScreen() {
        screenLocked = true;
        handler.removeCallbacks(hideControlsRunnable);
        setControlsVisible(false);
        postPlayContainer.setVisibility(View.GONE);
    }

    private void unlockScreen() {
        screenLocked = false;
        handler.removeCallbacks(hideUnlockRunnable);
        unlockContainer.setVisibility(View.GONE);
        postPlayContainer.setVisibility(View.VISIBLE);
        showControls();
    }

    private void flashUnlockButton() {
        unlockContainer.setVisibility(View.VISIBLE);
        handler.removeCallbacks(hideUnlockRunnable);
        handler.postDelayed(hideUnlockRunnable, UNLOCK_HINT_MS);
    }

    // Switching audio continues from the current position (sub and dub of
    // an episode are the same cut) instead of restarting the episode.
    // ---- switching streams without a gap -------------------------------------------------------

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final StreamHandover handover = new StreamHandover(handler);
    private final SwitchNotice switchNotice = new SwitchNotice(this, handler);
    // The audio ("sub" / "dub") asked for while the current one plays on, until its stream takes over.
    private String awaitedMode;
    private final Runnable awaitedModeTimeout = () -> endAwaitedMode(true);
    // Set only while a handover is being completed: the player initializePlayer() puts on screen.
    private StreamHandover.Standby adopted;
    private boolean completingHandover = false;
    private boolean handoverPlays = true; // the viewer had it playing, not paused, at that moment
    private Runnable handoverCommit;
    // The seek inside the new stream's buffer takes a moment; no spinner for that.
    private static final long SWAP_SETTLE_MS = 700;
    private long swappedAt = -SWAP_SETTLE_MS;
    private final Runnable lateSpinner = () -> {
        if (player != null && player.getPlaybackState() == Player.STATE_BUFFERING) bufferingSpinner.setVisibility(View.VISIBLE);
    };

    private static String modeName(String mode) {
        return "dub".equals(mode) ? "Dub" : "Sub";
    }

    /** Whether the stream on screen is good enough to keep playing while another one opens. */
    private boolean canHandOver() {
        if (player == null || awaitingStream || offlinePlayback || isFinishing()) return false;
        int state = player.getPlaybackState();
        return state == Player.STATE_READY || (state == Player.STATE_BUFFERING && player.getCurrentPosition() > 0);
    }

    /**
     * Opens a stream behind the one playing. `commit` runs once it is ready (or the current one
     * breaks): it moves the player to `url` through initializePlayer(), which then takes the stream
     * opened here instead of opening it again.
     */
    private void startHandover(final String url, final String referer, final String subtitlesJson,
                               final Runnable commit, final Runnable failed) {
        AudioSync.Delay delay = new AudioSync.Delay(AudioSync.getOffsetMs(this));
        ExoPlayer next = buildPlayer(buildMediaSourceFactory(buildDataSourceFactory(referer)), delay);
        applyQualityCap(next);
        next.setMediaItem(buildMediaItem(url, readSubtitles(subtitlesJson)), Math.max(0L, player.getCurrentPosition()));
        next.setPlayWhenReady(false);
        next.prepare();
        handoverCommit = commit;
        handover.start(new StreamHandover.Standby(next, delay, url), new StreamHandover.Host() {
            @Override
            public long positionMs() {
                return player != null ? player.getCurrentPosition() : lastKnownPositionMs;
            }

            @Override
            public boolean canSwap() {
                // Off screen it waits, buffered: changing over there would hand the player to the
                // earbuds and the lock screen again (see onStop).
                return !userSeeking && (!activityStopped || inPip());
            }

            @Override
            public void onStandbyReady() {
                completeHandover();
            }

            @Override
            public void onStandbyFailed(androidx.media3.common.PlaybackException error) {
                handoverCommit = null;
                // One bad caption file must not cost the viewer the whole stream.
                String without = error != null ? withoutSubtitle(subtitlesJson, failedRequestUri(error)) : null;
                if (without != null && player != null) {
                    startHandover(url, referer, without, commit, failed);
                    return;
                }
                failed.run();
            }
        });
    }

    private void completeHandover() {
        Runnable commit = handoverCommit;
        handoverCommit = null;
        StreamHandover.Standby next = handover.take();
        if (next == null) return;
        handoverPlays = (player == null || player.getPlayWhenReady()) && !activityStopped;
        // Picture enhancement has to be in place before a stream is opened, so with it on the new
        // stream is opened once more here.
        if (enhanceEffectsOn) next.player.release(); else adopted = next;
        completingHandover = true;
        swappedAt = android.os.SystemClock.elapsedRealtime();
        try {
            if (commit != null) commit.run();
        } finally {
            completingHandover = false;
            if (adopted != null) adopted.player.release();
            adopted = null;
        }
        switchNotice.hide();
    }

    private void cancelHandover() {
        handover.cancel();
        handoverCommit = null;
        endAwaitedMode(false);
        switchNotice.hide();
    }

    private void endAwaitedMode(boolean tellViewer) {
        handler.removeCallbacks(awaitedModeTimeout);
        String mode = awaitedMode;
        awaitedMode = null;
        if (mode != null) resolveToken++; // an answer after this is no longer wanted
        if (mode != null && tellViewer) {
            switchNotice.showResult(modeName(mode) + " isn't available right now. Staying on " + modeName(currentMode) + ".");
            tellAppWhatPlays();
        }
    }

    /** After a switch that did not happen: the app may already have taken the new stream for the one playing. */
    private void tellAppWhatPlays() {
        ExoPlayerPlugin.notifyNextEpisodeStarted(animeTitle, episodeNumber, currentMode, pendingVideoUrl);
    }

    /** A stream for the episode already playing (the other audio) opens behind it. False: load it the normal way. */
    private boolean handOverTo(final Intent intent, String url, final Runnable committed, final Runnable retry) {
        String mode = intent.getStringExtra("mode");
        final String newMode = mode != null && !mode.isEmpty() ? mode : currentMode;
        String title = intent.getStringExtra("title");
        if (completingHandover || !canHandOver() || intent.getBooleanExtra("offline", false)
                || !episodeNumbersMatch(intent.getStringExtra("episode"), episodeNumber)
                || (title != null && !title.equals(animeTitle))
                || !(newMode.equals(currentMode) || newMode.equals(awaitedMode))) return false;
        String referer = intent.getStringExtra("referer");
        // From here on the stream itself is what is waited for; StreamHandover has its own time limit.
        handler.removeCallbacks(awaitedModeTimeout);
        startHandover(url, referer == null || referer.isEmpty() ? "https://zokoanime.video/" : referer,
                intent.getStringExtra("subtitles"), () -> {
                    Intent now = new Intent(intent);
                    // Where the viewer is by now, not where they were when they asked.
                    now.putExtra("startPositionMs", player != null ? Math.max(0L, player.getCurrentPosition()) : lastKnownPositionMs);
                    pendingResumeMs = -1;
                    reportProgressNow();
                    if (committed != null) committed.run();
                    setIntent(now);
                    loadFromIntent(now);
                }, () -> {
                    if (awaitedMode != null && retry != null) {
                        retry.run();
                    } else if (awaitedMode != null) {
                        endAwaitedMode(true);
                    } else {
                        switchNotice.showResult("The other stream didn't start. Staying on this one.");
                        tellAppWhatPlays();
                    }
                });
        return true;
    }

    private void requestModeSwitch() {
        String newMode = "sub".equals(currentMode) ? "dub" : "sub";
        long position = player != null ? Math.max(player.getCurrentPosition(), 0) : lastKnownPositionMs;
        final String episode = episodeNumber;
        final String title = animeTitle;
        // The current audio plays on while the other one is fetched and opened.
        if (canHandOver()) {
            if (newMode.equals(awaitedMode)) return; // already on its way
            cancelHandover();
            awaitedMode = newMode;
            switchNotice.show("Switching to " + modeName(newMode) + "…");
            handler.postDelayed(awaitedModeTimeout, LOADING_WATCHDOG_MS + 5_000);
            resolveNatively(episode, newMode, position, false, true,
                    () -> ExoPlayerPlugin.notifyModeSwitchRequested(title, episode, newMode, position));
            return;
        }
        enterLoading(null, newMode);
        // Sub and dub are the same cut: carry on from here in the new audio.
        pendingResumeMs = position;
        pendingResumeEpisode = episode;
        resolveNatively(episode, newMode, position, false, true,
                () -> ExoPlayerPlugin.notifyModeSwitchRequested(title, episode, newMode, position));
    }

    private void selectSubtitle(String label) {
        currentSubtitleLabel = label;
        if (player != null) {
            applySubtitleSelection(player.getCurrentTracks());
        }
        ExoPlayerPlugin.notifySubtitleToggled(label != null);
    }

    // Lists the text tracks the player reports, each under a unique label:
    // the one we gave side-loaded tracks, else the track's own label,
    // language or id.
    private void refreshTextTracks(Tracks tracks) {
        textTracks.clear();
        java.util.Set<String> used = new java.util.HashSet<>();
        int n = 0;
        for (Tracks.Group group : tracks.getGroups()) {
            if (group.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < group.length; i++) {
                Format format = group.getTrackFormat(i);
                n++;
                String label = cleanTrackLabel(format.label);
                if (label == null || label.isEmpty()) {
                    label = format.language != null && !format.language.isEmpty() && !"und".equals(format.language)
                            ? new java.util.Locale(format.language).getDisplayLanguage() : null;
                }
                if (label == null || label.isEmpty()) label = "Subtitles " + n;
                String unique = label;
                for (int k = 2; used.contains(unique); k++) unique = label + " (" + k + ")";
                used.add(unique);
                textTracks.add(new TextTrackOption(unique, group.getMediaTrackGroup(), i));
            }
        }
    }

    // A subtitle name fit to show: release tags ("[AMZN]", "([HIDI])") removed, and null for a name
    // that is only an id ("0:1/8219") so the language or a plain "Subtitles N" is used instead.
    static String cleanTrackLabel(String raw) {
        if (raw == null) return null;
        String label = raw.replaceAll("\\(\\s*\\[[^\\]]*\\]\\s*\\)", "")
                .replaceAll("\\[[^\\]]*\\]", "")
                .replaceAll("\\(\\s*\\)", "")
                .replaceAll("\\s{2,}", " ")
                .trim();
        if (label.isEmpty() || label.matches("[\\d\\s:/._#-]+")) return null;
        return label;
    }

    // Shows the track labelled currentSubtitleLabel and nothing else, or turns
    // captions off entirely when it is null ("Off").
    private void applySubtitleSelection(Tracks tracks) {
        applySubtitleTrack(tracks);
        updateSubtitleSync();
    }

    private void applySubtitleTrack(Tracks tracks) {
        if (player == null) return;
        refreshTextTracks(tracks);
        if (currentSubtitleLabel == null) {
            player.setTrackSelectionParameters(
                    player.getTrackSelectionParameters().buildUpon()
                            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                            .build()
            );
            return;
        }
        for (TextTrackOption option : textTracks) {
            if (!currentSubtitleLabel.equals(option.label)) continue;
            player.setTrackSelectionParameters(
                    player.getTrackSelectionParameters().buildUpon()
                            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                            .addOverride(new TrackSelectionOverride(option.group, option.index))
                            .build()
            );
            SubtitleView view = playerView.getSubtitleView();
            if (view != null) view.setVisibility(View.VISIBLE);
            return;
        }
        Log.w(TAG, "Subtitle track '" + currentSubtitleLabel + "' not found in any text track group yet.");
    }

    // Populates qualityOptions from the "qualities" intent extra - but only
    // when it lists more than one genuinely distinct URL. The scraper this
    // app talks to currently repeats the same URL under several fake labels
    // ("1080p"/"720p"/"480p"/"Auto" all pointing at one file); offering that
    // as a choice would be exactly the kind of fake button we're trying not
    // to ship, so a single-URL list is treated as no choice at all.
    private void parseQualities(String qualitiesJson, String currentUrl) {
        qualityOptions.clear();
        currentQualityLabel = null;
        if (qualitiesJson == null || qualitiesJson.isEmpty()) return;
        java.util.List<QualityOption> parsed = new java.util.ArrayList<>();
        java.util.Set<String> distinctUrls = new java.util.HashSet<>();
        try {
            JSONArray arr = new JSONArray(qualitiesJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.getJSONObject(i);
                String url = obj.optString("url", "");
                String quality = obj.optString("quality", "");
                if (url.isEmpty() || quality.isEmpty()) continue;
                parsed.add(new QualityOption(quality, url));
                distinctUrls.add(url);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to parse qualities JSON", e);
            return;
        }
        if (distinctUrls.size() <= 1) return;
        qualityOptions.addAll(parsed);
        for (QualityOption option : qualityOptions) {
            if (option.url.equals(currentUrl)) currentQualityLabel = option.label;
        }
        if (currentQualityLabel == null) {
            currentQualityLabel = qualityOptions.get(0).label;
        }
    }

    // Forces (or clears, for Auto) a specific rendition within the adaptive
    // video track group - no player rebuild needed, ExoPlayer just switches
    // renditions like it would on its own for bandwidth changes.
    private void selectVideoQuality(int trackIndex) {
        if (player == null || adaptiveVideoGroup == null) return;
        currentVideoTrackIndex = trackIndex;
        androidx.media3.common.TrackSelectionParameters.Builder builder =
                player.getTrackSelectionParameters().buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                        .clearOverridesOfType(C.TRACK_TYPE_VIDEO);
        if (trackIndex >= 0) {
            builder.addOverride(new TrackSelectionOverride(adaptiveVideoGroup, trackIndex));
        }
        player.setTrackSelectionParameters(builder.build());
        String qLabel = (trackIndex >= 0 && trackIndex < videoQualityOptions.size())
                ? videoQualityOptions.get(trackIndex).label : "Auto";
        ExoPlayerPlugin.notifyQualitySelected(qLabel);
    }

    // Checked on every onTracksChanged - the very first time ExoPlayer
    // reports a video track group with more than one Format in it, that's a
    // real adaptive ladder, so switch the quality button over to it
    // permanently for this player instance.
    private void maybeResolveAdaptiveQuality(Tracks tracks) {
        for (Tracks.Group group : tracks.getGroups()) {
            if (group.getType() != C.TRACK_TYPE_VIDEO) continue;
            adaptiveVideoGroup = group.getMediaTrackGroup();
            videoQualityOptions.clear();
            for (int i = 0; i < group.length; i++) {
                Format format = group.getTrackFormat(i);
                String label = format.height > 0 ? format.height + "p" : "Track " + (i + 1);
                videoQualityOptions.add(new VideoQualityOption(label, i));
            }
            if (!videoQualityOptions.isEmpty()) {
                useAdaptiveQualityMenu = true;
                if (currentQualityLabel != null && !"Auto".equalsIgnoreCase(currentQualityLabel)) {
                    for (VideoQualityOption opt : videoQualityOptions) {
                        if (opt.label.equalsIgnoreCase(currentQualityLabel)) {
                            selectVideoQuality(opt.trackIndex);
                            break;
                        }
                    }
                }
                handler.post(this::updateQualityButtonText);
                return;
            }
        }
    }

    // Populates episodeOptions from the "episodes" intent extra - the real
    // episode list JS already fetched, not something reconstructed here.
    private void parseEpisodes(String episodesJson) {
        episodeOptions.clear();
        if (episodesJson == null || episodesJson.isEmpty()) return;
        try {
            JSONArray arr = new JSONArray(episodesJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.getJSONObject(i);
                String id = obj.optString("id", "");
                String number = obj.optString("number", "");
                if (id.isEmpty() || number.isEmpty()) continue;
                episodeOptions.add(new EpisodeOption(id, number,
                        obj.optString("title", ""), obj.optString("synopsis", ""), obj.optString("thumbnail", ""), obj.optString("saved", "")));
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to parse episodes JSON", e);
        }
    }

    // Loads [url] into [view] off the main thread; [view]'s tag says which URL it is waiting for, so
    // a recycled row never shows a stale image.
    private void loadThumbnail(String url, ImageView view) {
        view.setTag(url);
        view.setImageDrawable(null);
        if (url == null || url.isEmpty()) return;
        android.graphics.Bitmap hit = thumbCache.get(url);
        if (hit != null) {
            view.setImageBitmap(hit);
            return;
        }
        if (thumbLoader.isShutdown()) return;
        try {
            thumbLoader.execute(() -> loadThumbnailBlocking(url, view));
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
            // The player is closing.
        }
    }

    private void loadThumbnailBlocking(String url, ImageView view) {
        android.graphics.Bitmap bmp = null;
        try {
            java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            // Image hosts turn away Android's default "Dalvik" agent more and more.
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36");
            try (java.io.InputStream in = c.getInputStream()) {
                android.graphics.BitmapFactory.Options o = new android.graphics.BitmapFactory.Options();
                // Half size: the list shows them at about 136x77 dp.
                o.inSampleSize = 2;
                bmp = android.graphics.BitmapFactory.decodeStream(in, null, o);
            } finally {
                c.disconnect();
            }
        } catch (Exception | OutOfMemoryError e) {
            Log.w(TAG, "Episode thumbnail failed: " + android.net.Uri.parse(url).getHost() + " - " + e);
        }
        if (bmp == null) {
            Log.w(TAG, "Episode thumbnail not decoded: " + android.net.Uri.parse(url).getHost());
            return;
        }
        thumbCache.put(url, bmp);
        final android.graphics.Bitmap done = bmp;
        handler.post(() -> {
            if (!isDestroyed() && url.equals(view.getTag())) view.setImageBitmap(done);
        });
    }

    // Netflix-style episode list over the video: a card with one row per episode - thumbnail (with
    // the number), title and description - the playing one marked and scrolled into view. Closed by
    // the close button, a tap outside, or back.
    private void showEpisodeMenu(View anchor) {
        if (isFinishing() || isDestroyed()) return;
        final float density = getResources().getDisplayMetrics().density;
        int screenW = getResources().getDisplayMetrics().widthPixels;
        int screenH = getResources().getDisplayMetrics().heightPixels;

        Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#E6141414"));
        cardBg.setCornerRadius(12f * density);
        cardBg.setStroke(Math.max(1, Math.round(density)), Color.argb(60, 255, 255, 255));
        card.setBackground(cardBg);
        card.setElevation(16f * density);
        int pad = Math.round(16 * density);
        card.setPadding(pad, Math.round(14 * density), pad, Math.round(8 * density));

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(0, 0, 0, Math.round(8 * density));

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setLayoutParams(new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        TextView titleView = new TextView(this);
        titleView.setText(animeTitle != null && !animeTitle.isEmpty() ? animeTitle : "Episodes");
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(17);
        titleView.setMaxLines(1);
        titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        titleView.setTypeface(titleView.getTypeface(), android.graphics.Typeface.BOLD);
        titles.addView(titleView);
        TextView countView = new TextView(this);
        countView.setText(episodeOptions.size() + " episodes");
        countView.setTextColor(Color.parseColor("#B3B3B3"));
        countView.setTextSize(12);
        titles.addView(countView);
        header.addView(titles);

        ImageView close = new ImageView(this);
        close.setImageResource(R.drawable.ic_close);
        int closeSize = Math.round(36 * density);
        close.setPadding(Math.round(6 * density), Math.round(6 * density), Math.round(6 * density), Math.round(6 * density));
        close.setLayoutParams(new LinearLayout.LayoutParams(closeSize, closeSize));
        close.setContentDescription("Close");
        close.setOnClickListener(v -> dialog.dismiss());
        header.addView(close);
        card.addView(header);

        final int thumbW = Math.round(136 * density);
        final int thumbH = Math.round(77 * density);
        android.widget.ListView list = new android.widget.ListView(this);
        list.setDivider(null);
        list.setVerticalScrollBarEnabled(false);
        list.setSelector(new ColorDrawable(Color.TRANSPARENT));
        list.setAdapter(new android.widget.BaseAdapter() {
            @Override public int getCount() { return episodeOptions.size(); }
            @Override public Object getItem(int i) { return episodeOptions.get(i); }
            @Override public long getItemId(int i) { return i; }

            @Override
            public View getView(int position, View convert, android.view.ViewGroup parent) {
                EpisodeOption option = episodeOptions.get(position);
                boolean isCurrent = option.number.equals(episodeNumber);

                LinearLayout row = new LinearLayout(parent.getContext());
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                int p = Math.round(8 * density);
                row.setPadding(p, p, p, p);
                GradientDrawable rowBg = new GradientDrawable();
                rowBg.setCornerRadius(8f * density);
                rowBg.setColor(isCurrent ? Color.argb(46, 255, 255, 255) : Color.TRANSPARENT);
                row.setBackground(rowBg);

                android.widget.FrameLayout thumbBox = new android.widget.FrameLayout(parent.getContext());
                GradientDrawable thumbBg = new GradientDrawable();
                thumbBg.setCornerRadius(6f * density);
                thumbBg.setColor(Color.parseColor("#2F2F2F"));
                thumbBox.setBackground(thumbBg);
                thumbBox.setClipToOutline(true);
                ImageView thumb = new ImageView(parent.getContext());
                thumb.setScaleType(ImageView.ScaleType.CENTER_CROP);
                thumbBox.addView(thumb, new android.widget.FrameLayout.LayoutParams(thumbW, thumbH));
                TextView badge = new TextView(parent.getContext());
                badge.setText(isCurrent ? "\u25B6 " + option.number : option.number);
                badge.setTextColor(Color.WHITE);
                badge.setTextSize(12);
                badge.setTypeface(badge.getTypeface(), android.graphics.Typeface.BOLD);
                badge.setPadding(Math.round(6 * density), Math.round(2 * density), Math.round(6 * density), Math.round(2 * density));
                GradientDrawable badgeBg = new GradientDrawable();
                badgeBg.setCornerRadius(4f * density);
                badgeBg.setColor(Color.argb(170, 0, 0, 0));
                badge.setBackground(badgeBg);
                android.widget.FrameLayout.LayoutParams bp = new android.widget.FrameLayout.LayoutParams(
                        android.view.ViewGroup.LayoutParams.WRAP_CONTENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.START);
                bp.setMargins(Math.round(6 * density), 0, 0, Math.round(6 * density));
                thumbBox.addView(badge, bp);
                row.addView(thumbBox, new LinearLayout.LayoutParams(thumbW, thumbH));
                loadThumbnail(option.thumbnail, thumb);

                LinearLayout text = new LinearLayout(parent.getContext());
                text.setOrientation(LinearLayout.VERTICAL);
                LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
                tp.setMarginStart(Math.round(12 * density));
                TextView name = new TextView(parent.getContext());
                name.setText(option.title != null && !option.title.isEmpty()
                        ? option.number + ". " + option.title : "Episode " + option.number);
                name.setTextColor(Color.WHITE);
                name.setTextSize(14);
                name.setMaxLines(2);
                name.setEllipsize(android.text.TextUtils.TruncateAt.END);
                name.setTypeface(name.getTypeface(), android.graphics.Typeface.BOLD);
                text.addView(name);
                if (option.synopsis != null && !option.synopsis.isEmpty()) {
                    TextView desc = new TextView(parent.getContext());
                    desc.setText(option.synopsis);
                    desc.setTextColor(Color.parseColor("#B3B3B3"));
                    desc.setTextSize(12);
                    desc.setMaxLines(3);
                    desc.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    desc.setPadding(0, Math.round(3 * density), 0, 0);
                    text.addView(desc);
                }
                row.addView(text, tp);
                return row;
            }
        });
        list.setOnItemClickListener((parent, view, position, id) -> {
            dialog.dismiss();
            selectEpisode(episodeOptions.get(position));
        });
        card.addView(list, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT,
                Math.round(screenH * 0.78f) - Math.round(80 * density)));

        int currentIndex = 0;
        for (int i = 0; i < episodeOptions.size(); i++) {
            if (episodeOptions.get(i).number.equals(episodeNumber)) { currentIndex = i; break; }
        }
        final int scrollTo = currentIndex;
        list.post(() -> list.setSelectionFromTop(scrollTo, Math.round(40 * density)));

        dialog.setContentView(card);
        dialog.setCanceledOnTouchOutside(true);
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.setLayout(Math.min(Math.round(560 * density), screenW - Math.round(32 * density)), WindowManager.LayoutParams.WRAP_CONTENT);
            window.setGravity(Gravity.CENTER);
            window.setDimAmount(0.45f);
            // Keep the player immersive while the window is up.
            window.setFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
            window.getDecorView().setSystemUiVisibility(getWindow().getDecorView().getSystemUiVisibility());
        }
        panelOpen = true;
        openPanel = dialog;
        dialog.setOnDismissListener(d -> {
            panelOpen = false;
            if (openPanel == dialog) openPanel = null;
            clearActiveAction();
        });
        dialog.show();
        if (window != null) window.clearFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
    }

    // Reports the pick back to JS (which knows how to re-resolve a stream
    // for it) and closes, mirroring triggerNextEpisode()'s handoff.
    private void selectEpisode(EpisodeOption option) {
        if (option.number.equals(episodeNumber)) return;
        final String previous = episodeNumber;
        final String title = animeTitle;
        enterLoading(option.number, null);
        resolveNatively(option.number, currentMode, 0, false, true,
                () -> ExoPlayerPlugin.notifyEpisodeSelected(title, previous, option.number));
    }

    private static final class MenuRow {
        final String label;
        final boolean selected;
        final Runnable onSelect;

        MenuRow(String label, boolean selected, Runnable onSelect) {
            this.label = label;
            this.selected = selected;
            this.onSelect = onSelect;
        }
    }

    // Rebuilds the player against a different quality rendition, resuming at
    // the same position and play state instead of restarting from 0:00. Only
    // reachable via showUrlQualityMenu, i.e. only when the URLs genuinely
    // differ - see parseQualities().
    private void switchQuality(QualityOption option) {
        if (player == null || option.label.equals(currentQualityLabel)) return;
        if (!completingHandover && canHandOver()) {
            boolean appIsAsked = awaitedMode != null;
            cancelHandover();
            if (appIsAsked) tellAppWhatPlays(); // drops its lookup of the other audio
            switchNotice.show("Switching to " + option.label + "…");
            startHandover(option.url, pendingReferer, pendingSubtitlesJson,
                    () -> switchQuality(option),
                    () -> switchNotice.showResult(option.label + " didn't start. Quality unchanged."));
            return;
        }
        long resumePosition = Math.max(player.getCurrentPosition(), 0);
        boolean wasPlaying = player.getPlayWhenReady();
        currentQualityLabel = option.label;
        pendingVideoUrl = option.url;
        ExoPlayerPlugin.notifyQualitySelected(option.label);
        player.release();
        player = null;
        initializePlayer(option.url, pendingReferer, pendingSubtitlesJson, resumePosition, wasPlaying);
    }

    void setPrefetchedNext(String afterEpisode, String mode, Intent intent) {
        prefetchedAfterEpisode = afterEpisode;
        prefetchedMode = mode;
        prefetchedNextIntent = intent;
        prefetchedAtMs = android.os.SystemClock.elapsedRealtime();
        Log.i(TAG, "Next episode stream ready (after E" + afterEpisode + ", " + mode + ")");
    }

    private void triggerNextEpisode() {
        if (nextEpisodeTriggered) return;
        nextEpisodeTriggered = true;
        String next = nextEpisodeNumber();
        if (next == null) {
            nextEpisodeTriggered = false;
            Log.w(TAG, "No next episode found for E" + episodeNumber);
            return;
        }

        // Prefetched stream for exactly this transition: start it right here,
        // without a round trip through JavaScript (see setNextEpisode).
        Intent prefetched = prefetchedNextIntent;
        if (prefetched != null && next != null
                // A link goes stale, a downloaded file does not.
                && (prefetched.getBooleanExtra("offline", false)
                        || android.os.SystemClock.elapsedRealtime() - prefetchedAtMs < PREFETCH_MAX_AGE_MS)
                && episodeNumber != null && episodeNumber.equals(prefetchedAfterEpisode)
                && currentMode != null && currentMode.equals(prefetchedMode)
                && next.equals(prefetched.getStringExtra("episode"))) {
            prefetchedNextIntent = null;
            reportProgressNow(); // final position of the episode that's ending
            reloadAttemptedKey = null;
            Intent intent = new Intent(prefetched);
            intent.removeExtra("startPositionMs");
            intent.removeExtra("episodes"); // keep the list already loaded
            Log.i(TAG, "Starting prefetched E" + next);
            ExoPlayerPlugin.notifyNextEpisodeStarted(animeTitle, next, currentMode, intent.getStringExtra("url"));
            setIntent(intent);
            loadFromIntent(intent);
            return;
        }

        prefetchedNextIntent = null;
        final String previous = episodeNumber;
        final String title = animeTitle;
        enterLoading(next, null);
        // Resolved right here (usually warm from the prefetch); the app is
        // only asked when that fails.
        resolveNatively(next, currentMode, 0, false, true,
                () -> ExoPlayerPlugin.notifyNextEpisodeRequested(title, previous));
    }

    // Surfaces the real cause of a playback failure - an HTTP status code
    // when the CDN itself rejected a request (blocked/expired link), or the
    // specific exception otherwise (e.g. an unrecognized container/codec) -
    // instead of one generic message that can't be told apart from any other
    // failure. Needed because this app has no real device to test against;
    // this is what turns the next report into an actual diagnosis.
    private String describePlaybackError(androidx.media3.common.PlaybackException error) {
        StringBuilder sb = new StringBuilder("Couldn't play this stream.\n");
        sb.append(error.getErrorCodeName());
        Throwable cause = error.getCause();
        while (cause != null) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                HttpDataSource.InvalidResponseCodeException httpEx = (HttpDataSource.InvalidResponseCodeException) cause;
                sb.append("\nHTTP ").append(httpEx.responseCode);
                if (httpEx.dataSpec != null && httpEx.dataSpec.uri != null) {
                    String uri = httpEx.dataSpec.uri.toString();
                    sb.append(" - ").append(uri.length() > 80 ? uri.substring(0, 80) + "…" : uri);
                }
                break;
            }
            if (cause.getMessage() != null && !cause.getMessage().isEmpty()) {
                sb.append("\n").append(cause.getClass().getSimpleName()).append(": ").append(cause.getMessage());
                break;
            }
            cause = cause.getCause();
        }
        return sb.toString();
    }

    // A failed stream used to just hang on a black screen with an infinite
    // buffering spinner - show what happened and let the user retry or back out.
    private void showPlaybackError(String message) {
        cancelHandover();
        handler.removeCallbacksAndMessages(null);
        textErrorMessage.setText(message);
        btnRetry.setText("Retry");
        btnRetry.setOnClickListener(v -> retryFresh(this::retryPlayback));
        errorOverlay.setVisibility(View.VISIBLE);
        setControlsVisible(true);
    }

    private void retryPlayback() {
        awaitingStream = false;
        handler.removeCallbacks(loadingWatchdog);
        handler.removeCallbacks(autoRetryRunnable);
        errorOverlay.setVisibility(View.GONE);
        long resumeAt = lastKnownPositionMs;
        if (player != null) {
            resumeAt = Math.max(resumeAt, player.getCurrentPosition());
            player.release();
            player = null;
        }
        if (pendingVideoUrl != null) {
            initializePlayer(pendingVideoUrl, pendingReferer, pendingSubtitlesJson, Math.max(0L, resumeAt), !activityStopped);
        }
    }

    // URI of the HTTP request that failed, when the error was an HTTP status.
    private static String failedRequestUri(androidx.media3.common.PlaybackException error) {
        Throwable cause = error.getCause();
        while (cause != null) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                HttpDataSource.InvalidResponseCodeException httpEx = (HttpDataSource.InvalidResponseCodeException) cause;
                return httpEx.dataSpec != null && httpEx.dataSpec.uri != null ? httpEx.dataSpec.uri.toString() : null;
            }
            cause = cause.getCause();
        }
        return null;
    }

    // Removes the subtitle whose file is `uri` from the current stream's
    // list. False when `uri` isn't one of its subtitles.
    private boolean dropSubtitle(String uri) {
        String kept = withoutSubtitle(pendingSubtitlesJson, uri);
        if (kept == null) return false;
        pendingSubtitlesJson = kept;
        return true;
    }

    // The subtitle list without the one whose file is `uri`; null when it isn't in there.
    private static String withoutSubtitle(String subtitlesJson, String uri) {
        if (uri == null || subtitlesJson == null || subtitlesJson.isEmpty()) return null;
        try {
            JSONArray arr = new JSONArray(subtitlesJson);
            JSONArray kept = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.getJSONObject(i);
                if (!uri.equals(obj.optString("src", ""))) kept.put(obj);
            }
            return kept.length() < arr.length() ? kept.toString() : null;
        } catch (Exception e) {
            return null;
        }
    }

    // Worth retrying automatically: connectivity/timeouts, and server-side
    // HTTP failures (429/5xx). A 403/404 or a parsing/decoder error will
    // fail the same way again, so those go straight to the error overlay.
    private static boolean isTransientError(androidx.media3.common.PlaybackException error) {
        switch (error.errorCode) {
            case androidx.media3.common.PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED:
            case androidx.media3.common.PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT:
            case androidx.media3.common.PlaybackException.ERROR_CODE_IO_UNSPECIFIED:
            case androidx.media3.common.PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW:
                return true;
            default:
                break;
        }
        Throwable cause = error.getCause();
        while (cause != null) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                int code = ((HttpDataSource.InvalidResponseCodeException) cause).responseCode;
                return code == 429 || code >= 500;
            }
            cause = cause.getCause();
        }
        return false;
    }

    private void togglePlayPause() {
        if (player == null) return;
        if (player.isPlaying()) {
            player.pause();
        } else {
            player.play();
        }
        showControls();
    }

    private void seekBy(long deltaMs) {
        if (player == null) return;
        resumeGuardMs = -1;
        long target = Math.max(0, Math.min(player.getCurrentPosition() + deltaMs, Math.max(player.getDuration(), 0)));
        player.seekTo(target);
        showControls();
    }

    // The Default Quality setting as a cap on adaptive streams. A stream whose renditions are all
    // taller still plays its smallest one (ExoPlayer's default), and a rendition picked in the
    // player's quality menu overrides the cap.
    private void applyQualityCap(ExoPlayer target) {
        if (maxQualityHeight <= 0) return;
        try {
            target.setTrackSelectionParameters(target.getTrackSelectionParameters().buildUpon()
                    .setMaxVideoSize(Integer.MAX_VALUE, maxQualityHeight).build());
        } catch (Exception e) {
            Log.w(TAG, "Could not apply the quality cap", e);
        }
    }

    /**
     * Height a "Default Quality" setting stands for ("1080p" -> 1080, "4K" -> 2160), or 0 for "Auto"
     * or anything unreadable. Same reading as streamkit/core/quality.ts on the web side.
     */
    static int qualityHeight(String label) {
        if (label == null) return 0;
        String s = label.trim().toLowerCase(java.util.Locale.ROOT);
        if (s.isEmpty() || s.equals("auto")) return 0;
        if (s.matches(".*\\b8k\\b.*")) return 4320;
        if (s.matches(".*\\b(4k|uhd)\\b.*")) return 2160;
        if (s.matches(".*\\b2k\\b.*")) return 1440;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\d{3,4}").matcher(s);
        if (m.find()) {
            try { return Integer.parseInt(m.group()); } catch (NumberFormatException ignored) { return 0; }
        }
        if (s.contains("fhd") || s.contains("full hd")) return 1080;
        if (s.matches(".*\\bhd\\b.*")) return 720;
        if (s.matches(".*\\bsd\\b.*")) return 480;
        return 0;
    }

    private void initializePlayer(String videoUrl, String referer, String subtitlesJson) {
        initializePlayer(videoUrl, referer, subtitlesJson, 0L, true);
    }

    // startPositionMs/playWhenReady let a quality switch rebuild the player
    // without restarting playback from 0:00.
    private void initializePlayer(String videoUrl, String referer, String subtitlesJson, long startPositionMs, boolean playWhenReady) {
        // Adaptive rendition info belongs to the ExoPlayer instance that
        // reported it - a fresh instance (retry, or a URL-based quality
        // switch) needs to re-resolve it from scratch rather than keep
        // pointing at a TrackGroup from the old one.
        PlaybackTuner.prefetchDns(videoUrl);
        useAdaptiveQualityMenu = false;
        adaptiveVideoGroup = null;
        videoQualityOptions.clear();
        currentVideoTrackIndex = -1;

        subtitleReferer = referer;

        java.util.List<MediaItem.SubtitleConfiguration> subtitleConfigs = parseSubtitles(subtitlesJson);
        autoSyncDubSubtitles();
        {
            long savedShift = VideoEnhance.getSubOffset(this, animeTitle);
            if (savedShift != 0 && subtitleOffsetMs == 0) {
                subtitleOffsetMs = savedShift;
                handler.post(this::updateSubtitleSync);
            }
        }
        if (!subtitleSelectionInitialized) {
            // Dub: subtitles start off. The tracks a dub server lists are
            // usually the subbed release's captions, timed to the Japanese
            // dialogue, so they never line up with the English audio. They
            // can still be turned on from Audio & Subtitles.
            currentSubtitleLabel = "dub".equals(currentMode) ? null : defaultSubtitleLabel;
            subtitleSelectionInitialized = true;
        }

        MediaItem mediaItem = buildMediaItem(videoUrl, subtitleConfigs);
        DefaultMediaSourceFactory mediaSourceFactory = buildMediaSourceFactory(buildDataSourceFactory(referer));

        releasePreviewPlayer();
        clearPreviewFrames();
        previewMediaItem = mediaItem;
        previewSourceFactory = mediaSourceFactory;

        // Opened ahead by a handover: already buffered, only its place on screen is missing.
        StreamHandover.Standby ready = adopted;
        adopted = null;
        if (ready != null && !ready.url.equals(videoUrl)) {
            ready.player.release();
            ready = null;
        }
        if (ready != null) {
            enhanceDelay = ready.delay;
            player = ready.player;
        } else {
            enhanceDelay = new AudioSync.Delay(AudioSync.getOffsetMs(this));
            player = buildPlayer(mediaSourceFactory, enhanceDelay);
        }
        playerView.setPlayer(player);
        if (!activityStopped || inPip()) playerSession.attach(this, player); // else onStart does
        applyVideoEffects();
        player.setPlaybackSpeed(playbackSpeed);
        if (ready != null) {
            player.seekTo(Math.max(0L, startPositionMs));
        } else {
            applyQualityCap(player);
            // Start position goes in with the item: prepare() then seekTo()
            // downloaded the opening segments first and threw them away.
            player.setMediaItem(mediaItem, Math.max(0L, startPositionMs));
            player.prepare();
        }
        player.setPlayWhenReady(completingHandover ? handoverPlays : playWhenReady);

        Player.Listener playerEvents = new Player.Listener() {
            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                updateKeepScreenOn();
                updatePipParams();
                btnPlayPause.setImageResource(isPlaying ? R.drawable.ic_pause : R.drawable.ic_play);
                if (isPlaying) scheduleAutoHide(); else handler.removeCallbacks(hideControlsRunnable);
            }

            @Override
            public void onVideoSizeChanged(androidx.media3.common.VideoSize size) {
                updatePipParams();
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                // STATE_BUFFERING covers both the initial load and any
                // mid-playback stall - showing a spinner for exactly that
                // state (and nothing else) means a stall always reads as
                // "still loading", never a frozen/broken player.
                handler.removeCallbacks(lateSpinner);
                if (state == Player.STATE_BUFFERING
                        && android.os.SystemClock.elapsedRealtime() - swappedAt < SWAP_SETTLE_MS) {
                    handler.postDelayed(lateSpinner, SWAP_SETTLE_MS);
                } else {
                    bufferingSpinner.setVisibility(state == Player.STATE_BUFFERING ? View.VISIBLE : View.GONE);
                }
                updateKeepScreenOn();
                if (state == Player.STATE_ENDED) {
                    if (autoPlayNext && !postPlayDismissed && nextEpisodeNumber() != null) {
                        triggerNextEpisode();
                    } else {
                        showControls();
                    }
                }
                if (state == Player.STATE_READY) {
                    // Recovered - a later hiccup gets the full retry budget.
                    autoRetryCount = 0;
                    enforceResumePosition();
                    textRemainingTime.setText(formatTime(Math.max(player.getDuration(), 0)));
                    maybeFetchSkipTimes();
                }
            }

            @Override
            public void onTracksChanged(Tracks tracks) {
                applySubtitleSelection(tracks);
                maybeResolveAdaptiveQuality(tracks);
            }

            @Override
            public void onPlayerError(androidx.media3.common.PlaybackException error) {
                Log.e(TAG, "Playback error", error);
                if (enhanceEffectsOn && error != null
                        && (error.errorCode == androidx.media3.common.PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED
                        || error.errorCode == androidx.media3.common.PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSOR_INIT_FAILED)) {
                    VideoEnhance.disableForSession();
                    ExoPlayerPlugin.notifyPlaybackError(animeTitle, episodeNumber, currentMode, null, pendingVideoUrl,
                            "ENHANCE_FAILED", error.getErrorCodeName() + " | " + VideoEnhance.diagnostics(ExoPlayerActivity.this, ENHANCE_ANIME_APP, animeTitle));
                    android.widget.Toast.makeText(ExoPlayerActivity.this,
                            "Video enhancement isn't supported on this device, so it was turned off",
                            android.widget.Toast.LENGTH_LONG).show();
                    retryPlayback();
                    return;
                }
                if (error != null) {
                    ExoPlayerPlugin.notifyPlaybackError(animeTitle, episodeNumber, currentMode, null,
                            pendingVideoUrl, error.getErrorCodeName(),
                            describePlaybackError(error) + (enhanceEffectsOn ? " | " + VideoEnhance.diagnostics(ExoPlayerActivity.this, ENHANCE_ANIME_APP, animeTitle) : ""));
                }
                if (player != null) {
                    long position = player.getCurrentPosition();
                    if (position > 0) lastKnownPositionMs = position;
                }
                // Another stream is already opening: go over to it now rather than repair this one.
                if (handover.active()) {
                    completeHandover();
                    return;
                }
                if (awaitedMode != null && !(isTransientError(error) && autoRetryCount < MAX_AUTO_RETRIES)) {
                    // The other audio is on its way; wait for that one the normal way.
                    final long resumeAt = lastKnownPositionMs;
                    currentMode = awaitedMode;
                    awaitedMode = null; // before the release below, which would call its lookup off
                    handler.removeCallbacks(awaitedModeTimeout);
                    releasePlayer();
                    showLoadingState();
                    lastKnownPositionMs = resumeAt;
                    pendingResumeMs = resumeAt;
                    pendingResumeEpisode = episodeNumber;
                    return;
                }
                // A side-loaded subtitle file that fails (e.g. 404) is fatal
                // to ExoPlayer, while a browser just ignores it - drop that
                // track and keep playing.
                String failedUri = failedRequestUri(error);
                if (failedUri != null && dropSubtitle(failedUri)) {
                    Log.w(TAG, "Subtitle failed to load, continuing without it: " + failedUri);
                    retryPlayback();
                    return;
                }
                if (isTransientError(error) && autoRetryCount < MAX_AUTO_RETRIES) {
                    long delayMs = 1000L << autoRetryCount;
                    autoRetryCount++;
                    Log.w(TAG, "Transient playback error, retry " + autoRetryCount + "/" + MAX_AUTO_RETRIES + " in " + delayMs + "ms");
                    bufferingSpinner.setVisibility(View.VISIBLE);
                    handler.removeCallbacks(autoRetryRunnable);
                    handler.postDelayed(autoRetryRunnable, delayMs);
                    return;
                }
                // An HTTP error such as 404 is usually gone after a fresh
                // lookup of the episode (that's why closing and reopening it
                // works) - do that once automatically, resuming here.
                String key = episodeNumber + "|" + currentMode;
                if (failedUri != null
                        && (!key.equals(reloadAttemptedKey) || lastKnownPositionMs - reloadedAtMs > 30_000)) {
                    reloadedAtMs = lastKnownPositionMs;
                    Log.w(TAG, "HTTP error, re-resolving episode " + key + " once: " + failedUri);
                    final long resumeAt = lastKnownPositionMs;
                    final String number = episodeNumber;
                    final String mode = currentMode;
                    final String title = animeTitle;
                    releasePlayer();
                    errorOverlay.setVisibility(View.GONE);
                    showLoadingState();
                    lastKnownPositionMs = resumeAt;
                    pendingResumeMs = resumeAt;
                    pendingResumeEpisode = number;
                    NativeStreamResolver.forget(episodeIdFor(number) != null ? episodeIdFor(number) : "", mode);
                    resolveNatively(number, mode, resumeAt, true, false, () -> {
                        // Native lookup failed: ask the app once; if it is not
                        // there either, show the error.
                        if (ExoPlayerPlugin.notifyReloadRequested(title, number, mode, resumeAt)) {
                            reloadAttemptedKey = number + "|" + mode;
                        } else {
                            showPlaybackError(describePlaybackError(error));
                        }
                    });
                    reloadAttemptedKey = key;
                    return;
                }
                showPlaybackError(describePlaybackError(error));
            }
        };
        player.addListener(playerEvents);
        if (ready != null) {
            // It reported these before anyone here was listening.
            playerEvents.onTracksChanged(player.getCurrentTracks());
            playerEvents.onPlaybackStateChanged(player.getPlaybackState());
        }

        // A quality switch calls this again on the same activity - avoid
        // stacking a second concurrent progress-update loop on top of the
        // still-running one.
        handler.removeCallbacks(progressTicker);
        handler.post(progressTicker);
        if (ready == null) showControls();
    }

    private DefaultMediaSourceFactory buildMediaSourceFactory(DefaultHttpDataSource.Factory dataSourceFactory) {
        androidx.media3.datasource.DataSource.Factory sourceFactory = offlinePlayback
                ? MediaDownloads.get(this).cacheDataSourceFactory(dataSourceFactory)
                : dataSourceFactory;
        return new DefaultMediaSourceFactory(sourceFactory)
                .setLoadErrorHandlingPolicy(new DefaultLoadErrorHandlingPolicy(LOAD_RETRY_COUNT));
    }

    private ExoPlayer buildPlayer(DefaultMediaSourceFactory mediaSourceFactory, AudioSync.Delay delay) {
        // Bigger read-ahead buffer than ExoPlayer's defaults - fewer visible
        // stalls on the flaky/proxied CDNs this app streams from, at the
        // cost of a little extra memory and a slightly slower initial join.
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(MIN_BUFFER_MS, MAX_BUFFER_MS, BUFFER_FOR_PLAYBACK_MS, BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS)
                .setBackBuffer(BACK_BUFFER_MS, true)
                // A byte cap from the app's heap limit (BufferBudget): time alone let a 4K stream
                // hold hundreds of MB. Size wins over time so the cap holds.
                .setTargetBufferBytes(BufferBudget.targetBytes())
                .setPrioritizeTimeOverSizeThresholds(false)
                .build();

        // Media audio focus (pause for calls, duck for notifications) and
        // pause when headphones are unplugged instead of playing out loud.
        AudioAttributes audioAttributes = new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build();

        androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection.Factory abr =
                new androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection.Factory(
                        ABR_MIN_UP_MS, ABR_MAX_DOWN_MS, ABR_RETAIN_MS, ABR_BANDWIDTH_FRACTION);
        return new ExoPlayer.Builder(this, AudioSync.factory(this, delay))
                .setMediaSourceFactory(mediaSourceFactory)
                .setTrackSelector(new DefaultTrackSelector(this, abr))
                .setLoadControl(loadControl)
                .setBandwidthMeter(getBandwidthMeter(getApplicationContext()))
                .setAudioAttributes(audioAttributes, true)
                .setHandleAudioBecomingNoisy(true)
                .build();
    }

    private DefaultHttpDataSource.Factory buildDataSourceFactory(String referer) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Referer", referer != null ? referer : "https://zokoanime.video/");
        // Browsers send Origin on HLS segment fetches and the CDN rejects
        // (403) requests without it, even though the provider's own player works.
        String ref = referer != null ? referer : "https://zokoanime.video/";
        try {
            Uri u = Uri.parse(ref);
            if (u.getScheme() != null && u.getHost() != null) {
                headers.put("Origin", u.getScheme() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : ""));
            }
        } catch (Exception ignored) {
        }
        headers.put("Accept", "*/*");
        headers.put("Accept-Language", "en-US,en;q=0.9");
        headers.put("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36");
        return new DefaultHttpDataSource.Factory()
                .setDefaultRequestProperties(headers)
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(CONNECT_TIMEOUT_MS)
                .setReadTimeoutMs(READ_TIMEOUT_MS);
    }

    private MediaItem buildMediaItem(String videoUrl, java.util.List<MediaItem.SubtitleConfiguration> subtitleConfigs) {
        MediaItem.Builder mediaItemBuilder = new MediaItem.Builder().setUri(Uri.parse(videoUrl));
        // What the media session shows on the lock screen, watches and earbud apps.
        mediaItemBuilder.setMediaMetadata(new androidx.media3.common.MediaMetadata.Builder()
                .setTitle(animeTitle != null && !animeTitle.isEmpty() ? animeTitle : null)
                .setArtist((episodeNumber != null && !episodeNumber.isEmpty() ? "Episode " + episodeNumber : null))
                .build());
        // Explicitly set MIME type for HLS streams so DefaultMediaSourceFactory creates HlsMediaSource
        // even when the URL is proxied, redirected, or has query parameters without a literal .m3u8 extension
        boolean isHls = videoUrl.contains("m3u8") || videoUrl.contains("/hls/") || videoUrl.contains("master") || videoUrl.contains("index") || !videoUrl.toLowerCase(java.util.Locale.US).contains(".mp4");
        if (isHls) {
            mediaItemBuilder.setMimeType(MimeTypes.APPLICATION_M3U8);
        }
        if (subtitleConfigs != null && !subtitleConfigs.isEmpty()) {
            mediaItemBuilder.setSubtitleConfigurations(subtitleConfigs);
        }
        return mediaItemBuilder.build();
    }

    // The caption files of a stream that is not on screen yet: the captions menu, its files and the
    // timing correction stay those of the stream playing.
    private java.util.List<MediaItem.SubtitleConfiguration> readSubtitles(String subtitlesJson) {
        java.util.List<String> labels = new java.util.ArrayList<>(subtitleLabels);
        java.util.Map<String, String> urls = new java.util.HashMap<>(subtitleUrlByLabel);
        String defaultLabel = defaultSubtitleLabel;
        long offset = subtitleOffsetMs;
        SubtitleSync sync = subtitleSync;
        java.util.List<MediaItem.SubtitleConfiguration> configs = parseSubtitles(subtitlesJson);
        subtitleLabels.clear();
        subtitleLabels.addAll(labels);
        subtitleUrlByLabel.clear();
        subtitleUrlByLabel.putAll(urls);
        defaultSubtitleLabel = defaultLabel;
        subtitleOffsetMs = offset;
        subtitleSync = sync;
        return configs;
    }

    private java.util.List<MediaItem.SubtitleConfiguration> parseSubtitles(String subtitlesJson) {
        java.util.List<MediaItem.SubtitleConfiguration> configs = new java.util.ArrayList<>();
        subtitleLabels.clear();
        subtitleUrlByLabel.clear();
        subtitleOffsetMs = 0;
        subtitleSync = null;
        defaultSubtitleLabel = null;
        if (subtitlesJson == null || subtitlesJson.isEmpty()) return configs;
        try {
            JSONArray arr = new JSONArray(subtitlesJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.getJSONObject(i);
                String src = obj.optString("src", "");
                if (src.isEmpty()) continue;
                String label = obj.optString("label", "English");
                // Track ids double as the menu's selection key (matched
                // against Format.id later), so duplicate labels need to stay
                // distinguishable.
                while (subtitleLabels.contains(label)) {
                    label = label + " (2)";
                }
                boolean isDefault = obj.optBoolean("default", i == 0);
                MediaItem.SubtitleConfiguration config = new MediaItem.SubtitleConfiguration.Builder(Uri.parse(src))
                        .setMimeType(subtitleMimeType(src))
                        .setLanguage(label.toLowerCase(java.util.Locale.US))
                        .setLabel(label)
                        .setId(label)
                        .setSelectionFlags(isDefault ? C.SELECTION_FLAG_DEFAULT : 0)
                        .build();
                configs.add(config);
                subtitleLabels.add(label);
                subtitleUrlByLabel.put(label, src);
                if (isDefault && defaultSubtitleLabel == null) defaultSubtitleLabel = label;
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to parse subtitles JSON", e);
        }
        if (defaultSubtitleLabel == null && !subtitleLabels.isEmpty()) {
            defaultSubtitleLabel = subtitleLabels.get(0);
        }
        return configs;
    }

    // Forcing every subtitle track to WebVTT regardless of its real format
    // was an unverified assumption - if a track is actually SRT/ASS/TTML,
    // parsing it as WebVTT silently yields zero cues (track selectable,
    // nothing ever renders, no error). Infer the real format from the file
    // extension instead, only defaulting to VTT when the extension doesn't
    // say otherwise.
    private static String subtitleMimeType(String url) {
        String lower = url.toLowerCase(java.util.Locale.US);
        int query = lower.indexOf('?');
        String path = query >= 0 ? lower.substring(0, query) : lower;
        if (path.endsWith(".srt")) return MimeTypes.APPLICATION_SUBRIP;
        if (path.endsWith(".ssa") || path.endsWith(".ass")) return MimeTypes.TEXT_SSA;
        if (path.endsWith(".ttml") || path.endsWith(".dfxp") || path.endsWith(".xml")) return MimeTypes.APPLICATION_TTML;
        return MimeTypes.TEXT_VTT;
    }

    // Looks up this exact anime + episode's real opening/ending timestamps
    // once the player reports a real duration (needed for AniSkip's
    // episodeLength query param) - only once per episode, not on every
    // progress tick.
    private void maybeFetchSkipTimes() {
        if (skipTimesFetched || player == null) return;
        long durationMs = player.getDuration();
        if (durationMs <= 0) return;
        skipTimesFetched = true;
        final String title = animeTitle;
        final String episode = episodeNumber;
        AniSkipClient.fetchSkipIntervals(title, episode, durationMs / 1000, handler, new AniSkipClient.Callback() {
            // The answer can arrive after the viewer moved on to another episode.
            private boolean stillPlaying() {
                return java.util.Objects.equals(title, animeTitle) && java.util.Objects.equals(episode, episodeNumber);
            }

            @Override
            public void onResult(AniSkipClient.SkipInterval opening, AniSkipClient.SkipInterval ending, AniSkipClient.SkipInterval recap) {
                if (!stillPlaying()) return;
                if (introInterval == null) introInterval = opening;
                if (outroInterval == null) outroInterval = ending;
                if (recapInterval == null) recapInterval = recap;
            }

            @Override
            public void onFailed() {
                if (!stillPlaying() || skipTimesRetries >= MAX_SKIP_TIMES_RETRIES) return;
                skipTimesRetries++;
                handler.postDelayed(() -> {
                    if (!stillPlaying()) return;
                    skipTimesFetched = false;
                    maybeFetchSkipTimes();
                }, SKIP_TIMES_RETRY_MS);
            }
        });
    }

    private static AniSkipClient.SkipInterval readSkipRange(Intent intent, String prefix) {
        long startMs = intent.getLongExtra(prefix + "StartMs", -1);
        long endMs = intent.getLongExtra(prefix + "EndMs", -1);
        if (startMs < 0 || endMs <= startMs) return null;
        return new AniSkipClient.SkipInterval(startMs, endMs);
    }

    // After a stream swap the player must be where the viewer was. If it is
    // ready somewhere clearly earlier (the new stream started over), seek
    // there. Stays armed - checked on ready and every tick - until the
    // position is right, the viewer seeks themselves, or the window passes.
    private void enforceResumePosition() {
        if (resumeGuardMs <= 0 || player == null) return;
        if (android.os.SystemClock.elapsedRealtime() - resumeGuardSince > RESUME_GUARD_WINDOW_MS) {
            resumeGuardMs = -1;
            return;
        }
        if (player.getPlaybackState() != Player.STATE_READY) return;
        if (player.getCurrentPosition() >= resumeGuardMs - 3_000) {
            resumeGuardMs = -1;
            return;
        }
        Log.w(TAG, "Stream started at " + player.getCurrentPosition() + "ms, resuming at " + resumeGuardMs + "ms");
        player.seekTo(resumeGuardMs);
    }

    /**
     * A segment request that hangs can keep the player "buffering" for a minute or more before
     * ExoPlayer's own retries give up. When the buffer has not grown at all for STALL_RECOVER_MS,
     * rebuild the player at the same spot (fresh connections); if that happens again soon after,
     * the link or CDN node is bad, so look the episode up again and continue from here.
     */
    private void checkStall() {
        if (player == null || activityStopped || offlinePlayback
                || player.getPlaybackState() != Player.STATE_BUFFERING || !player.getPlayWhenReady()
                || player.getCurrentPosition() <= 0) {
            stallSinceMs = -1;
            return;
        }
        long now = android.os.SystemClock.elapsedRealtime();
        long buffered = player.getBufferedPosition();
        if (stallSinceMs < 0 || buffered > stallBufferedMs + 500) {
            // Data is still arriving: a slow connection, not a dead one.
            stallSinceMs = now;
            stallBufferedMs = buffered;
            return;
        }
        if (now - stallSinceMs < STALL_RECOVER_MS) return;
        stallSinceMs = -1;
        if (now - lastStallRecoveryAt > 120_000) stallRecoveries = 0;
        lastStallRecoveryAt = now;
        stallRecoveries++;
        if (stallRecoveries == 1) {
            Log.w(TAG, "Playback stalled at " + player.getCurrentPosition() + "ms, rebuilding the player");
            retryPlayback();
        } else if (awaitedMode == null && !handover.active()) { // else another stream is on its way already
            Log.w(TAG, "Playback stalled again, fetching a fresh stream link");
            final long resumeAt = Math.max(lastKnownPositionMs, player.getCurrentPosition());
            resolveNatively(episodeNumber, currentMode, resumeAt, true, false, this::retryPlayback);
        }
    }

    private void updateProgress() {
        if (player == null || userSeeking || awaitingStream) return;
        enforceResumePosition();
        long duration = Math.max(player.getDuration(), 0);
        long position = Math.max(player.getCurrentPosition(), 0);
        if (position > 0) lastKnownPositionMs = position;
        checkStall();
        // A stall recovery rebuilds the player or moves to another server, releasing this one: the
        // rest of this tick must not touch it (that was a crash on player.getBufferedPercentage()).
        if (player == null || awaitingStream) return;
        if (duration > 0) {
            seekBar.setProgress((int) ((position * 1000) / duration));
            seekBar.setSecondaryProgress(player.getBufferedPercentage() * 10);
            textRemainingTime.setText(timeLabel(position, duration));
        }

        boolean shouldShowIntro = introInterval != null
                && position >= introInterval.startMs && position < introInterval.endMs;
        if (shouldShowIntro && autoSkipIntro && !introAutoSkipped) {
            // "Auto-Skip Intro" (Settings): jump past the opening once.
            introAutoSkipped = true;
            player.seekTo(Math.max(0, introInterval.endMs));
            showGestureIndicator("Skipped intro");
            handler.postDelayed(() -> gestureIndicator.setVisibility(View.GONE), 1200);
            shouldShowIntro = false;
        }
        // A recap ("previously on ...") gets the same button, relabelled.
        boolean inRecap = !shouldShowIntro && recapInterval != null
                && position >= recapInterval.startMs && position < recapInterval.endMs;
        recapShowing = inRecap;
        if ((shouldShowIntro || inRecap) && btnSkipIntro.getVisibility() != View.VISIBLE) {
            btnSkipIntro.setText(inRecap ? "Skip Recap" : "Skip Intro");
            btnSkipIntro.setVisibility(View.VISIBLE);
        } else if (!shouldShowIntro && !inRecap && btnSkipIntro.getVisibility() == View.VISIBLE) {
            btnSkipIntro.setVisibility(View.GONE);
        }

        boolean shouldShowOutro = outroInterval != null
                && position >= outroInterval.startMs && position < outroInterval.endMs;
        // While Next Episode is up (see updatePostPlay) it stands in for Skip Outro.
        boolean nextEpisodeUp = nextEpisodeNumber() != null && !postPlayDismissed && !nextEpisodeTriggered;
        boolean showSkipOutro = shouldShowOutro && !nextEpisodeUp;
        if (showSkipOutro && btnSkipOutro.getVisibility() != View.VISIBLE) {
            btnSkipOutro.setVisibility(View.VISIBLE);
        } else if (!showSkipOutro && btnSkipOutro.getVisibility() == View.VISIBLE) {
            btnSkipOutro.setVisibility(View.GONE);
        }

        // Report before updatePostPlay(): it may switch to the next episode,
        // after which this position would be reported under the new one.
        maybeReportProgress(position, duration);
        maybePrefetchNextNatively(duration, position);
        updatePostPlay(duration, position, shouldShowOutro);
    }

    // Watch history lives in JS (Preferences storage) - the native player has
    // no way to write it directly, so it has to report its position back
    // over the bridge periodically, the same way it already reports discrete
    // events (mode switch, next episode, episode picks). Throttled to once
    // every few seconds; onStop() forces one final report so backing out or
    // backgrounding mid-episode still saves the real position.
    private long lastProgressReportRealtimeMs = 0;

    private void maybeReportProgress(long position, long duration) {
        if (duration <= 0) return;
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - lastProgressReportRealtimeMs < PROGRESS_REPORT_INTERVAL_MS) return;
        lastProgressReportRealtimeMs = now;
        ExoPlayerPlugin.notifyProgressUpdate(animeTitle, episodeNumber, currentMode, position, duration);
    }

    private void reportProgressNow() {
        if (player == null) return;
        long duration = Math.max(player.getDuration(), 0);
        long position = Math.max(player.getCurrentPosition(), 0);
        if (duration <= 0) return;
        lastProgressReportRealtimeMs = android.os.SystemClock.elapsedRealtime();
        ExoPlayerPlugin.notifyProgressUpdate(animeTitle, episodeNumber, currentMode, position, duration);
    }

    // Netflix post-play: once the credits start (or, without an outro
    // marker, in the last stretch of the episode) show "Next Episode" with a
    // white fill that grows over NEXT_EPISODE_COUNTDOWN_MS of playback, then
    // advance. It runs on playback position, so pausing pauses it too.
    // "Watch Credits" (shown when there's no Skip Outro) dismisses it.
    private void updatePostPlay(long duration, long position, boolean inOutro) {
        if (duration <= 0 || nextEpisodeTriggered) return;
        boolean nearEnd = duration - position <= NEXT_EPISODE_THRESHOLD_MS;
        boolean want = nextEpisodeNumber() != null && !postPlayDismissed && (inOutro || nearEnd);
        if (!want) {
            hidePostPlay();
            return;
        }
        if (postPlayStartMs < 0 || position < postPlayStartMs) postPlayStartMs = position;
        btnNextEpisode.setVisibility(View.VISIBLE);
        btnWatchCredits.setVisibility(inOutro ? View.GONE : View.VISIBLE);
        // With "Autoplay Next Episode" off the button just waits to be tapped.
        float progress = autoPlayNext
                ? Math.min(1f, (position - postPlayStartMs) / (float) NEXT_EPISODE_COUNTDOWN_MS)
                : 0f;
        nextEpisodeFill.animate().cancel();
        nextEpisodeFill.animate().scaleX(progress).setDuration(450).start();
        if (autoPlayNext && progress >= 1f) triggerNextEpisode();
    }

    private void hidePostPlay() {
        postPlayStartMs = -1;
        btnNextEpisode.setVisibility(View.GONE);
        btnWatchCredits.setVisibility(View.GONE);
        nextEpisodeFill.animate().cancel();
        nextEpisodeFill.setScaleX(0f);
    }

    // The real next entry in the episode list JS supplied - null when this is
    // the last one or no list was given (never a guessed number).
    private String nextEpisodeNumber() {
        for (int i = 0; i < episodeOptions.size() - 1; i++) {
            if (episodeNumbersMatch(episodeOptions.get(i).number, episodeNumber)) return episodeOptions.get(i + 1).number;
        }
        return null;
    }

    // "12:03 / 23:16": how far in, and how long the whole is.
    private String timeLabel(long position, long duration) {
        return formatTime(Math.max(position, 0)) + " / " + formatTime(Math.max(duration, 0));
    }

    // Netflix shows remaining time as m:ss (or h:mm:ss for long videos).
    private String formatTime(long ms) {
        long totalSeconds = ms / 1000;
        long hours = totalSeconds / 3600;
        long minutes = (totalSeconds % 3600) / 60;
        long seconds = totalSeconds % 60;
        if (hours > 0) return String.format(java.util.Locale.US, "%d:%02d:%02d", hours, minutes, seconds);
        return String.format(java.util.Locale.US, "%d:%02d", minutes, seconds);
    }

    private void showControls() {
        if (screenLocked) return;
        // Get the scrub preview ready before it is needed.
        if (sprites == null && player != null && player.getPlaybackState() == Player.STATE_READY && !inPip()) ensurePreviewPlayer();
        setControlsVisible(true);
        scheduleAutoHide();
    }

    private void scheduleAutoHide() {
        handler.removeCallbacks(hideControlsRunnable);
        if (player != null && player.isPlaying()) {
            handler.postDelayed(hideControlsRunnable, CONTROLS_HIDE_DELAY_MS);
        }
    }

    private boolean chromeVisible = true;

    // Fades the chrome and, once hidden, makes it INVISIBLE so its (now
    // transparent) buttons stop catching taps meant for the gesture layer.
    // The skip/post-play buttons ride up above the bottom bar while it's
    // shown and drop back to the corner when it hides.
    private void setControlsVisible(boolean visible) {
        if (visible && screenLocked) return;
        chromeVisible = visible;
        if (visible) syncLevelSliders();
        controlsRoot.animate().cancel();
        if (visible) {
            controlsRoot.setVisibility(View.VISIBLE);
            controlsRoot.animate().alpha(1f).setDuration(220).start();
        } else {
            controlsRoot.animate().alpha(0f).setDuration(220)
                    .withEndAction(() -> { if (!chromeVisible) controlsRoot.setVisibility(View.INVISIBLE); })
                    .start();
        }
        postPlayContainer.animate().cancel();
        postPlayContainer.animate().translationY(visible ? -dp(84) : 0f).setDuration(220).start();
        liftSubtitles(visible);
    }

    // While the controls show, subtitles sit above the seek bar and buttons instead of on top of them.
    // The dub-sync subtitle layer moves with the normal one.
    private void liftExtraSubtitles(int bottom) {
        if (syncSubtitleView != null) syncSubtitleView.setPadding(0, 0, 0, bottom);
    }

    private void liftSubtitles(boolean controlsShown) {
        // The subtitle area is shortened from the bottom rather than given a bottom margin: subtitle
        // files place most lines at an explicit "last line" position, which the margin does not move.
        int bottom = controlsShown ? dp(104) : 0;
        SubtitleView view = playerView != null ? playerView.getSubtitleView() : null;
        if (view != null) view.setPadding(0, 0, 0, bottom);
        liftExtraSubtitles(bottom);
    }

    private boolean controlsVisible() {
        return chromeVisible;
    }

    private void setupGestures() {
        gestureDetector = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            // Hold anywhere: 2x speed until you let go.
            @Override
            public void onLongPress(MotionEvent e) {
                if (screenLocked || player == null || longPressSpeed) return;
                longPressSpeed = true;
                player.setPlaybackSpeed(2f);
                showGestureIndicator("2x speed");
            }

            @Override
            public boolean onSingleTapConfirmed(MotionEvent e) {
                if (screenLocked) {
                    flashUnlockButton();
                    return true;
                }
                setControlsVisible(!controlsVisible());
                if (controlsVisible()) scheduleAutoHide();
                return true;
            }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                if (screenLocked) return true;
                int width = playerView.getWidth();
                if (e.getX() < width * 0.4f) {
                    seekBy(-SEEK_STEP_MS);
                } else if (e.getX() > width * 0.6f) {
                    seekBy(SEEK_STEP_MS);
                }
                return true;
            }
        });

        View overlay = findViewById(R.id.gesture_overlay);
        overlay.setOnTouchListener((v, event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL) endGestureHold();
            gestureDetector.onTouchEvent(event);
            return true;
        });
    }

    // Brightness (left) and volume (right) sliders shown with the controls.
    // They drive the same values as the swipe gestures, and both stay in step.
    private void setupLevelSliders() {
        sliderBrightness.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (!fromUser) return;
                currentBrightness = Math.max(0.02f, progress / 100f);
                WindowManager.LayoutParams params = getWindow().getAttributes();
                params.screenBrightness = currentBrightness;
                getWindow().setAttributes(params);
                scheduleAutoHide();
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) { }

            @Override
            public void onStopTrackingTouch(SeekBar bar) { scheduleAutoHide(); }
        });
        sliderVolume.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (!fromUser || audioManager == null) return;
                int max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(progress * max / 100f), 0);
                scheduleAutoHide();
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) { }

            @Override
            public void onStopTrackingTouch(SeekBar bar) { scheduleAutoHide(); }
        });
        syncLevelSliders();
    }

    private void syncLevelSliders() {
        if (sliderBrightness != null) sliderBrightness.setProgress(Math.round(currentBrightness * 100));
        if (sliderVolume != null && audioManager != null) {
            int max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            int current = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC);
            sliderVolume.setProgress(max > 0 ? Math.round(current * 100f / max) : 0);
        }
    }

    private void hideGestureIndicatorNow() {
        if (gestureIndicator != null) gestureIndicator.setVisibility(View.GONE);
    }

    private void endGestureHold() {
        if (longPressSpeed) {
            longPressSpeed = false;
            if (player != null) player.setPlaybackSpeed(playbackSpeed);
            handler.removeCallbacks(hideGestureRunnable);
            if (gestureIndicator != null) gestureIndicator.setVisibility(View.GONE);
        }
    }

    // Remote controls and keyboards (TV remote, Bluetooth remote, headset buttons): arrows seek,
    // OK / space / media keys play and pause.
    @Override
    public boolean onKeyDown(int keyCode, android.view.KeyEvent event) {
        if (player != null && !screenLocked && openPanel == null) {
            switch (keyCode) {
                case android.view.KeyEvent.KEYCODE_DPAD_LEFT:
                case android.view.KeyEvent.KEYCODE_MEDIA_REWIND:
                    seekBy(-SEEK_STEP_MS);
                    return true;
                case android.view.KeyEvent.KEYCODE_DPAD_RIGHT:
                case android.view.KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                    seekBy(SEEK_STEP_MS);
                    return true;
                case android.view.KeyEvent.KEYCODE_DPAD_CENTER:
                case android.view.KeyEvent.KEYCODE_ENTER:
                case android.view.KeyEvent.KEYCODE_SPACE:
                case android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                    togglePlayPause();
                    return true;
                case android.view.KeyEvent.KEYCODE_MEDIA_PLAY:
                    player.setPlayWhenReady(true);
                    return true;
                case android.view.KeyEvent.KEYCODE_MEDIA_PAUSE:
                    player.setPlayWhenReady(false);
                    return true;
                default:
                    break;
            }
        }
        return super.onKeyDown(keyCode, event);
    }

    private void showGestureIndicator(String text) {
        gestureIndicator.setText(text);
        gestureIndicator.setVisibility(View.VISIBLE);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // Dialogs and the system shade pull the bars back in; hide them again.
        if (hasFocus) {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    // ---- Picture-in-Picture -------------------------------------------------

    private static final String ACTION_PIP_TOGGLE = "com.anicli.stream.PIP_TOGGLE";
    private android.content.BroadcastReceiver pipReceiver;

    private boolean pipSupported() {
        return android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O
                && getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    private boolean inPip() {
        return android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.N && isInPictureInPictureMode();
    }

    private android.app.PictureInPictureParams buildPipParams() {
        int w = 16, h = 9;
        if (player != null) {
            androidx.media3.common.VideoSize vs = player.getVideoSize();
            if (vs.width > 0 && vs.height > 0) { w = vs.width; h = vs.height; }
        }
        if (enhanceAmbientOn && enhanceLive.fullAspect > 0f) { w = Math.round(enhanceLive.fullAspect * 1000f); h = 1000; }
        // The system rejects ratios outside 1:2.39 .. 2.39:1.
        double ratio = (double) w / h;
        if (ratio > 2.39) { w = 239; h = 100; } else if (ratio < 1 / 2.39) { w = 100; h = 239; }

        boolean playing = player != null && player.getPlayWhenReady();
        java.util.ArrayList<android.app.RemoteAction> actions = new java.util.ArrayList<>();
        android.app.PendingIntent pi = android.app.PendingIntent.getBroadcast(this, 0,
                new Intent(ACTION_PIP_TOGGLE).setPackage(getPackageName()),
                android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);
        actions.add(new android.app.RemoteAction(
                android.graphics.drawable.Icon.createWithResource(this, playing ? R.drawable.ic_pause : R.drawable.ic_play),
                playing ? "Pause" : "Play", playing ? "Pause" : "Play", pi));

        android.app.PictureInPictureParams.Builder b = new android.app.PictureInPictureParams.Builder()
                .setAspectRatio(new android.util.Rational(w, h))
                .setActions(actions);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            // Swiping home while a video plays shrinks it to PiP automatically.
            b.setAutoEnterEnabled(playing && !screenLocked);
            b.setSeamlessResizeEnabled(true);
        }
        return b.build();
    }

    private void updatePipParams() {
        if (!pipSupported()) return;
        try {
            setPictureInPictureParams(buildPipParams());
        } catch (IllegalStateException | IllegalArgumentException e) {
            Log.w("ExoPlayerActivity", "PiP params rejected", e);
        }
    }

    private void enterPip() {
        if (!pipSupported() || player == null) return;
        try {
            enterPictureInPictureMode(buildPipParams());
        } catch (IllegalStateException | IllegalArgumentException e) {
            Log.w("ExoPlayerActivity", "enter PiP failed", e);
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Android 12+ enters PiP by itself (setAutoEnterEnabled); older
        // versions need it requested here while a video is playing.
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.S
                && player != null && player.getPlayWhenReady() && !screenLocked && !awaitingStream) {
            enterPip();
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPip, android.content.res.Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPip, newConfig);
        if (isInPip) {
            // A tiny window has no room for chrome: hide every overlay.
            handler.removeCallbacks(hideControlsRunnable);
            controlsRoot.setVisibility(View.INVISIBLE);
            chromeVisible = false;
            postPlayContainer.setVisibility(View.GONE);
            unlockContainer.setVisibility(View.GONE);
            // Entering PiP can be reported twice: never register a second receiver.
            if (pipReceiver != null) return;
            pipReceiver = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (player == null) return;
                    player.setPlayWhenReady(!player.getPlayWhenReady());
                    updatePipParams();
                }
            };
            android.content.IntentFilter f = new android.content.IntentFilter(ACTION_PIP_TOGGLE);
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(pipReceiver, f, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(pipReceiver, f);
            }
        } else {
            if (pipReceiver != null) {
                try { unregisterReceiver(pipReceiver); } catch (IllegalArgumentException ignored) { }
                pipReceiver = null;
            }
            // Skip and Next Episode live in here; it was hidden for the small window.
            postPlayContainer.setVisibility(View.VISIBLE);
            if (!activityStopped) setControlsVisible(true);
        }
    }

    // Memory pressure: give back the image caches (both refill on demand).
    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            thumbCache.evictAll();
            if (sprites != null) sprites.trim();
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        activityStopped = false;
        // Back on screen: earbud and headset play/pause reach the player again.
        playerSession.attach(this, player);
    }

    // The app is told the player closed the moment it starts closing, not when Android gets round to
    // destroying it: that can be seconds later, and until then the app still showed its own "player
    // open" page underneath, so leaving took a second Back.
    private boolean closedNotified = false;

    private void notifyClosedOnce() {
        if (closedNotified) return;
        closedNotified = true;
        ExoPlayerPlugin.notifyPlayerClosed();
    }

    @Override
    public void finish() {
        reportProgressNow(); // the app stops listening once it hears "closed"
        notifyClosedOnce();
        super.finish();
    }

    @Override
    protected void onStop() {
        super.onStop();
        activityStopped = true;
        releasePreviewPlayer();
        reportProgressNow();
        // In Picture-in-Picture the window is still on screen: keep playing.
        // (Closing the PiP window also stops the activity, but by then the
        // system has already left PiP mode, so this pauses as before.)
        if (player != null && !inPip()) {
            player.pause();
            // Off screen the session would let earbuds put back in (in-ear detection sends Play)
            // resume the episode with nothing showing. onStart attaches it again.
            playerSession.release();
        }
    }

    @Override
    protected void onDestroy() {
        if (enhanceTuner != null) enhanceTuner.release();
        if (enhanceStats != null) enhanceStats.release();
        unregisterEnhanceThermalGuard();
        if (enhanceAudio != null) enhanceAudio.release();
        enhanceAudio = null;
        super.onDestroy();
        if (openPanel != null && openPanel.isShowing()) openPanel.dismiss();
        openPanel = null;
        thumbLoader.shutdownNow();
        if (isFinishing()) notifyClosedOnce();
        if (currentActivity != null && currentActivity.get() == this) currentActivity = null;
        handler.removeCallbacksAndMessages(null);
        if (pipReceiver != null) {
            try { unregisterReceiver(pipReceiver); } catch (IllegalArgumentException ignored) { }
            pipReceiver = null;
        }
        resolveToken++;
        cancelHandover();
        releasePreviewPlayer();
        clearPreviewFrames();
        if (sprites != null) {
            sprites.release();
            sprites = null;
        }
        playerSession.release();
        if (player != null) {
            player.release();
            player = null;
        }
    }
}
