package io.github.lurkbox.Lurkbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationManagerCompat;

/** A go-live notification's Mute button: no more go-live notifications for that channel on this device. */
public class GoLiveMuteReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !GoLive.ACTION_MUTE.equals(intent.getAction())) return;
        String id = intent.getStringExtra("id");
        if (id == null || !id.matches("\\d{1,20}")) return;
        GoLive.mute(context, id, intent.getStringExtra("login"), intent.getStringExtra("name"), true);
        NotificationManagerCompat.from(context).cancel(GoLive.notificationId(id));
    }
}
