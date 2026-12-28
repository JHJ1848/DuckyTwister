import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.List;

/** Sign the local preview and independently verify the resulting APK. */
final class SignPreview {
    public static void main(String[] args) throws Exception {
        if (args.length == 1) {
            verify(new File(args[0]), null);
            return;
        }
        char[] password = Files.readString(Path.of(args[1])).strip().toCharArray();
        KeyStore store = KeyStore.getInstance("PKCS12");
        try (var input = Files.newInputStream(Path.of(args[0]))) {
            store.load(input, password);
        }
        PrivateKey key = (PrivateKey) store.getKey("preview", password);
        X509Certificate cert = (X509Certificate) store.getCertificate("preview");
        var signer = new ApkSigner.SignerConfig.Builder("preview", key, List.of(cert)).build();
        File output = new File(args[3]);
        new ApkSigner.Builder(List.of(signer))
                .setInputApk(new File(args[2])).setOutputApk(output)
                .setV1SigningEnabled(false).setV2SigningEnabled(true)
                .setV3SigningEnabled(true).setV4SigningEnabled(false)
                .setDebuggableApkPermitted(false).build().sign();

        verify(output, cert);
    }

    private static void verify(File output, X509Certificate cert) throws Exception {
        var result = new ApkVerifier.Builder(output).build().verify();
        if (!result.isVerified() || !result.isVerifiedUsingV2Scheme()
                || !result.isVerifiedUsingV3Scheme()
                || result.getSignerCertificates().size() != 1
                || (cert != null && !result.getSignerCertificates().equals(List.of(cert)))) {
            throw new IllegalStateException("Signature verification failed: " + result.getAllErrors());
        }
        var digest = java.security.MessageDigest.getInstance("SHA-256");
        var fingerprint = digest.digest(result.getSignerCertificates().get(0).getEncoded());
        System.out.println("Verified APK signatures v2 + v3. Certificate SHA-256 "
                + java.util.HexFormat.of().formatHex(fingerprint));
    }
}
