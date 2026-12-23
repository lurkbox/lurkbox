package io.github.lurkbox.Lurkbox;

import android.util.Log;
import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import android.os.Build;
import java.io.File;
import java.io.ByteArrayOutputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Map;
import org.json.JSONObject;

/** The app's own native helpers for the Android platform layer (apps/android/src/platform-android.js). */
@CapacitorPlugin(name = "LurkboxNative", permissions = {
    @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }),
})
public class LurkboxNativePlugin extends Plugin {
    private static final String TAG = "Lurkbox";
    private static final long MAX_LOG = 2 * 1024 * 1024;

    /** One log line: to logcat (tag "Lurkbox") and to files/lurkbox.log (2 MB, then rotated to lurkbox.log.1). */
    @PluginMethod
    public void log(PluginCall call) {
        String line = call.getString("line", "");
        Log.i(TAG, line);
        synchronized (this) {
            try {
                File file = new File(getContext().getFilesDir(), "lurkbox.log");
                if (file.length() > MAX_LOG) file.renameTo(new File(getContext().getFilesDir(), "lurkbox.log.1"));
                String stamp = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.ROOT).format(new Date());
                try (FileOutputStream out = new FileOutputStream(file, true)) {
                    out.write((stamp + " " + line + "\n").getBytes(StandardCharsets.UTF_8));
                }
            } catch (Exception e) {
                Log.w(TAG, "log file: " + e.getMessage());
            }
        }
        call.resolve();
    }

    private static volatile LurkboxNativePlugin instance;

    @Override
    public void load() {
        instance = this;
        // Go-live notifications: an app force-stopped by the user (or a battery tool) lost its alarm and connection.
        try { GoLive.arm(getContext()); } catch (RuntimeException e) { Log.w(TAG, "[go-live] could not re-arm: " + e.getMessage()); }
    }

    /** An event for the page's listeners (MainActivity's picture-in-picture: pipMode, pipAction). */
    static void emit(String event, JSObject data) {
        LurkboxNativePlugin p = instance;
        if (p != null) p.notifyListeners(event, data);
    }

    static boolean listensFor(String event) {
        LurkboxNativePlugin p = instance;
        return p != null && p.hasListeners(event);
    }

    /** Emits the event only when the page listens for it; false when nobody would hear it. */
    static boolean emitIfListening(String event, JSObject data) {
        LurkboxNativePlugin p = instance;
        if (p == null || !p.hasListeners(event)) return false;
        p.notifyListeners(event, data);
        return true;
    }

    /**
     * What to open that arrived before the page listened: { channel, name } (a tapped go-live notification), { video, t }
     * (Google TV's Continue watching row) or {}.
     */
    @PluginMethod
    public void takeOpenRequest(PluginCall call) {
        JSObject r = MainActivity.takePendingOpen();
        call.resolve(r == null ? new JSObject() : r);
    }

    // ---- Google TV's Continue watching row (HomeRow.java, Engage SDK) ----

    /** { supported (a TV), available (Google's service takes the row from Lurkbox) }. */
    @PluginMethod
    public void homeRowStatus(PluginCall call) { HomeRow.status(getContext(), call::resolve); }

    /** { accountId, items: [{ id, title, channel, thumb, position, duration, at }] }: the row for that account. */
    @PluginMethod
    public void homeRowPublish(PluginCall call) {
        HomeRow.publish(getContext(), call.getString("accountId", ""), call.getArray("items", new JSArray()), call::resolve);
    }

    /** { accountId? }: no row. */
    @PluginMethod
    public void homeRowClear(PluginCall call) { HomeRow.clear(getContext(), call.getString("accountId", null), call::resolve); }

    // ---- go-live notifications (GoLive.java) ----

    private JSObject goLiveState() {
        JSObject r = new JSObject();
        r.put("supported", GoLive.supported(getContext()));
        r.put("enabled", GoLive.enabled(getContext()));
        r.put("permission", GoLive.permission(getContext()));
        r.put("muted", GoLive.muted(getContext()));
        r.put("mode", GoLive.mode(getContext()));
        r.put("unrestricted", GoLive.batteryExempt(getContext()));
        r.put("ongoingHidden", GoLiveService.ongoingHidden(getContext()));
        return r;
    }

    /** { supported, enabled, permission: 'granted' | 'denied', muted: [{ id, login, name }], mode: 'check' | 'instant', unrestricted } */
    @PluginMethod
    public void goLiveStatus(PluginCall call) { call.resolve(goLiveState()); }

    /** { enabled, mode? }: turns the checks on (asking for the notification permission first, Android 13+) or off. */
    @PluginMethod
    public void goLiveSet(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        String mode = call.getString("mode", null);
        if ("check".equals(mode) || "instant".equals(mode)) GoLive.setMode(getContext(), mode);
        if (on && !GoLive.supported(getContext())) { call.resolve(goLiveState()); return; }
        if (on && Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "goLivePermission");
            return;
        }
        enableGoLive(on);
        call.resolve(goLiveState());
    }

    @PermissionCallback
    private void goLivePermission(PluginCall call) {
        if (getPermissionState("notifications") == PermissionState.GRANTED) enableGoLive(true);
        call.resolve(goLiveState());
    }

    private void enableGoLive(boolean on) {
        if (!GoLive.setEnabled(getContext(), on) || !on) return;
        // The first check now: it only records what is already live, so turning it on doesn't announce those.
        String token;
        try { token = WebCookies.authToken(); } catch (Exception e) { token = null; }
        final String t = token;
        new Thread(() -> {
            String r;
            try { r = GoLive.check(getContext(), t, true); } catch (Exception e) { r = "failed: " + e.getMessage(); }
            Log.i(TAG, "[go-live] " + r);
        }).start();
    }

    /**
     * Asks Android to let Lurkbox run unrestricted by battery saving (the system's own dialog), so the go-live checks
     * and the instant connection aren't held back. Resolves the state right away; the page asks again when it returns.
     */
    @PluginMethod
    public void goLiveAllowBackground(PluginCall call) {
        if (!GoLive.batteryExempt(getContext()) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                android.content.Intent i = new android.content.Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                    .setData(android.net.Uri.parse("package:" + getContext().getPackageName()));
                getActivity().startActivity(i);
            } catch (Exception e) {
                try { getActivity().startActivity(new android.content.Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) { /* no settings screen */ }
            }
        }
        call.resolve(goLiveState());
    }

    /**
     * Opens Android's settings for the instant connection's notification channel, where turning it off hides the
     * notification while the connection keeps running. Resolves the state right away; the page asks again later.
     */
    @PluginMethod
    public void goLiveHideOngoing(PluginCall call) {
        if (getActivity() != null) GoLiveService.openChannelSettings(getActivity());
        call.resolve(goLiveState());
    }

    /** { id }: go-live notifications for that channel again. */
    @PluginMethod
    public void goLiveUnmute(PluginCall call) {
        GoLive.mute(getContext(), call.getString("id", ""), null, null, false);
        call.resolve(goLiveState());
    }

    /** Whether this device has picture-in-picture for the app (a phone or tablet on Android 8+, never a TV). */
    @PluginMethod
    public void pipSupported(PluginCall call) {
        JSObject r = new JSObject();
        r.put("supported", MainActivity.pipSupported(getActivity()));
        call.resolve(r);
    }

    /** { wanted, playing }: leaving the app enters picture-in-picture while wanted; playing sets the play/pause button. */
    @PluginMethod
    public void pip(PluginCall call) {
        boolean wanted = Boolean.TRUE.equals(call.getBoolean("wanted", false));
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).setPip(wanted, playing);
        call.resolve();
    }

    /** { on, landscape }: full screen (the status and navigation bars hidden) or not; landscape holds the screen sideways. */
    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        boolean landscape = Boolean.TRUE.equals(call.getBoolean("landscape", false));
        if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).setFullScreen(on, landscape);
        call.resolve();
    }

    /** { on, playing, title }: audio only plays (or is paused) in the player; on keeps it playing in the background. */
    @PluginMethod
    public void backgroundAudio(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        AudioService.update(getContext(), on, playing, call.getString("title", ""));
        call.resolve();
    }

    /** Keep the screen on (while a video plays) or let it sleep again. */
    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
        call.resolve();
    }

    /** The cloudfront.net hosts a usher master playlist pointed at, for the HLS proxy. */
    @PluginMethod
    public void proxyAllow(PluginCall call) {
        JSArray hosts = call.getArray("hosts", new JSArray());
        for (int i = 0; i < hosts.length(); i++) HlsProxy.allow(hosts.optString(i, ""));
        call.resolve();
    }

    // ---- update notifications (apps/android/src/updates.js, UpdateInstaller) ----

    /**
     * { url, sumsUrl, name }: downloads the release APK (GitHub's hosts only), checks it against SHA256SUMS.txt and
     * resolves { sha256: "ok", signature: "match" | "mismatch" | "unknown" }; "updateProgress" { received, total } meanwhile.
     */
    @PluginMethod
    public void updateDownload(PluginCall call) {
        String url = call.getString("url", "");
        String sumsUrl = call.getString("sumsUrl", "");
        String name = call.getString("name", "");
        new Thread(() -> {
            try {
                File apk = UpdateInstaller.download(getContext(), url, sumsUrl, name, (received, total) -> {
                    JSObject p = new JSObject();
                    p.put("received", received);
                    p.put("total", total);
                    notifyListeners("updateProgress", p);
                });
                JSObject r = new JSObject();
                r.put("sha256", "ok");
                r.put("signature", UpdateInstaller.signature(getContext(), apk));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "download failed");
            }
        }).start();
    }

    /** { name }: opens the system installer for the downloaded APK; { permission: false } when Android's "install unknown apps" setting opened instead. */
    @PluginMethod
    public void updateInstall(PluginCall call) {
        String name = call.getString("name", "");
        getActivity().runOnUiThread(() -> {
            try {
                JSObject r = new JSObject();
                r.put("permission", UpdateInstaller.install(getActivity(), name));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "install failed");
            }
        });
    }

    // ---- the twitch.tv web session (apps/android/src/web-session.js). Cookie values never go back to the page. ----

    private TwitchWebDialog webDialog;

    /** Opens the in-app twitch.tv window at url (only twitch.tv's own pages); "webClosed" {session} when it closes. */
    @PluginMethod
    public void webOpen(PluginCall call) {
        String url = call.getString("url", "");
        if (!TwitchWebDialog.allowed(url)) { call.reject("not a twitch.tv page"); return; }
        int session = call.getInt("session", 0);
        double zoom = call.getDouble("zoom", 1.0);
        String script = call.getString("script", "");
        String textScript = call.getString("textScript", "");
        getActivity().runOnUiThread(() -> {
            if (webDialog == null) webDialog = new TwitchWebDialog(getActivity());
            webDialog.open(url, session, zoom, script, textScript, (s) -> {
                JSObject ev = new JSObject();
                ev.put("session", s);
                WebCookies.keepThirdParty(); // a sign-in there may have written the session cookies Lax
                notifyListeners("webClosed", ev);
            });
            call.resolve();
        });
    }

    @PluginMethod
    public void webLoad(PluginCall call) {
        String url = call.getString("url", "");
        if (!TwitchWebDialog.allowed(url)) { call.reject("not a twitch.tv page"); return; }
        getActivity().runOnUiThread(() -> { if (webDialog != null) webDialog.load(url); call.resolve(); });
    }

    @PluginMethod
    public void webClose(PluginCall call) {
        getActivity().runOnUiThread(() -> { if (webDialog != null) webDialog.close(); call.resolve(); });
    }

    // ---- hidden twitch.tv pages (TwitchHiddenPages): points chat, follow, Drops auto-claim ----

    private TwitchHiddenPages hiddenPages;

    private TwitchHiddenPages pages() {
        if (hiddenPages == null) hiddenPages = new TwitchHiddenPages(getActivity());
        return hiddenPages;
    }

    /** Opens the hidden page of a kind ("points", "follow", "category", "drops") at its url; resolves once it loaded. */
    @PluginMethod
    public void pageOpen(PluginCall call) {
        String kind = call.getString("kind", "");
        String url = call.getString("url", "");
        if (!TwitchHiddenPages.allowed(kind, url)) { call.reject("not this page's twitch.tv url"); return; }
        int width = call.getInt("width", 1280);
        int height = call.getInt("height", 900);
        getActivity().runOnUiThread(() -> pages().open(kind, url, width, height, new TwitchHiddenPages.Done() {
            @Override public void ok() { call.resolve(); }
            @Override public void fail(String reason) { call.reject(reason); }
        }));
    }

    /** Runs a source in a hidden page: { json } is evaluateJavascript's JSON answer (null without the page). */
    @PluginMethod
    public void pageEval(PluginCall call) {
        String kind = call.getString("kind", "");
        String source = call.getString("source", "");
        getActivity().runOnUiThread(() -> pages().eval(kind, source, (v) -> {
            JSObject r = new JSObject();
            r.put("json", v);
            call.resolve(r);
        }));
    }

    @PluginMethod
    public void pageClose(PluginCall call) {
        String kind = call.getString("kind", "");
        getActivity().runOnUiThread(() -> { pages().close(kind); WebCookies.keepThirdParty(); call.resolve(); });
    }

    /** { signedIn, login }: whether twitch.tv's auth-token cookie is there, and the public login name. */
    @PluginMethod
    public void webStatus(PluginCall call) {
        Map<String, String> c = WebCookies.current();
        JSObject r = new JSObject();
        boolean in = WebCookies.signedIn(c);
        r.put("signedIn", in);
        r.put("login", in ? WebCookies.login(c) : null);
        call.resolve(r);
    }

    /** Signs twitch.tv out: removes its cookies. */
    @PluginMethod
    public void webClear(PluginCall call) {
        WebCookies.clear();
        call.resolve();
    }

    /**
     * Sign-out of the active account: twitch.tv's own site data in the WebView (local storage, IndexedDB and the other
     * storage of its origins), and the WebView's HTTP cache. On the UI thread, as WebView APIs need.
     */
    @PluginMethod
    public void webClearSiteData(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                android.webkit.WebStorage storage = android.webkit.WebStorage.getInstance();
                for (String origin : WebCookies.HOSTS) storage.deleteOrigin(origin);
                if (getBridge() != null && getBridge().getWebView() != null) getBridge().getWebView().clearCache(true);
                call.resolve();
            } catch (Exception e) { call.reject(e.getMessage()); }
        });
    }

    @PluginMethod
    public void webJarSave(PluginCall call) {
        try {
            JSObject r = new JSObject();
            r.put("saved", WebCookies.save(getContext().getFilesDir(), call.getString("id", "")));
            android.webkit.CookieManager.getInstance().flush();
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void webJarRestore(PluginCall call) {
        try {
            JSObject r = new JSObject();
            r.put("count", WebCookies.restore(getContext().getFilesDir(), call.getString("id", "")));
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    /** { has, login }: whether this account's jar holds a web session, and its login name. */
    @PluginMethod
    public void webJarPeek(PluginCall call) {
        try {
            String login = WebCookies.peekLogin(getContext().getFilesDir(), call.getString("id", ""));
            JSObject r = new JSObject();
            r.put("has", login != null);
            r.put("login", login);
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void webJarRemove(PluginCall call) {
        try { WebCookies.remove(getContext().getFilesDir(), call.getString("id", "")); call.resolve(); } catch (Exception e) { call.reject(e.getMessage()); }
    }

    /** The predictions/polls read query (packages/core/src/shared/predictions.js PP_QUERY), allowed verbatim. */
    static final String PREDICTIONS_QUERY = "query LurkboxPredictionsPolls($login: String!) { channel(name: $login) { id activePredictionEvents { ...LbPrediction } lockedPredictionEvents { ...LbPrediction } resolvedPredictionEvents(first: 1) { edges { node { ...LbPrediction } } } } user(login: $login) { viewablePoll { id title status durationSeconds remainingDurationMilliseconds startedAt endedAt choices { id title votes { total base communityPoints bits } } votes { total base communityPoints bits } settings { communityPointsVotes { isEnabled cost } multichoice { isEnabled } } } } } fragment LbPrediction on PredictionEvent { id title status createdAt predictionWindowSeconds lockedAt endedAt winningOutcome { id } outcomes { id title color totalPoints totalUsers } self { prediction { id points outcome { id } result } } }";

    /** Is this GQL body one webGql may send with the session? PlaybackAccessToken, or exactly the predictions query. */
    static boolean allowedGql(String body) {
        try {
            JSONObject o = new JSONObject(body);
            String op = o.optString("operationName");
            if ("PlaybackAccessToken".equals(op)) return true;
            return "LurkboxPredictionsPolls".equals(op) && PREDICTIONS_QUERY.equals(o.optString("query"));
        } catch (Exception e) { return false; }
    }

    /**
     * Web GQL with the web session: the direct engine's PlaybackAccessToken request, and the predictions/polls read
     * query (your own bet), POSTed to Twitch's web GQL with the auth-token cookie as Authorization, added here (the page
     * never sees it). Only those, and only the Client-ID and Content-Type headers from the page. Resolves { status,
     * data } (the response text).
     */
    @PluginMethod
    public void webGql(PluginCall call) {
        String body = call.getString("body", "");
        JSObject headers = call.getObject("headers", new JSObject());
        if (!allowedGql(body)) { call.reject("only PlaybackAccessToken and the predictions query"); return; }
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL("https://gql.twitch.tv/gql").openConnection();
                c.setRequestMethod("POST");
                c.setConnectTimeout(15000);
                c.setReadTimeout(15000);
                c.setDoOutput(true);
                c.setRequestProperty("Client-ID", headers.optString("Client-ID", ""));
                c.setRequestProperty("Content-Type", headers.optString("Content-Type", "text/plain;charset=UTF-8"));
                String token = WebCookies.authToken();
                if (token != null && token.matches("[A-Za-z0-9]+")) c.setRequestProperty("Authorization", "OAuth " + token);
                try (OutputStream out = c.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
                int status = c.getResponseCode();
                InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                if (in != null) {
                    try (InputStream src = in) {
                        byte[] b = new byte[8192];
                        int n;
                        while ((n = src.read(b)) > 0 && buf.size() < 1024 * 1024) buf.write(b, 0, n);
                    }
                }
                JSObject r = new JSObject();
                r.put("status", status);
                r.put("data", buf.toString("UTF-8"));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }
}
