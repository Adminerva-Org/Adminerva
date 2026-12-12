import com.android.apksig.ApkVerifier;
import java.io.File;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.HexFormat;

/** Verify the actual APK with the same SDK library as apksigner, not its
 * changing human-readable report. First-install publisher identity cannot rotate. */
public class VerifyAndroidApk {
    private static void requirePublisher(X509Certificate cert, byte[] expected) throws Exception {
        if (cert == null || !MessageDigest.isEqual(expected,
                MessageDigest.getInstance("SHA-256").digest(cert.getEncoded())))
            throw new SecurityException("Android publisher fingerprint mismatch");
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 2 || !args[1].matches("[a-f0-9]{64}"))
            throw new IllegalArgumentException("Expected APK path and pinned SHA-256 fingerprint");
        byte[] expected = HexFormat.of().parseHex(args[1]);
        ApkVerifier.Result result = new ApkVerifier.Builder(new File(args[0])).build().verify();
        if (!result.isVerified()) throw new SecurityException("APK signature does not verify");
        var certificates = result.getSignerCertificates();
        if (certificates.size() != 1) throw new SecurityException("Expected exactly one APK signer");
        requirePublisher(certificates.get(0), expected);
        // First install must not rely on key rotation or alternate SDK-specific signers.
        var lineage = result.getSigningCertificateLineage();
        if (lineage != null && lineage.size() > 1)
            throw new SecurityException("Unexpected APK signing certificate rotation");
        if (result.isVerifiedUsingV31Scheme())
            throw new SecurityException("Unexpected SDK-targeted APK signing rotation");
        for (var signer : result.getV1SchemeSigners()) requirePublisher(signer.getCertificate(), expected);
        for (var signer : result.getV2SchemeSigners()) requirePublisher(signer.getCertificate(), expected);
        for (var signer : result.getV3SchemeSigners()) requirePublisher(signer.getCertificate(), expected);
        System.out.println(HexFormat.of().formatHex(expected));
    }
}
