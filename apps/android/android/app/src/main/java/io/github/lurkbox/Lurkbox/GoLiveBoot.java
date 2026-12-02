package io.github.lurkbox.Lurkbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After a reboot or an update of Lurkbox, alarms and services are gone: set go-live notifications up again. */
public class GoLiveBoot extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String a = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) return;
        GoLive.arm(context.getApplicationContext());
    }
}
