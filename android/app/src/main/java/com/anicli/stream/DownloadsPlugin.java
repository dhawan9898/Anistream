package com.anicli.stream;

import android.content.Intent;
import android.net.Uri;
import androidx.annotation.NonNull;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.offline.Download;
import androidx.media3.exoplayer.offline.DownloadHelper;
import androidx.media3.exoplayer.offline.DownloadRequest;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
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
@CapacitorPlugin(name = "DownloadsPlugin")
public class DownloadsPlugin extends Plugin {

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean updating = new AtomicBoolean(false);
    private MediaDownloads downloads;
    private final MediaDownloads.Listener listener = (id, state, percent, bytes) -> {
        JSObject e = new JSObject();
        e.put("id", id);
        e.put("state", state);
        e.put("percent", Math.round(percent * 10f) / 10f);
        e.put("bytes", bytes);
        notifyListeners("downloadChanged", e);
    };

    @Override
    public void load() {
        downloads = MediaDownloads.get(getContext());
        downloads.addListener(listener);
        // Not while an update downloads: this also runs when the screen is rebuilt.
        if (!updating.get()) io.execute(() -> AppUpdater.deleteLeftover(getContext()));
    }

    @Override
    protected void handleOnDestroy() {
        if (downloads != null) downloads.removeListener(listener);
        io.shutdownNow();
    }

    /**
     * start({ id, url, referer, maxHeight, subtitles: [{ src, label, default }] })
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
        final String referer = call.getString("referer");
        final int maxHeight = call.getInt("maxHeight", 720);
        final JSArray subs = call.getArray("subtitles");

        io.execute(() -> {
            final JSArray saved = saveSubtitles(id, subs, referer);
            // DownloadHelper wants a thread with a Looper; the main one will do.
            getActivity().runOnUiThread(() -> prepareAndQueue(call, id, url, referer, maxHeight, saved));
        });
    }

    private void prepareAndQueue(PluginCall call, String id, String url, String referer, int maxHeight, JSArray savedSubs) {
        try {
            MediaDownloads dl = MediaDownloads.get(getContext());
            dl.applyHeaders(referer);
            MediaItem.Builder item = new MediaItem.Builder().setUri(Uri.parse(url));
            if (!url.toLowerCase(java.util.Locale.US).contains(".mp4")) item.setMimeType(MimeTypes.APPLICATION_M3U8);
            // Highest rendition up to the chosen height (the helper prefers
            // the best bitrate within the limit).
            androidx.media3.exoplayer.trackselection.DefaultTrackSelector.Parameters params =
                    DownloadHelper.getDefaultTrackSelectorParameters(getContext())
                            .buildUpon()
                            .setMaxVideoSize(Integer.MAX_VALUE, Math.max(144, maxHeight))
                            .build();
            DownloadHelper helper = DownloadHelper.forMediaItem(
                    item.build(), params, new DefaultRenderersFactory(getContext()), dl.applyHeaders(referer));
            helper.prepare(new DownloadHelper.Callback() {
                @Override
                public void onPrepared(@NonNull DownloadHelper h) {
                    DownloadRequest request = h.getDownloadRequest(id, null);
                    h.release();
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

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        if (id == null) {
            call.reject("id is required");
            return;
        }
        MediaDownloads.get(getContext()).manager().removeDownload(id);
        deleteSubtitles(id);
        call.resolve();
    }

    /** list() -> { downloads: [{ id, state, percent, bytes }] } */
    @PluginMethod
    public void list(PluginCall call) {
        io.execute(() -> {
            JSArray out = new JSArray();
            for (Download d : MediaDownloads.get(getContext()).all()) {
                JSObject o = new JSObject();
                o.put("id", d.request.id);
                o.put("state", MediaDownloads.stateName(d.state));
                o.put("percent", d.state == Download.STATE_COMPLETED ? 100 : Math.max(0f, d.getPercentDownloaded()));
                o.put("bytes", d.getBytesDownloaded());
                out.put(o);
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
        if (paused) MediaDownloads.get(getContext()).manager().pauseDownloads();
        else MediaDownloads.get(getContext()).manager().resumeDownloads();
        call.resolve();
    }

    // ---- captions -----------------------------------------------------------

    // Caption files are separate from the HLS stream, so they are saved too
    // (best effort: a failed caption never blocks the video download).
    private JSArray saveSubtitles(String id, JSArray subs, String referer) {
        JSArray saved = new JSArray();
        if (subs == null) return saved;
        File dir = MediaDownloads.get(getContext()).subtitleDir();
        String base = MediaDownloads.safeName(id);
        for (int i = 0; i < subs.length(); i++) {
            try {
                JSONObject s = subs.getJSONObject(i);
                String src = s.optString("src", "");
                if (!src.startsWith("http")) continue;
                File out = new File(dir, base + "_" + i + ".vtt");
                HttpURLConnection c = (HttpURLConnection) new URL(src).openConnection();
                c.setConnectTimeout(10_000);
                c.setReadTimeout(15_000);
                if (referer != null) c.setRequestProperty("Referer", referer);
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36");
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
        if (files != null) for (File f : files) //noinspection ResultOfMethodCallIgnored
            f.delete();
    }

    /**
     * installUpdate({ url, expectedSize? }): downloads the release APK, checks it (see AppUpdater) and opens
     * Android's installer. Reports "updateProgress" { percent } while it downloads.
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
                AppUpdater.install(getContext(), apk);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Unknown error", e);
            } finally {
                updating.set(false);
            }
        }, "app-update").start();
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
     * Saves a text file (a backup) where the user can find it: the Downloads folder on Android 10+,
     * the app's own documents folder before that. A file link clicked in the WebView saves nothing.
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
                    values.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS);
                    android.content.ContentResolver resolver = getContext().getContentResolver();
                    Uri uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) throw new IOException("Could not create the file in Downloads");
                    try (java.io.OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) throw new IOException("Could not open the file in Downloads");
                        out.write(bytes);
                    }
                    location = "Downloads/" + name;
                } else {
                    File dir = getContext().getExternalFilesDir(android.os.Environment.DIRECTORY_DOCUMENTS);
                    if (dir == null) dir = getContext().getFilesDir();
                    //noinspection ResultOfMethodCallIgnored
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
