package com.anicli.stream;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.Nullable;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.database.DatabaseProvider;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.cache.Cache;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.NoOpCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.offline.DefaultDownloadIndex;
import androidx.media3.exoplayer.offline.DefaultDownloaderFactory;
import androidx.media3.exoplayer.offline.Download;
import androidx.media3.exoplayer.offline.DownloadCursor;
import androidx.media3.exoplayer.offline.DownloadManager;
import androidx.media3.exoplayer.offline.DownloadService;
import androidx.media3.exoplayer.offline.DownloaderFactory;
import androidx.media3.exoplayer.scheduler.Requirements;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;

/**
 * Process-wide offline store for downloaded videos: one Media3 cache
 * (app-private files, never evicted - the user deletes downloads explicitly)
 * and the DownloadManager that fills it.
 *
 * MediaDownloadService keeps the process alive while downloads run, so they carry on when the app is
 * closed. The queue order, pauses, the storage limit and "Wi-Fi only" are kept here, natively, so they
 * hold without the app's screens. The same cache serves offline playback (see
 * {@link #cacheDataSourceFactory}).
 */
@UnstableApi
final class MediaDownloads {

    interface Listener {
        /** A download changed state or made progress. Always called on the main thread. */
        void onChanged(String id, String state, @Nullable String reason, float percent, long bytes, @Nullable String error);
    }

    private static final long PROGRESS_INTERVAL_MS = 1000;
    private static final String PREFS = "downloads";
    private static final String ORDER = "order", PAUSED = "paused", PAUSED_ALL = "pausedAll",
            WIFI_ONLY = "wifiOnly", MAX_BYTES = "maxBytes";
    private static MediaDownloads instance;

