package com.duckytwister.chat.preview;

import android.Manifest;
import android.provider.MediaStore;
import java.io.File;
import java.io.InputStream;
import java.io.IOException;
import android.content.pm.PackageManager;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.webkit.PermissionRequest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.res.Configuration;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.media.AudioManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.net.IDN;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public final class MainActivity extends Activity {
    private static final int MICROPHONE = 102;
    private PermissionRequest audioRequest;
    private boolean awaitingPermission;
    private long gestureDeadline;
    private static final int PICK_IMAGE = 101;
    private static final long AUDIO_POLL_MS = 1000;
    private WebView web;
    private FrameLayout frame;
    private WebMessagePort appearance;
    private WebMessagePort audioState;
    private Boolean lastMuted;
    private ValueCallback<Uri[]> picker;
    private boolean multiple, imagesOnly, systemPhotos;
    private File capture;
    private NativeFiles files;
    private boolean resumed;
    private boolean handlingBack;
    private OnBackInvokedDispatcher backDispatcher;
    private OnBackInvokedCallback backCallback;
    private final Handler audioHandler = new Handler(Looper.getMainLooper());
    private final List<WebView> popups = new ArrayList<>();
    private final Runnable refreshAudioState = new Runnable() {
        @Override public void run() {
            syncAudioState();
            if (resumed) audioHandler.postDelayed(this, AUDIO_POLL_MS);
        }
    };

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
            getWindow().setNavigationBarColor(0xff171717);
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
        options.setSupportMultipleWindows(true);
        options.setJavaScriptCanOpenWindowsAutomatically(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new LocalContent(getAssets(), this::connectAppearance,
                this::openExternalLink));
        web.setOnTouchListener((v, event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN)
                gestureDeadline = SystemClock.uptimeMillis() + 2000;
            return false;
        });
        web.setOnKeyListener((v, code, event) -> {
            if (event.getAction() == KeyEvent.ACTION_DOWN && (code == KeyEvent.KEYCODE_ENTER
                    || code == KeyEvent.KEYCODE_SPACE || code == KeyEvent.KEYCODE_DPAD_CENTER))
                gestureDeadline = SystemClock.uptimeMillis() + 2000;
            return false;
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                String[] resources = request.getResources();
                if (!resumed || !hasWindowFocus() || !isTrustedEntry(web)
                        || !LocalContent.local(request.getOrigin()) || resources.length != 1
                        || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])
                        || audioRequest != null || awaitingPermission || SystemClock.uptimeMillis() > gestureDeadline) {
                    request.deny();
                    return;
                }
                gestureDeadline = 0;
                audioRequest = request;
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    finishMicrophone(true);
                } else {
                    awaitingPermission = true;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE);
                }
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (audioRequest == request) audioRequest = null;
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                       FileChooserParams params) {
                if (view.getUrl() == null || !LocalContent.isEntry(Uri.parse(view.getUrl())) || picker != null
                        || (params.getMode() != FileChooserParams.MODE_OPEN
                        && params.getMode() != FileChooserParams.MODE_OPEN_MULTIPLE)) {
                    return false;
                }
                multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                picker = callback;
                imagesOnly = false;
                for (String mime : params.getAcceptTypes()) if (mime != null && mime.startsWith("image/")) imagesOnly = true;
                systemPhotos = false;
                capture = null;
                if (imagesOnly && params.isCaptureEnabled()) {
                    try {
                        capture = TransferProvider.allocate(MainActivity.this, false);
                        Uri destination = TransferProvider.uri(capture);
                        Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                                .putExtra(MediaStore.EXTRA_OUTPUT, destination);
                        camera.setClipData(ClipData.newRawUri("photo", destination));
                        camera.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                        startActivityForResult(camera, PICK_IMAGE);
                        return true;
                    } catch (IOException | ActivityNotFoundException | SecurityException e) {
                        if (capture != null) capture.delete();
                        capture = null;
                        finishPicking(null);
                        Toast.makeText(MainActivity.this, R.string.camera_unavailable, Toast.LENGTH_SHORT).show();
                        return true;
                    }
                }
                if (imagesOnly) {
                    Intent photos = new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*");
                    if (multiple) {
                        photos.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 9);
                        if (Build.VERSION.SDK_INT >= 35) photos.putExtra(MediaStore.EXTRA_PICK_IMAGES_IN_ORDER, true);
                    }
                    try {
                        startActivityForResult(photos, PICK_IMAGE);
                        systemPhotos = true;
                        return true;
                    } catch (ActivityNotFoundException | SecurityException | IllegalArgumentException ignored) { }
                }
                openDocuments();
                return true;
            }

            @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean userGesture,
                                                    Message resultMsg) {
                if (view != web || !userGesture || !isTrustedEntry(view)) return false;
                WebView popup = new WebView(MainActivity.this);
                popup.setVisibility(View.INVISIBLE);
                popup.getSettings().setJavaScriptEnabled(false);
                popup.getSettings().setAllowFileAccess(false);
                popup.getSettings().setAllowContentAccess(false);
                popup.getSettings().setBlockNetworkLoads(true);
                FrameLayout.LayoutParams size = new FrameLayout.LayoutParams(1, 1);
                frame.addView(popup, size);
                popups.add(popup);
                popup.setWebViewClient(new WebViewClient() {
                    private boolean handled;

                    @Override public boolean shouldOverrideUrlLoading(WebView child,
                                                                       WebResourceRequest request) {
                        if (!request.isForMainFrame()) return true;
                        if (!handled) {
                            handled = true;
                            Uri destination = request.getUrl();
                            if ("GET".equalsIgnoreCase(request.getMethod()) && isTrustedEntry(web)
                                    && !LocalContent.isEntry(destination)) {
                                openExternalLink(destination);
                            }
                            discardPopup(child);
                        }
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(popup);
                resultMsg.sendToTarget();
                return true;
            }
        });

        frame.addView(web);
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 33) {
            backDispatcher = getOnBackInvokedDispatcher();
            backCallback = this::dispatchBack;
            backDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
        }
        TransferProvider.clean(this);
        files = new NativeFiles(this, web);
        web.loadUrl("https://localhost/index.html?native=android");
    }

    private void finishMicrophone(boolean allowed) {
        PermissionRequest request = audioRequest;
        audioRequest = null;
        if (request == null) return;
        if (allowed && resumed && isTrustedEntry(web) && LocalContent.local(request.getOrigin())
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            request.deny();
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != MICROPHONE) return;
        awaitingPermission = false;
        boolean granted = results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (!granted || resumed) finishMicrophone(granted);
    }

    @Override protected void onStop() {
        gestureDeadline = 0;
        finishMicrophone(false);
        if (web != null && isTrustedEntry(web))
            web.evaluateJavascript("window.dispatchEvent(new Event('duckytwister-pause'))", null);
        super.onStop();
    }

    private void connectAppearance() {
        finishMicrophone(false);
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
        connectAudioState();
        files.connect();
    }

    private void connectAudioState() {
        if (audioState != null) audioState.close();
        WebMessagePort[] ports = web.createWebMessageChannel();
        audioState = ports[0];
        audioState.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort source, WebMessage message) {
                // The page receives native state only; messages from the page are ignored.
            }
        });
        lastMuted = null;
        web.postWebMessage(new WebMessage("duckytwister-audio-state", new WebMessagePort[]{ports[1]}),
                Uri.parse("https://localhost"));
        syncAudioState();
    }

    private void syncAudioState() {
        if (audioState == null || web == null) return;
        AudioManager audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        NotificationManager notifications = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        boolean muted = !resumed || audio == null || notifications == null;
        if (audio != null) {
            muted |= audio.getRingerMode() != AudioManager.RINGER_MODE_NORMAL
                    || audio.isStreamMute(AudioManager.STREAM_MUSIC)
                    || audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0;
        }
        if (notifications != null) {
            try {
                muted |= notifications.getCurrentInterruptionFilter()
                        != NotificationManager.INTERRUPTION_FILTER_ALL;
            } catch (SecurityException ignored) {
                // Fail closed if an Android build restricts reading the current filter.
                muted = true;
            }
        }
        if (lastMuted == null || lastMuted != muted) {
            lastMuted = muted;
            audioState.postMessage(new WebMessage("{\"muted\":" + muted + "}"));
        }
    }

    private boolean isTrustedEntry(WebView view) {
        String current = view.getUrl();
        return current != null && LocalContent.isEntry(Uri.parse(current));
    }

    private boolean openExternalLink(Uri destination) {
        if (destination == null) return false;
        URI parsed;
        try {
            parsed = new URI(destination.toString());
        } catch (URISyntaxException e) {
            return false;
        }
        String scheme = parsed.getScheme();
        if (scheme == null || !("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                || !parsed.isAbsolute() || parsed.isOpaque() || parsed.getRawAuthority() == null
                || parsed.getRawUserInfo() != null) return false;
        if (parsed.getHost() == null) {
            parsed = asciiIdnUri(parsed, scheme);
            if (parsed == null) return false;
        }
        if (parsed.getHost() == null || parsed.getHost().isEmpty()
                || parsed.getPort() > 65535 || parsed.getPort() == 0) return false;
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(parsed.toASCIIString()))
                .addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    private URI asciiIdnUri(URI source, String scheme) {
        String authority = source.getRawAuthority();
        int colon = authority.lastIndexOf(':');
        int port = -1;
        String hostname = authority;
        if (colon >= 0) {
            hostname = authority.substring(0, colon);
            String rawPort = authority.substring(colon + 1);
            if (rawPort.isEmpty() || !rawPort.matches("[0-9]{1,5}")) return null;
            try {
                port = Integer.parseInt(rawPort);
            } catch (NumberFormatException e) {
                return null;
            }
            if (port == 0 || port > 65535) return null;
        }
        try {
            String asciiHost = IDN.toASCII(hostname, IDN.USE_STD3_ASCII_RULES);
            StringBuilder value = new StringBuilder(scheme).append("://").append(asciiHost);
            if (port >= 0) value.append(':').append(port);
            if (source.getRawPath() != null) value.append(source.getRawPath());
            if (source.getRawQuery() != null) value.append('?').append(source.getRawQuery());
            if (source.getRawFragment() != null) value.append('#').append(source.getRawFragment());
            URI result = new URI(value.toString());
            return result.getHost() == null || result.getHost().isEmpty() ? null : result;
        } catch (IllegalArgumentException | URISyntaxException e) {
            return null;
        }
    }

    private void discardPopup(WebView popup) {
        frame.post(() -> {
            if (!popups.remove(popup)) return;
            if (popup.getParent() instanceof FrameLayout) {
                ((FrameLayout) popup.getParent()).removeView(popup);
            }
            popup.destroy();
        });
    }

    private void setSurface(boolean light) {
        int color = light ? 0xfffafafa : 0xff171717;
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
        dispatchBack();
    }

    private void dispatchBack() {
        if (handlingBack || web == null) return;
        handlingBack = true;
        web.evaluateJavascript("window.dispatchEvent(new Event('duckytwister-back',{cancelable:true}))",
                value -> {
                    handlingBack = false;
                    if ("false".equals(value) || isDestroyed()) return;
                    if (Build.VERSION.SDK_INT >= 31 && moveTaskToBack(false)) return;
                    finishAfterTransition();
                });
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        frame.requestApplyInsets();
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (files != null && files.activityResult(code, result, data)) return;
        if (code != PICK_IMAGE || picker == null) return;
        if (capture != null) {
            File photo = capture;
            capture = null;
            Uri uri = TransferProvider.uri(photo);
            revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if (result == RESULT_OK && photo.length() > 0) finishPicking(new Uri[]{uri});
            else { photo.delete(); finishPicking(null); }
            return;
        }
        if (result != RESULT_OK || data == null) { finishPicking(null); return; }
        List<Uri> selected = new ArrayList<>();
        ClipData items = data.getClipData();
        if (multiple && items != null) {
            for (int i = 0; i < Math.min(9, items.getItemCount()); i++) selected.add(items.getItemAt(i).getUri());
        } else selected.add(data.getData());
        // Cloud-backed providers can take seconds to open. Never block the Activity thread.
        new Thread(() -> {
            List<Uri> valid = new ArrayList<>();
            for (Uri uri : selected) {
                if (uri == null || !"content".equals(uri.getScheme()) || TransferProvider.AUTHORITY.equals(uri.getAuthority())) continue;
                try (InputStream stream = getContentResolver().openInputStream(uri)) {
                    String type = getContentResolver().getType(uri);
                    if (stream != null && (!imagesOnly || (type != null && type.startsWith("image/") && stream.read() >= 0)))
                        valid.add(uri);
                } catch (IOException | RuntimeException ignored) { }
            }
            runOnUiThread(() -> {
                if (isDestroyed() || picker == null) return;
                if (valid.size() != selected.size()) {
                    Toast.makeText(this, R.string.unreadable_selection, Toast.LENGTH_SHORT).show();
                    if (systemPhotos) { openDocuments(); return; }
                    finishPicking(null);
                } else finishPicking(valid.toArray(new Uri[0]));
            });
        }, "DuckyPicker").start();
    }

    private void openDocuments() {
        systemPhotos = false;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple).setType(imagesOnly ? "image/*" : "*/*");
        try { startActivityForResult(intent, PICK_IMAGE); }
        catch (ActivityNotFoundException | SecurityException e) {
            finishPicking(null);
            Toast.makeText(this, R.string.picker_unavailable, Toast.LENGTH_SHORT).show();
        }
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && resumed && files != null) files.resumeUpdate();
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        if (web != null) web.onResume();
        if (files != null && hasWindowFocus()) files.resumeUpdate();
        if (!awaitingPermission) finishMicrophone(true);
        if (web != null && isTrustedEntry(web)
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            web.evaluateJavascript("window.dispatchEvent(new Event('duckytwister-microphone-granted'))", null);
        audioHandler.removeCallbacks(refreshAudioState);
        syncAudioState();
        audioHandler.postDelayed(refreshAudioState, AUDIO_POLL_MS);
    }

    @Override protected void onPause() {
        if (files != null) files.pauseUpdate();
        resumed = false;
        gestureDeadline = 0;
        audioHandler.removeCallbacks(refreshAudioState);
        syncAudioState();
        if (web != null && !awaitingPermission && isTrustedEntry(web))
            web.evaluateJavascript("window.dispatchEvent(new Event('duckytwister-pause'))", null);
        if (web != null) web.onPause();
        super.onPause();
    }

    private void finishPicking(Uri[] uris) {
        ValueCallback<Uri[]> pending = picker;
        picker = null;
        if (pending != null) pending.onReceiveValue(uris);
    }

    @Override protected void onDestroy() {
        if (files != null) files.close();
        audioHandler.removeCallbacks(refreshAudioState);
        if (backDispatcher != null && backCallback != null) {
            backDispatcher.unregisterOnBackInvokedCallback(backCallback);
            backCallback = null;
            backDispatcher = null;
        }
        if (appearance != null) appearance.close();
        if (audioState != null) audioState.close();
        finishPicking(null);
        for (WebView popup : new ArrayList<>(popups)) {
            if (popup.getParent() instanceof FrameLayout) {
                ((FrameLayout) popup.getParent()).removeView(popup);
            }
            popup.destroy();
        }
        popups.clear();
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
