package com.anicli.stream;

/**
 * How many bytes of video the player may hold (read-ahead plus the back buffer), from the memory
 * Android allows this app. The buffers live in the app's own heap: time-only limits (60-120 s ahead,
 * 30 s behind) came to hundreds of MB for a 4K stream, more than many phones give an app, so playback
 * could end in an out-of-memory crash. A low-bitrate stream still gets its full time window.
 */
final class BufferBudget {
    private static final int MIN_BYTES = 24 * 1024 * 1024;
    private static final int MAX_BYTES = 192 * 1024 * 1024;

    private BufferBudget() { }

    /** About 30% of the heap limit, between 24 MB and 192 MB. */
    static int targetBytes() {
        return forHeap(Runtime.getRuntime().maxMemory());
    }

    static int forHeap(long heapLimitBytes) {
        long budget = heapLimitBytes <= 0 ? MIN_BYTES : heapLimitBytes * 3 / 10;
        return (int) Math.max(MIN_BYTES, Math.min(MAX_BYTES, budget));
    }
}
