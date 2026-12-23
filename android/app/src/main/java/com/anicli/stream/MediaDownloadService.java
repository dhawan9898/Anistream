package com.anicli.stream;

import android.app.Notification;
import android.app.PendingIntent;
import android.content.Intent;
import androidx.annotation.Nullable;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.offline.Download;
import androidx.media3.exoplayer.offline.DownloadManager;
import androidx.media3.exoplayer.offline.DownloadNotificationHelper;
import androidx.media3.exoplayer.offline.DownloadService;
import androidx.media3.exoplayer.scheduler.Requirements;
import androidx.media3.exoplayer.scheduler.Scheduler;
import java.util.List;

/**
 * The foreground service that lets downloads carry on after the app is closed, with a progress
 * notification. The downloading itself is MediaDownloads; this only keeps the process alive for it.
 */
@UnstableApi
public class MediaDownloadService extends DownloadService {
    private static final int NOTIFICATION_ID = 7310;
    private static final String CHANNEL_ID = "downloads";

    public MediaDownloadService() {
        super(NOTIFICATION_ID, DEFAULT_FOREGROUND_NOTIFICATION_UPDATE_INTERVAL, CHANNEL_ID,
                R.string.download_channel_name, /* channelDescriptionResourceId= */ 0);
    }

    @Override
    protected DownloadManager getDownloadManager() {
        return MediaDownloads.get(this).manager();
    }

    /** None: while downloads wait for a network the service itself stays up. */
    @Override
    @Nullable
    protected Scheduler getScheduler() {
        return null;
    }

    @Override
    protected Notification getForegroundNotification(List<Download> downloads,
            @Requirements.RequirementFlags int notMetRequirements) {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent open = launch == null ? null
                : PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE);
        return new DownloadNotificationHelper(this, CHANNEL_ID).buildProgressNotification(
                this, android.R.drawable.stat_sys_download, open, null, downloads, notMetRequirements);
    }

    /** Android 15 ends a data service after six hours a day: stop cleanly, resume when the app is opened. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        stopSelf();
    }
}
