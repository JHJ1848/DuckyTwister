package com.duckytwister.chat.preview;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** A fresh, origin-restricted port is given only to the bundled top-level page. */
final class NativeFiles {
    private static final int SAVE = 103;
    private final Activity host;
    private final WebView web;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final AppUpdate update;
    private WebMessagePort port;
    private String id;
    private long remaining;
    private OutputStream stream;
    private boolean busy;
    private boolean closed;

    NativeFiles(Activity host, WebView web) {
        this.host = host;
        this.web = web;
        update = new AppUpdate(host, this::event);
    }

    private boolean trusted() {
        return !closed && !host.isDestroyed() && web.getUrl() != null && LocalContent.isEntry(Uri.parse(web.getUrl()));
    }

    void connect() {
        if (port != null) port.close();
        WebMessagePort[] pair = web.createWebMessageChannel();
        port = pair[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort source, WebMessage message) {
                String raw = message.getData();
                if (source != port || !trusted() || raw == null || raw.length() > 200000) return;
                try { command(new JSONObject(raw)); } catch (Exception ignored) { }
            }
        });
        web.evaluateJavascript("window.addEventListener('message',function setup(e){if(e.data==='ducky-files-port'&&e.ports.length===1){window.duckyFiles=e.ports[0];window.removeEventListener('message',setup)}})", ignored -> {
            if (trusted() && port == pair[0])
                web.postWebMessage(new WebMessage("ducky-files-port", new WebMessagePort[]{pair[1]}), Uri.parse("https://localhost"));
        });
    }

    private void event(String name, JSONObject detail) {
        if (!trusted()) return;
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('" + name + "',{detail:" + detail + "}))", null);
    }

    private void reply(String key, String action, boolean ok, boolean cancelled) {
        try {
            event("ducky-file", new JSONObject().put("id", key).put("action", action)
                    .put("ok", ok).put("cancelled", cancelled));
        } catch (org.json.JSONException ignored) { }
    }

    private void command(JSONObject input) throws Exception {
        String action = input.getString("action");
        if ("microphoneSettings".equals(action) && host.hasWindowFocus()) {
            host.startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", host.getPackageName(), null)));
            return;
        }
        if ("exitUpgrade".equals(action)) {
            if (host.hasWindowFocus() && !host.isFinishing()) {
                update.cancel();
                host.finishAndRemoveTask();
            }
            return;
        }
        if ("cancelUpdate".equals(action)) { update.cancel(); return; }
        if ("download".equals(action)) { update.start(input); return; }
        String key = input.getString("id");
        if (!key.matches("[A-Za-z0-9_.:-]{1,100}") || !action.matches("start|chunk|end|cancel|reveal")) return;
        if ("start".equals(action)) {
            long size = input.optLong("size", -1);
            String name = input.optString("name", "").replaceAll("[\\p{Cntrl}/\\\\:\\u202A-\\u202E\\u2066-\\u2069]", "_").trim();
            if (id != null || !host.hasWindowFocus() || size < 0 || size > 67108864 || name.isEmpty() ||
                    name.length() > 255 || ".".equals(name) || "..".equals(name)) {
                reply(key, action, false, false);
                return;
            }
            id = key;
            remaining = size;
            try {
                host.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, name), SAVE);
            } catch (RuntimeException e) { id = null; reply(key, action, false, false); }
            return;
        }
        if ("cancel".equals(action) && key.equals(id)) {
            id = null;
            writer.execute(this::closeStream);
            reply(key, action, true, true);
            return;
        }
        if (!key.equals(id) || busy || stream == null) { reply(key, action, false, false); return; }
        busy = true;
        writer.execute(() -> {
            boolean success = false;
            try {
                if ("chunk".equals(action)) {
                    byte[] bytes = Base64.decode(input.getString("data"), Base64.NO_WRAP);
                    if (bytes.length > 131072 || bytes.length > remaining) throw new IOException();
                    stream.write(bytes);
                    remaining -= bytes.length;
                } else if ("end".equals(action) && remaining == 0) {
                    stream.close();
                } else throw new IOException();
                success = true;
            } catch (Exception ignored) { }
            boolean done = success;
            boolean finished = !done || !"chunk".equals(action);
            if (finished) closeStream();
            host.runOnUiThread(() -> {
                busy = false;
                if (finished && key.equals(id)) id = null;
                reply(key, action, done, false);
            });
        });
    }

    void pauseUpdate() { update.leavingForSettings(); }

    void resumeUpdate() {
        if (trusted()) update.resumeIfFocused();
        else update.cancel();
    }

    boolean activityResult(int code, int result, Intent data) {
        if (!trusted()) update.cancel();
        if (update.activityResult(code)) return true;
        if (code != SAVE) return false;
        String key = id;
        if (key == null) return true;
        Uri uri = data == null ? null : data.getData();
        if (result != Activity.RESULT_OK || uri == null || !"content".equals(uri.getScheme()) ||
                TransferProvider.AUTHORITY.equals(uri.getAuthority())) {
            id = null;
            reply(key, "start", false, result != Activity.RESULT_OK);
            return true;
        }
        busy = true;
        writer.execute(() -> {
            try { stream = host.getContentResolver().openOutputStream(uri, "w"); }
            catch (IOException | RuntimeException ignored) { }
            host.runOnUiThread(() -> {
                busy = false;
                if (!key.equals(id)) return;
                if (stream == null) id = null;
                reply(key, "start", stream != null, false);
            });
        });
        return true;
    }

    private void closeStream() {
        if (stream != null) try { stream.close(); } catch (IOException ignored) { }
        stream = null;
    }

    void close() {
        closed = true;
        if (port != null) port.close();
        update.cancel();
        writer.execute(this::closeStream);
        writer.shutdown();
    }
}
