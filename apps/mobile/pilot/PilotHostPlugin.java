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
    private SchoolSessionOwner schoolSession;
    private boolean foreground = true;
    // Explicit guest-only device verification diagnostic. The result has no
    // relationship to Firebase identity, role admission or session ownership.
    private android.os.CancellationSignal biometricTest;
    private boolean biometricReady(){
        if(!SchoolPilotBuild.ENABLED || android.os.Build.VERSION.SDK_INT < 30)return false;
        try{
            android.hardware.biometrics.BiometricManager manager=getActivity().getSystemService(android.hardware.biometrics.BiometricManager.class);
            return manager!=null && manager.canAuthenticate(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG)==android.hardware.biometrics.BiometricManager.BIOMETRIC_SUCCESS;
        }catch(Exception failure){return false;}
    }
    @PluginMethod public void testDeviceBiometrics(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(!foreground||updateBlocked()||probeBusy||NativePushProbe.busy()||biometricTest!=null||(schoolSession!=null&&schoolSession.isBusy())||!biometricReady()){
                JSObject result=new JSObject();result.put("state","unavailable");call.resolve(result);return;
            }
            final android.os.CancellationSignal signal=new android.os.CancellationSignal();
            biometricTest=signal;
            final android.os.Handler handler=new android.os.Handler(android.os.Looper.getMainLooper());
            final java.util.function.Consumer<String> finish=state->{
                if(biometricTest!=signal)return;
                biometricTest=null;signal.cancel();
                JSObject result=new JSObject();result.put("state",state);call.resolve(result);
            };
            handler.postDelayed(()->finish.accept("unavailable"),30000);
            try{
                android.hardware.biometrics.BiometricPrompt prompt=new android.hardware.biometrics.BiometricPrompt.Builder(getActivity())
                    .setTitle("Test device biometrics")
                    .setSubtitle("Device verification only — does not sign in to Adminerva")
                    .setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG)
                    .setNegativeButton("Cancel",getActivity().getMainExecutor(),(dialog,which)->finish.accept("canceled"))
                    .build();
                prompt.authenticate(signal,getActivity().getMainExecutor(),new android.hardware.biometrics.BiometricPrompt.AuthenticationCallback(){
                    @Override public void onAuthenticationSucceeded(android.hardware.biometrics.BiometricPrompt.AuthenticationResult result){finish.accept("verified");}
                    @Override public void onAuthenticationError(int code,CharSequence message){finish.accept("unavailable");}
                });
            }catch(Exception failure){finish.accept("unavailable");}
        });
    }
    private AndroidPilotUpdate updater;
    private AndroidPilotUpdate updater() {
        if(updater==null)updater=new AndroidPilotUpdate(getActivity());
        return updater;
    }
    private boolean updateBlocked(){
        return (updater!=null&&updater.blocked())||AndroidPilotUpdate.pending(getActivity());
    }
    @Override protected void handleOnResume(){
        super.handleOnResume();
        foreground = true;
        if (schoolSession != null) schoolSession.setForeground(true);
        PilotUpdateReceiver.resumed(getActivity());
    }
    @Override protected void handleOnPause(){
        foreground = false;
        if (schoolSession != null) schoolSession.setForeground(false);
        PilotUpdateReceiver.paused(getActivity());
        super.handleOnPause();
    }
    @PluginMethod public void testNativePushConnection(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(!foreground||updateBlocked()||probeBusy||biometricTest!=null||NativePushProbe.busy()||(schoolSession!=null&&schoolSession.isBusy())){
                JSObject result=new JSObject();result.put("state","unavailable");call.resolve(result);return;
            }
            if(!NativePushSession.probeAllowed(getActivity())){call.resolve(new JSObject().put("state","cleanup-pending"));return;}
            NativePushProbe.start(getActivity(),state->{
                JSObject result=new JSObject();result.put("state",state);call.resolve(result);
            });
        });
    }
    @PluginMethod public void configureUnreadBadge(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(!SchoolPilotBuild.ENABLED||updateBlocked()||probeBusy||NativePushProbe.busy()||biometricTest!=null||(schoolSession!=null&&schoolSession.isBusy())){
                call.reject("Finish school activity before changing badge permission");return;
            }
            JSObject result=new JSObject();
            result.put("opened",MobileUnreadBadge.request(getActivity()));
            call.resolve(result);
        });
    }
    @PluginMethod public void pilotUpdateStatus(PluginCall call){
        getActivity().runOnUiThread(()->{
            JSObject result=new JSObject();
            result.put("enabled",AndroidPilotUpdate.enabled());
            result.put("blocked",updateBlocked());
            call.resolve(result);
        });
    }
    @PluginMethod public void checkPilotUpdate(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(!AndroidPilotUpdate.enabled()||probeBusy||NativePushProbe.busy()||biometricTest!=null||(schoolSession!=null&&schoolSession.isBusy())){
                call.reject("Update unavailable during school activity");return;
            }
            updater().check(call);
        });
    }
    @PluginMethod public void cancelPilotUpdate(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(!AndroidPilotUpdate.enabled()||biometricTest!=null||(schoolSession!=null&&schoolSession.isBusy())){
                call.reject("Update cancellation unavailable");return;
            }
            updater().cancelPending(call);
        });
    }
    private SchoolSessionOwner schoolSession() {
        if (schoolSession == null) schoolSession = new SchoolSessionOwner(getActivity(), foreground, reason -> {
            JSObject event = new JSObject(); event.put("reason", reason);
            notifyListeners("privateSessionEnded", event);
        });
        return schoolSession;
    }
    @Override protected void handleOnDestroy() {
        if(biometricTest!=null){android.os.CancellationSignal old=biometricTest;biometricTest=null;old.cancel();}
        if (schoolSession != null) schoolSession.dispose();
        if(updater!=null)updater.dispose();
        PilotUpdateReceiver.paused(getActivity());
        super.handleOnDestroy();
    }
    private static final String TEST_URL = "https://adminerva-org.github.io/Adminerva/downloads.html";

    @PluginMethod
    public void capabilities(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            result.put("platform", "android");
            result.put("protocol", 1);
            result.put("version", SchoolPilotBuild.VERSION);
            result.put("profileSupported", WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE));
            result.put("privateSessionReady", SchoolPilotBuild.ENABLED && SchoolSessionOwner.supported());
            result.put("passwordSignInSupported", SchoolPilotBuild.ENABLED && SchoolSessionOwner.supported());
            result.put("pilotUpdateEnabled", AndroidPilotUpdate.enabled());
            result.put("nativeBadgeSupported", MobileUnreadBadge.supported());
            result.put("nativePushConnectionTest", NativePushProbe.supported(getActivity()));
            result.put("biometricTestReady", biometricReady());
            result.put("biometricResumeSupported", SchoolPilotBuild.ENABLED && SchoolSessionOwner.biometricAvailable(getActivity()));
            result.put("persistentResumeSupported",NativeDeviceKey.supported(getActivity())&&SchoolSessionOwner.supported());
            if(schoolSession==null)MobileUnreadBadge.clear(getActivity());
            call.resolve(result);
        });
    }

    private static final String PROBE_ORIGIN = "https://adminerva-isolation.invalid/";
    private static final String PROBE_KEY = "adminerva-isolation-probe-v1";
    private boolean probeBusy = false;

    @PluginMethod
    public void testIsolation(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (probeBusy || NativePushProbe.busy() || biometricTest!=null || (schoolSession != null && schoolSession.isBusy())) { call.reject("Isolation test already running"); return; }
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
            if (probeBusy || NativePushProbe.busy() || biometricTest!=null || (schoolSession != null && schoolSession.isBusy())) { call.reject("Another diagnostic is running"); return; }
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) ||
                !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
                !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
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
        final String workspace = PROBE_ORIGIN + "workspace.html";
        boolean workspaceStage;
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
                if ("true".equals(value)) {
                    if (workspaceStage) { finish(!bridge.isConfirmed() ? "passed" : "failed"); return; }
                    if (!bridge.isConfirmed() || !bridge.allowsNavigation(workspace) ||
                        bridge.allowsNavigation(url) || bridge.allowsNavigation("https://example.invalid/")) { finish("failed"); return; }
                    workspaceStage = true;
                    view.loadUrl(workspace);
                } else if ("false".equals(value)) finish("failed");
                else handler.postDelayed(this::poll, 150);
            });
        }
        void run() {
            handler.postDelayed(() -> finish("failed"), 15000);
            try {
                view = newAccountView(getContext(), uid);
                bridge = new MobileGrantBridge(view, "https://adminerva-isolation.invalid", url, uid, secret, 15000, () -> {});
                JSONObject config = new JSONObject();
                config.put("kind", "android"); config.put("channel", "engineering-test"); config.put("version", SchoolPilotBuild.VERSION);
                config.put("uid", uid); config.put("origin", "https://adminerva-isolation.invalid"); config.put("prefix", "/"); config.put("bootstrap", url);
                WebViewCompat.addDocumentStartJavaScript(view, MobileBridgeScript.make(config),
                    java.util.Collections.singleton("https://adminerva-isolation.invalid"));
                view.setWebViewClient(new WebViewClient() {
                    boolean started, workspaceStarted;
                    @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) { return !request.isForMainFrame() || !bridge.allowsNavigation(request.getUrl().toString()); }
                    @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                        String address = request.getUrl().toString();
                        String body = url.equals(address) || workspace.equals(address) ? "<!doctype html><title>Grant transport test</title>" : "";
                        return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
                    }
                    @Override public void onPageFinished(WebView v, String loaded) {
                        if (done) return;
                        String script;
                        if (workspaceStage && workspace.equals(loaded) && !workspaceStarted) {
                            workspaceStarted = true;
                            script = "(async()=>{try{const d=window.adminervaClient;window.__grantProbeResult=Boolean(d&&d.accountUid==='synthetic-grant-account'&&!d.consumeSignInGrant&&!d.confirmSignIn&&await d.reportSignedOut());}catch{window.__grantProbeResult=false;}})()";
                        } else if (!workspaceStage && !started && url.equals(loaded)) {
                            started = true;
                            script = "(async()=>{try{const d=window.adminervaClient;const early=await d.confirmSignIn(d.accountUid),g=await d.consumeSignInGrant(),again=await d.consumeSignInGrant(),wrong=await d.confirmSignIn('wrong-account'),yes=await d.confirmSignIn(d.accountUid),replay=await d.confirmSignIn(d.accountUid);"
                              + "window.__grantProbeResult=Boolean(d.channel==='engineering-test'&&d.accountUid==='synthetic-grant-account'&&g.uid===d.accountUid&&typeof g['custom'+'Token']==='string'&&g['custom'+'Token'].length>=32&&!early&&!again&&!wrong&&yes&&!replay);"
                              + "}catch{window.__grantProbeResult=false;}})()";
                        } else return;
                        v.evaluateJavascript(script, ignored -> handler.post(GrantProbe.this::poll));
                    }
                });
                view.loadUrl(url);
            } catch (Exception error) { finish("failed"); }
        }
    }

    @PluginMethod
    public void openAuthorization(PluginCall call) {
        if (!SchoolPilotBuild.ENABLED || !SchoolSessionOwner.supported()) {
            call.reject("Private session host is not enabled"); return;
        }
        String url = call.getString("url");
        if (url == null || !url.matches("https://adminerva-org[.]github[.]io/Adminerva/native-connect[.]html[?]flow=[A-Za-z0-9_-]{43}")) {
            call.reject("Invalid authorization URL"); return;
        }
        getActivity().runOnUiThread(() -> {
            if(updateBlocked()||NativePushProbe.busy()){call.reject("Finish the device activity before signing in");return;}
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                getActivity().startActivity(intent);
                JSObject result = new JSObject(); result.put("completed", true); call.resolve(result);
            } catch (Exception failure) { call.reject("System browser unavailable"); }
        });
    }

    @PluginMethod public void persistentResumeStatus(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(updateBlocked()||probeBusy||NativePushProbe.busy()||biometricTest!=null){call.resolve(new JSObject().put("available",false));return;}
            schoolSession().persistentResumeStatus(call);
        });
    }
    @PluginMethod public void resumePersistentSession(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(updateBlocked()||probeBusy||NativePushProbe.busy()||biometricTest!=null){call.resolve(new JSObject().put("state","unavailable"));return;}
            schoolSession().resumePersistentSession(call);
        });
    }
    @PluginMethod public void forgetPersistentResume(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(updateBlocked()||probeBusy||NativePushProbe.busy()||biometricTest!=null){call.resolve(new JSObject().put("forgotten",false));return;}
            schoolSession().forgetPersistentResume(call);
        });
    }
    @PluginMethod
    public void signInWithPassword(PluginCall call) {
        if (!SchoolPilotBuild.ENABLED) { call.reject("Private session host is not enabled"); return; }
        getActivity().runOnUiThread(() -> {
            if (updateBlocked() || probeBusy || NativePushProbe.busy() || biometricTest!=null) { call.reject("School sign-in unavailable during update or diagnostic"); return; }
            // The owner checks all session guards and reports outstanding SDK work.

            schoolSession().signInWithPassword(call);
        });
    }
    @PluginMethod
    public void redeemSchoolSession(PluginCall call) {
        if (!SchoolPilotBuild.ENABLED) { call.reject("Private session host is not enabled"); return; }
        getActivity().runOnUiThread(() -> {
            if (updateBlocked() || probeBusy || NativePushProbe.busy() || biometricTest!=null || (schoolSession != null && schoolSession.isBusy())) { call.reject("School sign-in unavailable during update or diagnostic"); return; }
            schoolSession().redeem(call);
        });
    }
    @PluginMethod
    public void cancelSchoolAdmission(PluginCall call) {
        if (!SchoolPilotBuild.ENABLED) { call.reject("Private session host is not enabled"); return; }
        getActivity().runOnUiThread(() -> schoolSession().cancelAdmission(call));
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
