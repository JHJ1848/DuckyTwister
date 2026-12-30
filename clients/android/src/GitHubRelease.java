package com.duckytwister.chat.preview;

import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import org.json.JSONObject;

/** Verify the release feed against the signed APK's built-in key, never a key from the page. */
final class GitHubRelease {
    final int sequence;
    final long expires;
    private final JSONObject feed;

    private static byte[] decode(JSONObject json, String name) throws Exception {
        if (!(json.get(name) instanceof String)) throw new SecurityException();
        String encoded = json.getString(name);
        byte[] bytes = Base64.getDecoder().decode(encoded);
        if (bytes.length == 0 || !Base64.getEncoder().encodeToString(bytes).equals(encoded))
            throw new SecurityException();
        return bytes;
    }

    private static long integer(JSONObject json, String name) throws Exception {
        Object value = json.get(name);
        if (!(value instanceof Integer || value instanceof Long)) throw new SecurityException();
        return ((Number) value).longValue();
    }

    static void verifySignature(byte[] spki, byte[] payload, byte[] signature) throws Exception {
        RSAPublicKey publicKey = (RSAPublicKey) KeyFactory.getInstance("RSA")
                .generatePublic(new X509EncodedKeySpec(spki));
        Signature verifier = Signature.getInstance("SHA256withRSA");
        verifier.initVerify(publicKey);
        verifier.update(payload);
        if (publicKey.getModulus().bitLength() != 3072 || !verifier.verify(signature))
            throw new SecurityException();
    }

    GitHubRelease(JSONObject key, String envelope, String track) {
        try {
            if (envelope.length() > 48000) throw new SecurityException();
            JSONObject wrapper = new JSONObject(envelope);
            if (wrapper.length() != 2) throw new SecurityException();
            byte[] payload = decode(wrapper, "payload");
            verifySignature(decode(key, "spki"), payload, decode(wrapper, "signature"));
            feed = new JSONObject(StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(payload)).toString());
            expires = integer(feed, "expires");
            long number = integer(feed, "sequence");
            long now = System.currentTimeMillis() / 1000;
            if (integer(feed, "schema") != 1 || !track.equals(feed.get("track")) ||
                    number <= 0 || number > Integer.MAX_VALUE || expires <= now || expires > now + 90 * 86400L + 300)
                throw new SecurityException();
            sequence = (int) number;
            feed.getJSONObject("updates");
        } catch (Exception invalid) { throw new SecurityException("Invalid signed feed", invalid); }
    }

    String authorizedService(String requested) {
        org.json.JSONArray services = feed.optJSONArray("services");
        if (services == null || services.length() < 1 || services.length() > 2 || requested.length() > 270 ||
                !requested.matches("https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}(?:/ducky)?"))
            throw new SecurityException();
        String host = URI.create(requested).getHost();
        if (host == null || host.length() > 253 || host.matches(".*\\.(?:localhost|local|internal|lan|home|onion)"))
            throw new SecurityException();
        for (int i = 0; i < services.length(); i++) if (requested.equals(services.opt(i))) return requested;
        throw new SecurityException();
    }

    JSONObject androidUpdate(String track) {
        try {
            JSONObject update = feed.getJSONObject("updates").getJSONObject("android");
            if (!track.equals(update.get("track")) || !(update.get("version") instanceof String)
                    || !(update.get("sha256") instanceof String) || !(update.get("build") instanceof Integer)
                    || !(update.get("size") instanceof Integer)) throw new SecurityException();
            return update;
        } catch (Exception invalid) { throw new SecurityException("Invalid signed feed", invalid); }
    }

    static boolean isAsset(String location) {
        if (location == null || !location.matches("https://(?:release-assets|objects)\\.githubusercontent\\.com(?::443)?"
                + "/github-production-release-asset-[a-zA-Z0-9]+/[0-9]+/[a-zA-Z0-9_-]+(?:\\?[^\\\\#\\s]*)?")) return false;
        try {
            URI uri = URI.create(location);
            return uri.getRawUserInfo() == null && uri.getRawFragment() == null && uri.getHost() != null;
        } catch (IllegalArgumentException invalid) { return false; }
    }
}
