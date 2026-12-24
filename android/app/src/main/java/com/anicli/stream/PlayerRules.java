package com.anicli.stream;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The player's pure decisions: no Android, no ExoPlayer, no state. Kept out of PlayerScreen so they
 * can be unit tested on the JVM (PlayerRulesTest in CineStream, which runs in CI).
 */
final class PlayerRules {
    private PlayerRules() { }

    private static final String[] AD_HOSTS = new String[] {
        "doubleclick.net", "googlesyndication.com", "googleadservices.com",
        "adservice", "popads.net", "popcash.net", "adsterra.com",
        "propellerads.com", "exoclick.com", "juicyads.com", "bet365",
        "yandex.ru/ads", "histats.com", "pagead", "adsystem", "onclickads",
        "clck.ru", "adtng.com", "trafficjunky", "syndication", "adk2",
        "reklam", "popunder", "banner", "pushnotification", "coin-hive"
    };

    // Same strings as androidx.media3.common.MimeTypes (PlayerRulesTest checks they still match).
    static final String MIME_VTT = "text/vtt";
    static final String MIME_SUBRIP = "application/x-subrip";
    static final String MIME_SSA = "text/x-ssa";
    static final String MIME_TTML = "application/ttml+xml";

    /** An ad, tracker or pop-under request, by URL shape (the sniffer never takes one as the stream). */
    static boolean isAdRequest(String url) {
        if (url == null || url.isEmpty()) return false;
        String lower = url.toLowerCase(Locale.ROOT);
        for (String host : AD_HOSTS) {
            if (lower.contains(host)) return true;
        }
        return false;
    }

