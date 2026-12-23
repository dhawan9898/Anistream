package com.anicli.stream;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Updates the app from its own GitHub releases: downloads the APK, checks that it really is a newer
 * version of this app signed by the same developer, and only then opens Android's installer, which asks
 * the user to confirm. It can install nothing else.
 *
 * A broken download carries on where it stopped, and a checked file is kept until the app has been
 * updated, so a dismissed installer or an app restart does not download it again.
 */
final class AppUpdater {
    interface Progress {
        void onProgress(long bytes, long total);
    }

    /** One folder per installed version: whatever is in another one was for an update already installed. */
    private static final String DIR_PREFIX = "updates-";
    private static final long MAX_BYTES = 200L * 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;

    private AppUpdater() { }

    /** Removes downloads left from before the app was last updated (at every start of the app). */
    static void deleteLeftover(Context context) {
        File cache = context.getCacheDir();
        //noinspection ResultOfMethodCallIgnored
        new File(cache, "update.apk").delete(); // where earlier versions put it
        String current;
        try {
            current = dir(context).getName();
        } catch (IOException e) {
            return;
        }
        File[] found = cache.listFiles();
        if (found == null) return;
        for (File f : found) {
            if (f.getName().startsWith(DIR_PREFIX) && !f.getName().equals(current)) deleteFolder(f);
        }
    }

    private static void deleteFolder(File folder) {
        File[] files = folder.listFiles();
        if (files != null) for (File f : files) //noinspection ResultOfMethodCallIgnored
            f.delete();
        //noinspection ResultOfMethodCallIgnored
        folder.delete();
    }

    private static File dir(Context context) throws IOException {
        try {
            long own = versionCode(context.getPackageManager().getPackageInfo(context.getPackageName(), 0));
            return new File(context.getCacheDir(), DIR_PREFIX + own);
        } catch (PackageManager.NameNotFoundException e) {
            throw new IOException(e);
        }
    }

    /** The same release file always gets the same name, a changed one another. */
    static String fileName(String url, long expectedSize) {
        return Integer.toHexString(url.hashCode()) + "-" + expectedSize;
    }

    /** How many bytes of a partial download can be kept (0: start over). */
    static long resumeFrom(long have, long expectedSize) {
        return expectedSize > 0 && have > 0 && have < expectedSize ? have : 0;
    }

    /** Whether a partial answer starts where the file ends and runs to the expected end. */
    static boolean continuesAt(String contentRange, long from, long total) {
        return contentRange != null && contentRange.equals("bytes " + from + "-" + (total - 1) + "/" + total);
    }

    /** A release file of this project on GitHub, over https. */
    static boolean isReleaseUrl(String url) {
        URI uri = httpsUri(url);
        return uri != null && uri.getHost().equalsIgnoreCase("github.com")
                && uri.normalize().getPath().matches("/dhawan9898/[^/]+/releases/download/.+");
    }

    /** Where GitHub may send the download on to: itself or its file servers, over https. */
    static boolean isGitHubUrl(String url) {
        URI uri = httpsUri(url);
        if (uri == null) return false;
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        return host.equals("github.com") || host.endsWith(".githubusercontent.com");
    }

