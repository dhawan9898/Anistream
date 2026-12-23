package com.anicli.stream;

/** An opening, ending or recap, in milliseconds from the start of the episode. */
final class SkipInterval {
    final long startMs;
    final long endMs;

    SkipInterval(long startMs, long endMs) {
        this.startMs = startMs;
        this.endMs = endMs;
    }
}
