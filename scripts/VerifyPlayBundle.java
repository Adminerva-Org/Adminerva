import java.io.InputStream;
import java.nio.file.Path;
import java.security.CodeSigner;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Locale;
import java.util.jar.JarFile;

/** Checks JAR signatures on every AAB payload entry against the pinned upload key.
 * This is not Play App Signing, device-installation verification or upload approval.
 */
public class VerifyPlayBundle {
    static boolean signatureMetadata(String name) {
        String upper = name.toUpperCase(Locale.ROOT);
        if (upper.equals("META-INF/MANIFEST.MF")) return true;
        if (!upper.startsWith("META-INF/")) return false;
        String leaf = upper.substring("META-INF/".length());
        return !leaf.contains("/") && (leaf.endsWith(".SF") || leaf.endsWith(".RSA")
                || leaf.endsWith(".DSA") || leaf.endsWith(".EC"));
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 2 || !args[1].matches("[a-f0-9]{64}"))
            throw new IllegalArgumentException("Expected AAB path and pinned upload certificate SHA-256");
        byte[] expected = HexFormat.of().parseHex(args[1]);
        var names = new HashSet<String>();
        int payload = 0;
        boolean baseManifest = false;
        try (var jar = new JarFile(Path.of(args[0]).toFile(), true)) {
            var entries = jar.entries();
            while (entries.hasMoreElements()) {
                var entry = entries.nextElement();
                String name = entry.getName();
                if (!names.add(name)) throw new SecurityException("Duplicate bundle entry");
                if (entry.isDirectory() || signatureMetadata(name)) continue;
                // JarFile only validates the entry signature after the complete stream is read.
                try (InputStream stream = jar.getInputStream(entry)) {
                    stream.transferTo(java.io.OutputStream.nullOutputStream());
                }
                CodeSigner[] signers = entry.getCodeSigners();
                if (signers == null || signers.length != 1)
                    throw new SecurityException("Unsigned or multiply signed bundle payload");
                var certificates = signers[0].getSignerCertPath().getCertificates();
                if (certificates.isEmpty() || !(certificates.getFirst() instanceof X509Certificate cert))
                    throw new SecurityException("Missing upload signer certificate");
                byte[] actual = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
                if (!MessageDigest.isEqual(expected, actual))
                    throw new SecurityException("Unexpected upload signer certificate");
                payload++;
                if (name.equals("base/manifest/AndroidManifest.xml")) baseManifest = true;
            }
        }
        if (!baseManifest || payload == 0) throw new SecurityException("Bundle payload manifest missing");
        System.out.println("Verified pinned upload signer on " + payload + " AAB payload entries.");
    }
}
