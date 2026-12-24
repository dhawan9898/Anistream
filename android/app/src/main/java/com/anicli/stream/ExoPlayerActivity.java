package com.anicli.stream;

import android.content.Intent;
import android.util.Log;
import android.view.View;

import androidx.media3.common.util.UnstableApi;

import org.json.JSONArray;

import java.util.Map;

/**
 * AniStream's player: the shared PlayerScreen plus Sub and Dub, episodes looked up inside the player,
 * and opening and ending times from AniSkip.
 */
@UnstableApi
public class ExoPlayerActivity extends PlayerScreen {

    // Native stream resolution (see NativeStreamResolver): bumped per request
    // so a slow answer for something the viewer has moved on from is dropped.
    private int resolveToken = 0;
    private boolean nativePrefetchStarted = false;
    private static final long NATIVE_PREFETCH_REMAINING_MS = 180_000;
    // A lookup that failed (busy service, no connection) is asked again for this episode, a few times.
    private int skipTimesRetries = 0;
    private static final int MAX_SKIP_TIMES_RETRIES = 3;
    private static final long SKIP_TIMES_RETRY_MS = 20_000;
    // Position of the last automatic re-resolve: a later failure well past it
    // (an expired link on a long episode) gets another one.
    private long reloadedAtMs;

    // Resolves `number` in `mode` inside the player and starts it, continuing
    // at resumeMs. When that can't be done (no episode id, no server answers)
    // `fallback` hands the request to the app's JavaScript as before.
    // `announce` tells JS which episode/audio is now playing, so watch
    // history and its own bookkeeping follow.
    // Downloaded in this audio: the app has the file, so nothing is looked up on the network for it.
    private boolean isSaved(String number, String mode) {
        for (EpisodeOption option : episodeOptions) {
            if (PlayerRules.episodeNumbersMatch(option.number, number)) return ("," + option.saved + ",").contains("," + mode + ",");
        }
        return false;
    }

    /** The id the streaming site knows this episode by; null for one on the viewer's own server. */
    private String siteIdFor(String number) {
        String id = episodeIdFor(number);
        return id == null || id.isEmpty() || id.startsWith("jf-") ? null : id;
    }

