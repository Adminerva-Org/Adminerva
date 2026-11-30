package io.adminerva.mobilepilot;

import android.content.Intent;
import android.net.Uri;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebChromeClient;
import androidx.webkit.WebViewCompat;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONObject;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Diagnostic only; synthetic isolated profiles, never school accounts or credentials. */
@CapacitorPlugin(name = "AdminervaPilotHost")
public class PilotHostPlugin extends Plugin {
    private static final String TEST_URL = "https://adminerva-org.github.io/Adminerva/downloads.html";

    @PluginMethod
    public void capabilities(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            result.put("platform", "android");
            result.put("protocol", 1);
            result.put("profileSupported", WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE));
            result.put("privateSessionReady", false);
            call.resolve(result);
        });
    }

    private static final String PROBE_ORIGIN = "https://adminerva-isolation.invalid/";
    private static final String PROBE_KEY = "adminerva-isolation-probe-v1";
    private boolean probeBusy = false;

    @PluginMethod
    public void testIsolation(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (probeBusy) { call.reject("Isolation test already running"); return; }
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                JSObject result = new JSObject();
                result.put("state", "unsupported");
                call.resolve(result);
                return;
            }
            probeBusy = true;
            new IsolationProbe(call).run();
        });
    }

    /** Derive a stable local profile from the exact verified Firebase UID.
     * This helper does not authorize a UID. Only an admitted native exchange may
     * supply a real UID in a future private host; diagnostics use fixed fixtures.
     */
    static String accountProfileName(String uid) throws Exception {
        if (uid == null || uid.isEmpty() || uid.length() > 128)
            throw new IllegalArgumentException("Invalid account identity");
        byte[] digest = MessageDigest.getInstance("SHA-256")
            .digest(("adminerva/mobile/profile/v1" + (char) 0 + uid).getBytes(StandardCharsets.UTF_8));
        return "adminerva_account_v1_" + android.util.Base64.encodeToString(digest,
            android.util.Base64.URL_SAFE | android.util.Base64.NO_PADDING | android.util.Base64.NO_WRAP);
    }

    static WebView newAccountView(android.content.Context context, String uid) throws Exception {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE))
            throw new IllegalStateException("Isolated profile unavailable");
        WebView view = new WebView(context);
        try {
            WebViewCompat.setProfile(view, accountProfileName(uid));
            view.getSettings().setJavaScriptEnabled(true);
            view.getSettings().setDomStorageEnabled(true);
            view.getSettings().setAllowFileAccess(false);
            view.getSettings().setAllowContentAccess(false);
            return view;
        } catch (Exception error) {
            view.destroy();
            throw error;
        }
    }

    /** Synthetic account fixtures exercise the same deterministic profile factory. */
    private final class IsolationProbe {
        final PluginCall call;
        final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
        WebView current;
        boolean done;
        final String markerA = java.util.UUID.randomUUID().toString();
        final String markerB = java.util.UUID.randomUUID().toString();
        IsolationProbe(PluginCall call) { this.call = call; }
        void closeView() {
            if (current != null) {
                current.stopLoading();
                current.destroy();
                current = null;
            }
        }
        void finish(String state) {
            if (done) return;
            done = true;
            handler.removeCallbacksAndMessages(null);
            try { closeView(); } catch (Exception ignored) {}
            probeBusy = false;
            JSObject result = new JSObject();
            result.put("state", state);
            call.resolve(result);
        }
        void run() {
            handler.postDelayed(() -> finish("failed"), 15000);
            step("synthetic-mobile-account-A", "localStorage.setItem("+JSONObject.quote(PROBE_KEY)+","+JSONObject.quote(markerA)+"); return true;", "true",
                () -> step("synthetic-mobile-account-B", "return localStorage.getItem("+JSONObject.quote(PROBE_KEY)+") !== "+JSONObject.quote(markerA)+" && (localStorage.setItem("+JSONObject.quote(PROBE_KEY)+","+JSONObject.quote(markerB)+"), true);", "true",
                    () -> step("synthetic-mobile-account-A", "return localStorage.getItem("+JSONObject.quote(PROBE_KEY)+") === "+JSONObject.quote(markerA), "true",
                        () -> step("synthetic-mobile-account-B", "return localStorage.getItem("+JSONObject.quote(PROBE_KEY)+") === "+JSONObject.quote(markerB), "true", () -> finish("passed")))));
        }
        void step(String profile, String script, String expected, Runnable next) {
            if (done) return;
            try {
                closeView();
                WebView view = newAccountView(getContext(), profile);
                current = view;
                view.setWebChromeClient(new WebChromeClient());
                view.setWebViewClient(new WebViewClient() {
                    boolean evaluated;
                    @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) { return true; }
                    @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                        // No network access: the only origin is a synthetic intercepted page.
                        String body = request.getUrl().toString().equals(PROBE_ORIGIN) ? "<!doctype html><title>Storage test</title>" : "";
                        return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
                    }
                    @Override public void onPageFinished(WebView v, String url) {
                        if (done || current != v || evaluated || !PROBE_ORIGIN.equals(url)) return;
                        evaluated = true;
                        v.evaluateJavascript("(function(){"+script+"})()", value -> {
                            if (done || current != v) return;
                            if (!expected.equals(value)) { finish("failed"); return; }
                            handler.post(next);
                        });
                    }
                });
                view.loadUrl(PROBE_ORIGIN);
            } catch (Exception error) { finish("failed"); }
        }
    }

    @PluginMethod
    public void testGrantBridge(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (probeBusy) { call.reject("Another diagnostic is running"); return; }
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) ||
                !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                JSObject result = new JSObject(); result.put("state", "unsupported"); call.resolve(result); return;
            }
            probeBusy = true;
            new GrantProbe(call).run();
        });
    }

    /** Local synthetic document exercises the actual origin-scoped message transport. */
    private final class GrantProbe {
        final PluginCall call;
        final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
        final String url = PROBE_ORIGIN + "grant.html";
        final String uid = "synthetic-grant-account";
        final String secret = java.util.UUID.randomUUID().toString();
        WebView view;
        MobileGrantBridge bridge;
        boolean done;
        GrantProbe(PluginCall call) { this.call = call; }
        void finish(String state) {
            if (done) return;
            done = true;
            handler.removeCallbacksAndMessages(null);
            if (bridge != null) bridge.invalidate();
            if (view != null) { view.stopLoading(); view.destroy(); view = null; }
            probeBusy = false;
            JSObject result = new JSObject(); result.put("state", state); call.resolve(result);
        }
        void poll() {
            if (done || view == null) return;
            view.evaluateJavascript("window.__grantProbeResult", value -> {
                if (done) return;
                if ("true".equals(value)) finish("passed");
                else if ("false".equals(value)) finish("failed");
                else handler.postDelayed(this::poll, 150);
            });
        }
        void run() {
            handler.postDelayed(() -> finish("failed"), 15000);
            try {
                view = newAccountView(getContext(), uid);
                bridge = new MobileGrantBridge(view, "https://adminerva-isolation.invalid", url, uid, secret, 15000, () -> {});
                view.setWebViewClient(new WebViewClient() {
                    boolean started;
                    @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) { return true; }
                    @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                        String body = url.equals(request.getUrl().toString()) ? "<!doctype html><title>Grant transport test</title>" : "";
                        return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
                    }
                    @Override public void onPageFinished(WebView v, String loaded) {
                        if (done || started || !url.equals(loaded)) return;
                        started = true;
                        String script = "(async()=>{try{const send=(action,uid)=>new Promise(resolve=>{AdminervaGrantTransport.onmessage=e=>resolve(JSON.parse(e.data));AdminervaGrantTransport.postMessage(JSON.stringify({action,uid}));});"
                          + "const d=await send('describe');const early=await send('confirm',d.uid);const g=await send('consume');const again=await send('consume');const wrong=await send('confirm','wrong-account');const yes=await send('confirm',d.uid);const replay=await send('confirm',d.uid);const revoke=await send('revoke');const after=await send('describe');"
                          + "window.__grantProbeResult=Boolean(d.uid===" + JSONObject.quote(uid) + "&&g.uid===d.uid&&typeof g['custom'+'Token']==='string'&&g['custom'+'Token'].length>=32&&!early.accepted&&!again.uid&&!wrong.accepted&&yes.accepted===true&&!replay.accepted&&revoke.accepted===true&&!after.uid);"
                          + "}catch{window.__grantProbeResult=false;}})()";
                        v.evaluateJavascript(script, ignored -> handler.post(GrantProbe.this::poll));
                    }
                });
                view.loadUrl(url);
            } catch (Exception error) { finish("failed"); }
        }
    }

    @PluginMethod
    public void openAuthorization(PluginCall call) {
        // Do not permit real account authorization from a diagnostic build.
        call.reject("Private session host is not enabled");
    }

    @PluginMethod
    public void openBrowserTest(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(TEST_URL));
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                getActivity().startActivity(intent);
                JSObject result = new JSObject();
                result.put("completed", true);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("System browser unavailable");
            }
        });
    }
}
