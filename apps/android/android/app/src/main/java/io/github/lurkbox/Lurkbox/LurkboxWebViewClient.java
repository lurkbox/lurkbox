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

    public LurkboxWebViewClient(Bridge bridge) {
        super(bridge);
    }

    /** Capacitor drops every plugin listener here. Logged, so a page that lost its own can be told from one that never had any. */
    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
        android.util.Log.i("Lurkbox", "[page] started" + (LurkboxNativePlugin.listensFor("openChannel") ? "; it was already listening, listeners dropped" : ""));
        super.onPageStarted(view, url, favicon);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if ("https".equals(url.getScheme()) && "localhost".equals(url.getHost()) && HlsProxy.handles(url.getEncodedPath())) {
            return HlsProxy.serve(request.getMethod(), url.getEncodedPath(), url.getEncodedQuery(), request.getRequestHeaders());
        }
        return super.shouldInterceptRequest(view, request);
    }
}
