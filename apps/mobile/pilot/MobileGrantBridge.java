package io.adminerva.mobilepilot;

import android.net.Uri;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import org.json.JSONObject;
import java.util.Collections;

/** One view, one account, one transient grant. No shared JavaScript interface.
 * Caller owns the hidden view, navigation policy and final destruction.
 * Engineering builds construct this only with synthetic fixtures.
 */
final class MobileGrantBridge {
    interface Closed { void close(); }
    private final WebView view;
    private final String origin, bootstrap, uid;
    private final long deadline;
    private final Closed onClose;
    private String grant;
    private boolean consumed, confirmed, closed;

    MobileGrantBridge(WebView view, String origin, String bootstrap, String uid,
                      String grant, long ttlMs, Closed onClose) {
        if (view == null || uid == null || uid.isEmpty() || uid.length() > 128 ||
            grant == null || grant.length() < 32 || ttlMs <= 0 || ttlMs > 60000 ||
            !bootstrap.startsWith(origin + "/")) throw new IllegalArgumentException("Invalid native grant");
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
            throw new IllegalStateException("Origin-scoped messaging unsupported");
        this.view = view;
        this.origin = origin;
        this.bootstrap = bootstrap;
        this.uid = uid;
        this.grant = grant;
        this.deadline = SystemClock.elapsedRealtime() + ttlMs;
        this.onClose = onClose;
        WebViewCompat.addWebMessageListener(view, "AdminervaGrantTransport",
            Collections.singleton(origin), (sender, message, sourceOrigin, isMainFrame, reply) -> {
                if (sender != view || !isMainFrame || !trustedOrigin(sourceOrigin)) return;
                JSONObject result = new JSONObject();
                try {
                    String data = message.getData();
                    if (data == null || data.length() > 2048) throw new IllegalArgumentException();
                    JSONObject request = new JSONObject(data);
                    result = handle(request);
                } catch (Exception ignored) { /* Deny malformed messages, never log grants. */ }
                reply.postMessage(result.toString());
            });
    }

    private boolean trustedOrigin(Uri actual) {
        Uri expected = Uri.parse(origin);
        return "https".equals(actual.getScheme()) && expected.getHost().equals(actual.getHost())
            && (actual.getPort() == -1 || actual.getPort() == 443)
            && actual.getUserInfo() == null;
    }

    private JSONObject handle(JSONObject request) throws Exception {
        JSONObject result = new JSONObject();
        if (closed || !bootstrap.equals(view.getUrl())) return result;
        if (!confirmed && SystemClock.elapsedRealtime() >= deadline) {
            revoke();
            return result;
        }
        String action = request.optString("action", "");
        if ("describe".equals(action)) {
            result.put("uid", uid);
        } else if ("consume".equals(action) && !consumed && !confirmed && grant != null) {
            consumed = true;
            result.put("uid", uid);
            result.put("customToken", grant);
            grant = null;
        } else if ("confirm".equals(action) && consumed && !confirmed && uid.equals(request.optString("uid"))) {
            confirmed = true;
            result.put("accepted", true);
        } else if ("revoke".equals(action)) {
            revoke();
            result.put("accepted", true);
        }
        return result;
    }

    void invalidate() { closed = true; grant = null; }
    private void revoke() {
        invalidate();
        // Owner must conceal and destroy the view; do not delete the profile.
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> onClose.close());
    }
    boolean isConfirmed() { return confirmed && !closed; }
}
