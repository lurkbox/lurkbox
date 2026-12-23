package io.github.lurkbox.Lurkbox;

import android.app.Activity;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.app.UiModeManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.webkit.WebSettings;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.annotation.RequiresApi;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    /** The picture-in-picture window's buttons (a broadcast to this app only). */
    static final String PIP_ACTION = "io.github.lurkbox.Lurkbox.PIP_ACTION";
    /** Set by the page (LurkboxNative.pip): a video plays in the player and the setting is on. */
    private boolean pipWanted = false;
    private boolean pipPlaying = false;
    /** Left the picture-in-picture window: onResume (expanded) or onStop (dismissed) tells which. */
    private boolean leftPip = false;
    private BroadcastReceiver pipReceiver;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LurkboxNativePlugin.class);
        registerPlugin(SecureStorePlugin.class);
        super.onCreate(savedInstanceState);
        // Phones and tablets rotate freely (the core has portrait and landscape layouts); a TV stays landscape.
        if (isTelevision(this)) setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        WebView webView = bridge.getWebView();
        WebSettings settings = webView.getSettings();
        // Streams start with sound when opened from the remote or a controller (no tap on the page).
        settings.setMediaPlaybackRequiresUserGesture(false);
        // Twitch's chat frame ("Twitch chat" style) is a third-party frame of the app's page: let it have the twitch.tv
        // session (only this WebView; the cookies it needs are SameSite=None, WebCookies.keepThirdParty).
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        WebCookies.keepThirdParty();
        // The HLS proxy (https://localhost/_lbhls/...) next to Capacitor's own asset server.
        bridge.setWebViewClient(new LurkboxWebViewClient(bridge));
        // D-pad focus works from the first screen: the page has the key focus, not the activity's frame.
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.requestFocus();
        takeOpenIntent(getIntent());
        if (pipSupported(this)) {
            pipReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    String action = intent.getStringExtra("action");
                    if (action == null || !action.matches("[a-z-]{1,20}")) return;
                    JSObject data = new JSObject();
                    data.put("action", action);
                    LurkboxNativePlugin.emit("pipAction", data);
                }
            };
            ContextCompat.registerReceiver(this, pipReceiver, new IntentFilter(PIP_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED);
        }
    }

    /** Full screen (LurkboxNative.setImmersive): the status and navigation bars hidden, shown for a moment by a swipe. */
    private boolean fullScreen = false;

    /**
     * Not setImmersive: Activity has its own (for VR). landscape: the player's Fullscreen turned a phone or tablet
     * sideways; false turns it back (free rotation again). A TV always stays landscape.
     */
    void setFullScreen(boolean on, boolean landscape) {
        runOnUiThread(() -> {
            fullScreen = on;
            applyImmersive();
            if (!isTelevision(this)) {
                setRequestedOrientation(landscape ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            }
        });
    }

    private void applyImmersive() {
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (fullScreen) {
            c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            c.hide(WindowInsetsCompat.Type.systemBars());
        } else {
            c.show(WindowInsetsCompat.Type.systemBars());
        }
    }

    /** Android can bring the bars back (a dialog, the keyboard, another app): hide them again on return. */
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && fullScreen) applyImmersive();
    }

    /** A channel to open from a go-live notification, kept until the page asks for it (LurkboxNative.takeOpenRequest). */
    private static JSObject pendingOpen;

    static synchronized JSObject takePendingOpen() { JSObject r = pendingOpen; pendingOpen = null; return r; }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        takeOpenIntent(intent);
    }

    /**
     * A tapped go-live notification, or a video from Google TV's Continue watching row (lurkbox://video/<id>?t=<s>):
     * the page opens it (now if it is listening, else when it is ready).
     */
    private void takeOpenIntent(Intent intent) {
        if (takeVideoIntent(intent)) return;
        String login = intent == null ? null : intent.getStringExtra(GoLive.EXTRA_LOGIN);
        if (login == null || !login.matches(GoLive.LOGIN_RE)) return;
        String name = intent.getStringExtra(GoLive.EXTRA_NAME);
        JSObject data = new JSObject();
        data.put("channel", login.toLowerCase(java.util.Locale.ROOT));
        data.put("name", name == null || name.length() > 64 ? login : name);
        intent.removeExtra(GoLive.EXTRA_LOGIN); // not again after a rotation or a restore
        // Kept until the page takes it (takeOpenRequest), so it is never lost: the event only tells a running page to
        // take it now; a page that isn't listening yet takes it when it starts or comes to the front.
        synchronized (MainActivity.class) { pendingOpen = data; }
        boolean told = LurkboxNativePlugin.emitIfListening("openChannel", data);
        android.util.Log.i("Lurkbox", "[open] channel from a notification" + (told ? "" : " (kept for the page)"));
    }

    /** lurkbox://video/<id>?t=<seconds> (HomeRow): kept like a channel request; true when it was one. */
    private boolean takeVideoIntent(Intent intent) {
        android.net.Uri u = intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) ? null : intent.getData();
        if (u == null || !"lurkbox".equals(u.getScheme()) || !"video".equals(u.getHost())) return false;
        java.util.List<String> seg = u.getPathSegments();
        String id = seg.size() == 1 ? seg.get(0) : "";
        intent.setData(null); // not again after a rotation or a restore
        if (!id.matches("\\d{1,20}")) return true;
        long t = 0;
        try { t = Math.max(0, Math.min(Long.parseLong(u.getQueryParameter("t") == null ? "0" : u.getQueryParameter("t")), 360000L)); } catch (NumberFormatException ignored) { /* from the start */ }
        JSObject data = new JSObject();
        data.put("video", id);
        data.put("t", t);
        synchronized (MainActivity.class) { pendingOpen = data; }
        boolean told = LurkboxNativePlugin.emitIfListening("openChannel", data);
        android.util.Log.i("Lurkbox", "[open] video from the home screen" + (told ? "" : " (kept for the page)"));
        return true;
    }

    @Override
    public void onDestroy() {
        if (pipReceiver != null) { try { unregisterReceiver(pipReceiver); } catch (Exception ignored) { /* not registered */ } pipReceiver = null; }
        super.onDestroy();
    }

    /** Phones and tablets with picture-in-picture (Android 8+); never on a TV. */
    static boolean pipSupported(Activity a) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !isTelevision(a)
            && a.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    /** From the page: whether leaving the app should go to picture-in-picture, and the play/pause button's state. */
    void setPip(boolean wanted, boolean playing) {
        runOnUiThread(() -> {
            boolean changed = wanted != pipWanted;
            pipWanted = wanted;
            pipPlaying = playing;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !pipSupported(this)) {
                if (changed) android.util.Log.i("Lurkbox", "[pip] not supported on this device");
                return;
            }
            try {
                setPictureInPictureParams(pipParams());
                if (changed) android.util.Log.i("Lurkbox", "[pip] on leaving the app: " + (wanted ? "picture-in-picture" : "nothing"));
            } catch (Exception e) {
                android.util.Log.w("Lurkbox", "[pip] the system refused the parameters: " + e);
            }
        });
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private PictureInPictureParams pipParams() {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder().setAspectRatio(new Rational(16, 9));
        List<RemoteAction> actions = new ArrayList<>();
        Intent toggle = new Intent(PIP_ACTION).setPackage(getPackageName()).putExtra("action", "toggle-pause");
        PendingIntent pi = PendingIntent.getBroadcast(this, 1, toggle, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String label = pipPlaying ? "Pause" : "Play";
        Icon icon = Icon.createWithResource(this, pipPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play);
        actions.add(new RemoteAction(icon, label, label, pi));
        b.setActions(actions);
        // Android 12+: the system enters picture-in-picture itself on Home or the swipe up, with a smooth animation.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setAutoEnterEnabled(pipWanted).setSeamlessResizeEnabled(true);
        return b.build();
    }

    /** Home or the recents button (Android 8 to 11; 12+ enters by itself, setAutoEnterEnabled). */
    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (!pipWanted || Build.VERSION.SDK_INT < Build.VERSION_CODES.O || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S || !pipSupported(this)) return;
        try { enterPictureInPictureMode(pipParams()); } catch (Exception ignored) { /* not allowed right now */ }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, Configuration newConfig) {
        super.onPictureInPictureModeChanged(inPip, newConfig);
        leftPip = !inPip;
        JSObject data = new JSObject();
        data.put("inPip", inPip);
        LurkboxNativePlugin.emit("pipMode", data);
    }

    @Override
    public void onResume() {
        super.onResume();
        leftPip = false; // expanded back to full screen
    }

    @Override
    public void onStop() {
        super.onStop();
        // The picture-in-picture window was closed: stop the video (nothing should play with no window).
        if (leftPip || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode())) {
            leftPip = false;
            JSObject data = new JSObject();
            data.put("action", "pause");
            LurkboxNativePlugin.emit("pipAction", data);
        }
    }

    static boolean isTelevision(Context context) {
        UiModeManager ui = (UiModeManager) context.getSystemService(Context.UI_MODE_SERVICE);
        return ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    /** TV remotes send DPAD_CENTER for OK; the page understands Enter (the core's A). Game controllers are left alone. */
    static int remap(int keyCode, int source) {
        boolean gamepad = (source & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
            || (source & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK;
        if (!gamepad && keyCode == KeyEvent.KEYCODE_DPAD_CENTER) return KeyEvent.KEYCODE_ENTER;
        return keyCode;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = remap(event.getKeyCode(), event.getSource());
        if (code != event.getKeyCode()) {
            event = new KeyEvent(event.getDownTime(), event.getEventTime(), event.getAction(), code, event.getRepeatCount(),
                event.getMetaState(), event.getDeviceId(), event.getScanCode(), event.getFlags(), event.getSource());
        }
        return super.dispatchKeyEvent(event);
    }
}