    @Override
    void resolveNatively(final String number, final String mode, final long resumeMs,
                                 final boolean fresh, final boolean announce, final Runnable fallback) {
        final int token = ++resolveToken;
        final String episodeId = siteIdFor(number);
        // `fresh` means the saved copy (or the last link) just failed: that one does go to the network.
        // No id: not an episode of the streaming site (the viewer's own server), so the app looks it up.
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
            if (announce) ExoPlayerPlugin.notifyNextEpisodeStarted(animeTitle, seasonPrefix, number, mode, r.url);
        };
        if (handOverTo(intent, r.url, tellApp, retry)) return;
        tellApp.run();
        setIntent(intent);
        loadFromIntent(intent);
    }

    // Warms the next episode's stream shortly before the current one ends,
    // so Next / the countdown starts it at once with a fresh link.
    @Override
    void onProgressTick(long duration, long position) {
        if (nativePrefetchStarted || duration <= 0 || duration - position > NATIVE_PREFETCH_REMAINING_MS) return;
        String next = nextEpisodeNumber();
        String id = siteIdFor(next);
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

    /**
     * Dubs often start their story a different number of seconds in than the subbed episode, while the
     * provider serves the same caption file for both. When the dub's captions are literally the sub's
     * files, shift them by how far the provider's own intro marker moved between the two streams, so the
     * subtitles follow the dub without any manual setting. Nothing happens when the files differ (the
     * provider already timed them for this stream) or a marker is missing.
     */
    @Override
    void onSubtitlesListed() {
        final String number = episodeNumber;
        final String id = siteIdFor(number);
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
    // The audio ("sub" / "dub") asked for while the current one plays on, until its stream takes over.
    private String awaitedMode;
    private final Runnable awaitedModeTimeout = () -> endAwaitedSwitch(true);

    private static String modeName(String mode) {
        return "dub".equals(mode) ? "Dub" : "Sub";
    }

    @Override
    void endAwaitedSwitch(boolean tellViewer) {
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
        ExoPlayerPlugin.notifyNextEpisodeStarted(animeTitle, seasonPrefix, episodeNumber, currentMode, pendingVideoUrl);
    }

    /** A stream for the episode already playing (the other audio) opens behind it. False: load it the normal way. */
    private boolean handOverTo(final Intent intent, String url, final Runnable committed, final Runnable retry) {
        String mode = intent.getStringExtra("mode");
        final String newMode = mode != null && !mode.isEmpty() ? mode : currentMode;
        String title = intent.getStringExtra("title");
        if (completingHandover || !canHandOver() || intent.getBooleanExtra("offline", false)
                || !PlayerRules.episodeNumbersMatch(intent.getStringExtra("episode"), episodeNumber)
                || (title != null && !title.equals(animeTitle))
                || !(newMode.equals(currentMode) || newMode.equals(awaitedMode))) return false;
        String referer = intent.getStringExtra("referer");
        // From here on the stream itself is what is waited for; StreamHandover has its own time limit.
        handler.removeCallbacks(awaitedModeTimeout);
        startHandover(url, referer == null || referer.isEmpty() ? defaultReferer() : referer, null,
                intent.getStringExtra("subtitles"), false, () -> {
                    Intent now = new Intent(intent);
                    // Where the viewer is by now, not where they were when they asked.
                    now.putExtra("startPositionMs", player != null ? Math.max(0L, player.getCurrentPosition()) : lastKnownPositionMs);
                    pendingResumeMs = -1;
                    reportProgressNow();
                    if (committed != null) committed.run();
                    setIntent(now);
                    loadFromIntent(now);
                }, error -> {
                    if (awaitedMode != null && retry != null) {
                        retry.run();
                    } else if (awaitedMode != null) {
                        endAwaitedSwitch(true);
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

    // Looks up this exact anime + episode's real opening/ending timestamps
    // once the player reports a real duration (needed for AniSkip's
    // episodeLength query param) - only once per episode, not on every
    // progress tick.
    @Override
    void maybeFetchSkipTimes() {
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
            public void onResult(SkipInterval opening, SkipInterval ending, SkipInterval recap) {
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

    // ---- What AniStream adds to the shared player -----------------------------------------------

    @Override
    String appName() { return "AniStream"; }

    @Override
    boolean drawnPicture() { return true; }

    @Override
    boolean framePreviews() { return true; }

    @Override
    String defaultReferer() { return "https://zokoanime.video/"; }

    @Override
    boolean canReachApp() { return ExoPlayerPlugin.isAppAlive(); }

    @Override
    void addAppHeaders(Map<String, String> headers) {
        headers.put("Accept", "*/*");
        headers.put("Accept-Language", "en-US,en;q=0.9");
    }

    @Override
    String episodeLabel() {
        return "Episode " + (episodeNumber != null ? episodeNumber : "1") + ("dub".equals(currentMode) ? " · Dub" : "");
    }

    @Override
    void onNewStream(Intent intent, String videoUrl) {
        skipTimesRetries = 0;
        nativePrefetchStarted = false;
    }

    @Override
    protected void onDestroy() {
        resolveToken++;
        super.onDestroy();
    }

    @Override
    void onSubtitlePicked(String label) {
        ExoPlayerPlugin.notifySubtitleToggled(label != null);
    }

    @Override
    void onQualityPicked(String label) {
        ExoPlayerPlugin.notifyQualitySelected(label);
    }

    @Override
    void onAspectPicked(String key) {
        ExoPlayerPlugin.notifyAspectRatioChanged(key);
    }

    @Override
    boolean awaitingSwitch() { return awaitedMode != null; }

    @Override
    void setAsideAwaitedSwitch() {
        boolean appIsAsked = awaitedMode != null;
        cancelHandover();
        if (appIsAsked) tellAppWhatPlays();
    }

    @Override
    void onSwitchFailed() {
        if (awaitedMode == null) return;
        handover.cancel();
        handoverCommit = null;
        endAwaitedSwitch(true);
    }

    @Override
    void adoptAwaitedSwitch() {
        currentMode = awaitedMode;
        awaitedMode = null;
        handler.removeCallbacks(awaitedModeTimeout);
    }

    /** The app shows the new audio loading; here the current one plays on until it is there. */
    @Override
    boolean isAlreadyOnItsWay(Intent intent, String videoUrl) {
        return (videoUrl == null || videoUrl.isEmpty()) && awaitedMode != null && canHandOver()
                && awaitedMode.equals(intent.getStringExtra("mode"))
                && PlayerRules.episodeNumbersMatch(intent.getStringExtra("episode"), episodeNumber);
    }

    @Override
    boolean handOverTo(Intent intent, String videoUrl) {
        return handOverTo(intent, videoUrl, null, null);
    }

    // A dead link is usually gone after a fresh lookup of the episode (that's why closing and
    // reopening it works): do that once, and again only when playback got further meanwhile.
    @Override
    boolean findAnotherStream(final Runnable giveUp) {
        final String key = episodeNumber + "|" + currentMode;
        if (offlinePlayback || (key.equals(reloadAttemptedKey) && lastKnownPositionMs - reloadedAtMs <= 30_000)) return false;
        Log.w(TAG, "Looking episode " + key + " up again");
        final long resumeAt = lastKnownPositionMs;
        final String number = episodeNumber;
        final String mode = currentMode;
        final String title = animeTitle;
        final String id = siteIdFor(number);
        releasePlayer();
        hideProblem();
        showLoadingState();
        lastKnownPositionMs = resumeAt;
        pendingResumeMs = resumeAt;
        pendingResumeEpisode = number;
        reloadedAtMs = resumeAt;
        reloadAttemptedKey = key;
        if (id != null) NativeStreamResolver.forget(id, mode);
        resolveNatively(number, mode, resumeAt, true, false, () -> {
            if (!ExoPlayerPlugin.notifyReloadRequested(title, seasonPrefix, number, mode, resumeAt)) giveUp.run();
        });
        return true;
    }

    // The stream on screen stays there, buffering, while a fresh link is fetched.
    @Override
    void recoverFromRepeatedStall() {
        resolveNatively(episodeNumber, currentMode, lastKnownPositionMs, true, false, this::retryPlayback);
    }

    // Sub is the Japanese original, dub is English; a file's own tag may say otherwise.
    @Override
    java.util.List<String> sourceLanguages() {
        return java.util.Collections.singletonList("sub".equals(currentMode) ? "Japanese" : "English");
    }

    @Override
    java.util.List<OptionSheet.Row> audioChoices() {
        java.util.List<OptionSheet.Row> audioRows = new java.util.ArrayList<>();
        boolean isSub = "sub".equals(currentMode);
        audioRows.add(OptionSheet.Row.choice("Japanese", isSub, () -> {
            if (isSub) return;
            requestModeSwitch();
        }).detail("Original"));
        if (hasDub || !isSub) {
            audioRows.add(OptionSheet.Row.choice("English", !isSub, () -> {
                if (!isSub) return;
                requestModeSwitch();
            }).detail("Dub"));
        }
        return audioRows;
    }

    // AniStream picks the server itself: a fresh lookup asks them all again.
    @Override
    void tryAnotherServer() {
        reloadAttemptedKey = null;
        if (!findAnotherStream(this::showPlaybackError)) showPlaybackError();
    }
}
