package com.anicli.stream;

import android.content.Intent;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ExoPlayerPlugin")
public class ExoPlayerPlugin extends Plugin {

    // The plugin of the page that is up now, so the (separate) ExoPlayerActivity can notify
    // JS listeners of in-player actions - e.g. the sub/dub toggle, which
    // requires re-resolving the stream through the JS scraper and can't be
    // done natively.
    private static ExoPlayerPlugin activeInstance;

    // Every new page has a new plugin (a WebView restarted after its renderer died, too): the player's
    // events go to that one from the start, not only once it has asked for something to be played.
    @Override
    public void load() {
        activeInstance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) activeInstance = null;
    }

    /** Whether there is an app behind the player at all. */
    static boolean isAppAlive() {
        return activeInstance != null;
    }

    // Enhance settings for cloud sync (see cloudAccount.ts): read as JSON, write back the merged copy.
    @PluginMethod
    public void getEnhancePrefs(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("json", VideoEnhance.exportPrefs(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void setEnhancePrefs(PluginCall call) {
        String json = call.getString("json");
        if (json != null) VideoEnhance.importPrefs(getContext(), json);
        call.resolve();
    }

    @PluginMethod
    public void play(PluginCall call) {
        Intent intent = buildPlayIntent(call);
        if (intent == null) {
            call.reject("Must provide a video URL");
            return;
        }

        // ExoPlayerActivity is singleTask: if it's already open (showing its
        // loading spinner) this is delivered to it via onNewIntent instead
        // of stacking a second player.
        getActivity().startActivity(intent);

        JSObject ret = new JSObject();
        ret.put("success", true);
        call.resolve(ret);
    }

    // The stream for the episode after `afterEpisode`, resolved ahead of
    // time while the app's WebView is still active. The player starts it by
    // itself when Next Episode is pressed (or the countdown ends), so going
    // to the next episode never waits on JavaScript - which may be throttled
    // or not running at all after the WebView has been hidden behind the
    // player for a whole episode.
    @PluginMethod
    public void setNextEpisode(PluginCall call) {
        String afterEpisode = call.getString("afterEpisode");
        String mode = call.getString("mode", "sub");
        Intent intent = buildPlayIntent(call);
        PlayerScreen activity = PlayerScreen.current();
        if (intent == null || afterEpisode == null || activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> activity.setPrefetchedNext(afterEpisode, mode, intent));
        call.resolve();
    }

    // Same extras for play() and setNextEpisode(); null when there's no URL.
    private Intent buildPlayIntent(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) return null;
        String title = call.getString("title", "AniStream");
        String episode = call.getString("episode", "1");
        String referer = call.getString("referer", "https://zokoanime.video/");
        String mode = call.getString("mode", "sub");
        JSArray subtitles = call.getArray("subtitles");
        JSArray qualities = call.getArray("qualities");
        JSArray episodes = call.getArray("episodes");
        boolean isFallback = call.getBoolean("isFallback", false);
        JSObject intro = call.getObject("intro");
        JSObject outro = call.getObject("outro");
        Double startPositionMs = call.getDouble("startPositionMs");
        boolean autoSkipIntro = call.getBoolean("autoSkipIntro", false);
        boolean autoPlayNext = call.getBoolean("autoPlayNext", true);
        boolean hasDub = call.getBoolean("hasDub", true);
        boolean subtitlesEnabled = call.getBoolean("subtitlesEnabled", true);
        String defaultQuality = call.getString("defaultQuality", "Auto");
        String aspectRatio = call.getString("aspectRatio", "fit");
        String spriteVtt = call.getString("spriteVtt");
        boolean offline = call.getBoolean("offline", false);

        Intent intent = new Intent(getContext(), ExoPlayerActivity.class);
        intent.putExtra("url", url);
        intent.putExtra("title", title);
        intent.putExtra("art", call.getString("art"));
        intent.putExtra("episode", episode);
        intent.putExtra("referer", referer);
        intent.putExtra("mode", mode);
        intent.putExtra("subtitles", subtitles != null ? subtitles.toString() : null);
        intent.putExtra("qualities", qualities != null ? qualities.toString() : null);
        intent.putExtra("episodes", episodes != null ? episodes.toString() : null);
        intent.putExtra("isFallback", isFallback);
        intent.putExtra("offline", offline);
        intent.putExtra("autoSkipIntro", autoSkipIntro);
        intent.putExtra("autoPlayNext", autoPlayNext);
        intent.putExtra("hasDub", hasDub);
        intent.putExtra("subtitlesEnabled", subtitlesEnabled);
        intent.putExtra("defaultQuality", defaultQuality != null ? defaultQuality : "Auto");
        intent.putExtra("aspectRatio", aspectRatio != null ? aspectRatio : "fit");
        String preferredAudio = call.getString("preferredAudio");
        if (preferredAudio != null) intent.putExtra("preferredAudio", preferredAudio);
        if (spriteVtt != null && !spriteVtt.isEmpty()) intent.putExtra("spriteVtt", spriteVtt);
        putSkipRange(intent, "intro", intro);
        putSkipRange(intent, "outro", outro);
        if (startPositionMs != null && startPositionMs > 0) {
            intent.putExtra("startPositionMs", Math.round(startPositionMs));
        }
        return intent;
    }

    // Chapter markers from the stream's sources payload, in seconds - passed
    // on as <prefix>StartMs / <prefix>EndMs extras. Missing or empty (0/0)
    // markers are simply omitted.
    private static void putSkipRange(Intent intent, String prefix, JSObject range) {
        if (range == null) return;
        double start = range.optDouble("start", -1);
        double end = range.optDouble("end", -1);
        if (start < 0 || end <= start) return;
        intent.putExtra(prefix + "StartMs", Math.round(start * 1000));
        intent.putExtra(prefix + "EndMs", Math.round(end * 1000));
    }

    // Opens the player straight away in its loading state (title + spinner,
    // no URL yet) so there's no blocking "resolving" screen in the app; the
    // stream arrives later through play().
    @PluginMethod
    public void open(PluginCall call) {
        Intent intent = new Intent(getContext(), ExoPlayerActivity.class);
        intent.putExtra("title", call.getString("title", "AniStream"));
        intent.putExtra("art", call.getString("art"));
        intent.putExtra("episode", call.getString("episode", "1"));
        intent.putExtra("mode", call.getString("mode", "sub"));
        getActivity().startActivity(intent);
        call.resolve();
    }

    // Stream resolution failed - show it inside the open player.
    // The streaming site has a new address: the player's own lookups follow it.
    @PluginMethod
    public void setSiteHost(PluginCall call) {
        if (NativeStreamResolver.setHost(call.getString("host"))) call.resolve();
        else call.reject("Not a valid https address");
    }

    @PluginMethod
    public void fail(PluginCall call) {
        String message = call.getString("message", "Couldn't load this episode.");
        PlayerScreen activity = PlayerScreen.current();
        if (activity == null) {
            call.reject("Player is not open");
            return;
        }
        activity.runOnUiThread(() -> activity.showLoadFailure(message));
        call.resolve();
    }

    // Every playback error, for the app's error reports (the player recovers on its own; this only
    // tells). `host`: the stream's host - never the full URL, which can carry tokens.
    static void notifyPlaybackError(String title, String episode, String mode, String serverId, String streamUrl, String code, String message) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        if (title != null) data.put("title", title);
        if (episode != null) data.put("episode", episode);
        if (mode != null) data.put("mode", mode);
        if (serverId != null) data.put("serverId", serverId);
        if (streamUrl != null) {
            try { data.put("host", android.net.Uri.parse(streamUrl).getHost()); } catch (Exception ignored) { }
        }
        if (code != null) data.put("code", code);
        data.put("message", message != null ? message : "Playback error");
        activeInstance.notifyListeners("playbackError", data);
    }

    /** "Open Downloads" on the player's offline message: the player is closing. */
    static void notifyOpenDownloads() {
        if (activeInstance == null) return;
        activeInstance.notifyListeners("openDownloads", new JSObject());
    }

    static void notifyPlayerClosed() {
        if (activeInstance == null) return;
        activeInstance.notifyListeners("playerClosed", new JSObject());
    }

    // The stream failed with an HTTP error (e.g. 404). JS resolves the same
    // episode again - what closing and reopening it does - and play()s it
    // at positionMs.
    // `seasonPrefix` is part of the shared player; anime has no seasons inside a title, so it is always "" here.
    static boolean notifyReloadRequested(String title, String seasonPrefix, String episode, String mode, long positionMs) {
        if (activeInstance == null) return false;
        JSObject data = new JSObject();
        data.put("title", title);
        data.put("episode", episode);
        data.put("mode", mode);
        data.put("positionMs", positionMs);
        activeInstance.notifyListeners("reloadRequested", data);
        return true;
    }

    // The player started the prefetched next episode on its own; JS records
    // it as the playing episode (for watch history) and prefetches the one
    // after it.
    static void notifyNextEpisodeStarted(String title, String seasonPrefix, String episode, String mode, String url) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("title", title);
        data.put("episode", episode);
        data.put("mode", mode);
        data.put("url", url);
        activeInstance.notifyListeners("nextEpisodeStarted", data);
    }

    static void notifyModeSwitchRequested(String title, String episode, String newMode, long positionMs) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("positionMs", positionMs);
        data.put("title", title);
        data.put("episode", episode);
        data.put("mode", newMode);
        activeInstance.notifyListeners("modeSwitchRequested", data);
    }

    static void notifyNextEpisodeRequested(String title, String seasonPrefix, String episode) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("title", title);
        data.put("episode", episode);
        activeInstance.notifyListeners("nextEpisodeRequested", data);
    }

    static void notifyEpisodeSelected(String title, String episode, String selectedNumber) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("title", title);
        data.put("episode", episode);
        data.put("selectedNumber", selectedNumber);
        activeInstance.notifyListeners("episodeSelected", data);
    }

    // The native player is the only place playback position actually lives -
    // JS (and its watch-history storage) only finds out by being told,
    // periodically, the same way the other in-player actions are reported.
    static void notifyProgressUpdate(String title, String seasonPrefix, String episode, String mode, long positionMs, long durationMs) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("title", title);
        data.put("episode", episode);
        data.put("mode", mode);
        data.put("positionMs", positionMs);
        data.put("durationMs", durationMs);
        activeInstance.notifyListeners("progressUpdate", data);
    }

    static void notifySubtitleToggled(boolean enabled) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("subtitlesEnabled", enabled);
        activeInstance.notifyListeners("subtitleToggled", data);
    }

    static void notifyQualitySelected(String quality) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("quality", quality);
        activeInstance.notifyListeners("qualitySelected", data);
    }

    static void notifyAspectRatioChanged(String aspectRatio) {
        if (activeInstance == null) return;
        JSObject data = new JSObject();
        data.put("aspectRatio", aspectRatio);
        activeInstance.notifyListeners("aspectRatioChanged", data);
    }
}
