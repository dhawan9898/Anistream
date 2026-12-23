package com.anicli.stream;

import android.os.Handler;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// Mirrors src/services/aniSkipService.ts on the JS side: ani-cli/hianime
// carry no chapter metadata of their own, so this looks the anime up on
// MyAnimeList (via the Jikan API) to get a MAL id, then asks the AniSkip API
// for that exact episode's real opening/ending timestamps. Either half comes
// back null when no real data exists for it - callers must treat that as
// "don't offer to skip it", never fall back to a guessed range.
final class AniSkipClient {
    private static final String TAG = "AniSkipClient";
    private static final int TIMEOUT_MS = 6000;
    private static final ExecutorService executor = Executors.newSingleThreadExecutor();

    // Title -> MAL id (or null if not found), so a multi-episode binge only
    // pays for the MAL lookup once. Used on the executor's thread only.
    private static final Map<String, Integer> malIdCache = new HashMap<>();

    static final class SkipInterval {
        final long startMs;
        final long endMs;

        SkipInterval(long startMs, long endMs) {
            this.startMs = startMs;
            this.endMs = endMs;
        }
    }

    interface Callback {
        /** Any of the three is null when AniSkip has no timestamps for it. */
        void onResult(SkipInterval opening, SkipInterval ending, SkipInterval recap);

        /** The lookup itself failed (busy service, no connection): worth asking again later. */
        void onFailed();
    }

    // Runs the whole lookup on a background thread and delivers the result
    // on mainHandler (the activity's own Handler, tied to the main Looper).
    static void fetchSkipIntervals(String title, String episodeNumber, long episodeLengthSeconds,
                                    Handler mainHandler, Callback callback) {
        executor.execute(() -> {
            try {
                SkipInterval[] result = fetchSkipIntervalsSync(title, episodeNumber, episodeLengthSeconds);
                mainHandler.post(() -> callback.onResult(result[0], result[1], result[2]));
            } catch (Exception e) {
                Log.w(TAG, "Skip-time lookup failed", e);
                mainHandler.post(callback::onFailed);
            }
        });
    }

    private static SkipInterval[] fetchSkipIntervalsSync(String title, String episodeNumber, long episodeLengthSeconds) throws Exception {
        SkipInterval[] none = new SkipInterval[]{null, null, null};
        int epNum;
        try {
            epNum = Integer.parseInt(episodeNumber);
        } catch (Exception e) {
            return none;
        }
        if (title == null || title.isEmpty() || epNum <= 0 || episodeLengthSeconds <= 0) return none;

        Integer malId = resolveMalId(title);
        if (malId == null) return none;

        String url = "https://api.aniskip.com/v2/skip-times/" + malId + "/" + epNum
                + "?types[]=op&types[]=ed&types[]=recap&episodeLength=" + episodeLengthSeconds;
        JSONObject data = fetchJson(url); // null: AniSkip has nothing for this episode
        return new SkipInterval[]{extractInterval(data, "op"), extractInterval(data, "ed"), extractInterval(data, "recap")};
    }

    // Null when MyAnimeList has no such title; that answer is remembered. A failed lookup throws and
    // is not: remembering it turned Skip Intro off for the show until the app was restarted.
    private static Integer resolveMalId(String title) throws Exception {
        String cacheKey = title.trim().toLowerCase(Locale.US);
        if (malIdCache.containsKey(cacheKey)) return malIdCache.get(cacheKey);
        JSONObject data = fetchJson("https://api.jikan.moe/v4/anime?q=" + URLEncoder.encode(title, "UTF-8") + "&limit=1");
        JSONArray results = data != null ? data.optJSONArray("data") : null;
        if (results == null) throw new Exception("MAL id lookup returned no list");
        Integer malId = null;
        if (results.length() > 0) {
            int id = results.getJSONObject(0).optInt("mal_id", -1);
            if (id > 0) malId = id;
        }
        malIdCache.put(cacheKey, malId);
        return malId;
    }

    private static SkipInterval extractInterval(JSONObject data, String skipType) {
        if (data == null) return null;
        JSONArray results = data.optJSONArray("results");
        if (results == null) return null;
        for (int i = 0; i < results.length(); i++) {
            JSONObject result = results.optJSONObject(i);
            if (result == null || !skipType.equals(result.optString("skipType"))) continue;
            JSONObject interval = result.optJSONObject("interval");
            if (interval == null) return null;
            double start = interval.optDouble("startTime", -1);
            double end = interval.optDouble("endTime", -1);
            if (start < 0 || end < 0 || end <= start) return null;
            return new SkipInterval(Math.round(start * 1000), Math.round(end * 1000));
        }
        return null;
    }

    /** The JSON at this address; null for a 404 ("nothing here"). Any other failure throws. */
    private static JSONObject fetchJson(String urlString) throws Exception {
        URL url = new URL(urlString);
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        try {
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestProperty("Accept", "application/json");
            int status = connection.getResponseCode();
            if (status == 404) return null;
            if (status != 200) throw new Exception("HTTP " + status + " from " + urlString);
            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) sb.append(line);
            }
            return new JSONObject(sb.toString());
        } finally {
            connection.disconnect();
        }
    }

    private AniSkipClient() {
    }
}
