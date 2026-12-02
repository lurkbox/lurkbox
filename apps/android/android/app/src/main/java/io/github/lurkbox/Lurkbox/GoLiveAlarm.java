package io.github.lurkbox.Lurkbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** The go-live alarm (GoLive.scheduleAlarm): sets the next one, then checks on its own thread. Not exported. */
public class GoLiveAlarm extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !GoLive.ACTION_ALARM.equals(intent.getAction())) return;
        Context c = context.getApplicationContext();
        if (!GoLive.enabled(c)) return;
        GoLive.scheduleAlarm(c); // the next one first, so a failed check doesn't end the chain
        String token;
        try { token = WebCookies.authToken(); } catch (Exception e) { token = null; } // CookieManager: main thread
        final String t = token;
        final PendingResult done = goAsync();
        new Thread(() -> {
            try {
                Log.i("Lurkbox", "[go-live] alarm: " + GoLive.check(c, t, false));
            } catch (Exception e) {
                Log.i("Lurkbox", "[go-live] alarm: failed: " + e.getMessage());
            } finally {
                if ("instant".equals(GoLive.mode(c))) GoLiveService.start(c); // in case Android stopped it
                done.finish();
            }
        }).start();
    }
}
