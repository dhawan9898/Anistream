package com.anicli.stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;

/** The player's pure rules (streamkit/android/java/PlayerRules.java). */
public class PlayerRulesTest {
    private static final List<String> LISTED = Arrays.asList("English", "Spanish");

    @Test
    public void anotherEpisodeIsToldApartFromTheSameOneAskedAgain() {
        assertTrue(PlayerRules.isAnotherEpisode(null, null, "4", "Show", "", "3"));
        assertTrue(PlayerRules.isAnotherEpisode("Other show", null, "3", "Show", "", "3"));
        assertTrue(PlayerRules.isAnotherEpisode(null, "S2:", "3", "Show", "S1:", "3"));
        // An audio switch or a retry asks for the episode on screen.
        assertFalse(PlayerRules.isAnotherEpisode("Show", null, "3.0", "Show", "", "3"));
        assertFalse(PlayerRules.isAnotherEpisode(null, null, null, "Show", "", "3"));
        // Nothing on screen yet.
        assertFalse(PlayerRules.isAnotherEpisode("Show", null, "1", null, "", null));
    }

    @Test
    public void aStreamDoesNotStartOnAScreenTheViewerLeft() {
        assertTrue(PlayerRules.startsNow(true, false, false));
        assertTrue(PlayerRules.startsNow(true, true, true));
        assertFalse(PlayerRules.startsNow(true, true, false));
        assertFalse(PlayerRules.startsNow(false, false, false));
    }

    @Test
    public void subtitlesStartAsTheAudioSuggestsUntilTheViewerPicks() {
        assertEquals("English", start(false, null, null, "sub", LISTED));
        assertNull(start(false, null, null, "dub", LISTED));
    }

    @Test
    public void offStaysOffAndAPickedLanguageStays() {
        assertNull(start(true, null, "sub", "sub", LISTED));
        assertNull(start(true, null, "sub", "dub", LISTED));
        assertEquals("Spanish", start(true, "Spanish", "sub", "sub", LISTED));
        // Captions picked in the sub do not switch them on for the dub; picked in the dub they stay.
        assertNull(start(true, "Spanish", "sub", "dub", LISTED));
        assertEquals("Spanish", start(true, "Spanish", "dub", "dub", LISTED));
        assertEquals("Spanish", start(true, "Spanish", "dub", "sub", LISTED));
    }

    @Test
    public void aLabelTheNextStreamLacksFallsBackToItsDefault() {
        assertEquals("English", start(true, "French", "sub", "sub", LISTED));
        // Tracks inside the stream are not listed beforehand: keep the name for them to match.
        assertEquals("French", start(true, "French", "sub", "sub", Collections.emptyList()));
    }

    private static String start(boolean picked, String label, String pickedMode, String mode, List<String> listed) {
        return PlayerRules.startingSubtitle(picked, label, pickedMode, mode, listed, listed.isEmpty() ? null : listed.get(0));
    }
}
