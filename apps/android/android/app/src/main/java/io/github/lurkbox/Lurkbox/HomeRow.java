package io.github.lurkbox.Lurkbox;

import android.content.Context;
import android.net.Uri;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.google.android.engage.common.datamodel.AccountProfile;
import com.google.android.engage.common.datamodel.ClusterType;
import com.google.android.engage.common.datamodel.ContinuationCluster;
import com.google.android.engage.common.datamodel.Image;
import com.google.android.engage.common.datamodel.PlatformSpecificUri;
import com.google.android.engage.common.datamodel.PlatformType;
import com.google.android.engage.service.AppEngagePublishClient;
import com.google.android.engage.service.DeleteClustersRequest;
import com.google.android.engage.service.DeleteReason;
import com.google.android.engage.service.PublishContinuationClusterRequest;
import com.google.android.engage.service.ServiceAvailabilityRequest;
import com.google.android.engage.video.datamodel.VideoClipEntity;
import com.google.android.engage.video.datamodel.WatchNextType;
import java.util.Map;
import org.json.JSONObject;

/**
 * Google TV's home screen "Continue watching" row, through Google's Engage SDK (engage-tv): the page's Continue watching
 * videos (Following's top row) are published as one continuation cluster for the signed-in Twitch account, and taking
 * one opens Lurkbox with lurkbox://video/<id>?t=<seconds> (MainActivity). Publishing replaces the whole cluster.
 * TVs only. Google TV shows an app's cluster only when Google's service accepts the app (Engage enrollment); otherwise
 * the calls fail with a status code, which is logged and reported to the page. Nothing is synced to other devices.
 */
final class HomeRow {
    private static final String TAG = "Lurkbox";
    /** Google TV's limit: "no more than 10". */
    static final int MAX = 10;
    private static final String ID_RE = "\\d{1,20}";

    private HomeRow() {}

    interface Done { void done(JSObject result); }

    static boolean supported(Context c) { return MainActivity.isTelevision(c); }

    /** { supported, available }: whether Google's service takes a continuation cluster from Lurkbox on this TV. */
    static void status(Context c, Done done) {
        JSObject r = new JSObject();
        r.put("supported", supported(c));
        if (!supported(c)) { r.put("available", false); done.done(r); return; }
        try {
            new AppEngagePublishClient(c.getApplicationContext())
                .isServiceAvailable(new ServiceAvailabilityRequest.Builder().addIntendedClusterType(ClusterType.TYPE_CONTINUATION).build())
                .addOnCompleteListener(task -> {
                    boolean ok = false;
                    if (task.isSuccessful()) {
                        Map<Integer, Boolean> m = task.getResult();
                        ok = m != null && Boolean.TRUE.equals(m.get(ClusterType.TYPE_CONTINUATION));
                    } else {
                        Log.i(TAG, "[home-row] service check failed: " + reason(task.getException()));
                    }
                    r.put("available", ok);
                    done.done(r);
                });
        } catch (RuntimeException e) {
            Log.w(TAG, "[home-row] no Engage service: " + e);
            r.put("available", false);
            done.done(r);
        }
    }

    /**
     * Publishes the row for an account: items [{ id, title, channel, thumb, position (s), duration (s), at (ms), created (ms) }],
     * checked again here (the page already validated them). An empty list deletes the cluster.
     */
    static void publish(Context c, String accountId, JSArray items, Done done) {
        if (!supported(c)) { done.done(result(false, "not a TV")); return; }
        if (accountId == null || !accountId.matches(ID_RE)) { done.done(result(false, "bad account")); return; }
        AccountProfile profile = new AccountProfile.Builder().setAccountId(accountId).build();
        ContinuationCluster.Builder cluster = new ContinuationCluster.Builder().setAccountProfile(profile).setSyncAcrossDevices(false);
        int n = 0;
        for (int i = 0; items != null && i < items.length() && n < MAX; i++) {
            JSONObject it = items.optJSONObject(i);
            VideoClipEntity e = it == null ? null : entity(it);
            if (e != null) { cluster.addEntity(e); n++; }
        }
        if (n == 0) { clear(c, accountId, done); return; }
        final int count = n;
        try {
            new AppEngagePublishClient(c.getApplicationContext())
                .publishContinuationCluster(new PublishContinuationClusterRequest.Builder().setContinuationCluster(cluster.build()).build())
                .addOnCompleteListener(task -> {
                    if (task.isSuccessful()) {
                        Log.i(TAG, "[home-row] published " + count + " videos");
                        done.done(result(true, null));
                    } else {
                        String why = reason(task.getException());
                        Log.i(TAG, "[home-row] publish failed: " + why);
                        done.done(result(false, why));
                    }
                });
        } catch (RuntimeException e) {
            Log.w(TAG, "[home-row] publish failed: " + e);
            done.done(result(false, e.getClass().getSimpleName()));
        }
    }

