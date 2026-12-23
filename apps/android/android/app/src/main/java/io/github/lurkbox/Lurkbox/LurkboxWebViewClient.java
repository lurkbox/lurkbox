package io.github.lurkbox.Lurkbox;

import android.graphics.Bitmap;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/** Capacitor's WebView client plus the HLS proxy path on the app's own origin (https://localhost/_lbhls/...). */
public class LurkboxWebViewClient extends BridgeWebViewClient {
    private final Bridge bridge;

    public LurkboxWebViewClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
    }

    /**
     * Not super: Capacitor drops every plugin listener here (bridge.reset), to forget the previous page's. When Android
     * restarts the activity during a slow start, this arrives after the new page has added its own, and those were lost:
     * a tapped go-live notification, Back and the return to the front did nothing. shouldInterceptRequest resets instead.
     */
    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
        android.util.Log.i("Lurkbox", "[page] started" + (LurkboxNativePlugin.listensFor("openChannel") ? "; already listening" : ""));
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        // A new page's document, before any of its scripts can run: forget the previous page's listeners.
        if (request.isForMainFrame()) bridge.reset();
        if ("https".equals(url.getScheme()) && "localhost".equals(url.getHost()) && HlsProxy.handles(url.getEncodedPath())) {
            return HlsProxy.serve(request.getMethod(), url.getEncodedPath(), url.getEncodedQuery(), request.getRequestHeaders());
        }
        return super.shouldInterceptRequest(view, request);
    }
}
