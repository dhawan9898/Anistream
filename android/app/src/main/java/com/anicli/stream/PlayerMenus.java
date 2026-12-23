package com.anicli.stream;

import android.os.SystemClock;

import androidx.media3.common.util.UnstableApi;

import java.util.List;

/** The pages of the player's panel: what each one lists and what a pick does. */
@UnstableApi
final class PlayerMenus {
    private final PlayerScreen p;
    private final OptionSheet sheet;
    private int streamTab = 0;

    PlayerMenus(PlayerScreen player, Runnable onClosed) {
        p = player;
        sheet = new OptionSheet(player, player::loadThumbnail, onClosed);
    }

    boolean isOpen() { return sheet.isOpen(); }

    void close() { sheet.close(); }

    private void open(OptionSheet.Page page) {
        if (!isOpen()) p.onPanelOpened();
        sheet.open(page);
    }

    /** The open page shows something that just changed. */
    void refresh() { sheet.refresh(); }

    // ---- Episodes -------------------------------------------------------------------------------

    void episodes() {
        open(new OptionSheet.Page("Episodes", rows -> {
            for (PlayerScreen.EpisodeOption episode : p.episodeOptions) {
                boolean current = PlayerRules.episodeNumbersMatch(episode.number, p.episodeNumber);
                String name = episode.title != null && !episode.title.isEmpty() ? episode.title : "Episode " + episode.number;
                OptionSheet.Row row = OptionSheet.Row.choice(name, current, () -> p.selectEpisode(episode)).detail(episode.synopsis);
                row.image = episode.thumbnail != null ? episode.thumbnail : "";
                row.badge = episode.number;
                rows.add(row);
            }
        }));
    }

    // ---- Audio and subtitles --------------------------------------------------------------------

    void audioAndSubtitles() {
        open(new OptionSheet.Page("Audio & subtitles", rows -> {
            rows.add(OptionSheet.Row.heading("Audio"));
            rows.addAll(p.audioChoices());
            rows.add(OptionSheet.Row.heading("Subtitles"));
            rows.add(OptionSheet.Row.choice("Off", p.currentSubtitleLabel == null, () -> p.selectSubtitle(null)));
            for (String label : p.subtitleChoices()) {
                rows.add(OptionSheet.Row.choice(label, label.equals(p.currentSubtitleLabel), () -> p.selectSubtitle(label)));
            }
            rows.add(OptionSheet.Row.link(R.drawable.ic_subtitles, "Text size, style and timing", null, subtitleLook()));
        }));
    }

    private OptionSheet.Page subtitleLook() {
        return new OptionSheet.Page("Subtitle look", rows -> {
            cycle(rows, "Size", new String[]{"Small", "Medium", "Large"}, VideoEnhance.getSubSize(p), v -> {
                VideoEnhance.setSubSize(p, v);
                p.applySubtitleLook();
            });
            cycle(rows, "Style", new String[]{"Outline", "Box", "Shadow"}, VideoEnhance.getSubStyle(p), v -> {
                VideoEnhance.setSubStyle(p, v);
                p.applySubtitleLook();
            });
            cycle(rows, "Position", new String[]{"Low", "Normal", "High"}, VideoEnhance.getSubPos(p), v -> {
                VideoEnhance.setSubPos(p, v);
                p.applySubtitleLook();
            });
            rows.add(OptionSheet.Row.heading("Timing, remembered for this title"));
            for (long shift : new long[]{-1000, -500, -250, 0, 250, 500, 1000}) {
                String label = shift == 0 ? "As it is" : Math.abs(shift) / 1000f + " s " + (shift > 0 ? "later" : "earlier");
                rows.add(OptionSheet.Row.choice(label, p.subtitleOffsetMs == shift, () -> {
                    p.subtitleOffsetMs = shift;
                    VideoEnhance.setSubOffset(p, p.animeTitle, shift);
                    p.updateSubtitleSync();
                }).stays());
            }
        });
    }

    // ---- Quality, and the servers of apps that have them ------------------------------------------

