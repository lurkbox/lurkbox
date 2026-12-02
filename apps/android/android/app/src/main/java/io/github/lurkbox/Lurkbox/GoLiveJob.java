package io.github.lurkbox.Lurkbox;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.util.Log;

/** The 15-minute backup go-live check (GoLive.check), scheduled by GoLive.setEnabled; it re-arms the rest. */
public class GoLiveJob extends JobService {
    private static final String TAG = "Lurkbox";

    @Override
    public boolean onStartJob(JobParameters params) {
        if (!GoLive.enabled(this)) return false;
        String token;
        try { token = WebCookies.authToken(); } catch (Exception e) { token = null; } // CookieManager: main thread
        final String t = token;
        new Thread(() -> {
            String r;
            try { r = GoLive.check(getApplicationContext(), t, false); } catch (Exception e) { r = "failed: " + e.getMessage(); }
            Log.i(TAG, "[go-live] job: " + r);
            GoLive.arm(getApplicationContext()); // the alarm chain and the instant feed, in case either stopped
            jobFinished(params, false);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) { return true; }
}
