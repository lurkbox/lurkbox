package io.github.lurkbox.Lurkbox;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.util.Log;

/** The periodic go-live check (GoLive.check), scheduled by GoLive.setEnabled; runs on its own thread. */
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
            try { r = GoLive.check(getApplicationContext(), t); } catch (Exception e) { r = "failed: " + e.getMessage(); }
            Log.i(TAG, "[go-live] " + r);
            jobFinished(params, false);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) { return true; }
}