    static synchronized MediaDownloads get(Context context) {
        if (instance == null) instance = new MediaDownloads(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final SharedPreferences prefs;
    private final Cache cache;
    private final DownloadManager manager;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final java.util.List<Listener> listeners = new java.util.concurrent.CopyOnWriteArrayList<>();

    private final Runnable progressTicker = new Runnable() {
        @Override
        public void run() {
            boolean active = false;
            for (Download d : manager.getCurrentDownloads()) {
                if (d.state == Download.STATE_DOWNLOADING) {
                    active = true;
                    emit(d, null);
                }
            }
            if (!active) return;
            // The limit or the phone filled up while downloading: stop before storage runs out.
            if (overLimit() || noSpace()) rebalance();
            main.postDelayed(this, PROGRESS_INTERVAL_MS);
        }
    };

    private MediaDownloads(Context context) {
        this.context = context;
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        DatabaseProvider db = new StandaloneDatabaseProvider(context);
        File dir = new File(context.getFilesDir(), "downloads");
        cache = new SimpleCache(dir, new NoOpCacheEvictor(), db);
        final java.util.concurrent.Executor executor = Executors.newFixedThreadPool(3);
        final Cache store = cache;
        // Each download gets its own HTTP source with the headers saved in its
        // request (see headersData): one shared factory let two parallel downloads
        // overwrite each other's Referer, and a download resumed after a restart
        // had none at all - both ended in 403s.
        DownloaderFactory downloaders = request -> {
            DefaultHttpDataSource.Factory http = buildHttp(readHeadersData(request.data));
            CacheDataSource.Factory source = new CacheDataSource.Factory()
                    .setCache(store)
                    .setUpstreamDataSourceFactory(http);
            return new DefaultDownloaderFactory(source, executor).createDownloader(request);
        };
        manager = new DownloadManager(context, new DefaultDownloadIndex(db), downloaders);
        manager.setMaxParallelDownloads(DownloadRules.MAX_RUNNING);
        // Lost connection: downloads wait and carry on from what is already cached once a
        // network is back, instead of failing and having to be started again. More retries
        // before a download is given up as failed.
        manager.setRequirements(requirements());
        manager.setMinRetryCount(8);
        manager.addListener(new DownloadManager.Listener() {
            @Override
            public void onInitialized(DownloadManager m) {
                rebalance();
                emitAll();
            }

            @Override
            public void onDownloadChanged(DownloadManager m, Download download, @Nullable Exception finalException) {
                emit(download, finalException != null ? finalException.getMessage() : null);
                rebalance();
                main.removeCallbacks(progressTicker);
                main.postDelayed(progressTicker, PROGRESS_INTERVAL_MS);
            }

            @Override
            public void onDownloadRemoved(DownloadManager m, Download download) {
                forgetPause(download.request.id);
                for (Listener l : listeners) l.onChanged(download.request.id, "removed", null, 0f, 0L, null);
                rebalance();
            }

            @Override
            public void onDownloadsPausedChanged(DownloadManager m, boolean downloadsPaused) {
                emitAll();
            }

            @Override
            public void onWaitingForRequirementsChanged(DownloadManager m, boolean waiting) {
                emitAll();
            }
        });
        // A DownloadManager starts paused; this also resumes whatever was
        // queued or half-finished when the app was last closed.
        if (!prefs.getBoolean(PAUSED_ALL, false)) manager.resumeDownloads();
    }

    DownloadManager manager() { return manager; }

    void addListener(Listener l) { listeners.add(l); }
    void removeListener(Listener l) { listeners.remove(l); }

    // ---- queue, pauses and settings (main thread) -------------------------------

    /**
     * Lets the first downloads of the queue run and holds the rest back, then makes sure the
     * service is up while something runs.
     */
    void rebalance() {
        if (!manager.isInitialized()) return;
        List<Download> current = manager.getCurrentDownloads();
        List<String> unfinished = new ArrayList<>();
        for (Download d : current) {
            if (d.state != Download.STATE_REMOVING) unfinished.add(d.request.id);
        }
        List<String> order = DownloadRules.order(savedOrder(), unfinished);
        saveOrder(order);
        Map<String, Integer> plan = DownloadRules.plan(order, paused(), overLimit(), noSpace());
        boolean running = false;
        for (Download d : current) {
            Integer reason = plan.get(d.request.id);
            if (reason == null) continue;
            if (reason == DownloadRules.RUN) running = true;
            if (d.stopReason != reason) manager.setStopReason(d.request.id, reason);
        }
        if (running && !manager.getDownloadsPaused()) startService();
    }

    /** Keeps the process alive while downloading (the service stops itself when there is nothing left). */
    private void startService() {
        try {
            DownloadService.startForeground(context, MediaDownloadService.class);
        } catch (IllegalStateException e) {
            // Android 12+ refuses a start from the background (thrown here): the download goes on
            // while the app process lives, and the service starts when the app is opened.
            android.util.Log.w("MediaDownloads", "download service not started", e);
        }
    }

    void pause(String id) {
        Set<String> paused = paused();
        paused.add(id);
        prefs.edit().putStringSet(PAUSED, paused).apply();
        rebalance();
    }

    void resume(String id) {
        forgetPause(id);
        if (manager.getDownloadsPaused()) {
            prefs.edit().putBoolean(PAUSED_ALL, false).apply();
            manager.resumeDownloads();
        }
        rebalance();
    }

    void prioritize(String id) {
        saveOrder(DownloadRules.toFront(savedOrder(), id));
        rebalance();
    }

    /** Pauses or resumes every download; resuming also lifts single pauses. */
    void setPausedAll(boolean pausedAll) {
        SharedPreferences.Editor edit = prefs.edit().putBoolean(PAUSED_ALL, pausedAll);
        if (!pausedAll) edit.remove(PAUSED);
        edit.apply();
        if (pausedAll) manager.pauseDownloads();
        else manager.resumeDownloads();
        rebalance();
    }

    /** maxBytes 0 means no limit. */
    void configure(boolean wifiOnly, long maxBytes) {
        prefs.edit().putBoolean(WIFI_ONLY, wifiOnly).putLong(MAX_BYTES, Math.max(0, maxBytes)).apply();
        manager.setRequirements(requirements());
        rebalance();
        emitAll();
    }

    private Requirements requirements() {
        return new Requirements(prefs.getBoolean(WIFI_ONLY, false) ? Requirements.NETWORK_UNMETERED : Requirements.NETWORK);
    }

    private void forgetPause(String id) {
        Set<String> paused = paused();
        if (paused.remove(id)) prefs.edit().putStringSet(PAUSED, paused).apply();
    }

    /** A copy: the set SharedPreferences hands out must not be changed. */
    private Set<String> paused() {
        return new HashSet<>(prefs.getStringSet(PAUSED, new HashSet<>()));
    }

    private List<String> savedOrder() {
        String saved = prefs.getString(ORDER, "");
        return saved.isEmpty() ? new ArrayList<>() : new ArrayList<>(Arrays.asList(saved.split("\n")));
    }

    private void saveOrder(List<String> order) {
        String joined = android.text.TextUtils.join("\n", order);
        if (!joined.equals(prefs.getString(ORDER, ""))) prefs.edit().putString(ORDER, joined).apply();
    }

    private boolean overLimit() {
        long max = prefs.getLong(MAX_BYTES, 0);
        return max > 0 && cache.getCacheSpace() >= max;
    }

    private boolean noSpace() {
        return context.getFilesDir().getUsableSpace() < DownloadRules.SPACE_RESERVE;
    }

    // ---- headers --------------------------------------------------------------

    /**
     * Request headers the stream's CDN insists on: browser-like defaults, a
     * Referer/Origin from {@code referer}, then the provider's own headers
     * (which win).
     */
    static Map<String, String> streamHeaders(@Nullable String referer, @Nullable Map<String, String> extra) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Accept", "*/*");
        headers.put("Accept-Language", "en-US,en;q=0.9");
        headers.put("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36");
        if (referer != null && !referer.isEmpty()) {
            headers.put("Referer", referer);
            try {
                android.net.Uri u = android.net.Uri.parse(referer);
                if (u.getScheme() != null && u.getHost() != null) {
                    headers.put("Origin", u.getScheme() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : ""));
                }
            } catch (Exception ignored) {
            }
        }
        if (extra != null) headers.putAll(extra);
        return headers;
    }

    /** A fresh HTTP source sending {@code headers} (never shared between downloads). */
    static DefaultHttpDataSource.Factory buildHttp(@Nullable Map<String, String> headers) {
        return new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15_000)
                .setReadTimeoutMs(20_000)
                .setDefaultRequestProperties(headers != null ? headers : streamHeaders(null, null));
    }

    /** Headers as stored in DownloadRequest.data, so they survive an app restart. */
    static byte[] headersData(Map<String, String> headers) {
        org.json.JSONObject o = new org.json.JSONObject();
        try {
            for (Map.Entry<String, String> e : headers.entrySet()) o.put(e.getKey(), e.getValue());
        } catch (org.json.JSONException ignored) {
        }
        return o.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
    }

    /** The headers saved with a request; null for downloads queued before headers were saved. */
    @Nullable
    static Map<String, String> readHeadersData(@Nullable byte[] data) {
        if (data == null || data.length == 0) return null;
        try {
            org.json.JSONObject o = new org.json.JSONObject(new String(data, java.nio.charset.StandardCharsets.UTF_8));
            Map<String, String> out = new HashMap<>();
            java.util.Iterator<String> keys = o.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = o.optString(k, "");
                if (!v.isEmpty()) out.put(k, v);
            }
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    // ---- reading ----------------------------------------------------------------

    /** Reads downloaded media from the cache first and falls back to the network. */
    DataSource.Factory cacheDataSourceFactory(DataSource.Factory network) {
        return new CacheDataSource.Factory()
                .setCache(cache)
                .setUpstreamDataSourceFactory(network)
                .setCacheWriteDataSinkFactory(null) // playback never adds to the offline store
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);
    }

    /** Every download the manager knows about. */
    java.util.List<Download> all() {
        java.util.List<Download> out = new java.util.ArrayList<>();
        try (DownloadCursor cursor = manager.getDownloadIndex().getDownloads()) {
            while (cursor.moveToNext()) out.add(cursor.getDownload());
        } catch (IOException e) {
            android.util.Log.w("MediaDownloads", "reading the download index failed", e);
        }
        return out;
    }

    /** Which qualities and audio tracks of this stream were saved; empty for a single file such as an MP4. */
    java.util.List<androidx.media3.common.StreamKey> savedParts(String url) {
        for (Download d : all()) {
            if (d.request.uri.toString().equals(url)) return d.request.streamKeys;
        }
        return java.util.Collections.emptyList();
    }

    File subtitleDir() {
        File dir = new File(context.getFilesDir(), "download_subs");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        return dir;
    }

    static String safeName(String id) {
        return id.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    /** { state, reason } as the app's screens show it; reason is null unless the download is held up. */
    String[] describe(Download d) {
        switch (d.state) {
            case Download.STATE_COMPLETED: return new String[] { "completed", null };
            case Download.STATE_FAILED: return new String[] { "failed", null };
            case Download.STATE_REMOVING: return new String[] { "removing", null };
            default: break;
        }
        if (manager.getDownloadsPaused() || d.stopReason == DownloadRules.PAUSED) return new String[] { "paused", null };
        if (d.stopReason == DownloadRules.LIMIT) return new String[] { "stopped", "limit" };
        if (d.stopReason == DownloadRules.NO_SPACE) return new String[] { "stopped", "space" };
        if (d.stopReason == DownloadRules.WAIT_TURN) return new String[] { "queued", null };
        if (d.state == Download.STATE_DOWNLOADING || d.state == Download.STATE_RESTARTING) {
            return new String[] { "downloading", null };
        }
        if (manager.isWaitingForRequirements()) {
            return new String[] { "stopped", prefs.getBoolean(WIFI_ONLY, false) ? "wifi" : "network" };
        }
        return new String[] { "queued", null };
    }

    static float percentOf(Download d) {
        return d.state == Download.STATE_COMPLETED ? 100f : Math.max(0f, d.getPercentDownloaded());
    }

    private void emitAll() {
        for (Download d : manager.getCurrentDownloads()) emit(d, null);
    }

    private void emit(Download d, @Nullable String error) {
        String[] state = describe(d);
        for (Listener l : listeners) l.onChanged(d.request.id, state[0], state[1], percentOf(d), d.getBytesDownloaded(), error);
    }
}
