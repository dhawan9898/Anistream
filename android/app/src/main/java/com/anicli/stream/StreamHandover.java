package com.anicli.stream;

import android.os.Handler;
import android.os.SystemClock;
import android.util.Log;

import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;

/**
 * Switches streams without a gap: the new stream opens on a second, silent player while the old one
 * keeps playing, and the screen changes over only once the new one has video buffered past the point
 * the viewer has reached. A stream that fails or never gets there is dropped and the old one simply
 * goes on.
 *
 * The standby player has no surface, so it opens no video decoder until the change-over: phones and
 * TV boxes with a single hardware decoder can do this too. Main thread only.
 */
final class StreamHandover {
    private static final String TAG = "StreamHandover";
    private static final long POLL_MS = 150;
    /** Video the new stream must hold beyond the viewer's position, so the change-over does not stall. */
    static final long LEAD_MS = 2_000;
    /** A stream that is not ready by now is no better than the one playing. */
    static final long TIMEOUT_MS = 20_000;
    /** Between two polls the position moves by a fraction of a second; more than this is a seek. */
    private static final long SEEK_JUMP_MS = 3_000;

    static final int WAIT = 0;
    static final int SWAP = 1;
    static final int RESEEK = 2;
    static final int GIVE_UP = 3;

    /** The player screen, as the handover sees it. */
    interface Host {
        /** Where the viewer is now (ms). */
        long positionMs();

        /** False while the viewer is dragging the seek bar. */
        boolean canSwap();

        /** Take the standby with {@link #take()} and put it on screen. */
        void onStandbyReady();

        /** The standby is already released. `error` is null when it ran out of time. */
        void onStandbyFailed(PlaybackException error);
    }

    /** A stream opened ahead of its change-over. */
    static final class Standby {
        final ExoPlayer player;
        final AudioSync.Delay delay;
        final String url;

        Standby(ExoPlayer player, AudioSync.Delay delay, String url) {
            this.player = player;
            this.delay = delay;
            this.url = url;
        }
    }

    private final Handler handler;
    private final Runnable poll = this::poll;
    private Standby standby;
    private Host host;
    private long startedAt;
    private long lastPositionMs;

    private final Player.Listener errors = new Player.Listener() {
        @Override
        public void onPlayerError(PlaybackException error) {
            fail(error);
        }
    };

    StreamHandover(Handler handler) {
        this.handler = handler;
    }

    boolean active() {
        return standby != null;
    }

    /** Watches `next`, which is prepared, paused and has no surface. Replaces a handover under way. */
    void start(Standby next, Host host) {
        cancel();
        standby = next;
        this.host = host;
        startedAt = SystemClock.elapsedRealtime();
        lastPositionMs = host.positionMs();
        next.player.addListener(errors);
        handler.postDelayed(poll, POLL_MS);
    }

    /** Hands the standby over to the caller, ready or not; null when there is none. */
    Standby take() {
        Standby taken = standby;
        standby = null;
        host = null;
        handler.removeCallbacks(poll);
        if (taken != null) taken.player.removeListener(errors);
        return taken;
    }

    void cancel() {
        Standby dropped = take();
        if (dropped != null) dropped.player.release();
    }

    private void fail(PlaybackException error) {
        Host told = host;
        Log.w(TAG, "The new stream did not open: " + (error != null ? error.getErrorCodeName() : "timed out"));
        cancel();
        if (told != null) told.onStandbyFailed(error);
    }

    private void poll() {
        if (standby == null) return;
        ExoPlayer next = standby.player;
        long now = SystemClock.elapsedRealtime();
        long position = Math.max(0L, host.positionMs());
        boolean jumped = Math.abs(position - lastPositionMs) > SEEK_JUMP_MS;
        lastPositionMs = position;
        int step = decide(next.getPlaybackState() == Player.STATE_READY, next.getCurrentPosition(),
                next.getBufferedPosition(), next.getDuration(), position, jumped, now - startedAt);
        if (step == SWAP && host.canSwap()) {
            Log.i(TAG, "Changing over after " + (now - startedAt) + " ms");
            host.onStandbyReady();
            return;
        }
        if (step == GIVE_UP) {
            fail(null);
            return;
        }
        if (step == RESEEK) {
            next.seekTo(position);
            startedAt = now;
        }
        handler.postDelayed(poll, POLL_MS);
    }

    /**
     * What to do with a standby that starts at `startMs` and holds video up to `bufferedMs`, while the
     * viewer is at `positionMs`. `durationMs` is negative while unknown.
     */
    static int decide(boolean ready, long startMs, long bufferedMs, long durationMs,
                      long positionMs, boolean jumped, long waitedMs) {
        // The viewer seeked to somewhere the standby holds nothing for: open it there instead.
        if (jumped && (positionMs < startMs || positionMs > bufferedMs)) return RESEEK;
        long needed = positionMs + LEAD_MS;
        if (durationMs > 0) needed = Math.min(needed, durationMs - 500);
        if (ready && positionMs >= startMs - 1_000 && bufferedMs >= needed) return SWAP;
        return waitedMs >= TIMEOUT_MS ? GIVE_UP : WAIT;
    }
}
