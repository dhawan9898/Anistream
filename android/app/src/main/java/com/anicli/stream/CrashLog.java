package com.anicli.stream;

import android.content.Context;
import android.os.Build;
import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.Date;

public class CrashLog {
    private static final String FILE = "last-crash.txt";
    private static final int MAX_CHARS = 20_000;
    private static String appLabel = "?";
    private static boolean installed = false;

    public static void install(Context context, String appName) {
        // The installed version, read from the package: a number written here goes stale with every release.
        String found = "?";
        try {
            found = context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName;
        } catch (Exception ignored) {
        }
        appLabel = appName + " " + found;
        // The activity can be created again in the same process: one handler is enough.
        if (installed) return;
        installed = true;
        Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            try {
                StringWriter sw = new StringWriter();
                error.printStackTrace(new PrintWriter(sw));
                String trace = sw.toString();
                if (trace.length() > MAX_CHARS) {
                    trace = trace.substring(0, MAX_CHARS);
                }
                write(context, "on thread " + thread.getName(), trace);
            } catch (Throwable ignored) {
            }
            if (prev != null) {
                prev.uncaughtException(thread, error);
            }
        });
    }

    /** Records a failure the app recovered from, unless a crash is still waiting to be reported. */
    public static void note(Context context, String what) {
        try {
            if (read(context) == null) write(context, "(recovered)", what);
        } catch (Exception ignored) {
        }
    }

    private static void write(Context context, String where, String text) throws java.io.IOException {
        String report = appLabel + ", Android " + Build.VERSION.RELEASE
                + " (" + Build.MANUFACTURER + " " + Build.MODEL + ")\n"
                + new Date() + " " + where + "\n\n" + text;
        try (FileOutputStream fos = new FileOutputStream(new File(context.getFilesDir(), FILE))) {
            fos.write(report.getBytes(StandardCharsets.UTF_8));
        }
    }

    public static String read(Context context) {
        try {
            File f = new File(context.getFilesDir(), FILE);
            if (!f.isFile() || f.length() == 0) return null;
            byte[] bytes = new byte[(int) f.length()];
            try (java.io.FileInputStream fis = new java.io.FileInputStream(f)) {
                int read = fis.read(bytes);
                return read > 0 ? new String(bytes, 0, read, StandardCharsets.UTF_8) : null;
            }
        } catch (Exception e) {
            return null;
        }
    }

    public static void clear(Context context) {
        try {
            File f = new File(context.getFilesDir(), FILE);
            if (f.exists()) //noinspection ResultOfMethodCallIgnored
                f.delete();
        } catch (Exception ignored) {
        }
    }
}
