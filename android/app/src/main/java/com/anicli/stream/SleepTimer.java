package com.anicli.stream;

/**
 * Stops playback after a set time, or when what is playing ends. Times are SystemClock.elapsedRealtime().
 * No Android in here, so it can be unit tested (SleepTimerTest in CineStream).
 */
final class SleepTimer {
    static final int[] MINUTES = {15, 30, 45, 60, 90};
    /** The sound fades out over the last moments, rather than stopping mid-word. */
    static final long FADE_MS = 8_000;

    private long endsAt = -1;
    private int minutes = 0;
    private boolean atEnd = false;

    void startMinutes(int count, long now) {
        minutes = count;
        endsAt = now + count * 60_000L;
        atEnd = false;
    }

    void startUntilEnd() {
        cancel();
        atEnd = true;
    }

    void cancel() {
        endsAt = -1;
        minutes = 0;
        atEnd = false;
    }

    boolean isOn() {
        return atEnd || endsAt >= 0;
    }

    /** The minutes picked, 0 when it does not run on time. */
    int pickedMinutes() {
        return minutes;
    }

    /** Playback stops when this episode or film ends: nothing may start by itself after it. */
    boolean stopsAtEnd() {
        return atEnd;
    }

    boolean isDue(long now) {
        return endsAt >= 0 && now >= endsAt;
    }

    /** 1 most of the time, falling to 0 over the last seconds. */
    float volume(long now) {
        if (endsAt < 0) return 1f;
        return Math.max(0f, Math.min(1f, (endsAt - now) / (float) FADE_MS));
    }

    /** What the button says: "24 min", "1 min", "At the end"; "" when off. */
    String label(long now) {
        if (atEnd) return "At the end";
        if (endsAt < 0) return "";
        return Math.max(1, (endsAt - now + 59_999) / 60_000) + " min";
    }
}
