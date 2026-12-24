package com.anicli.stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import org.junit.Test;

/** What the in-app updater accepts (streamkit/android/java/AppUpdater.java). */
public class AppUpdaterTest {
    private static final String APP = "com.anicli.stream";

    private static Set<String> keys(String... k) {
        return new HashSet<>(Arrays.asList(k));
    }

    @Test
    public void acceptsANewerVersionFromTheSameDeveloper() {
        assertNull(AppUpdater.refusal(APP, 176, keys("new"), APP, 177, keys("old", "new")));
        // Installed before the signing key was replaced: the update's chain still names the old key.
        assertNull(AppUpdater.refusal(APP, 176, keys("old"), APP, 177, keys("old", "new")));
    }

    @Test
    public void refusesAnythingElse() {
        assertNotNull(AppUpdater.refusal(APP, 176, keys("new"), "com.other.app", 177, keys("new")));
        assertNotNull(AppUpdater.refusal(APP, 176, keys("new"), APP, 177, keys("stranger")));
        // Signed with only the retired key.
        assertNotNull(AppUpdater.refusal(APP, 176, keys("new"), APP, 177, keys("old")));
        assertNotNull(AppUpdater.refusal(APP, 176, keys("new"), APP, 176, keys("new")));
        assertNotNull(AppUpdater.refusal(APP, 176, keys("new"), APP, 175, keys("new")));
        // Certificates that could not be read never match.
        assertNotNull(AppUpdater.refusal(APP, 176, Collections.emptySet(), APP, 177, Collections.emptySet()));
    }

    @Test
    public void downloadsOnlyFromThisProjectsReleases() {
        assertTrue(AppUpdater.isReleaseUrl("https://github.com/dhawan9898/Anistream/releases/download/v11.0/AniStream.apk"));
        assertFalse(AppUpdater.isReleaseUrl("http://github.com/dhawan9898/Anistream/releases/download/v1/a.apk"));
        assertFalse(AppUpdater.isReleaseUrl("https://github.com/someone/Anistream/releases/download/v1/a.apk"));
        assertFalse(AppUpdater.isReleaseUrl("https://github.com/dhawan9898/Anistream/releases/download/../../../../someone/x/a.apk"));
        assertFalse(AppUpdater.isReleaseUrl("https://github.com@evil.example/dhawan9898/x/releases/download/v1/a.apk"));
        assertFalse(AppUpdater.isReleaseUrl("not a url"));
    }

    @Test
    public void followsRedirectsOnlyWithinGitHub() {
        assertTrue(AppUpdater.isGitHubUrl("https://release-assets.githubusercontent.com/file?sig=a%2Fb"));
        assertFalse(AppUpdater.isGitHubUrl("http://release-assets.githubusercontent.com/file"));
        assertFalse(AppUpdater.isGitHubUrl("https://githubusercontent.com.evil.example/file"));
        assertFalse(AppUpdater.isGitHubUrl("https://evilgithubusercontent.com/file"));
    }

    @Test
    public void continuesOnlyADownloadThatFits() {
        assertEquals(40, AppUpdater.resumeFrom(40, 100));
        assertEquals(0, AppUpdater.resumeFrom(0, 100));
        assertEquals(0, AppUpdater.resumeFrom(100, 100));
        assertEquals(0, AppUpdater.resumeFrom(120, 100));
        // Without a known size there is nothing to check the rest against.
        assertEquals(0, AppUpdater.resumeFrom(40, -1));
        assertTrue(AppUpdater.continuesAt("bytes 40-99/100", 40, 100));
        assertFalse(AppUpdater.continuesAt("bytes 0-99/100", 40, 100));
        assertFalse(AppUpdater.continuesAt("bytes 40-199/200", 40, 100));
        assertFalse(AppUpdater.continuesAt(null, 40, 100));
    }

    @Test
    public void namesAFileAfterTheReleaseAndItsSize() {
        assertEquals(AppUpdater.fileName("https://a/1.apk", 10), AppUpdater.fileName("https://a/1.apk", 10));
        assertNotEquals(AppUpdater.fileName("https://a/1.apk", 10), AppUpdater.fileName("https://a/1.apk", 11));
        assertNotEquals(AppUpdater.fileName("https://a/1.apk", 10), AppUpdater.fileName("https://a/2.apk", 10));
    }
}
