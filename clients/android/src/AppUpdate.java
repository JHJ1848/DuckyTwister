package com.duckytwister.chat.preview;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** No page-controlled URLs, redirects, installer paths or signing identities. */
final class AppUpdate {
    interface Listener { void send(String name, JSONObject detail); }
    private final Activity host;
    private final Listener listener;
    private volatile boolean cancelled;
    private volatile HttpsURLConnection request;
    private static final int INSTALL_ACCESS = 104;
    private JSONObject pending;
    private boolean returnedFromSettings;
    private boolean active;
    private volatile long expires;
    AppUpdate(Activity host, Listener listener) { this.host = host; this.listener = listener; }

    void start(JSONObject input) {
        if (active || pending != null) return;
        if (!host.hasWindowFocus()) { status("cancelled", 0); return; }
        if (!canInstall()) {
            // Only the system can grant access. Never loop back to settings on denial.
            pending = input;
            returnedFromSettings = false;
            try {
                host.startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.fromParts("package", host.getPackageName(), null)), INSTALL_ACCESS);
            } catch (RuntimeException unavailable) {
                pending = null;
                status("permission", 0);
            }
            return;
        }
        beginDownload(input);
    }

    private boolean canInstall() {
        try { return host.getPackageManager().canRequestPackageInstalls(); }
        catch (RuntimeException unavailable) { return false; }
    }

    // Some Android settings activities return focus without delivering a result.
    // Only resume a user-initiated update after the host actually lost foreground.
    void leavingForSettings() {
        if (pending != null) returnedFromSettings = true;
    }

    boolean activityResult(int requestCode) {
        if (requestCode != INSTALL_ACCESS) return false;
        if (pending != null) {
            returnedFromSettings = true;
            resumeIfFocused();
        }
        return true;
    }

    void resumeIfFocused() {
        if (!returnedFromSettings || pending == null || !host.hasWindowFocus()
                || host.isFinishing() || host.isDestroyed()) return;
        JSONObject input = pending;
        pending = null;
        returnedFromSettings = false;
        if (canInstall()) beginDownload(input);
        else status("permission", 0);
    }

    private void beginDownload(JSONObject input) {
        active = true;
        cancelled = false;
        expires = Long.MAX_VALUE;
        status("downloading", 0);
        new Thread(() -> {
            File result = null;
            try {
                result = download(input);
                File verified = result;
                host.runOnUiThread(() -> openInstaller(verified));
            } catch (Exception e) {
                if (result != null) result.delete();
                host.runOnUiThread(() -> {
                    active = false;
                    status(cancelled ? "cancelled" : e instanceof SecurityException ? "untrusted" : "failed", 0);
                });
            } finally { disconnect(); }
        }, "DuckyUpdate").start();
    }

    private void status(String state, long received) {
        host.runOnUiThread(() -> {
            try { listener.send("ducky-update", new JSONObject().put("status", state).put("received", received)); }
            catch (org.json.JSONException ignored) { }
        });
    }

    void cancel() {
        boolean waiting = pending != null;
        pending = null;
        returnedFromSettings = false;
        cancelled = true;
        disconnect();
        if (waiting) status("cancelled", 0);
    }
    private void disconnect() {
        HttpsURLConnection current = request;
        if (current != null) current.disconnect();
    }

    private InputStream fetch(String url, boolean github) throws IOException {
        // Android WebView cookies are separate. Never send a process cookie jar to a release host.
        if (github && java.net.CookieHandler.getDefault() != null) throw new SecurityException();
        for (int hop = 0; ; hop++) {
            if (cancelled) throw new IOException();
            HttpsURLConnection conn = (HttpsURLConnection) new URL(url).openConnection();
            request = conn;
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(20000);
            conn.setRequestProperty("Accept-Encoding", "identity");
            int code = conn.getResponseCode();
            if (cancelled) throw new IOException();
            if (code == 200) return conn.getInputStream();
            if (!github || hop >= 2 || !(code == 301 || code == 302 || code == 303 || code == 307 || code == 308))
                throw new IOException();
            String location = conn.getHeaderField("Location");
            conn.disconnect();
            if (!GitHubRelease.isAsset(location)) throw new SecurityException();
            url = location;
        }
    }

    private JSONObject json(InputStream stream) throws Exception {
        try (InputStream source = stream; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] block = new byte[4096];
            for (int n; (n = source.read(block)) != -1; ) {
                if (out.size() + n > 65536) throw new IOException();
                out.write(block, 0, n);
            }
            return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    private static Signature[] signers(PackageInfo info) {
        Signature[] result = Build.VERSION.SDK_INT >= 28
                ? (info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners()) : info.signatures;
        if (result == null || result.length == 0) throw new SecurityException();
        return result;
    }

    private void rememberFeed(JSONObject input, GitHubRelease release, String track) throws Exception {
        SharedPreferences prefs = host.getSharedPreferences("update-sequence", Activity.MODE_PRIVATE);
        int seen = prefs.getInt(track, 0);
        String digest = java.util.Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256")
                .digest(input.getString("envelope").getBytes(StandardCharsets.UTF_8)));
        if (release.sequence < seen || (release.sequence == seen && !digest.equals(prefs.getString(track + "-digest", null))))
            throw new SecurityException();
        if (release.sequence > seen && !prefs.edit().putInt(track, release.sequence)
                .putString(track + "-digest", digest).commit()) throw new SecurityException();
    }

    private File download(JSONObject input) throws Exception {
        JSONObject local = json(host.getAssets().open("build.json"));
        String origin = local.getString("origin"), track = local.getString("track");
        Uri url = Uri.parse(origin);
        if (!"https".equals(url.getScheme()) || url.getHost() == null || !url.getHost().contains(".") ||
                url.getUserInfo() != null || url.getQuery() != null || url.getFragment() != null ||
                !("".equals(url.getPath()) || "/ducky".equals(url.getPath())) ||
                !track.matches("stable|beta|dev") || !track.equals(input.getString("track"))) throw new SecurityException();
        PackageManager pm = host.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo current = pm.getPackageInfo(host.getPackageName(), flags);
        if (!current.versionName.equals(local.getString("version")) || current.versionCode != local.getInt("build"))
            throw new SecurityException();
        String source = input.has("source") ? input.getString("source") : "";
        boolean github = "github".equals(source);
        boolean server = "server".equals(source);
        if ((!github && !server && (!source.isEmpty() || input.has("envelope")))
                || (!server && input.has("origin")) || !local.getString("channel").matches("release|candidate"))
            throw new SecurityException();
        GitHubRelease release = null;
        JSONObject latest;
        if (github || input.has("origin") || input.has("envelope")) {
            if (!(input.opt("envelope") instanceof String)) throw new SecurityException();
            try {
                release = new GitHubRelease(json(host.getAssets().open("update-public.json")),
                        input.getString("envelope"), track);
            } catch (Exception invalid) { throw new SecurityException("Untrusted update", invalid); }
            expires = release.expires;
            if (server) {
                if (!(input.opt("origin") instanceof String)) throw new SecurityException();
                origin = release.authorizedService(input.getString("origin"));
                rememberFeed(input, release, track);
            }
        }
        String api = origin + "/api/updates/android";
        if (github) {
            latest = release.androidUpdate(track);
        } else {
            JSONObject catalog = json(fetch(api + "?track=" + track + "&version=" + current.versionName
                    + "&build=" + current.versionCode, false));
            disconnect();
            if (!"available".equals(catalog.getString("status"))) throw new SecurityException();
            latest = catalog.getJSONObject("update");
        }
        for (String field : new String[]{"version", "build", "track", "size", "sha256"})
            if (!latest.get(field).equals(input.get(field))) throw new SecurityException();
        String version = latest.getString("version"), hash = latest.getString("sha256");
        int build = latest.getInt("build");
        long size = latest.getLong("size");
        if (!version.matches("(?:0|[1-9][0-9]{0,4})(?:\\.(?:0|[1-9][0-9]{0,4})){2}") ||
                !hash.matches("[a-f0-9]{64}") || build <= current.versionCode || build > 65535 ||
                size <= 0 || size > 268435456) throw new SecurityException();
        String[] installedParts = current.versionName.split("\\.");
        String[] nextParts = version.split("\\.");
        int comparison = 0;
        for (int i = 0; i < 3; i++) {
            int nextPart = Integer.parseInt(nextParts[i]);
            if (nextPart > 65535) throw new SecurityException();
            if (comparison == 0) comparison = Integer.compare(nextPart, Integer.parseInt(installedParts[i]));
        }
        if (comparison < 0) throw new SecurityException();
        if (github) rememberFeed(input, release, track);
        if (expires <= System.currentTimeMillis() / 1000) throw new SecurityException();
        String asset = github ? "https://github.com/JHJ1848/DuckyTwister/releases/download/v" + version
                + "-" + track + "." + build + "/DuckyTwister-Android.apk"
                : api + "/" + track + "/" + version + "." + build + ".apk";
        File file = TransferProvider.allocate(host, true);
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            try (InputStream in = fetch(asset, github);
                    FileOutputStream out = new FileOutputStream(file)) {
                byte[] block = new byte[65536];
                long total = 0, last = 0;
                for (int n; (n = in.read(block)) != -1; ) {
                    if (cancelled || (total += n) > size) throw new IOException();
                    out.write(block, 0, n);
                    sha.update(block, 0, n);
                    if (SystemClock.elapsedRealtime() - last >= 150) {
                        last = SystemClock.elapsedRealtime();
                        status("downloading", total);
                    }
                }
                if (total != size) throw new IOException();
            }
            status("verifying", size);
            StringBuilder hex = new StringBuilder();
            for (byte b : sha.digest()) hex.append(String.format(Locale.ROOT, "%02x", b & 255));
            if (!hash.contentEquals(hex)) throw new SecurityException();
            PackageInfo apk = pm.getPackageArchiveInfo(file.getPath(), flags);
            if (apk == null || !current.packageName.equals(apk.packageName) || apk.versionCode != build ||
                    !version.equals(apk.versionName) || !Arrays.equals(signers(current), signers(apk)))
                throw new SecurityException();
            // An otherwise valid signed release from a different distribution track is not an upgrade.
            try (ZipFile contents = new ZipFile(file)) {
                ZipEntry entry = contents.getEntry("assets/build.json");
                if (entry == null || entry.getSize() <= 0 || entry.getSize() > 65536) throw new SecurityException();
                JSONObject packaged = json(contents.getInputStream(entry));
                if (!track.equals(packaged.opt("track")) || !version.equals(packaged.opt("version"))
                        || !Integer.valueOf(build).equals(packaged.opt("build"))
                        || !packaged.optString("channel").matches("candidate|release")) throw new SecurityException();
            }
            if (expires <= System.currentTimeMillis() / 1000) throw new SecurityException();
            return file;
        } catch (Exception ex) { file.delete(); throw ex; }
    }

    // The system installer asks for the final decision after our package and signature checks.
    private void openInstaller(File file) {
        active = false;
        String error = "failed";
        if (cancelled || host.isDestroyed() || host.isFinishing() || !host.hasWindowFocus()) {
            error = "cancelled";
        } else if (expires <= System.currentTimeMillis() / 1000) {
            error = "untrusted";
        } else if (!canInstall()) {
            error = "permission";
        } else {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(TransferProvider.uri(file), TransferProvider.APK)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                for (ResolveInfo handler : host.getPackageManager().queryIntentActivities(intent,
                        PackageManager.MATCH_DEFAULT_ONLY | PackageManager.MATCH_SYSTEM_ONLY)) {
                    if (!handler.activityInfo.exported) continue;
                    intent.setClassName(handler.activityInfo.packageName, handler.activityInfo.name);
                    host.startActivity(intent);
                    status("installing", file.length());
                    return;
                }
            } catch (RuntimeException ignored) { }
        }
        file.delete();
        status(error, 0);
    }
}
