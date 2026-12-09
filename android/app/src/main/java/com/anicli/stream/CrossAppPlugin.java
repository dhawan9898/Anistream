package com.anicli.stream;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Links between the sibling apps: "Read the manga" opens MangaPill's search for the title, and
 * MangaPill's "Watch the anime" opens this app's search (anistream://search?q=...).
 */
@CapacitorPlugin(name = "CrossApp")
public class CrossAppPlugin extends Plugin {
    private static String pendingSearch;
    private static JSObject pendingTitle;
    private static CrossAppPlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    /** From MainActivity: an anistream://search?q= link opened the app. */
    static void handleIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        Uri uri = intent.getData();
        if (!"anistream".equals(uri.getScheme())) return;
        if ("title".equals(uri.getHost())) {
            // The home-screen widget: open that show's page.
            String id = uri.getQueryParameter("id");
            if (id == null || id.isEmpty() || id.length() > 200) return;
            JSObject t = new JSObject();
            t.put("id", id);
            t.put("title", uri.getQueryParameter("title") != null ? uri.getQueryParameter("title") : "");
            t.put("poster", uri.getQueryParameter("poster") != null ? uri.getQueryParameter("poster") : "");
            pendingTitle = t;
            CrossAppPlugin p = instance;
            if (p != null) p.notifyListeners("launchTitle", t);
            return;
        }
        if (!"search".equals(uri.getHost())) return;
        String q = uri.getQueryParameter("q");
        if (q == null) return;
        q = q.trim();
        if (q.isEmpty() || q.length() > 120) return;
        pendingSearch = q;
        CrossAppPlugin p = instance;
        if (p != null) {
            JSObject data = new JSObject();
            data.put("query", q);
            p.notifyListeners("launchSearch", data);
        }
    }

    /** The search a link asked for (once), or none. */
    @PluginMethod
    public void takeLaunchSearch(PluginCall call) {
        JSObject res = new JSObject();
        if (pendingSearch != null) res.put("query", pendingSearch);
        pendingSearch = null;
        call.resolve(res);
    }

    /** The show a widget row asked for (once): { id, title, poster }, or empty. */
    @PluginMethod
    public void takeLaunchTitle(PluginCall call) {
        JSObject res = pendingTitle != null ? pendingTitle : new JSObject();
        pendingTitle = null;
        call.resolve(res);
    }

    /** open({ url }): resolves { opened } - false when no app handles the link (not installed). */
    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url", "");
        JSObject res = new JSObject();
        if (url == null || !(url.startsWith("mangapill://") || url.startsWith("cinestream://"))) {
            res.put("opened", false);
            call.resolve(res);
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            res.put("opened", true);
        } catch (ActivityNotFoundException e) {
            res.put("opened", false);
        } catch (RuntimeException e) {
            // A malformed link, or the other app refusing it.
            res.put("opened", false);
        }
        call.resolve(res);
    }
}
