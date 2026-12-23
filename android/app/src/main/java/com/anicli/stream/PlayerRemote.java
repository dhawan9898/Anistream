package com.anicli.stream;

import android.view.KeyEvent;
import android.view.View;

import androidx.media3.common.util.UnstableApi;

/**
 * TV remotes, game pads and keyboards. With the controls hidden, left and right seek and OK plays or
 * pauses; any arrow brings the controls up. With them shown, the arrows move between the buttons (Android
 * finds the next one, the focused one is white), and seek only on the seek bar.
 */
@UnstableApi
final class PlayerRemote {
    private static final long STEP_MS = 10_000;

    private final PlayerScreen p;
    /** The last thing used was a key, not a finger: focus and Back behave as on a TV. */
    private boolean inUse = false;
    private int handledKey = 0;

    PlayerRemote(PlayerScreen player) {
        p = player;
    }

    boolean inUse() {
        return inUse;
    }

    void onTouch() {
        inUse = false;
    }

    /** True when the key has been dealt with; otherwise Android moves the focus or clicks. */
    boolean onKey(KeyEvent event) {
        int key = event.getKeyCode();
        if (event.getAction() == KeyEvent.ACTION_UP) {
            boolean ours = key == handledKey;
            handledKey = 0;
            return ours;
        }
        if (event.getAction() != KeyEvent.ACTION_DOWN) return false;
        boolean handled = down(key, event.getRepeatCount());
        handledKey = handled ? key : 0;
        return handled;
    }

    private boolean down(int key, int repeat) {
        if (mediaKey(key, repeat)) return true;
        boolean arrow = key == KeyEvent.KEYCODE_DPAD_LEFT || key == KeyEvent.KEYCODE_DPAD_RIGHT
                || key == KeyEvent.KEYCODE_DPAD_UP || key == KeyEvent.KEYCODE_DPAD_DOWN;
        boolean ok = key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER
                || key == KeyEvent.KEYCODE_NUMPAD_ENTER || key == KeyEvent.KEYCODE_BUTTON_A;
        if (key == KeyEvent.KEYCODE_SPACE) {
            if (repeat == 0) p.togglePlayPause();
            return true;
        }
        if (!arrow && !ok) return false;
        inUse = true;
        View focused = p.focusedView();
        if (p.screenLocked) {
            if (p.btnUnlock.isFocused()) return false;
            p.flashUnlockButton();
            p.btnUnlock.requestFocus();
            return true;
        }
        if (p.showsProblem()) return moveOnto(focused, p.btnRetry);
        if (p.player == null || p.awaitingStream) {
            // Loading: an impatient OK must not end up on Back and close the player.
            p.showControls();
            return ok && !usable(focused) || moveOnto(focused, p.btnBack);
        }
        if (!p.controlsVisible()) return keyWhileHidden(key, ok, repeat, focused);
        p.showControls(); // stays up while the remote is used
        if (focused == p.seekBar) {
            if (key == KeyEvent.KEYCODE_DPAD_LEFT || key == KeyEvent.KEYCODE_DPAD_RIGHT) {
                p.seekBy(key == KeyEvent.KEYCODE_DPAD_LEFT ? -step(repeat) : step(repeat));
                return true;
            }
            if (ok) {
                if (repeat == 0) p.togglePlayPause();
                return true;
            }
        }
        if (ok && !usable(focused)) {
            if (repeat == 0) p.togglePlayPause();
            p.btnPlayPause.requestFocus();
            return true;
        }
        return moveOnto(focused, p.btnPlayPause);
    }

    private boolean keyWhileHidden(int key, boolean ok, int repeat, View focused) {
        if (ok) {
            // Skip Intro or Next Episode is up and the remote is on it.
            if (focused != null && p.isPostPlayButton(focused)) return false;
            if (repeat == 0) p.togglePlayPause();
            p.btnPlayPause.requestFocus();
            return true;
        }
        if (key == KeyEvent.KEYCODE_DPAD_LEFT || key == KeyEvent.KEYCODE_DPAD_RIGHT) {
            p.seekBy(key == KeyEvent.KEYCODE_DPAD_LEFT ? -step(repeat) : step(repeat));
            p.seekBar.requestFocus(); // the arrows go on seeking
            return true;
        }
        p.showControls();
        View skip = p.firstPostPlayButton();
        (skip != null && key == KeyEvent.KEYCODE_DPAD_DOWN ? skip : p.btnPlayPause).requestFocus();
        return true;
    }

    /** Focus is nowhere useful yet: put it on `first`. Otherwise Android goes on from where it is. */
    private boolean moveOnto(View focused, View first) {
        if (usable(focused)) return false;
        first.requestFocus();
        return true;
    }

    private static boolean usable(View focused) {
        return focused != null && focused.isFocusable() && focused.getId() != R.id.root_container && focused.isShown();
    }

    /** Held down, a seek key goes faster. */
    static long step(int repeat) {
        return repeat < 5 ? STEP_MS : repeat < 15 ? 3 * STEP_MS : 6 * STEP_MS;
    }

    private boolean mediaKey(int key, int repeat) {
        switch (key) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK:
                if (repeat == 0) p.togglePlayPause();
                return true;
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                p.setPlaying(true);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_STOP:
                p.setPlaying(false);
                return true;
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                p.seekBy(-step(repeat));
                return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                p.seekBy(step(repeat));
                return true;
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                if (repeat == 0 && p.nextEpisodeNumber() != null) p.triggerNextEpisode();
                return true;
            case KeyEvent.KEYCODE_CAPTIONS:
            case KeyEvent.KEYCODE_MEDIA_AUDIO_TRACK:
                if (repeat == 0 && !p.screenLocked) p.menus.audioAndSubtitles();
                return true;
            case KeyEvent.KEYCODE_MENU:
                if (repeat == 0 && !p.screenLocked) p.menus.more();
                return true;
            default:
                return false;
        }
    }
}
