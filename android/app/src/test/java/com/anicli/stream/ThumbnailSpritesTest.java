package com.anicli.stream;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** When a thumbnail sheet may be fetched (streamkit/android/java/ThumbnailSprites.java). */
public class ThumbnailSpritesTest {
    @Test
    public void aSheetThatFailedIsNotAskedForAgainAtOnce() {
        assertTrue(ThumbnailSprites.mayRequest(null, 1_000));
        assertFalse(ThumbnailSprites.mayRequest(1_000L, 1_000));
        assertFalse(ThumbnailSprites.mayRequest(1_000L, 30_999));
        assertTrue(ThumbnailSprites.mayRequest(1_000L, 31_000));
    }
}
