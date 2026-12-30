package com.duckytwister.chat.preview;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Only packaged files are served on the WebView's private HTTPS origin. */
final class LocalContent extends WebViewClient {
    private final AssetManager assets;
    private final Runnable onReady;
    private final ExternalLinkHandler onExternalLink;

    interface ExternalLinkHandler {
        boolean open(Uri uri);
    }

    LocalContent(AssetManager assets, Runnable onReady, ExternalLinkHandler onExternalLink) {
        this.assets = assets;
        this.onReady = onReady;
        this.onExternalLink = onExternalLink;
    }

    @Override public void onPageFinished(WebView view, String url) {
        if (isEntry(Uri.parse(url))) onReady.run();
    }

    static boolean local(Uri uri) {
        return "https".equalsIgnoreCase(uri.getScheme())
                && "localhost".equalsIgnoreCase(uri.getHost())
                && uri.getEncodedUserInfo() == null
                && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    static boolean isEntry(Uri uri) {
        return local(uri) && "/index.html".equals(uri.getEncodedPath());
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        if (!request.isForMainFrame()) return true;
        Uri destination = request.getUrl();
        if (isEntry(destination)) return false;
        if ("GET".equalsIgnoreCase(request.getMethod()) && request.hasGesture()) {
            onExternalLink.open(destination);
        }
        return true;
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (request.isForMainFrame() && !isEntry(uri)) return missing();
        if (!local(uri)) {
            if ("http".equalsIgnoreCase(uri.getScheme())
                    && "127.0.0.1:47831".equalsIgnoreCase(uri.getEncodedAuthority())
                    && uri.getPath() != null && uri.getPath().startsWith("/api/")) return null;
            // Cross-origin fetches remain subject to the page's CSP and the server's CORS.
            if ("https".equalsIgnoreCase(uri.getScheme())
                    && !"localhost".equalsIgnoreCase(uri.getHost())) return null;
            if ("data".equals(uri.getScheme()) || "blob".equals(uri.getScheme())) return null;
            return missing();
        }
        String path = uri.getPath();
        if (!"GET".equals(request.getMethod()) || path == null || !path.startsWith("/")
                || path.contains("..") || path.contains("\\") || path.contains("//")
                || path.indexOf(0) >= 0) return missing();
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Referrer-Policy", "no-referrer");
            if (isEntry(uri)) {
                headers.put("Content-Security-Policy", "default-src 'self'; script-src 'self'; "
                        + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; "
                        + "connect-src 'self' https: wss: http://127.0.0.1:47831 ws://127.0.0.1:47831; font-src 'self'; "
                        + "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'");
            }
            return new WebResourceResponse(mimeType(path), null, 200, "OK", headers,
                    assets.open(path.substring(1)));
        } catch (IOException e) {
            // Never fall through to a device-local server for missing package files.
            return missing();
        }
    }

    private static String mimeType(String name) {
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (ext) {
            case "html": return "text/html";
            case "js":
            case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "svg": return "image/svg+xml";
            case "json": return "application/json";
            case "woff2": return "font/woff2";
            case "webmanifest": return "application/manifest+json";
            default:
                String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                return type == null ? "application/octet-stream" : type;
        }
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                new ByteArrayInputStream(new byte[0]));
    }
}
