package io.github.lurkbox.Lurkbox;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Go-live notifications on phones and tablets, without a server. Two modes:
 * - "check" (default): an alarm Android lets fire even in Doze (setAndAllowWhileIdle; GoLiveAlarm) about every
 *   5 minutes (at most every ~9-15 minutes while the phone is idle), with a 15-minute JobScheduler job (GoLiveJob) as a
 *   backup that re-arms the alarm. Both are re-armed after a reboot or an update (GoLiveBoot).
 * - "instant": a foreground service (GoLiveService) keeps a connection to Twitch's own notification feed (the Hermes
 *   socket behind twitch.tv's bell) and checks the moment Twitch announces a stream; the alarm stays as a fallback.
 * Background work is delayed by Android's battery saving unless the user lets Lurkbox run unrestricted (Settings).
 * Each check asks Twitch's web GQL, with the twitch.tv web session, which followed channels are live and
 * whether their bell is on, and posts "<name> is live" for each stream it hasn't seen. Only channels with the bell on
 * (Twitch's own per-follow notification setting) and not muted here. Tapping a notification opens the stream in
 * Lurkbox (MainActivity's open request); its Mute button mutes that channel on this device (GoLiveMuteReceiver).
 * The first check after turning it on (or after an account change) only records what is live, so turning it on
 * doesn't announce every stream that is already running. The auth-token is never stored or logged here.
 */
final class GoLive {
    static final int JOB_ID = 4801;
    static final String CHANNEL = "go-live";
    static final long PERIOD_MS = 15 * 60 * 1000L;
    static final long ALARM_MS = 5 * 60 * 1000L;
    /** A check that isn't forced (the instant feed forces one) waits at least this long after the last one. */
    private static final long MIN_SPACING_MS = 60 * 1000L;
    static final String ACTION_ALARM = "io.github.lurkbox.Lurkbox.GOLIVE_ALARM";
    private static volatile long lastAttempt = 0;
    /** Notifications posted by the last check (the instant feed checks again when Twitch was faster than GQL). */
    static volatile int lastPosted = 0;
    static final String EXTRA_LOGIN = "io.github.lurkbox.Lurkbox.OPEN_LOGIN";
    static final String EXTRA_NAME = "io.github.lurkbox.Lurkbox.OPEN_NAME";
    static final String ACTION_MUTE = "io.github.lurkbox.Lurkbox.GOLIVE_MUTE";
    static final String LOGIN_RE = "[A-Za-z0-9_]{1,25}";
    private static final String PREFS = "lurkbox_golive";
    private static final String WEB_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
    /** At most this many notifications per check; the rest are only recorded. */
    private static final int MAX_PER_CHECK = 6;
    private static final long SEEN_KEEP_MS = 48L * 60 * 60 * 1000;
    /** A stream counts as new when it started at most this long before the last good check. */
    private static final long GRACE_MS = 30L * 60 * 1000;

    /**
     * Followed live channels with the bell setting and the streamer's own go-live message (FollowerEdge and
     * BroadcastSettings fields checked against gql.twitch.tv validation, 2026-12-01).
     */
    static final String QUERY = "query LurkboxGoLive { currentUser { id followedLiveUsers(first: 100) { edges { node { id login displayName profileImageURL(width: 150) broadcastSettings { liveUpNotificationInfo { liveUpNotification isDefault } } self { follower { disableNotifications notificationSettings { isEnabled } } } stream { id createdAt title game { displayName } } } } } } }";

    private GoLive() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** Phones and tablets: TVs mostly don't show notifications. */
    static boolean supported(Context c) { return !MainActivity.isTelevision(c); }

    static boolean enabled(Context c) { return prefs(c).getBoolean("enabled", false); }

    /** "granted" or "denied" (Android 13+ asks at runtime; before that, whether the app's notifications are on). */
    static String permission(Context c) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return "denied";
        return NotificationManagerCompat.from(c).areNotificationsEnabled() ? "granted" : "denied";
    }

    /** "check" or "instant". */
    static String mode(Context c) { return "instant".equals(prefs(c).getString("mode", "check")) ? "instant" : "check"; }

    /** Lurkbox runs unrestricted (not battery-optimized), so Android doesn't hold its background work back. */
    static boolean batteryExempt(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        android.os.PowerManager pm = (android.os.PowerManager) c.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName());
    }

    static void setMode(Context c, String mode) {
        prefs(c).edit().putString("mode", "instant".equals(mode) ? "instant" : "check").commit();
        if (enabled(c)) arm(c); else GoLiveService.stop(c);
    }

    /** Everything that keeps the checks coming, for the current mode (after turning on, a reboot, an update, a check). */
    static void arm(Context c) {
        if (!enabled(c)) return;
        scheduleAlarm(c);
        if ("instant".equals(mode(c))) GoLiveService.start(c); else GoLiveService.stop(c);
    }

    private static PendingIntent alarmIntent(Context c) {
        Intent i = new Intent(c, GoLiveAlarm.class).setAction(ACTION_ALARM);
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** The next check in about 5 minutes, also while the phone is idle (Android spaces those out to ~9-15 minutes). */
    static void scheduleAlarm(Context c) {
        android.app.AlarmManager am = (android.app.AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long at = android.os.SystemClock.elapsedRealtime() + ALARM_MS;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) am.setAndAllowWhileIdle(android.app.AlarmManager.ELAPSED_REALTIME_WAKEUP, at, alarmIntent(c));
            else am.set(android.app.AlarmManager.ELAPSED_REALTIME_WAKEUP, at, alarmIntent(c));
        } catch (RuntimeException e) {
            android.util.Log.w("Lurkbox", "[go-live] could not set the alarm: " + e.getMessage());
        }
    }

    /** Turns the checks on or off; false (and left off) when the system wouldn't schedule them. */
    static boolean setEnabled(Context c, boolean on) {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (!on) {
            prefs(c).edit().putBoolean("enabled", false).commit();
            if (js != null) js.cancel(JOB_ID);
            android.app.AlarmManager am = (android.app.AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(alarmIntent(c));
            GoLiveService.stop(c);
            return true;
        }
        if (js == null) return false;
        JobInfo info = new JobInfo.Builder(JOB_ID, new ComponentName(c, GoLiveJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
            .setPeriodic(PERIOD_MS)
            .build();
        try {
            if (js.schedule(info) != JobScheduler.RESULT_SUCCESS) return false;
        } catch (RuntimeException e) {
            android.util.Log.w("Lurkbox", "[go-live] could not schedule: " + e.getMessage());
            return false;
        }
        prefs(c).edit().putBoolean("enabled", true).remove("lastOk").remove("user").commit(); // the next check only records what is live
        arm(c);
        return true;
    }

    /** The muted channels: [{ id, login, name }]. */
    static JSONArray muted(Context c) {
        JSONArray out = new JSONArray();
        try {
            JSONObject m = new JSONObject(prefs(c).getString("muted", "{}"));
            for (Iterator<String> it = m.keys(); it.hasNext(); ) {
                String id = it.next();
                JSONObject v = m.optJSONObject(id);
                JSONObject row = new JSONObject();
                row.put("id", id);
                row.put("login", v == null ? "" : v.optString("login"));
                row.put("name", v == null ? "" : v.optString("name"));
                out.put(row);
            }
        } catch (Exception ignored) { /* a broken list reads as empty */ }
        return out;
    }

    static synchronized void mute(Context c, String id, String login, String name, boolean on) {
        if (id == null || !id.matches("\\d{1,20}")) return;
        try {
            JSONObject m = new JSONObject(prefs(c).getString("muted", "{}"));
            if (on) {
                JSONObject v = new JSONObject();
                v.put("login", login != null && login.matches(LOGIN_RE) ? login.toLowerCase(Locale.ROOT) : "");
                v.put("name", name == null ? "" : name.length() > 64 ? name.substring(0, 64) : name);
                m.put(id, v);
            } else {
                m.remove(id);
            }
            prefs(c).edit().putString("muted", m.toString()).commit();
        } catch (Exception ignored) { /* nothing saved */ }
    }

    /** One followed channel that is live. */
    static final class Live {
        String id, login, name, avatar, streamId, title, game, message;
        long startedAt;
        boolean bell;
    }

    /** The response's live channels; throws when it has none of the expected shape (signed out, an error). */
    static String parse(String body, List<Live> out) throws Exception {
        JSONObject o = new JSONObject(body);
        JSONObject data = o.optJSONObject("data");
        JSONObject user = data == null ? null : data.optJSONObject("currentUser");
        if (user == null) {
            JSONArray errs = o.optJSONArray("errors");
            throw new Exception(errs != null && errs.length() > 0 ? "gql: " + errs.optJSONObject(0).optString("message") : "not signed in on twitch.tv");
        }
        JSONObject live = user.optJSONObject("followedLiveUsers");
        JSONArray edges = live == null ? null : live.optJSONArray("edges");
        if (edges == null) throw new Exception("no followedLiveUsers");
        for (int i = 0; i < edges.length(); i++) {
            JSONObject e = edges.optJSONObject(i);
            JSONObject n = e == null ? null : e.optJSONObject("node");
            JSONObject s = n == null ? null : n.optJSONObject("stream");
            if (s == null) continue;
            Live l = new Live();
            l.id = n.optString("id");
            l.login = n.optString("login").toLowerCase(Locale.ROOT);
            l.streamId = s.optString("id");
            if (!l.id.matches("\\d{1,20}") || !l.login.matches(LOGIN_RE) || !l.streamId.matches("\\d{1,24}")) continue;
            l.name = n.optString("displayName", l.login);
            l.avatar = n.optString("profileImageURL", "");
            l.title = s.optString("title", "");
            JSONObject g = s.optJSONObject("game");
            l.game = g == null ? "" : g.optString("displayName", "");
            l.startedAt = parseTime(s.optString("createdAt", ""));
            l.bell = bell(n);
            l.message = goLiveMessage(n);
            out.add(l);
        }
        return user.optString("id");
    }

    /** Twitch's per-follow bell: notificationSettings.isEnabled, else !disableNotifications, else on (Twitch's default). */
    static boolean bell(JSONObject node) {
        JSONObject self = node.optJSONObject("self");
        JSONObject f = self == null ? null : self.optJSONObject("follower");
        if (f == null) return true;
        JSONObject ns = f.optJSONObject("notificationSettings");
        if (ns != null && ns.has("isEnabled") && !ns.isNull("isEnabled")) return ns.optBoolean("isEnabled", true);
        if (f.has("disableNotifications") && !f.isNull("disableNotifications")) return !f.optBoolean("disableNotifications", false);
        return true;
    }

    /** The streamer's custom go-live message (Twitch's "Go Live Notification"), or "" when it is Twitch's default. */
    static String goLiveMessage(JSONObject node) {
        JSONObject bs = node.optJSONObject("broadcastSettings");
        JSONObject info = bs == null ? null : bs.optJSONObject("liveUpNotificationInfo");
        if (info == null || info.optBoolean("isDefault", true)) return "";
        String m = info.optString("liveUpNotification", "").trim();
        return m.length() > 300 ? m.substring(0, 300) : m;
    }

    static long parseTime(String iso) {
        if (iso == null || iso.length() < 19) return 0;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.ROOT);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = f.parse(iso.substring(0, 19));
            return d == null ? 0 : d.getTime();
        } catch (Exception e) { return 0; }
    }

    /**
     * One check (on a background thread). token: the web session's auth-token (WebCookies.authToken(), read on the
     * main thread). Returns a short line for the log.
     */
    static synchronized String check(Context c, String token, boolean force) throws Exception {
        if (!enabled(c)) return "off";
        long t0 = System.currentTimeMillis();
        if (!force && t0 - lastAttempt < MIN_SPACING_MS) return "skipped: checked " + ((t0 - lastAttempt) / 1000) + " s ago";
        lastAttempt = t0;
        lastPosted = 0;
        if (token == null || !token.matches("[A-Za-z0-9]+")) return "skipped: no twitch.tv sign-in";
        JSONObject req = new JSONObject();
        req.put("operationName", "LurkboxGoLive");
        req.put("query", QUERY);
        String body = post(token, req.toString());
        List<Live> live = new ArrayList<>();
        String userId = parse(body, live);

        SharedPreferences p = prefs(c);
        long now = System.currentTimeMillis();
        long lastOk = p.getLong("lastOk", 0);
        boolean seeding = lastOk == 0 || !userId.equals(p.getString("user", ""));
        JSONObject seen = new JSONObject(p.getString("seen", "{}"));
        JSONObject mutedMap = new JSONObject(p.getString("muted", "{}"));
        boolean canPost = "granted".equals(permission(c));
        int posted = 0;
        for (Live l : live) {
            boolean isNew = !seen.has(l.streamId) && (l.startedAt == 0 || l.startedAt >= lastOk - GRACE_MS);
            seen.put(l.streamId, now);
            if (seeding || !isNew || !l.bell || mutedMap.has(l.id) || !canPost || posted >= MAX_PER_CHECK) continue;
            notify(c, l);
            posted++;
        }
        for (Iterator<String> it = seen.keys(); it.hasNext(); ) {
            if (now - seen.optLong(it.next(), 0) > SEEN_KEEP_MS) it.remove();
        }
        p.edit().putLong("lastOk", now).putString("user", userId).putString("seen", seen.toString()).commit();
        lastPosted = posted;
        return (seeding ? "recorded " : "checked ") + live.size() + " live" + (posted > 0 ? ", notified " + posted : "") + (canPost ? "" : " (notifications not allowed)");
    }

    private static String post(String token, String json) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL("https://gql.twitch.tv/gql").openConnection();
        try {
            c.setRequestMethod("POST");
            c.setConnectTimeout(10000);
            c.setReadTimeout(10000);
            c.setDoOutput(true);
            c.setRequestProperty("Client-ID", WEB_CLIENT_ID);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "OAuth " + token);
            try (OutputStream out = c.getOutputStream()) { out.write(json.getBytes(StandardCharsets.UTF_8)); }
            int status = c.getResponseCode();
            if (status != 200) throw new Exception("gql http " + status);
            try (InputStream in = c.getInputStream()) { return readAll(in, 2 * 1024 * 1024); }
        } finally {
            c.disconnect();
        }
    }

    private static String readAll(InputStream in, int max) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        int n;
        while ((n = in.read(b)) > 0) {
            if (buf.size() + n > max) throw new Exception("response too large");
            buf.write(b, 0, n);
        }
        return buf.toString("UTF-8");
    }

    /** The channel's avatar for the notification (Twitch's image CDN only), or null. */
    private static Bitmap avatar(String url) {
        if (url == null || !url.startsWith("https://static-cdn.jtvnw.net/")) return null;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(5000);
            c.setReadTimeout(5000);
            if (c.getResponseCode() != 200 || c.getContentLength() > 1024 * 1024) return null;
            try (InputStream in = c.getInputStream()) { return BitmapFactory.decodeStream(in); }
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    static int notificationId(String channelId) { return 0x4c000000 ^ channelId.hashCode(); }

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Go-live", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription("A followed channel with the bell on started streaming");
        nm.createNotificationChannel(ch);
    }

    /** The signed-in user's id from the last good check ("" before the first one). */
    static String userId(Context c) { return prefs(c).getString("user", ""); }

    private static void notify(Context c, Live l) {
        ensureChannel(c);
        int nid = notificationId(l.id);
        Intent open = new Intent(c, MainActivity.class)
            .setAction(Intent.ACTION_VIEW)
            .putExtra(EXTRA_LOGIN, l.login)
            .putExtra(EXTRA_NAME, l.name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent openPi = PendingIntent.getActivity(c, nid, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent mute = new Intent(c, GoLiveMuteReceiver.class)
            .setAction(ACTION_MUTE)
            .putExtra("id", l.id)
            .putExtra("login", l.login)
            .putExtra("name", l.name);
        PendingIntent mutePi = PendingIntent.getBroadcast(c, nid, mute, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        // The streamer's own go-live message when they wrote one (as Twitch's notification), then the stream title.
        String text = !l.message.isEmpty() ? l.message : l.title.isEmpty() ? l.game : l.title;
        String big = !l.message.isEmpty() && !l.title.isEmpty() ? l.message + "\n\n" + l.title : text;
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_live)
            .setContentTitle(l.name + " is live")
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(big))
            .setSubText(l.game.isEmpty() ? null : l.game)
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .setContentIntent(openPi)
            .setAutoCancel(true)
            .addAction(0, "Mute " + l.name, mutePi);
        if (l.startedAt > 0) b.setWhen(l.startedAt).setShowWhen(true);
        Bitmap av = avatar(l.avatar);
        if (av != null) b.setLargeIcon(av);
        try {
            NotificationManagerCompat.from(c).notify(nid, b.build());
        } catch (SecurityException e) { /* the permission was taken away meanwhile */ }
    }
}
