package io.github.lurkbox.Lurkbox;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONObject;

/**
 * Go-live notifications, instant mode: a foreground service with one connection to Twitch's own notification feed,
 * the Hermes socket twitch.tv's web pages use (wss://hermes.twitch.tv/v1, the web client id), authenticated with the
 * twitch.tv session and subscribed to the signed-in user's onsite-notifications topic, the feed behind twitch.tv's
 * bell. Twitch only announces channels with the bell on. When it announces something, GoLive.check runs at once (and
 * again shortly after if GQL didn't list the stream yet), so the notification itself is the normal one (bell, mute,
 * the streamer's message). The feed is undocumented; the alarm checks keep running as a fallback.
 * Protocol (checked against hermes.twitch.tv, 2026-12-01): welcome {keepaliveSec} → authenticate {token} →
 * authenticateResponse → subscribe {pubsub: {topic}} → subscribeResponse, then keepalive / notification / reconnect.
 * The auth-token is never stored or logged.
 */
public class GoLiveService extends Service {
    private static final String TAG = "Lurkbox";
    private static final String HERMES = "wss://hermes.twitch.tv/v1?clientId=kimne78kx3ncx6brgo4mv6wki5h1ko";
    private static final String CHANNEL = "go-live-service";
    private static final int NOTIFICATION_ID = 0x4c0000ff;
    private static final long KEEPALIVE_GRACE_MS = 30_000;
    private static final long AUTH_RETRY_MS = 30 * 60_000L;

    private final Handler main = new Handler(Looper.getMainLooper());
    private OkHttpClient client;
    private WebSocket socket;
    private int generation = 0; // a callback from an older socket is ignored
    private long keepaliveMs = 15_000;
    private long lastMessage = 0;
    private long backoffMs = 5_000;
    private boolean subscribed = false;
    private ConnectivityManager.NetworkCallback netCallback;

    /** Starts the service (Lurkbox in front, after a reboot, from the alarm); false when Android refused. */
    static boolean start(Context c) {
        if (!GoLive.enabled(c) || !"instant".equals(GoLive.mode(c))) return false;
        try {
            ContextCompat.startForegroundService(c, new Intent(c, GoLiveService.class));
            return true;
        } catch (RuntimeException e) { // ForegroundServiceStartNotAllowedException: in the background without an exemption
            Log.w(TAG, "[go-live] instant: could not start (" + e.getClass().getSimpleName() + "); the checks continue");
            return false;
        }
    }