    /** Removes the row (signed out, the setting turned off, nothing left to continue). */
    static void clear(Context c, String accountId, Done done) {
        if (!supported(c)) { done.done(result(false, "not a TV")); return; }
        DeleteClustersRequest.Builder req = new DeleteClustersRequest.Builder()
            .addClusterType(ClusterType.TYPE_CONTINUATION)
            .setDeleteReason(DeleteReason.DELETE_REASON_USER_LOG_OUT)
            .setSyncAcrossDevices(false);
        if (accountId != null && accountId.matches(ID_RE)) req.setAccountProfile(new AccountProfile.Builder().setAccountId(accountId).build());
        try {
            new AppEngagePublishClient(c.getApplicationContext()).deleteClusters(req.build()).addOnCompleteListener(task -> {
                if (task.isSuccessful()) { Log.i(TAG, "[home-row] cleared"); done.done(result(true, null)); }
                else { String why = reason(task.getException()); Log.i(TAG, "[home-row] clear failed: " + why); done.done(result(false, why)); }
            });
        } catch (RuntimeException e) {
            Log.w(TAG, "[home-row] clear failed: " + e);
            done.done(result(false, e.getClass().getSimpleName()));
        }
    }

    /** One video, or null when something required is missing or doesn't look right. */
    static VideoClipEntity entity(JSONObject it) {
        String id = it.optString("id", "");
        String title = it.optString("title", "").trim();
        String thumb = it.optString("thumb", "");
        long position = it.optLong("position", -1);
        long duration = it.optLong("duration", -1);
        long at = it.optLong("at", 0);
        long created = it.optLong("created", at);
        if (!id.matches(ID_RE) || title.isEmpty() || !thumb.startsWith("https://") || duration <= 0 || position < 0 || position >= duration || at <= 0) return null;
        Uri play = Uri.parse("lurkbox://video/" + id + "?t=" + position);
        VideoClipEntity.Builder b = new VideoClipEntity.Builder()
            .setEntityId(id)
            .setName(title.length() > 200 ? title.substring(0, 200) : title)
            .setWatchNextType(WatchNextType.TYPE_CONTINUE)
            .setPlayBackUri(play)
            .addPlatformSpecificPlaybackUri(new PlatformSpecificUri.Builder().setPlatformType(PlatformType.TYPE_ANDROID_TV).setActionUri(play).build())
            .addPosterImage(new Image.Builder().setImageUri(Uri.parse(thumb)).setImageWidthInPixel(640).setImageHeightInPixel(360).build())
            .setDurationMillis(duration * 1000L)
            .setLastPlayBackPositionTimeMillis(position * 1000L)
            .setLastEngagementTimeMillis(at)
            .setCreatedTimeEpochMillis(created > 0 && created <= at ? created : at);
        String channel = it.optString("channel", "").trim();
        if (!channel.isEmpty()) b.setCreator(channel.length() > 60 ? channel.substring(0, 60) : channel);
        try { return b.build(); } catch (RuntimeException e) { Log.w(TAG, "[home-row] skipped video " + id + ": " + e.getMessage()); return null; }
    }

    private static JSObject result(boolean ok, String error) {
        JSObject r = new JSObject();
        r.put("ok", ok);
        if (error != null) r.put("error", error);
        return r;
    }

    private static String reason(Exception e) {
        if (e == null) return "unknown";
        String m = e.getMessage();
        return e.getClass().getSimpleName() + (m == null ? "" : ": " + (m.length() > 200 ? m.substring(0, 200) : m));
    }
}
