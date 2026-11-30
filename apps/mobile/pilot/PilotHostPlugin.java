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

    /** Fixed synthetic profile names; no UID, credential, remote page or school data. */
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
            step("adminerva_probe_a_v1", "localStorage.setItem("+JSONObject.quote(PROBE_KEY)+","+JSONObject.quote(markerA)+"); return true;", "true",
                () -> step("adminerva_probe_b_v1", "return localStorage.getItem("+JSONObject.quote(PROBE_KEY)+") !== "+JSONObject.quote(markerA)+" && (localStorage.setItem("+JSONObject.quote(PROBE_KEY)+","+JSONObject.quote(markerB)+"), true);", "true",
                    () -> step("adminerva_probe_a_v1", "return localStorage.getItem("+JSONObject.quote(PROBE_KEY)+") === "+JSONObject.quote(markerA), "true",
                        () -> step("adminerva_probe_b_v1", "return localStorage.getItem("+JSONObject.quote(PROBE_KEY)+") === "+JSONObject.quote(markerB), "true", () -> finish("passed")))));
        }
        void step(String profile, String script, String expected, Runnable next) {
            if (done) return;
            try {
                closeView();
                WebView view = new WebView(getContext());
                current = view;
                // Bind the profile before touching settings or loading any document.
                WebViewCompat.setProfile(view, profile);
                view.getSettings().setJavaScriptEnabled(true);
                view.getSettings().setDomStorageEnabled(true);
                view.getSettings().setAllowFileAccess(false);
                view.getSettings().setAllowContentAccess(false);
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