    void quality() {
        final boolean servers = p.hasServerChoices();
        if (!servers) streamTab = 0;
        open(new OptionSheet.Page(servers ? "Quality & servers" : "Quality", rows -> {
            if (streamTab == 1) p.fillServers(rows); else fillQuality(rows);
        }).tabs(servers ? new String[]{"Quality", "Servers"} : null, streamTab, tab -> streamTab = tab));
    }

    void servers() {
        streamTab = 1;
        quality();
    }

    private void fillQuality(List<OptionSheet.Row> rows) {
        if (p.useAdaptiveQualityMenu) {
            rows.add(OptionSheet.Row.choice("Auto", p.currentVideoTrackIndex < 0, () -> p.selectVideoQuality(-1))
                    .detail("Follows your connection"));
            for (PlayerScreen.VideoQualityOption option : p.videoQualityOptions) {
                rows.add(OptionSheet.Row.choice(option.label, p.currentVideoTrackIndex == option.trackIndex, () -> p.selectVideoQuality(option.trackIndex)));
            }
        } else if (!p.qualityOptions.isEmpty()) {
            for (PlayerScreen.QualityOption option : p.qualityOptions) {
                rows.add(OptionSheet.Row.choice(p.qualityName(option.label), option.label.equals(p.currentQualityLabel), () -> p.switchQuality(option)));
            }
        } else {
            String only = p.currentQualityLabel != null && !p.currentQualityLabel.isEmpty() ? p.currentQualityLabel : "Auto";
            rows.add(OptionSheet.Row.choice(only, true, () -> { }).detail("This stream has one quality"));
        }
        rows.add(OptionSheet.Row.heading(p.streamDetails()));
    }

    // ---- Speed ------------------------------------------------------------------------------------

    void speed() {
        open(new OptionSheet.Page("Speed", rows -> {
            for (float speed : PlayerScreen.PLAYBACK_SPEEDS) {
                rows.add(OptionSheet.Row.choice(speed == 1f ? "Normal" : PlayerRules.formatSpeed(speed), speed == p.playbackSpeed, () -> p.pickSpeed(speed)));
            }
            rows.add(OptionSheet.Row.heading("Remembered for this title"));
        }));
    }

    // ---- More -------------------------------------------------------------------------------------

    void more() {
        open(new OptionSheet.Page("More", rows -> {
            long now = SystemClock.elapsedRealtime();
            rows.add(OptionSheet.Row.link(R.drawable.ic_sleep, "Sleep timer", p.sleepTimer.isOn() ? p.sleepTimer.label(now) : "Off", sleepTimer()));
            rows.add(OptionSheet.Row.link(R.drawable.ic_picture, "Picture", VideoEnhance.isEnabled(p) ? "Enhanced" : "Original", picture()));
            rows.add(OptionSheet.Row.link(R.drawable.ic_volume, "Sound", null, sound()));
            OptionSheet.Row size = OptionSheet.Row.setting("Picture size", PlayerScreen.ASPECT_RATIO_LABELS[p.aspectRatioMode], p::toggleAspectRatio);
            size.icon = R.drawable.ic_fit;
            rows.add(size);
            rows.add(OptionSheet.Row.link(R.drawable.ic_info, "Playback info", null, info()));
        }));
    }

    void sleep() {
        open(sleepTimer());
    }

    private OptionSheet.Page sleepTimer() {
        return new OptionSheet.Page("Sleep timer", rows -> {
            SleepTimer timer = p.sleepTimer;
            rows.add(OptionSheet.Row.choice("Off", !timer.isOn(), () -> p.setSleepTimer(0)));
            rows.add(OptionSheet.Row.choice(p.episodeLabel().isEmpty() ? "When this film ends" : "After this episode",
                    timer.stopsAtEnd(), () -> p.setSleepTimer(-1)));
            for (int minutes : SleepTimer.MINUTES) {
                rows.add(OptionSheet.Row.choice(minutes + " minutes", timer.pickedMinutes() == minutes, () -> p.setSleepTimer(minutes)));
            }
        });
    }

