package com.anicli.stream;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Which downloads may run, in the viewer's queue order, and whether one fits on the phone. Plain Java. */
final class DownloadRules {
    /** Media3 stop reasons this app sets; 0 lets a download run. */
    static final int RUN = 0, PAUSED = 1, WAIT_TURN = 2, LIMIT = 3, NO_SPACE = 4;
    static final int MAX_RUNNING = 2;
    /** Kept free on the phone: Android itself misbehaves when storage is full. */
    static final long SPACE_RESERVE = 300L * 1024 * 1024;
    /** Assumed size of a video whose size cannot be told in advance. */
    static final long UNKNOWN_SIZE = 200L * 1024 * 1024;

    private DownloadRules() { }

    /** The saved order without finished or removed ids, with new ids at the end. */
    static List<String> order(List<String> saved, List<String> unfinished) {
        Set<String> now = new LinkedHashSet<>(unfinished);
        Set<String> out = new LinkedHashSet<>();
        for (String id : saved) if (now.contains(id)) out.add(id);
        out.addAll(now);
        return new ArrayList<>(out);
    }

    static List<String> toFront(List<String> order, String id) {
        List<String> out = new ArrayList<>(order);
        if (out.remove(id)) out.add(0, id);
        return out;
    }

    /** The stop reason each unfinished download should have. */
    static Map<String, Integer> plan(List<String> order, Set<String> paused, boolean overLimit, boolean noSpace) {
        Map<String, Integer> out = new HashMap<>();
        int running = 0;
        for (String id : order) {
            int reason;
            if (paused.contains(id)) reason = PAUSED;
            else if (noSpace) reason = NO_SPACE;
            else if (overLimit) reason = LIMIT;
            else if (running < MAX_RUNNING) {
                reason = RUN;
                running++;
            } else reason = WAIT_TURN;
            out.put(id, reason);
        }
        return out;
    }

    /** Roughly how large a stream is, or -1 when it cannot be told. */
    static long estimateBytes(long bitsPerSecond, long durationUs) {
        if (bitsPerSecond <= 0 || durationUs <= 0) return -1;
        return (long) (bitsPerSecond / 8.0 * (durationUs / 1_000_000.0));
    }

    static boolean fits(long estimate, long free) {
        return free - SPACE_RESERVE >= (estimate > 0 ? estimate : UNKNOWN_SIZE);
    }
}
