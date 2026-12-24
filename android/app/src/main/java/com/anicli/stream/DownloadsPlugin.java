package com.anicli.stream;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.hls.HlsManifest;
import androidx.media3.exoplayer.offline.Download;
import androidx.media3.exoplayer.offline.DownloadHelper;
import androidx.media3.exoplayer.offline.DownloadRequest;
import androidx.media3.exoplayer.trackselection.ExoTrackSelection;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * JS bridge for offline downloads (see MediaDownloads). The web layer keeps
 * the episode metadata; this side owns the media files and reports progress
 * through "downloadChanged" events.
 */
@UnstableApi
@CapacitorPlugin(name = "DownloadsPlugin", permissions = {
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }) })
public class DownloadsPlugin extends Plugin {

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean updating = new AtomicBoolean(false);
    /** A checked update whose install screen has not been opened yet. */
    private static File pendingInstall;
    /** The screens ask to wait, e.g. while a video plays. */
    private static boolean installHeld;
    private boolean resumed;
    private MediaDownloads downloads;
    private final MediaDownloads.Listener listener = (id, state, reason, percent, bytes, error) -> {
        JSObject e = describe(id, state, reason, percent, bytes);
        if (error != null)
            e.put("error", error);
        notifyListeners("downloadChanged", e);
    };

    private static JSObject describe(String id, String state, String reason, float percent, long bytes) {
        JSObject e = new JSObject();
        e.put("id", id);
        e.put("state", state);
        if (reason != null)
            e.put("reason", reason);
        e.put("percent", Math.round(percent * 10f) / 10f);
        e.put("bytes", bytes);
        return e;
    }

    @Override
    public void load() {
        downloads = MediaDownloads.get(getContext());
        downloads.addListener(listener);
        // Not while an update downloads: this also runs when the screen is rebuilt.
        if (!updating.get()) io.execute(() -> AppUpdater.deleteLeftover(getContext()));
    }

    @Override
    protected void handleOnResume() {
        resumed = true;
        openWaitingInstall();
        // Space may have been freed, and a service Android refused to start can start now.
        downloads.rebalance();
    }

    @Override
    protected void handleOnPause() {
        resumed = false;
    }

    @Override
    protected void handleOnDestroy() {
        if (downloads != null)
            downloads.removeListener(listener);
        io.shutdownNow();
    }

