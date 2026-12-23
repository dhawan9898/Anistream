package com.anicli.stream;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.view.Window;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Landscape without system bars, for a video that plays inside the app's own page (YouTube's player;
 * streamkit/src/core/fullScreen.ts). The native player is a separate activity and does not use this.
 *
 * It also tells the page when the app leaves the screen. The page cannot see that itself:
 * KeepAliveWebView keeps it "visible" for the native player, so visibilitychange never fires.
 */
@CapacitorPlugin(name = "FullScreen")
public class FullScreenPlugin extends Plugin {
    // Static: it has to outlive the activity, which RendererRecovery recreates. Main thread only.
    private static boolean entered;

    /** The page that was in full screen is gone: a new one starts on Home, upright. */
    @Override
    public void load() {
        if (entered) apply(false);
    }

    @PluginMethod
    public void enter(PluginCall call) {
        run(call, true);
    }

    @PluginMethod
    public void exit(PluginCall call) {
        run(call, false);
    }

    @Override
    protected void handleOnStop() {
        notifyListeners("background", new JSObject());
    }

    private void run(PluginCall call, boolean on) {
        getBridge().executeOnMainThread(() -> {
            apply(on);
            call.resolve();
        });
    }

    private void apply(boolean on) {
        Activity activity = getActivity();
        if (activity == null || entered == on) return;
        entered = on;
        // Either way round, whatever the phone's rotation lock says; then back to the app's own rule.
        activity.setRequestedOrientation(on
                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        Window window = activity.getWindow();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
        if (on) {
            bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            bars.hide(WindowInsetsCompat.Type.systemBars());
        } else {
            bars.show(WindowInsetsCompat.Type.systemBars());
        }
    }
}