    private OptionSheet.Page picture() {
        return new OptionSheet.Page("Picture", rows -> {
            boolean on = VideoEnhance.isEnabled(p);
            rows.add(OptionSheet.Row.setting("Video enhance", on ? "On" : "Off", () -> p.setVideoEnhance(!on)));
            int[] levels = {VideoEnhance.SHARP_OFF, VideoEnhance.SHARP_LIGHT, VideoEnhance.SHARP_MEDIUM, VideoEnhance.SHARP_STRONG};
            String[] names = new String[levels.length];
            int current = 0;
            for (int i = 0; i < levels.length; i++) {
                names[i] = VideoEnhance.sharpenLabel(levels[i]);
                if (VideoEnhance.getSharpen(p, p.animeTitle) == levels[i]) current = i;
            }
            cycle(rows, "Sharpening", names, current, v -> p.pickPictureOption(() -> VideoEnhance.setSharpen(p, p.animeTitle, levels[v])));
            cycle(rows, "Beside the picture", new String[]{"Black", "Glow"}, VideoEnhance.getAmbient(p, p.animeTitle) ? 1 : 0,
                    v -> p.pickPictureOption(() -> VideoEnhance.setAmbient(p, p.animeTitle, v == 1)));
            cycle(rows, "Colour", new String[]{"Natural", "Vivid"}, VideoEnhance.getVivid(p, p.animeTitle) ? 1 : 0,
                    v -> p.pickPictureOption(() -> VideoEnhance.setVivid(p, p.animeTitle, v == 1)));
            rows.add(OptionSheet.Row.heading("Uses more battery. Off shows the video exactly as it was sent."));
        });
    }

    private OptionSheet.Page sound() {
        return new OptionSheet.Page("Sound", rows -> {
            cycle(rows, "Loudness", new String[]{"Normal", "Boost", "Night", "Dialogue"}, VideoEnhance.getAudio(p, p.animeTitle), v -> {
                VideoEnhance.setAudio(p, p.animeTitle, v);
                p.scheduleEnhanceRebuild();
            });
            cycle(rows, "Surround", new String[]{"Off", "On"}, VideoEnhance.getSpatial(p, p.animeTitle) ? 1 : 0, v -> {
                VideoEnhance.setSpatial(p, p.animeTitle, v == 1);
                p.scheduleEnhanceRebuild();
            });
            // Wireless audio usually lags the picture; the fix is remembered per output (earbuds, wired, speaker).
            rows.add(OptionSheet.Row.heading("Sound and picture together, on " + AudioSync.route(p)));
            int offset = AudioSync.getOffsetMs(p);
            for (int step : AudioSync.STEPS_MS) {
                String label = step == 0 ? "As it is" : (step > 0 ? "+" : "") + step + " ms";
                rows.add(OptionSheet.Row.choice(label, offset == step, () -> {
                    AudioSync.setOffsetMs(p, step);
                    if (p.enhanceDelay != null) p.enhanceDelay.setOffsetMs(step);
                }).stays());
            }
        });
    }

    private OptionSheet.Page info() {
        return new OptionSheet.Page("Playback info", rows -> {
            boolean on = VideoEnhance.getStats(p);
            rows.add(OptionSheet.Row.setting("Numbers over the video", on ? "On" : "Off", () -> {
                VideoEnhance.setStats(p, !on);
                if (p.enhanceStats != null) p.enhanceStats.setEnabled(!on);
            }));
            rows.add(OptionSheet.Row.heading(VideoEnhance.diagnostics(p, p.drawnPicture(), p.animeTitle).replace(" ", "\n")));
        });
    }

    private interface Picked {
        void value(int index);
    }

    /** A setting with a few values: each pick moves on to the next. */
    private static void cycle(List<OptionSheet.Row> rows, String label, String[] values, int current, Picked picked) {
        int at = Math.max(0, Math.min(values.length - 1, current));
        rows.add(OptionSheet.Row.setting(label, values[at], () -> picked.value((at + 1) % values.length)));
    }
}