    /**
     * start({ id, url, referer, headers, maxHeight, subtitles: [{ src, label,
     * default }] })
     * Resolves { subtitles } with the caption files saved next to the video
     * (file:// URIs usable offline) once the download has been queued.
     */
    @PluginMethod
    public void start(PluginCall call) {
        final String id = call.getString("id");
        final String url = call.getString("url");
        if (id == null || id.isEmpty() || url == null || url.isEmpty()) {
            call.reject("id and url are required");
            return;
        }
        // Android 13+: the download's progress notification needs a yes. Asked once; downloads work either way.
        if (Build.VERSION.SDK_INT >= 33 && resumed && getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "notificationsAnswered");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void notificationsAnswered(PluginCall call) {
        begin(call);
    }

    private void begin(PluginCall call) {
        final String id = call.getString("id");
        final String url = call.getString("url");
        final String referer = call.getString("referer");
        final java.util.Map<String, String> headers = readHeaders(call.getObject("headers"));
        final int maxHeight = call.getInt("maxHeight", 720);
        final JSArray subs = call.getArray("subtitles");

        io.execute(() -> {
            final JSArray saved = saveSubtitles(id, subs, referer, headers);
            // DownloadHelper wants a thread with a Looper; the main one will do.
            getActivity().runOnUiThread(() -> prepareAndQueue(call, id, url, referer, headers, maxHeight, saved));
        });
    }

    private void prepareAndQueue(PluginCall call, String id, String url, String referer,
            java.util.Map<String, String> headers, int maxHeight, JSArray savedSubs) {
        try {
            MediaDownloads dl = MediaDownloads.get(getContext());
            final java.util.Map<String, String> streamHeaders = MediaDownloads.streamHeaders(referer, headers);
            MediaItem.Builder item = new MediaItem.Builder().setUri(Uri.parse(url));
            String lower = url.toLowerCase(java.util.Locale.US);
            if (lower.contains(".mpd"))
                item.setMimeType(MimeTypes.APPLICATION_MPD);
            else if (!lower.contains(".mp4") && !lower.contains(".mkv") && !lower.contains(".webm"))
                item.setMimeType(MimeTypes.APPLICATION_M3U8);
            // Highest rendition up to the chosen height (the helper prefers
            // the best bitrate within the limit).
            androidx.media3.exoplayer.trackselection.DefaultTrackSelector.Parameters params = DownloadHelper
                    .getDefaultTrackSelectorParameters(getContext())
                    .buildUpon()
                    .setTrackTypeDisabled(androidx.media3.common.C.TRACK_TYPE_TEXT, true)
                    .setMaxVideoSize(Integer.MAX_VALUE, Math.max(144, maxHeight))
                    .build();
            DownloadHelper helper = DownloadHelper.forMediaItem(
                    item.build(), params, new DefaultRenderersFactory(getContext()),
                    MediaDownloads.buildHttp(streamHeaders));
            helper.prepare(new DownloadHelper.Callback() {
                @Override
                public void onPrepared(@NonNull DownloadHelper h, boolean tracksInfoAvailable) {
                    DownloadRequest request = h.getDownloadRequest(id, MediaDownloads.headersData(streamHeaders));
                    long size = estimate(h);
                    h.release();
                    if (!DownloadRules.fits(size, getContext().getFilesDir().getUsableSpace())) {
                        deleteSubtitles(id);
                        call.reject("Not enough free space on this device. Delete a download or free some storage.", "NO_SPACE");
                        return;
                    }
                    dl.manager().addDownload(request);
                    JSObject ret = new JSObject();
                    ret.put("subtitles", savedSubs);
                    call.resolve(ret);
                }

                @Override
                public void onPrepareError(@NonNull DownloadHelper h, @NonNull IOException e) {
                    h.release();
                    deleteSubtitles(id);
                    call.reject("Couldn't prepare the download: " + e.getMessage());
                }
            });
        } catch (RuntimeException e) {
            deleteSubtitles(id);
            call.reject("Couldn't start the download: " + e.getMessage());
        }
    }

    /** Roughly how much the picked rendition takes (HLS only: its length and bitrate are known), else -1. */
    private static long estimate(DownloadHelper helper) {
        try {
            Object manifest = helper.getManifest();
            if (!(manifest instanceof HlsManifest))
                return -1;
            long bitrate = 0;
            int renderers = helper.getMappedTrackInfo(0).getRendererCount();
            for (int r = 0; r < renderers; r++)
                for (ExoTrackSelection s : helper.getTrackSelections(0, r))
                    bitrate += Math.max(0, s.getSelectedFormat().bitrate);
            return DownloadRules.estimateBytes(bitrate, ((HlsManifest) manifest).mediaPlaylist.durationUs);
        } catch (RuntimeException e) {
            return -1;
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        if (id == null) {
            call.reject("id is required");
            return;
        }
        deleteSubtitles(id);
        // Media3's DownloadManager may only be used from the thread that created it.
        onMain(call, () -> MediaDownloads.get(getContext()).manager().removeDownload(id));
    }

    /** list() -> { downloads: [{ id, state, percent, bytes }] } */
    @PluginMethod
    public void list(PluginCall call) {
        io.execute(() -> {
            JSArray out = new JSArray();
            MediaDownloads dl = MediaDownloads.get(getContext());
            for (Download d : dl.all()) {
                String[] state = dl.describe(d);
                out.put(describe(d.request.id, state[0], state[1], MediaDownloads.percentOf(d), d.getBytesDownloaded()));
            }
            JSObject ret = new JSObject();
            ret.put("downloads", out);
            call.resolve(ret);
        });
    }

    /** Pauses or resumes every download. */
    @PluginMethod
    public void setPaused(PluginCall call) {
        boolean paused = call.getBoolean("paused", false);
        onMain(call, () -> downloads.setPausedAll(paused));
    }

    @PluginMethod
    public void pause(PluginCall call) {
        String id = call.getString("id", "");
        onMain(call, () -> downloads.pause(id));
    }

    @PluginMethod
    public void resume(PluginCall call) {
        String id = call.getString("id", "");
        onMain(call, () -> downloads.resume(id));
    }

    /** Moves a download to the front of the queue. */
    @PluginMethod
    public void prioritize(PluginCall call) {
        String id = call.getString("id", "");
        onMain(call, () -> downloads.prioritize(id));
    }

    /** configure({ wifiOnly, maxBytes }): maxBytes 0 means no storage limit. */
    @PluginMethod
    public void configure(PluginCall call) {
        boolean wifiOnly = call.getBoolean("wifiOnly", false);
        // optLong: call.getLong answers null for a value that arrives as an Integer.
        long maxBytes = call.getData().optLong("maxBytes", 0);
        onMain(call, () -> downloads.configure(wifiOnly, maxBytes));
    }

    private void onMain(PluginCall call, Runnable action) {
        getActivity().runOnUiThread(() -> {
            action.run();
            call.resolve();
        });
    }

    // ---- captions -----------------------------------------------------------

    // Caption files are separate from the HLS stream, so they are saved too
    // (best effort: a failed caption never blocks the video download).
    private static java.util.Map<String, String> readHeaders(JSObject obj) {
        java.util.Map<String, String> out = new java.util.HashMap<>();
        if (obj == null)
            return out;
        java.util.Iterator<String> keys = obj.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            String v = obj.optString(k, "");
            if (!v.isEmpty())
                out.put(k, v);
        }
        return out;
    }

    private JSArray saveSubtitles(String id, JSArray subs, String referer, java.util.Map<String, String> headers) {
        JSArray saved = new JSArray();
        if (subs == null)
            return saved;
        File dir = MediaDownloads.get(getContext()).subtitleDir();
        String base = MediaDownloads.safeName(id);
        for (int i = 0; i < subs.length(); i++) {
            try {
                JSONObject s = subs.getJSONObject(i);
                String src = s.optString("src", "");
                if (!src.startsWith("http"))
                    continue;
                File out = new File(dir, base + "_" + i + ".vtt");
                HttpURLConnection c = (HttpURLConnection) new URL(src).openConnection();
                c.setConnectTimeout(10_000);
                c.setReadTimeout(15_000);
                if (referer != null && !referer.isEmpty())
                    c.setRequestProperty("Referer", referer);
                if (headers != null)
                    for (java.util.Map.Entry<String, String> h : headers.entrySet())
                        c.setRequestProperty(h.getKey(), h.getValue());
                c.setRequestProperty("User-Agent",
                        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36");
                try (InputStream in = c.getInputStream(); FileOutputStream fos = new FileOutputStream(out)) {
                    byte[] buf = new byte[8192];
                    int n;
                    long total = 0;
                    while ((n = in.read(buf)) > 0 && total < 2_000_000) {
                        fos.write(buf, 0, n);
                        total += n;
                    }
                } finally {
                    c.disconnect();
                }
                JSObject o = new JSObject();
                o.put("src", Uri.fromFile(out).toString());
                o.put("label", s.optString("label", "Subtitles"));
                o.put("default", s.optBoolean("default", false));
                saved.put(o);
            } catch (JSONException | IOException | RuntimeException e) {
                android.util.Log.w("DownloadsPlugin", "caption " + i + " not saved", e);
            }
        }
        return saved;
    }

    private void deleteSubtitles(String id) {
        File dir = MediaDownloads.get(getContext()).subtitleDir();
        final String prefix = MediaDownloads.safeName(id) + "_";
        File[] files = dir.listFiles((d, name) -> name.startsWith(prefix));
        if (files != null)
            for (File f : files) // noinspection ResultOfMethodCallIgnored
                f.delete();
    }

    /**
     * installUpdate({ url, expectedSize? }): downloads the release APK, checks it (see AppUpdater) and opens
     * Android's installer. Reports "updateProgress" { percent } while it downloads. Resolves { opened }:
     * false when the installer waits for the app to be on screen and no video playing; it then opens by
     * itself and reports "updateInstallerOpened".
     */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        final String url = call.getString("url", "");
        // optLong: a size below 2^31 arrives as an Integer, for which call.getLong answers null.
        final long expectedSize = call.getData().optLong("expectedSize", -1);
        if (!updating.compareAndSet(false, true)) {
            call.reject("The update is already downloading.");
            return;
        }
        // Its own thread: a slow download must not hold up saving captions on `io`.
        new Thread(() -> {
            try {
                File apk = AppUpdater.fetch(getContext(), url, expectedSize, (bytes, total) -> {
                    JSObject progress = new JSObject();
                    progress.put("percent", total > 0 ? Math.min(100, bytes * 100 / total) : 0);
                    notifyListeners("updateProgress", progress);
                });
                getActivity().runOnUiThread(() -> {
                    pendingInstall = apk;
                    try {
                        JSObject ret = new JSObject();
                        ret.put("opened", openPendingInstall());
                        call.resolve(ret);
                    } catch (RuntimeException e) {
                        call.reject("Android could not open the installer.", e);
                    }
                });
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Unknown error", e);
            } finally {
                updating.set(false);
            }
        }, "app-update").start();
    }

    /** setInstallHold({ hold }): true while a video plays, so the installer does not open over it. */
    @PluginMethod
    public void setInstallHold(PluginCall call) {
        boolean hold = call.getBoolean("hold", false);
        getActivity().runOnUiThread(() -> {
            installHeld = hold;
            openWaitingInstall();
            call.resolve();
        });
    }

    private void openWaitingInstall() {
        try {
            openPendingInstall();
        } catch (RuntimeException e) {
            android.util.Log.w("DownloadsPlugin", "installer not opened", e);
        }
    }

    /**
     * Opens the installer for a waiting update, if the app is on screen and nothing asks it to wait.
     * Android blocks a screen opened from the background. Main thread.
     */
    private boolean openPendingInstall() {
        File apk = pendingInstall;
        if (apk == null || !resumed || installHeld || !apk.exists())
            return false;
        pendingInstall = null;
        AppUpdater.install(getContext(), apk);
        notifyListeners("updateInstallerOpened", new JSObject());
        return true;
    }

    /** openUpdate({ url }): hands the release APK to the phone's browser, for when the in-app update fails. */
    @PluginMethod
    public void openUpdate(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || !AppUpdater.isReleaseUrl(url)) {
            call.reject("Updates can only be downloaded from GitHub over https.");
            return;
        }
        try {
            getContext().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (android.content.ActivityNotFoundException e) {
            call.reject("No browser found. Download the update on another device from github.com/dhawan9898.");
        }
    }

    /**
     * Saves a text file (a backup) where the user can find it: the Downloads folder
     * on Android 10+,
     * the app's own documents folder before that. A file link clicked in the
     * WebView saves nothing.
     * saveTextFile({ name, text, mimeType? }) -> { location }
     */
    @PluginMethod
    public void saveTextFile(PluginCall call) {
        final String name = call.getString("name");
        final String text = call.getString("text");
        final String mime = call.getString("mimeType", "application/json");
        if (name == null || name.isEmpty() || name.contains("/") || text == null) {
            call.reject("name and text are required");
            return;
        }
        io.execute(() -> {
            try {
                byte[] bytes = text.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                String location;
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                    android.content.ContentValues values = new android.content.ContentValues();
                    values.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name);
                    values.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime);
                    values.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH,
                            android.os.Environment.DIRECTORY_DOWNLOADS);
                    android.content.ContentResolver resolver = getContext().getContentResolver();
                    Uri uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null)
                        throw new IOException("Could not create the file in Downloads");
                    try (java.io.OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null)
                            throw new IOException("Could not open the file in Downloads");
                        out.write(bytes);
                    }
                    location = "Downloads/" + name;
                } else {
                    File dir = getContext().getExternalFilesDir(android.os.Environment.DIRECTORY_DOCUMENTS);
                    if (dir == null)
                        dir = getContext().getFilesDir();
                    // noinspection ResultOfMethodCallIgnored
                    dir.mkdirs();
                    File file = new File(dir, name);
                    try (FileOutputStream out = new FileOutputStream(file)) {
                        out.write(bytes);
                    }
                    location = file.getAbsolutePath();
                }
                JSObject ret = new JSObject();
                ret.put("location", location);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Could not save the file: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getCrashReport(PluginCall call) {
        String report = CrashLog.read(getContext());
        JSObject ret = new JSObject();
        ret.put("report", report);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearCrashReport(PluginCall call) {
        CrashLog.clear(getContext());
        call.resolve();
    }
}
