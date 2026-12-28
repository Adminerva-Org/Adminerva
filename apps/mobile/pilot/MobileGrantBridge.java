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
    private final String origin, bootstrap, uid, workspacePrefix;
    private final long deadline;
    private final Closed onClose;
    private String grant;
    interface BadgeSink { boolean set(int count); }
    private BadgeSink badgeSink;
    void attachBadge(BadgeSink sink){badgeSink=sink;}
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
        this.workspacePrefix = bootstrap.substring(0, bootstrap.lastIndexOf('/') + 1);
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
                    String id = request.optString("id", "");
                    if (id.matches("[0-9]{1,12}")) result.put("id", id);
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
        if (closed) return result;
        String address = view.getUrl();
        boolean atBootstrap = bootstrap.equals(address);
        boolean inWorkspace = confirmed && allowsWorkspace(address);
        if (!atBootstrap && !inWorkspace) return result;
        if (!confirmed && SystemClock.elapsedRealtime() >= deadline) {
            revoke();
            return result;
        }
        String action = request.optString("action", "");
        if (!atBootstrap && !"revoke".equals(action) && !"badge".equals(action) && !"companion-status".equals(action)) return result;
        if ("companion-status".equals(action)) {
            // Fixed status only. The current confirmed school view must be in Studio.
            if (inWorkspace && !atBootstrap && (Uri.parse(workspacePrefix).getEncodedPath() + "student-playground.html").equals(Uri.parse(address).getEncodedPath())) {
                result.put("protocol", 1).put("connection", "unavailable")
                    .put("reason", "monitoring-not-released").put("monitoringActive", false)
                    .put("captureActive", false).put("permissionsRequested", false);
            }
            return result;
        }
        if ("badge".equals(action)) {
            Object raw=request.opt("count");
            if(inWorkspace && badgeSink!=null && uid.equals(request.optString("uid")) && raw instanceof Integer && (Integer)raw>=0 && (Integer)raw<=99)
                result.put("accepted",badgeSink.set((Integer)raw));
            return result;
        }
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

    // Navigation authority is separate from Firebase school authorization.
    boolean allowsWorkspace(String address) {
        if (address == null || !address.startsWith(workspacePrefix)) return false;
        Uri target = Uri.parse(address);
        if (!trustedOrigin(target)) return false;
        String path = target.getEncodedPath();
        String prefix = Uri.parse(workspacePrefix).getEncodedPath();
        if (path == null || !path.startsWith(prefix)) return false;
        String route = path.substring(prefix.length());
        return route.matches("[A-Za-z0-9-]{1,100}[.]html") &&
            !route.equals("login.html") && !route.equals("native-connect.html") &&
            !route.equals("desktop-session.html") && !route.equals("mobile-session.html") &&
            !bootstrap.equals(address);
    }
    boolean allowsNavigation(String address) {
        return !closed && (confirmed ? allowsWorkspace(address) : bootstrap.equals(address));
    }
    void invalidate() { closed = true; grant = null; badgeSink=null; }
    private void revoke() {
        invalidate();
        // Owner must conceal and destroy the view; do not delete the profile.
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> onClose.close());
    }
    boolean isConfirmed() { return confirmed && !closed; }
}