    static void stop(Context c) {
        try { c.stopService(new Intent(c, GoLiveService.class)); } catch (RuntimeException ignored) { /* not running */ }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        client = new OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).connectTimeout(15, TimeUnit.SECONDS).build();
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            netCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) { main.post(() -> { if (!subscribed) connectSoon(1_000); }); }
            };
            try { cm.registerDefaultNetworkCallback(netCallback); } catch (RuntimeException e) { netCallback = null; }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        int type = Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0;
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, ongoing(), type);
        } catch (RuntimeException e) {
            Log.w(TAG, "[go-live] instant: not allowed in the foreground (" + e.getClass().getSimpleName() + ")");
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!GoLive.enabled(this) || !"instant".equals(GoLive.mode(this))) { stopSelf(); return START_NOT_STICKY; }
        if (socket == null) connectSoon(0);
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        generation++;
        main.removeCallbacksAndMessages(null);
        if (socket != null) socket.close(1000, "bye");
        socket = null;
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm != null && netCallback != null) { try { cm.unregisterNetworkCallback(netCallback); } catch (RuntimeException ignored) { /* gone */ } }
        if (client != null) client.dispatcher().executorService().shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    /** The connection notification's channel (Android needs one for the service); turning it off hides it, the
     * connection keeps running. */
    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Go-live connection", NotificationManager.IMPORTANCE_MIN);
        ch.setDescription("Android requires it while Lurkbox stays connected for instant go-live notifications. Turn it off to hide it; the connection keeps running.");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    /** Whether the user turned the connection notification's channel off (Android settings), so it never shows. */
    static boolean ongoingHidden(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel ch = nm == null ? null : nm.getNotificationChannel(CHANNEL);
        return ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE;
    }

    /** Opens Android's settings for the connection notification's channel, where it can be turned off. */
    static void openChannelSettings(android.app.Activity a) {
        ensureChannel(a);
        Intent i = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Intent(android.provider.Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, a.getPackageName())
                .putExtra(android.provider.Settings.EXTRA_CHANNEL_ID, CHANNEL)
            : new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(android.net.Uri.parse("package:" + a.getPackageName()));
        try { a.startActivity(i); } catch (RuntimeException e) {
            try {
                a.startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, a.getPackageName()));
            } catch (RuntimeException ignored) { /* no settings screen */ }
        }
    }

    private android.app.Notification ongoing() {
        ensureChannel(this);
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_live)
            .setContentTitle("Watching for go-lives")
            .setContentText("Instant go-live notifications are on")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setShowWhen(false)
            .setContentIntent(pi)
            .build();
    }

    // ---- the connection (state changes on the main thread) ----

    private void connectSoon(long delayMs) {
        main.removeCallbacks(connectTask);
        main.postDelayed(connectTask, delayMs);
    }

    private final Runnable connectTask = this::connect;

    private void connect() {
        generation++;
        subscribed = false;
        if (socket != null) { socket.cancel(); socket = null; }
        if (!GoLive.enabled(this) || !"instant".equals(GoLive.mode(this))) { stopSelf(); return; }
        String token = token();
        if (token == null) { Log.i(TAG, "[go-live] instant: no twitch.tv sign-in; trying again later"); connectSoon(AUTH_RETRY_MS); return; }
        if (GoLive.userId(this).isEmpty()) {
            // The user id comes from a first check.
            new Thread(() -> {
                try { Log.i(TAG, "[go-live] instant: first check: " + GoLive.check(getApplicationContext(), token, true)); } catch (Exception e) { Log.i(TAG, "[go-live] instant: first check failed: " + e.getMessage()); }
                main.post(() -> connectSoon(GoLive.userId(this).isEmpty() ? nextBackoff() : 0));
            }).start();
            return;
        }
        open(HERMES, token);
    }

    private static String token() {
        try {
            String t = WebCookies.authToken();
            return t != null && t.matches("[A-Za-z0-9]+") ? t : null;
        } catch (Exception e) { return null; }
    }

    private void open(String url, String token) {
        final int gen = generation;
        lastMessage = System.currentTimeMillis();
        socket = client.newWebSocket(new Request.Builder().url(url).build(), new WebSocketListener() {
            @Override public void onMessage(WebSocket ws, String text) { main.post(() -> { if (gen == generation) onText(ws, text, token); }); }
            @Override public void onFailure(WebSocket ws, Throwable t, Response r) { main.post(() -> { if (gen == generation) lost("failed: " + t.getClass().getSimpleName()); }); }
            @Override public void onClosed(WebSocket ws, int code, String reason) { main.post(() -> { if (gen == generation) lost("closed " + code); }); }
        });
        main.removeCallbacks(watchdog);
        main.postDelayed(watchdog, keepaliveMs + KEEPALIVE_GRACE_MS);
    }

    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            if (socket == null) return;
            if (System.currentTimeMillis() - lastMessage > keepaliveMs + KEEPALIVE_GRACE_MS) { lost("no keepalive"); return; }
            main.postDelayed(this, keepaliveMs);
        }
    };

    private void lost(String why) {
        if (socket != null) { socket.cancel(); socket = null; }
        subscribed = false;
        long wait = nextBackoff();
        Log.i(TAG, "[go-live] instant: connection " + why + "; again in " + (wait / 1000) + " s");
        connectSoon(wait);
    }

    private long nextBackoff() {
        long w = backoffMs;
        backoffMs = Math.min(backoffMs * 2, 5 * 60_000L);
        return w;
    }

    private void onText(WebSocket ws, String text, String token) {
        lastMessage = System.currentTimeMillis();
        JSONObject m;
        try { m = new JSONObject(text); } catch (Exception e) { return; }
        String type = m.optString("type", m.has("welcome") ? "welcome" : "");
        switch (type) {
            case "welcome": {
                JSONObject w = m.optJSONObject("welcome");
                long k = w == null ? 0 : w.optLong("keepaliveSec", 0);
                if (k > 0 && k < 600) keepaliveMs = k * 1000;
                send(ws, "authenticate", "authenticate", jo("token", token));
                break;
            }
            case "authenticateResponse": {
                JSONObject r = m.optJSONObject("authenticateResponse");
                if (r != null && "ok".equals(r.optString("result"))) {
                    JSONObject sub = new JSONObject();
                    try {
                        sub.put("id", UUID.randomUUID().toString());
                        sub.put("type", "pubsub");
                        sub.put("pubsub", jo("topic", "onsite-notifications." + GoLive.userId(this)));
                    } catch (Exception ignored) { /* can't happen */ }
                    send(ws, "subscribe", "subscribe", sub);
                } else {
                    Log.i(TAG, "[go-live] instant: sign-in refused (" + (r == null ? "?" : r.optString("error")) + "); trying again later");
                    generation++;
                    ws.close(1000, "auth");
                    socket = null;
                    connectSoon(AUTH_RETRY_MS);
                }
                break;
            }
            case "subscribeResponse": {
                JSONObject r = m.optJSONObject("subscribeResponse");
                if (r != null && "ok".equals(r.optString("result"))) {
                    subscribed = true;
                    backoffMs = 5_000;
                    Log.i(TAG, "[go-live] instant: connected");
                } else {
                    Log.i(TAG, "[go-live] instant: subscribe refused (" + (r == null ? "?" : r.optString("error")) + "); trying again later");
                    generation++;
                    ws.close(1000, "subscribe");
                    socket = null;
                    connectSoon(AUTH_RETRY_MS);
                }
                break;
            }
            case "reconnect": {
                JSONObject r = m.optJSONObject("reconnect");
                String url = r == null ? "" : r.optString("url", "");
                generation++;
                ws.close(1000, "reconnect");
                socket = null;
                if (url.startsWith("wss://hermes.twitch.tv/")) { generation++; open(url, token); } else connectSoon(1_000);
                break;
            }
            case "notification":
                if (isNewNotification(m)) announced();
                break;
            default: // keepalive and anything new
                break;
        }
    }

    /** A notification created on the feed (Twitch's "create-notification"), of any kind: the check sorts it out. */
    static boolean isNewNotification(JSONObject m) {
        JSONObject n = m.optJSONObject("notification");
        if (n == null) return false;
        Object inner = n.opt("pubsub");
        JSONObject p = null;
        try {
            if (inner instanceof JSONObject) p = (JSONObject) inner;
            else if (inner instanceof String) p = new JSONObject((String) inner);
        } catch (Exception e) { return false; }
        return p != null && "create-notification".equals(p.optString("type"));
    }

    private int pendingChecks = 0;

    /** Twitch announced something: check now (GQL can be a few seconds behind), and once more if nothing was new. */
    private void announced() {
        Log.i(TAG, "[go-live] instant: Twitch announced a notification");
        if (pendingChecks > 0) return;
        pendingChecks = 2;
        main.postDelayed(() -> runCheck(true), 3_000);
    }

    private void runCheck(boolean first) {
        String token = token();
        Context app = getApplicationContext();
        new Thread(() -> {
            String r;
            try { r = GoLive.check(app, token, true); } catch (Exception e) { r = "failed: " + e.getMessage(); }
            Log.i(TAG, "[go-live] instant: " + r);
            final boolean found = GoLive.lastPosted > 0;
            main.post(() -> {
                pendingChecks--;
                if (first && !found) main.postDelayed(() -> runCheck(false), 30_000);
                else pendingChecks = 0;
            });
        }).start();
    }

    private static JSONObject jo(String k, Object v) {
        JSONObject o = new JSONObject();
        try { o.put(k, v); } catch (Exception ignored) { /* can't happen */ }
        return o;
    }

    private static void send(WebSocket ws, String type, String key, JSONObject body) {
        try {
            JSONObject m = new JSONObject();
            m.put("type", type);
            m.put("id", UUID.randomUUID().toString());
            m.put(key, body);
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            m.put("timestamp", f.format(new Date()));
            ws.send(m.toString());
        } catch (Exception ignored) { /* the watchdog reconnects */ }
    }
}
