package io.github.lurkbox.Lurkbox;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;

/**
 * Audio only in the background (LurkboxNative.backgroundAudio): while the player plays a stream's audio-only
 * rendition, a media-playback foreground service keeps Lurkbox running with the screen off or another app in front,
 * so Android doesn't freeze the page. Its notification has Pause/Play and Stop; they reach the page as media actions
 * (the same "pipAction" event as the picture-in-picture window's button).
 */
public class AudioService extends Service {
    private static final String TAG = "Lurkbox";
    private static final String CHANNEL = "lurkbox-audio";
    private static final int NOTIFICATION_ID = 4821;
    private static final String EXTRA_ACTION = "action";

    private static AudioService running;
    private static String title = "Lurkbox";
    private static boolean playing = true;

    /** From the page: on (audio only is playing or paused in the player) or off (stops the service). */
    static void update(Context c, boolean on, boolean isPlaying, String name) {
        if (!on) {
            if (running != null || isPlaying) Log.i(TAG, "[audio] background playback off");
            try { c.stopService(new Intent(c, AudioService.class)); } catch (RuntimeException ignored) { /* not running */ }
            return;
        }
        title = name == null || name.isEmpty() ? "Lurkbox" : (name.length() > 64 ? name.substring(0, 64) : name);
        playing = isPlaying;
        if (running != null) { running.refresh(); return; } // already in the foreground: just the notification
        try {
            ContextCompat.startForegroundService(c, new Intent(c, AudioService.class));
            Log.i(TAG, "[audio] background playback on");
        } catch (RuntimeException e) { // ForegroundServiceStartNotAllowedException: Lurkbox is in the background
            Log.w(TAG, "[audio] could not start background playback (" + e.getClass().getSimpleName() + ")");
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getStringExtra(EXTRA_ACTION);
        if (action != null) {
            JSObject data = new JSObject();
            data.put("action", "stop".equals(action) ? "stop" : "toggle-pause");
            LurkboxNativePlugin.emit("pipAction", data);
            if ("stop".equals(action)) { stopSelf(); return START_NOT_STICKY; }
        }
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0;
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type);
        } catch (RuntimeException e) {
            Log.w(TAG, "[audio] not allowed in the foreground (" + e.getClass().getSimpleName() + ")");
            stopSelf();
            return START_NOT_STICKY;
        }
        running = this;
        return START_NOT_STICKY;
    }

    void refresh() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try { nm.notify(NOTIFICATION_ID, notification()); } catch (RuntimeException ignored) { /* no permission */ }
        }
    }

    /** Swiped away from the recents: nothing should keep playing. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private PendingIntent actionIntent(String action, int code) {
        Intent i = new Intent(this, AudioService.class).putExtra(EXTRA_ACTION, action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private android.app.Notification notification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Audio playback", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("Shown while a stream plays audio only, so it keeps playing in the background");
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(this, 5, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_live)
            .setContentTitle(title)
            .setContentText(playing ? "Audio only" : "Audio only · paused")
            .setOngoing(playing)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(pi)
            .addAction(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, playing ? "Pause" : "Play", actionIntent("toggle-pause", 6))
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", actionIntent("stop", 7))
            .build();
    }
}
