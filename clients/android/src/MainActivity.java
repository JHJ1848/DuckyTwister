package com.duckytwister.chat.preview;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;
import java.util.ArrayList;
import java.util.List;

public final class MainActivity extends Activity {
    private static final int PICK_IMAGE = 101;
    private WebView web;
    private FrameLayout frame;
    private WebMessagePort appearance;
    private ValueCallback<Uri[]> picker;
    private boolean multiple;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        frame = new FrameLayout(this);
        frame.setBackgroundColor(getColor(R.color.surface));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        } else if (Build.VERSION.SDK_INT == 26) {
            // Android 8.0 does not support dark navigation icons.
            getWindow().setNavigationBarColor(0xff191b1f);
        }

        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.surface));
        WebSettings options = web.getSettings();
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setUseWideViewPort(true);
        options.setBuiltInZoomControls(true);
        options.setDisplayZoomControls(false);
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(false);
        options.setGeolocationEnabled(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new LocalContent(getAssets(), this::connectAppearance));
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                       FileChooserParams params) {
                if (view.getUrl() == null || !LocalContent.isEntry(Uri.parse(view.getUrl())) || picker != null
                        || (params.getMode() != FileChooserParams.MODE_OPEN
                        && params.getMode() != FileChooserParams.MODE_OPEN_MULTIPLE)) {
                    return false;
                }
                multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                picker = callback;
                // Require an openable stream. On some Android 15 system images the
                // photo picker's synthetic URI resolves, but its descriptor cannot open.
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                try {
                    startActivityForResult(intent.setType("image/*"), PICK_IMAGE);
                } catch (ActivityNotFoundException | SecurityException e) {
                    finishPicking(null);
                    Toast.makeText(MainActivity.this, R.string.picker_unavailable, Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });

        frame.addView(web);
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::onBackPressed);
        }
        web.loadUrl("https://localhost/index.html?native=android");
    }

    private void connectAppearance() {
        if (appearance != null) appearance.close();
        WebMessagePort[] ports = web.createWebMessageChannel();
        appearance = ports[0];
        appearance.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort source, WebMessage message) {
                String value = message.getData();
                if ("dark".equals(value) || "light".equals(value)) setSurface("light".equals(value));
            }
        });
        web.postWebMessage(new WebMessage("duckytwister-appearance", new WebMessagePort[]{ports[1]}),
                Uri.parse("https://localhost"));
    }

    private void setSurface(boolean light) {
        int color = light ? 0xfffafbfb : 0xff191b1f;
        frame.setBackgroundColor(color);
        web.setBackgroundColor(color);
        if (Build.VERSION.SDK_INT >= 30) {
            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController bars = getWindow().getInsetsController();
            if (bars != null) bars.setSystemBarsAppearance(light ? mask : 0, mask);
        } else {
            View decor = getWindow().getDecorView();
            int mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(light ? flags | mask : flags & ~mask);
        }
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(color);
            getWindow().setNavigationBarColor(color);
        }
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("window.dispatchEvent(new Event('duckytwister-back',{cancelable:true}))",
                value -> {
                    if ("false".equals(value) || isDestroyed()) return;
                    if (Build.VERSION.SDK_INT >= 31 && moveTaskToBack(false)) return;
                    finishAfterTransition();
                });
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK_IMAGE || picker == null) return;
        List<Uri> images = new ArrayList<>();
        if (result == RESULT_OK && data != null) {
            ClipData items = data.getClipData();
            if (multiple && items != null) {
                for (int i = 0; i < items.getItemCount(); i++) {
                    acceptImage(images, items.getItemAt(i).getUri());
                }
            } else {
                acceptImage(images, data.getData());
            }
        }
        finishPicking(images.isEmpty() ? null : images.toArray(new Uri[0]));
    }

    private void acceptImage(List<Uri> images, Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme())) return;
        try {
            String type = getContentResolver().getType(uri);
            if (type != null && type.startsWith("image/")) images.add(uri);
        } catch (SecurityException ignored) {
            // The provider may revoke a temporary grant before returning the result.
        }
    }

    private void finishPicking(Uri[] uris) {
        ValueCallback<Uri[]> pending = picker;
        picker = null;
        if (pending != null) pending.onReceiveValue(uris);
    }

    @Override protected void onDestroy() {
        if (appearance != null) appearance.close();
        finishPicking(null);
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
