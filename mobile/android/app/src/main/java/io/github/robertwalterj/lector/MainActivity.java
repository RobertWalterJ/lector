package io.github.robertwalterj.lector;

import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShareInPlugin.class);
        registerPlugin(FileInPlugin.class);
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(OcrPlugin.class);
        registerPlugin(ReaderPlugin.class);
        registerPlugin(ExporterPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        hardenWebView();
    }

    /**
     * The web layer shows only this app's own pages. A document can never steer it anywhere else:
     * every navigation away from the app's own address is dropped (links in a document go through
     * ShareInPlugin.openLink, http and https only, after a tap). Files and content providers are not
     * reachable by the page itself, and remote debugging exists in debuggable builds only.
     */
    private void hardenWebView() {
        final Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) return;
        WebView web = bridge.getWebView();
        WebSettings s = web.getSettings();
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable);
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isAppAddress(bridge, request.getUrl()); // true: handled, which means dropped
            }
        });
    }

    /** True for the app's own origin (https://localhost, or whatever Capacitor serves from). */
    static boolean isAppAddress(Bridge bridge, Uri url) {
        if (url == null) return false;
        Uri app = Uri.parse(bridge.getAppUrl());
        return app.getScheme() != null && app.getScheme().equals(url.getScheme())
            && app.getHost() != null && app.getHost().equals(url.getHost())
            && app.getPort() == url.getPort();
    }
}
