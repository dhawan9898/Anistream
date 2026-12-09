package com.anicli.stream;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.text.format.DateUtils;
import android.view.View;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Home-screen widget: the three shows watched most recently (the app's watch history, which the web
 * layer keeps in Capacitor Preferences). Tapping one opens its page (anistream://title?...).
 * Refreshed when placed and whenever the app goes to the background.
 */
public class ContinueWatchingWidget extends AppWidgetProvider {
    private static final String STORE = "CapacitorStorage";
    private static final String HISTORY_KEY = "anistream_watch_history";
    private static final int[][] ROWS = {
        {R.id.row1, R.id.row1_title, R.id.row1_sub},
        {R.id.row2, R.id.row2_title, R.id.row2_sub},
        {R.id.row3, R.id.row3_title, R.id.row3_sub}
    };

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        try {
            render(context, manager, ids);
        } catch (Exception ignored) {
            // A widget is never worth a crash.
        }
    }

    /** Re-renders every placed widget. Never throws. */
    public static void refresh(Context context) {
        try {
            Context app = context.getApplicationContext();
            AppWidgetManager manager = AppWidgetManager.getInstance(app);
            int[] ids = manager.getAppWidgetIds(new ComponentName(app, ContinueWatchingWidget.class));
            if (ids != null && ids.length > 0) render(app, manager, ids);
        } catch (Exception ignored) {
            // A widget is never worth a crash.
        }
    }

    private static void render(Context context, AppWidgetManager manager, int[] ids) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_continue_watching);
        JSONArray list;
        try {
            list = new JSONArray(context.getSharedPreferences(STORE, Context.MODE_PRIVATE).getString(HISTORY_KEY, "[]"));
        } catch (Exception e) {
            list = new JSONArray();
        }
        views.setViewVisibility(R.id.widget_empty, list.length() == 0 ? View.VISIBLE : View.GONE);
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch != null) {
            views.setOnClickPendingIntent(R.id.widget_heading, PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        }
        for (int i = 0; i < ROWS.length; i++) {
            JSONObject h = list.optJSONObject(i);
            if (h == null || h.optString("animeId").isEmpty()) {
                views.setViewVisibility(ROWS[i][0], View.GONE);
                continue;
            }
            views.setViewVisibility(ROWS[i][0], View.VISIBLE);
            String title = h.optString("animeTitle", "");
            views.setTextViewText(ROWS[i][1], title);
            long at = h.optLong("updatedAt", 0);
            CharSequence ago = at > 0 ? DateUtils.getRelativeTimeSpanString(at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS) : "";
            views.setTextViewText(ROWS[i][2], "Episode " + h.optString("episodeNumber", "?") + (ago.length() > 0 ? " · " + ago : ""));
            Uri uri = new Uri.Builder().scheme("anistream").authority("title")
                .appendQueryParameter("id", h.optString("animeId"))
                .appendQueryParameter("title", title)
                .appendQueryParameter("poster", h.optString("poster", ""))
                .build();
            Intent open = new Intent(context, MainActivity.class).setAction(Intent.ACTION_VIEW).setData(uri)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            views.setOnClickPendingIntent(ROWS[i][0], PendingIntent.getActivity(context, 100 + i, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        }
        manager.updateAppWidget(ids, views);
    }
}