    /** A URL that is the video itself (HLS, DASH or a file) rather than a page. */
    static boolean isDirectVideoUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        String lower = url.toLowerCase(Locale.ROOT);
        String path = lower.split("\\?")[0];
        return path.endsWith(".m3u8") ||
               path.endsWith(".mpd") ||
               path.endsWith(".mp4") ||
               path.endsWith(".webm") ||
               path.endsWith(".mkv") ||
               lower.contains(".m3u8") ||
               lower.contains("/hls/") ||
               lower.contains("/m3u8/");
    }

    /** "3" and "3.0" and " 3 " are the same episode. */
    static boolean episodeNumbersMatch(String a, String b) {
        if (a == null || b == null) return false;
        if (a.equals(b) || a.trim().equalsIgnoreCase(b.trim())) return true;
        try {
            return Double.parseDouble(a.trim()) == Double.parseDouble(b.trim());
        } catch (Exception ignored) {
            return false;
        }
    }

    /**
     * Whether what is asked for is another episode than the one on screen. A null request value means
     * "unchanged"; with no episode on screen yet there is nothing to differ from.
     */
    static boolean isAnotherEpisode(String newTitle, String newSeason, String newNumber,
                                    String title, String season, String number) {
        if (number == null) return false;
        return (newTitle != null && !newTitle.equals(title))
                || (newSeason != null && !newSeason.equals(season))
                || (newNumber != null && !episodeNumbersMatch(newNumber, number));
    }

    /** Whether a stream opened now should play: never with sound from a screen the viewer has left. */
    static boolean startsNow(boolean wanted, boolean stopped, boolean inPip) {
        return wanted && (!stopped || inPip);
    }

    /**
     * The subtitle label a new stream starts with, null for off. Dubs start off (the listed captions are
     * usually timed to the Japanese dialogue) unless captions were picked while watching a dub. What the
     * viewer picked wins over the default; a stream that lists files without that label uses its default.
     */
    static String startingSubtitle(boolean picked, String pickedLabel, String pickedMode, String mode,
                                   java.util.List<String> listed, String defaultLabel) {
        boolean dub = "dub".equals(mode);
        if (!picked) return dub ? null : defaultLabel;
        if (pickedLabel == null || (dub && !"dub".equals(pickedMode))) return null;
        // No files listed: the tracks are inside the stream and are matched by name once it opens.
        return listed.isEmpty() || listed.contains(pickedLabel) ? pickedLabel : defaultLabel;
    }

    /** 1.0 -> "1x", 1.25 -> "1.25x". */
    static String formatSpeed(float speed) {
        return (speed == Math.round(speed) ? String.valueOf(Math.round(speed)) : String.valueOf(speed)) + "x";
    }

    /**
     * A subtitle name fit to show: release tags ("[AMZN]", "([HIDI])") removed, and null for a name
     * that is only an id ("0:1/8219") so the language or a plain "Subtitles N" is used instead.
     */
    static String cleanTrackLabel(String raw) {
        if (raw == null) return null;
        String label = raw.replaceAll("\\(\\s*\\[[^\\]]*\\]\\s*\\)", "")
                .replaceAll("\\[[^\\]]*\\]", "")
                .replaceAll("\\(\\s*\\)", "")
                .replaceAll("\\s{2,}", " ")
                .trim();
        if (label.isEmpty() || label.matches("[\\d\\s:/._#-]+")) return null;
        return label;
    }

    /**
     * Height a "Default Quality" setting stands for ("1080p" -> 1080, "4K" -> 2160), or 0 for "Auto"
     * or anything unreadable. Same reading as streamkit/core/quality.ts on the web side.
     */
    static int qualityHeight(String label) {
        if (label == null) return 0;
        String s = label.trim().toLowerCase(Locale.ROOT);
        if (s.isEmpty() || s.equals("auto")) return 0;
        if (s.matches(".*\\b8k\\b.*")) return 4320;
        if (s.matches(".*\\b(4k|uhd)\\b.*")) return 2160;
        if (s.matches(".*\\b2k\\b.*")) return 1440;
        Matcher m = Pattern.compile("\\d{3,4}").matcher(s);
        if (m.find()) {
            try { return Integer.parseInt(m.group()); } catch (NumberFormatException ignored) { return 0; }
        }
        if (s.contains("fhd") || s.contains("full hd")) return 1080;
        if (s.matches(".*\\bhd\\b.*")) return 720;
        if (s.matches(".*\\bsd\\b.*")) return 480;
        return 0;
    }

    /**
     * Subtitle format from the file name. A wrong MIME type makes ExoPlayer silently render nothing,
     * so VTT is only the default when the extension does not say otherwise.
     */
    static String subtitleMimeType(String url) {
        String lower = url == null ? "" : url.toLowerCase(Locale.US);
        int query = lower.indexOf('?');
        String path = query >= 0 ? lower.substring(0, query) : lower;
        if (path.endsWith(".srt") || lower.contains("strem.io/")) return MIME_SUBRIP;
        if (path.endsWith(".ssa") || path.endsWith(".ass")) return MIME_SSA;
        if (path.endsWith(".ttml") || path.endsWith(".dfxp") || path.endsWith(".xml")) return MIME_TTML;
        return MIME_VTT;
    }

    /**
     * Whether a language variant ("Telugu", "Hindi + Telugu") is already among the audio tracks the
     * playing file carries ("Telugu", "English (5.1)"): then the Audio menu does not list it twice.
     */
    static boolean languageCovered(String variantLabel, java.util.Collection<String> trackLabels) {
        if (variantLabel == null || trackLabels == null) return false;
        java.util.Set<String> have = new java.util.HashSet<>();
        for (String t : trackLabels) {
            if (t != null) have.add(t.replace("(5.1)", "").trim().toLowerCase(Locale.US));
        }
        for (String part : variantLabel.toLowerCase(Locale.US).split("\\s*[+/,&]\\s*")) {
            if (!part.trim().isEmpty() && have.contains(part.trim())) return true;
        }
        return false;
    }

    private static final String[][] LANGUAGES = {
        {"telugu", "te", "tel"}, {"tamil", "ta", "tam"}, {"hindi", "hi", "hin"}, {"malayalam", "ml", "mal"},
        {"kannada", "kn", "kan"}, {"bengali", "bn", "ben"}, {"marathi", "mr", "mar"}, {"punjabi", "pa", "pan"},
        {"gujarati", "gu", "guj"}, {"english", "en", "eng"}, {"korean", "ko", "kor"}, {"japanese", "ja", "jpn"},
        {"spanish", "es", "spa"}, {"french", "fr", "fra"}, {"chinese", "zh", "zho"}
    };

    /** "te", "tel", "te-IN", "Telugu", "Telugu 5.1" -> "telugu"; null when it names no known language. */
    static String languageKey(String value) {
        if (value == null) return null;
        String v = value.trim().toLowerCase(Locale.US);
        if (v.isEmpty()) return null;
        String code = v.split("[-_\\s]")[0];
        for (String[] l : LANGUAGES) {
            if (code.equals(l[1]) || code.equals(l[2]) || code.equals(l[0])) return l[0];
        }
        Matcher m = Pattern.compile("^[a-z]+").matcher(v);
        if (m.find()) {
            for (String[] l : LANGUAGES) if (m.group().equals(l[0])) return l[0];
        }
        return null;
    }

    /**
     * An audio track's language: its label (the NAME people read) when that names one, else its
     * language code. Pirate-encoded files often leave the code at a default ("hin" on a track named
     * "Telugu"), which is why ExoPlayer's own language preference picked the wrong track.
     */
    static String trackLanguage(String label, String code) {
        String fromLabel = languageKey(label);
        return fromLabel != null ? fromLabel : languageKey(code);
    }

    /**
     * The language codes worth trusting: a code that names no label's language and that two or more
     * tracks share is a default the encoder left on every track ("hin" on three tracks called "aud-1",
     * "aud-2", "aud-3"), not a language, so it is dropped (null) rather than labelling them all Hindi.
     */
    static String[] trustedCodes(String[] labels, String[] codes) {
        String[] out = new String[codes.length];
        for (int i = 0; i < codes.length; i++) {
            String label = i < labels.length ? labels[i] : null;
            String key = languageKey(codes[i]);
            if (languageKey(label) != null || key == null) { out[i] = codes[i]; continue; }
            int same = 0;
            for (int j = 0; j < codes.length; j++) {
                if (key.equals(trackLanguage(j < labels.length ? labels[j] : null, codes[j]))) same++;
            }
            out[i] = same > 1 ? null : codes[i];
        }
        return out;
    }

    /**
     * Which audio track to start on: the first wanted language ("te,hi" = Telugu, else Hindi) that a
     * track has, by trackLanguage. -1 when none: the stream's default track plays.
     */
    static int preferredAudioTrack(String[] labels, String[] codes, String wanted) {
        if (wanted == null || labels == null || codes == null) return -1;
        for (String w : wanted.split(",")) {
            String key = languageKey(w);
            if (key == null) continue;
            for (int i = 0; i < labels.length && i < codes.length; i++) {
                if (key.equals(trackLanguage(labels[i], codes[i]))) return i;
            }
        }
        return -1;
    }

    /** The Audio menu's name for a track: its language ("Telugu") when known, else its label, else "Track N". */
    static String audioTrackLabel(String label, String code, int index) {
        String key = trackLanguage(label, code);
        if (key != null) return Character.toUpperCase(key.charAt(0)) + key.substring(1);
        if (label != null && !label.trim().isEmpty()) return label.trim();
        return "Track " + (index + 1);
    }

    /** The languages a name like "720p | Telugu" or "Hindi + English" mentions, as display names. */
    static java.util.List<String> languagesNamed(String text) {
        java.util.List<String> out = new java.util.ArrayList<>();
        Matcher m = Pattern.compile("[a-z]+").matcher(text == null ? "" : text.toLowerCase(Locale.US));
        while (m.find()) {
            for (String[] l : LANGUAGES) {
                String name = Character.toUpperCase(l[0].charAt(0)) + l[0].substring(1);
                if (m.group().equals(l[0]) && !out.contains(name)) out.add(name);
            }
        }
        return out;
    }

    /**
     * What to call a stream's only audio track, and a note to go with it (null when there is none).
     * `said` is what the source calls the stream's language. A lone track's language code is often a
     * default the encoder left ("hin" on a file listed as Telugu) and nothing in the file shows it, so
     * when the two differ neither is stated as the language: the track gets a plain name, and the note
     * says who claims what.
     */
    static String[] loneTrack(String label, String code, java.util.List<String> said) {
        String key = trackLanguage(label, code);
        String name = audioTrackLabel(label, code, 0);
        if (said == null || said.isEmpty() || (key != null && said.contains(name))) return new String[]{name, null};
        String claim = "The source says " + String.join(" and ", said);
        if (key == null) return new String[]{name, claim};
        return new String[]{"Track 1", claim + ", the file says " + name};
    }

    /**
     * A quality's name without its language ("720p | Telugu" -> "720p"), when every quality on offer
     * names the same one: it is no choice there, and the Audio line says what is known about it.
     * Qualities in different languages keep their full names.
     */
    static String qualityName(String label, java.util.Collection<String> all) {
        java.util.List<String> languages = languagesNamed(label);
        if (languages.isEmpty()) return label;
        for (String other : all) if (!languagesNamed(other).equals(languages)) return label;
        String bare = label;
        for (String language : languages) bare = bare.replaceAll("(?i)\\b" + language + "\\b", "");
        bare = bare.replaceAll("[\\s|+/,&()\\[\\]-]+$", "").replaceAll("^[\\s|+/,&()\\[\\]-]+", "");
        return bare.isEmpty() ? label : bare;
    }

    /**
     * What the playing stream really carries, for the Quality panel's "Stream details": the
     * renditions (tallest first) and audio tracks the player found, so a source that sends a single
     * quality or a single language says so instead of the menus looking broken.
     */
    static String streamSummary(java.util.Collection<Integer> heights, java.util.List<String> audioLabels, String audioNote, String source) {
        java.util.TreeSet<Integer> h = new java.util.TreeSet<>(java.util.Collections.reverseOrder());
        if (heights != null) for (Integer x : heights) if (x != null && x > 0) h.add(x);
        StringBuilder b = new StringBuilder();
        if (h.isEmpty()) b.append("Video: quality not reported by the stream");
        else if (h.size() == 1) b.append("Video: one quality only (").append(h.first()).append("p)");
        else {
            b.append("Video: ").append(h.size()).append(" qualities (");
            boolean first = true;
            for (Integer x : h) { if (!first) b.append(", "); b.append(x).append("p"); first = false; }
            b.append(")");
        }
        b.append("\n");
        int n = audioLabels == null ? 0 : audioLabels.size();
        if (n == 0) b.append("Audio: no track reported yet");
        else if (n == 1 && audioNote != null) b.append("Audio: one track only. ").append(audioNote);
        else if (n == 1) b.append("Audio: one track only (").append(audioLabels.get(0)).append(")");
        else b.append("Audio: ").append(n).append(" tracks (").append(String.join(", ", audioLabels)).append(")");
        if (source != null && !source.isEmpty()) b.append("\nSource: ").append(source);
        return b.toString();
    }
}
