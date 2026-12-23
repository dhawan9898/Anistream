package com.anicli.stream;

import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.annotation.RequiresApi;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.ArrayDeque;

/**
 * Restarts the app's page when its WebView renderer dies.
 *
 * Android runs web pages in a separate process, and kills it when memory runs short (a long
 * episode on a small phone) or when it crashes. Unless every WebView of the app says it handled
 * that, Android closes the whole app, a playing episode included. Here the activity is recreated
 * with a fresh WebView instead: the app starts again on Home, and the player, a separate activity,
 * keeps playing. Every other WebView in the app has to return true from onRenderProcessGone too,
 * because they all share the one renderer.
 */
public final class RendererRecovery extends WebViewListener {
    // A page that kills its renderer every time it loads must not restart forever.
    private static final int MAX_RESTARTS = 3;
    private static final long WINDOW_MS = 60_000;
    // Static: it has to outlive the activity that is recreated. Main thread only.
    private static final ArrayDeque<Long> restarts = new ArrayDeque<>();

    private final BridgeActivity activity;

    private RendererRecovery(BridgeActivity activity) {
        this.activity = activity;
    }

    /** Call from the activity's onCreate, after super.onCreate. */
    static void install(BridgeActivity activity) {
        if (activity.getBridge() != null) activity.getBridge().addWebViewListener(new RendererRecovery(activity));
    }

    /** True when another restart at {@code now} is still within the limit; it is then counted. */
    static boolean allowRestart(ArrayDeque<Long> recent, long now) {
        while (!recent.isEmpty() && now - recent.peekFirst() > WINDOW_MS) recent.pollFirst();
        if (recent.size() >= MAX_RESTARTS) return false;
        recent.addLast(now);
        return true;
    }

    @Override
    @RequiresApi(Build.VERSION_CODES.O)
    public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
        CrashLog.note(activity.getApplicationContext(), detail.didCrash()
                ? "WebView renderer crashed"
                : "WebView renderer was closed by Android to free memory");
        if (!allowRestart(restarts, SystemClock.elapsedRealtime())) return false;
        // Not from inside the WebView's own callback: recreating destroys that WebView.
        new Handler(Looper.getMainLooper()).post(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) activity.recreate();
        });
        return true;
    }
}
