package com.anicli.stream;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

/**
 * A small line of text over the video ("Switching to 720p…") while another stream opens behind the
 * one playing. It takes no touches and never covers the controls.
 */
final class SwitchNotice {
    private static final long FADE_MS = 180;
    private static final long RESULT_MS = 2_500;

    private final Activity activity;
    private final Handler handler;
    private final Runnable hide = this::hide;
    private TextView view;

    SwitchNotice(Activity activity, Handler handler) {
        this.activity = activity;
        this.handler = handler;
    }

    /** Stays up until {@link #hide()} or {@link #showResult}. */
    void show(String text) {
        handler.removeCallbacks(hide);
        if (activity.isFinishing() || activity.isInPictureInPictureMode()) return;
        if (view == null) view = create();
        view.setText(text);
        view.setVisibility(View.VISIBLE);
        view.animate().cancel();
        view.animate().alpha(1f).setDuration(FADE_MS).start();
    }

    /** Shows how it ended, then goes away by itself. */
    void showResult(String text) {
        show(text);
        handler.postDelayed(hide, RESULT_MS);
    }

    void hide() {
        handler.removeCallbacks(hide);
        if (view == null) return;
        final TextView v = view;
        v.animate().cancel();
        v.animate().alpha(0f).setDuration(FADE_MS).withEndAction(() -> v.setVisibility(View.GONE)).start();
    }

    private TextView create() {
        float dp = activity.getResources().getDisplayMetrics().density;
        TextView v = new TextView(activity);
        v.setTextColor(Color.WHITE);
        v.setTextSize(14f);
        v.setPadding(Math.round(16 * dp), Math.round(8 * dp), Math.round(16 * dp), Math.round(8 * dp));
        GradientDrawable background = new GradientDrawable();
        background.setCornerRadius(20 * dp);
        background.setColor(Color.argb(190, 12, 12, 14));
        v.setBackground(background);
        v.setAlpha(0f);
        v.setClickable(false);
        v.setFocusable(false);
        v.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        at.topMargin = Math.round(72 * dp);
        ((FrameLayout) activity.findViewById(android.R.id.content)).addView(v, at);
        return v;
    }
}