    private static URI httpsUri(String url) {
        try {
            URI uri = URI.create(url);
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null
                    && uri.getPath() != null ? uri : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** Why this APK may not be installed as an update, or null when it may. */
    static String refusal(String ownPackage, long ownCode, Set<String> ownSigners,
                          String apkPackage, long apkCode, Set<String> apkSigners) {
        if (!ownPackage.equals(apkPackage)) return "The downloaded file is not this app.";
        if (Collections.disjoint(ownSigners, apkSigners)) return "The downloaded file is not signed by this app's developer.";
        if (apkCode <= ownCode) return "The downloaded version is not newer than the installed one.";
        return null;
    }

    /** Downloads and checks the update (not on the main thread). A file that fails any check is deleted. */
    static File fetch(Context context, String url, long expectedSize, Progress progress) throws IOException {
        if (!isReleaseUrl(url)) throw new IOException("Updates can only be downloaded from this app's GitHub releases.");
        File folder = dir(context);
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("Could not save the update.");
        String name = fileName(url, expectedSize);
        File apk = new File(folder, name + ".apk");
        File part = new File(folder, name + ".part");
        File[] others = folder.listFiles();
        if (others != null) for (File f : others) {
            if (!f.equals(apk) && !f.equals(part)) //noinspection ResultOfMethodCallIgnored
                f.delete();
        }
        if (apk.exists()) {
            try {
                verify(context, apk);
                progress.onProgress(apk.length(), apk.length());
                return apk;
            } catch (IOException e) {
                //noinspection ResultOfMethodCallIgnored
                apk.delete();
            }
        }
        if (expectedSize <= 0 || part.length() != expectedSize) download(url, part, expectedSize, progress);
        if (!part.renameTo(apk)) throw new IOException("Could not save the update.");
        boolean ok = false;
        try {
            verify(context, apk);
            ok = true;
            return apk;
        } finally {
            //noinspection ResultOfMethodCallIgnored
            if (!ok) apk.delete();
        }
    }

    /** Opens Android's installer for a file that fetch() returned. */
    static void install(Context context, File apk) {
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apk);
        context.startActivity(new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }

    private static void download(String url, File part, long expectedSize, Progress progress) throws IOException {
        long from = resumeFrom(part.length(), expectedSize);
        HttpURLConnection conn = open(url, from);
        try {
            boolean append = conn.getResponseCode() == HttpURLConnection.HTTP_PARTIAL;
            if (append && !continuesAt(conn.getHeaderField("Content-Range"), from, expectedSize)) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                throw new IOException("The download could not be continued. Try again.");
            }
            long total = expectedSize > 0 ? expectedSize : conn.getContentLengthLong();
            long done = append ? from : 0;
            boolean tooLarge = false;
            try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(part, append)) {
                byte[] buffer = new byte[16384];
                long lastNotified = 0;
                int n;
                while ((n = in.read(buffer)) > 0) {
                    done += n;
                    tooLarge = done > MAX_BYTES || (total > 0 && done > total);
                    if (tooLarge) break;
                    out.write(buffer, 0, n);
                    long now = System.currentTimeMillis();
                    if (now - lastNotified > 200 || done == total) {
                        lastNotified = now;
                        progress.onProgress(done, total);
                    }
                }
            }
            if (tooLarge) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                throw new IOException("The update is larger than expected.");
            }
            // What arrived is kept: the next try carries on from here.
            if (total > 0 && done != total) throw new IOException("The download was cut short. Try again.");
        } finally {
            conn.disconnect();
        }
    }

    /** Follows redirects by hand, so that none can lead away from GitHub. Asks for the rest from {@code from}. */
    private static HttpURLConnection open(String url, long from) throws IOException {
        String current = url;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15_000);
            conn.setReadTimeout(30_000);
            if (from > 0) conn.setRequestProperty("Range", "bytes=" + from + "-");
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_OK || (from > 0 && code == HttpURLConnection.HTTP_PARTIAL)) return conn;
            String next = conn.getHeaderField("Location");
            conn.disconnect();
            if (code < 300 || code >= 400 || next == null) throw new IOException("GitHub answered with HTTP " + code + ".");
            if (!isGitHubUrl(next)) throw new IOException("The update link leads away from GitHub.");
            current = next;
        }
        throw new IOException("Too many redirects.");
    }

    @SuppressWarnings("deprecation")
    private static void verify(Context context, File apk) throws IOException {
        PackageManager pm = context.getPackageManager();
        // Android 9 to 12 read an APK file's certificates only when the older flag is asked for as well.
        int flags = PackageManager.GET_SIGNATURES;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) flags |= PackageManager.GET_SIGNING_CERTIFICATES;
        PackageInfo update = pm.getPackageArchiveInfo(apk.getPath(), flags);
        if (update == null) throw new IOException("The downloaded file is not a valid app.");
        PackageInfo own;
        try {
            own = pm.getPackageInfo(context.getPackageName(), flags);
        } catch (PackageManager.NameNotFoundException e) {
            throw new IOException(e);
        }
        String refusal = refusal(own.packageName, versionCode(own), signers(own, false),
                update.packageName, versionCode(update), signers(update, true));
        if (refusal != null) throw new IOException(refusal);
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
    }

    /** The current signing certificates; with past ones too, a key that was properly replaced still matches. */
    @SuppressWarnings("deprecation")
    private static Set<String> signers(PackageInfo info, boolean withPast) {
        Signature[] found = info.signatures;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            SigningInfo signing = info.signingInfo;
            found = withPast && !signing.hasMultipleSigners()
                    ? signing.getSigningCertificateHistory() : signing.getApkContentsSigners();
        }
        Set<String> out = new HashSet<>();
        if (found != null) for (Signature s : found) out.add(s.toCharsString());
        return out;
    }
}
