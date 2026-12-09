package com.anicli.stream;

import android.content.Context;
import android.util.Log;
import androidx.media3.common.Player;
import androidx.media3.session.MediaSession;

/**
 * The player's media session. Earbuds with in-ear detection send Pause when taken out and Play when
 * put back (Bluetooth AVRCP); Android delivers those, like headset buttons, the lock screen and
 * watch controls, only to an app with an active media session. Unplugging or disconnecting is
 * handled separately by ExoPlayer's "audio becoming noisy" option.
 *
 * One session per player screen: [attach] again when the player is rebuilt (quality or source
 * switch) moves the session to the new player. Never throws.
 */
final class PlayerSession {
    private static final String TAG = "PlayerSession";
    private MediaSession session;

    void attach(Context context, Player player) {
        if (player == null) return;
        try {
            if (session == null) {
                // Ids must be unique among live sessions; a screen being recreated may still hold one.
                session = new MediaSession.Builder(context, player)
                        .setId("player-" + System.identityHashCode(this) + "-" + System.nanoTime())
                        .build();
            } else if (session.getPlayer() != player) {
                session.setPlayer(player);
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "media session unavailable", e);
        }
    }

    void release() {
        MediaSession s = session;
        session = null;
        if (s == null) return;
        try {
            s.release();
        } catch (RuntimeException e) {
            Log.w(TAG, "media session release failed", e);
        }
    }
}
