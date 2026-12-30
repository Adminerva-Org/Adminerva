package io.adminerva.mobilepilot;

import android.app.Activity;
import android.app.Dialog;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.*;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import javax.net.ssl.HttpsURLConnection;

/** Restricted Android pilot owner. Only native redemption can create a UID view.
 * The diagnostic/public channels never invoke this owner. No app-data clearing.
 */
final class SchoolSessionOwner {
    static final String ORIGIN = "https://adminerva-org.github.io";
    static final String PREFIX = "/Adminerva/";
    static final String BOOTSTRAP = ORIGIN + PREFIX + "mobile-session.html";
    static final String ENDPOINT = "https://asia-southeast1-reporeview-e7ca4.cloudfunctions.net/nativeClientHandoff";
    private final Activity activity;
    private final java.util.function.Consumer<String> onEnded;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private volatile long generation, documentEpoch, zipRequest;
    private Uri zipSaveDestination;
    private String zipSaveId, zipSaveFormat;
    private long zipSaveEpoch;
    private Runnable zipSaveExpiry;
    private boolean zipPending;
    private final ExecutorService fileReader = Executors.newSingleThreadExecutor();
    private static final int MAX_ZIP_BYTES = 3000000;
    private static final String BACK_MODAL_SCRIPT = "(()=>{try{const dialogs=Array.from(document.querySelectorAll('dialog:modal'));const focused=document.activeElement?.closest?.('dialog:modal');const modal=dialogs.includes(focused)?focused:dialogs.length===1?dialogs[0]:null;if(!modal)return false;if(typeof modal.requestClose==='function'){modal.requestClose();return true;}if(modal.dispatchEvent(new Event('cancel',{cancelable:true})))modal.close();return true;}catch{return false;}})()";
    private boolean backPending;
    private PluginCall pending;
    private android.app.AlertDialog passwordDialog;
    private boolean passwordAttempt;
    // A Firebase SDK task can outlive its Activity and UI timeout. Reserve the
    // transient process-wide session until the worker has actually signed out.
    private static final java.util.concurrent.atomic.AtomicBoolean PASSWORD_WORK_PENDING =
        new java.util.concurrent.atomic.AtomicBoolean(false);
    private android.app.AlertDialog passwordProgress;
    private Runnable passwordDeadline;
    private WebView view;
    private MobileGrantBridge grant;
    private Dialog dialog;
    private boolean active, disposed, locked;
    private boolean foreground;
    // Local privacy lock for this admitted view only. Never a Firebase credential.
    private boolean protectSession, sessionLocked;
    private long backgroundSince = -1L;
    private android.app.AlertDialog resumeLockDialog, resumeCloseDialog;
    private android.os.CancellationSignal resumeBiometric, persistentBiometric;
    private boolean persistentAttempt;
    private NativeDeviceKey.Enrollment pendingDeviceKey;
    private String pendingDeviceUid;
    private long pendingDeviceExpiry;
    private static final long LOCK_AFTER_MS = 60000L;
    private Runnable deadline;

    SchoolSessionOwner(Activity activity, boolean foreground, java.util.function.Consumer<String> onEnded) {
        this.activity = activity; this.foreground = foreground; this.onEnded = onEnded;
    }
    static boolean supported() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
            && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
            && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
    }
    boolean isBusy() { return locked || pending != null || view != null || PASSWORD_WORK_PENDING.get(); }
    static boolean biometricAvailable(Activity activity) {
        if (android.os.Build.VERSION.SDK_INT < 30) return false;
        try {
            android.hardware.biometrics.BiometricManager manager = activity.getSystemService(android.hardware.biometrics.BiometricManager.class);
            return manager != null && manager.canAuthenticate(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG)
                == android.hardware.biometrics.BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Exception failure) { return false; }
    }
    // Best-effort lifecycle hints; never reload or confer school authority.
    void setForeground(boolean visible) {
        if (foreground == visible) return;
        foreground = visible;
        if (!visible && passwordAttempt && !active) { close("interrupted"); return; }
        if (view == null) return;
        if (!visible) {
            if (active && grant != null && grant.isConfirmed()) {
                if (protectSession && backgroundSince < 0) backgroundSince = android.os.SystemClock.elapsedRealtime();
                view.evaluateJavascript("window.dispatchEvent(new Event('adminerva-native-workspace-background'))", null);
            }
            view.setVisibility(View.INVISIBLE);
            if (resumeBiometric != null) {
                android.os.CancellationSignal old = resumeBiometric; resumeBiometric = null; old.cancel();
                if (resumeLockDialog != null) resumeLockDialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setEnabled(true);
            }
        } else if (active) {
            if (protectSession && backgroundSince >= 0 &&
                android.os.SystemClock.elapsedRealtime() - backgroundSince >= LOCK_AFTER_MS) sessionLocked = true;
            backgroundSince = -1L;
            if (grant == null || !grant.isConfirmed() || !grant.allowsWorkspace(view.getUrl())) return;
            if (sessionLocked) { showResumeLock(); return; }
            view.setVisibility(View.VISIBLE);
            view.evaluateJavascript("window.dispatchEvent(new Event('adminerva-native-workspace-foreground'))", null);
        }
    }
    private boolean resumeLockCurrent(long attempt, WebView owner) {
        return generation == attempt && owner != null && owner == view && active && foreground &&
            sessionLocked && grant != null && grant.isConfirmed() && grant.allowsWorkspace(owner.getUrl());
    }
    private void showResumeLock() {
        if (!resumeLockCurrent(generation, view)) return;
        view.setVisibility(View.INVISIBLE);
        if (resumeLockDialog != null) return;
        final long attempt = generation;
        final WebView owner = view;
        resumeLockDialog = new android.app.AlertDialog.Builder(activity)
            .setTitle("Workspace locked")
            .setMessage("Verify your device to return to this open Adminerva session. Your account and school permissions are unchanged.")
            .setPositiveButton("Verify device", null)
            .setNegativeButton("Return to sign-in", null)
            .setCancelable(false).create();
        resumeLockDialog.show();
        resumeLockDialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> verifyResumeLock(attempt, owner));
        resumeLockDialog.getButton(android.app.AlertDialog.BUTTON_NEGATIVE).setOnClickListener(button -> {
            if (!resumeLockCurrent(attempt, owner) || resumeBiometric != null || resumeCloseDialog != null) return;
            resumeCloseDialog = new android.app.AlertDialog.Builder(activity).setTitle("Close open workspace?")
                .setMessage("Unsaved work may be lost. You will need to sign in again.")
                .setNegativeButton("Keep locked", null)
                .setPositiveButton("Close workspace", (d,w) -> {
                    if (resumeLockCurrent(attempt, owner)) { NativeDeviceKey.forget(activity); NativePushSession.retire(activity.getApplicationContext()); close("unavailable", "recovery-required"); }
                }).create();
            resumeCloseDialog.setOnDismissListener(d -> resumeCloseDialog = null);
            resumeCloseDialog.show();
        });
    }
    private void verifyResumeLock(long attempt, WebView owner) {
        if (!resumeLockCurrent(attempt, owner) || resumeBiometric != null || resumeLockDialog == null) return;
        if (!biometricAvailable(activity)) {
            resumeLockDialog.setMessage("Device biometrics are unavailable. Retry when available or return to sign-in.");
            return;
        }
        final android.os.CancellationSignal signal = new android.os.CancellationSignal();
        resumeBiometric = signal;
        resumeLockDialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setEnabled(false);
        final java.util.function.Consumer<Boolean> finish = success -> {
            if (resumeBiometric != signal) return;
            resumeBiometric = null; signal.cancel();
            if (!resumeLockCurrent(attempt, owner)) {
                if (resumeLockDialog != null) resumeLockDialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                return;
            }
            if (!success) {
                resumeLockDialog.setMessage("Verification was not completed. Retry or return to sign-in.");
                resumeLockDialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                return;
            }
            sessionLocked = false;
            backgroundSince = -1L;
            android.app.AlertDialog old = resumeLockDialog; resumeLockDialog = null; old.dismiss();
            owner.setVisibility(View.VISIBLE);
            owner.evaluateJavascript("window.dispatchEvent(new Event('adminerva-native-workspace-foreground'))", null);
        };
        ui.postDelayed(() -> finish.accept(false), 30000);
        try {
            new android.hardware.biometrics.BiometricPrompt.Builder(activity)
                .setTitle("Unlock Adminerva workspace")
                .setSubtitle("Local device verification; school access remains separately authorized")
                .setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setNegativeButton("Cancel", activity.getMainExecutor(), (d,w) -> finish.accept(false))
                .build().authenticate(signal, activity.getMainExecutor(), new android.hardware.biometrics.BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationSucceeded(android.hardware.biometrics.BiometricPrompt.AuthenticationResult result) { finish.accept(true); }
                    @Override public void onAuthenticationError(int code, CharSequence message) { finish.accept(false); }
                });
        } catch (Exception failure) { finish.accept(false); }
    }
    private JSONObject deviceResumeRequest(String action, String id, JSONObject fields, String bearer) throws Exception {
        JSONObject data = new JSONObject();
        data.put("action",action); data.put("clientKind","android");
        if(id!=null)data.put("credentialId",id);
        if(fields!=null){
            java.util.Iterator<String> keys=fields.keys();
            while(keys.hasNext()){String key=keys.next();data.put(key,fields.get(key));}
        }
        JSONObject envelope=new JSONObject();envelope.put("data",data);
        return passwordRequest(ENDPOINT,envelope,bearer).getJSONObject("result");
    }
    void persistentResumeStatus(PluginCall call) {
        if(disposed||!foreground||isBusy()||!NativeDeviceKey.supported(activity)){call.resolve(new JSObject().put("available",false));return;}
        final long attempt=generation;
        network.execute(()->{
            boolean available=false;
            try{available=deviceResumeRequest("native_resume_status",null,null,null).optBoolean("available",false);}
            catch(Exception ignored){}
            final boolean result=available;
            ui.post(()->{
                JSObject reply=new JSObject();
                boolean current=!disposed&&generation==attempt&&!isBusy();
                reply.put("available",current&&result&&biometricAvailable(activity));
                reply.put("saved",current&&NativeDeviceKey.saved(activity)!=null);
                call.resolve(reply);
            });
        });
    }
    void forgetPersistentResume(PluginCall call) {
        if(disposed||!foreground||isBusy()){call.resolve(new JSObject().put("forgotten",false));return;}
        new android.app.AlertDialog.Builder(activity).setTitle("Forget biometric sign-in?")
            .setMessage("The device key will be removed. Your next sign-in will require your ordinary Adminerva credentials.")
            .setNegativeButton("Cancel",(d,w)->call.resolve(new JSObject().put("forgotten",false)))
            .setPositiveButton("Forget",(d,w)->{
                if(disposed||!foreground||isBusy()){call.resolve(new JSObject().put("forgotten",false));return;}
                NativeDeviceKey.forget(activity);call.resolve(new JSObject().put("forgotten",true));
            }).show();
    }
    void resumePersistentSession(PluginCall call) {
        if(disposed||!foreground||isBusy()||!supported()||!biometricAvailable(activity)||!NativeDeviceKey.supported(activity)){
            resolve(call,"unavailable",false);return;
        }
        NativeDeviceKey.Saved saved=NativeDeviceKey.saved(activity);
        if(saved==null){resolve(call,"unavailable",false);return;}
        pending=call; persistentAttempt=true; protectSession=true;
        final long attempt=++generation;
        showPasswordProgress(attempt);
        if(passwordProgress!=null)passwordProgress.setMessage("Checking saved device access…");
        network.execute(()->{
            try{
                JSONObject challenge=deviceResumeRequest("begin_native_resume",saved.id,null,null);
                String nonce=challenge.optString("nonce");
                if(!"challenge".equals(challenge.optString("state"))||!nonce.matches("[A-Za-z0-9_-]{43}"))
                    throw new IllegalStateException("Device challenge unavailable");
                ui.post(()->{
                    if(disposed||generation!=attempt||pending!=call)return;
                    if(!foreground){close("interrupted");return;}
                    finishPasswordProgress();
                    promptPersistentSignature(attempt,call,saved,nonce);
                });
            }catch(Exception failure){ui.post(()->{if(generation==attempt&&pending==call)close("unavailable");});}
        });
    }
    private void promptPersistentSignature(long attempt,PluginCall call,NativeDeviceKey.Saved saved,String nonce) {
        try{
            java.security.Signature signer=NativeDeviceKey.signer(saved);
            android.os.CancellationSignal signal=new android.os.CancellationSignal();
            persistentBiometric=signal;
            ui.postDelayed(()->{if(persistentBiometric==signal&&generation==attempt)close("request-timeout");},30000);
            new android.hardware.biometrics.BiometricPrompt.Builder(activity)
                .setTitle("Sign in to Adminerva")
                .setSubtitle("Verify your saved device key. School access will be checked online.")
                .setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setNegativeButton("Cancel",activity.getMainExecutor(),(d,w)->{if(persistentBiometric==signal)close("canceled");})
                .build().authenticate(new android.hardware.biometrics.BiometricPrompt.CryptoObject(signer),signal,
                    activity.getMainExecutor(),new android.hardware.biometrics.BiometricPrompt.AuthenticationCallback(){
                    @Override public void onAuthenticationError(int code,CharSequence message){
                        if(persistentBiometric==signal)close("canceled");
                    }
                    @Override public void onAuthenticationSucceeded(android.hardware.biometrics.BiometricPrompt.AuthenticationResult result){
                        if(persistentBiometric!=signal||generation!=attempt||pending!=call)return;
                        persistentBiometric=null;
                        if(!foreground){close("interrupted");return;}
                        try{
                            java.security.Signature authenticated=result.getCryptoObject()==null?null:result.getCryptoObject().getSignature();
                            if(authenticated!=signer)throw new IllegalStateException("Device signature unavailable");
                            String signature=NativeDeviceKey.sign(authenticated,saved,nonce);
                            showPasswordProgress(attempt);
                            if(passwordProgress!=null)passwordProgress.setMessage("Rechecking account and school access…");
                            network.execute(()->{
                                try{
                                    JSONObject fields=new JSONObject().put("nonce",nonce).put("signature",signature);
                                    JSONObject response=deviceResumeRequest("redeem_native_resume",saved.id,fields,null);
                                    String uid=response.optString("uid"),token=response.optString("customToken");
                                    if(!"authorized".equals(response.optString("state"))||!saved.uid.equals(uid)||token.length()<32||token.length()>16384)
                                        throw new IllegalStateException("Device access unavailable");
                                    ui.post(()->{
                                        if(disposed||generation!=attempt||pending!=call)return;
                                        if(!foreground){close("interrupted");return;}
                                        try{open(attempt,uid,token);}catch(Exception failure){close("unavailable");}
                                    });
                                }catch(Exception failure){ui.post(()->{if(generation==attempt&&pending==call)close("unavailable");});}
                            });
                        }catch(Exception failure){close("unavailable");}
                    }
                });
        }catch(Exception failure){close("unavailable");}
    }
    /** Passwords are collected by Android, not the Capacitor renderer. Firebase
     * handles password verification; Adminerva receives a Firebase ID token only.
     * The existing account-bound bootstrap still performs admission and validation.
     */
    void signInWithPassword(PluginCall call) {
        if (PASSWORD_WORK_PENDING.get()) { resolve(call, "sign-in-finishing", false); return; }
        if (disposed || !foreground || !SchoolPilotBuild.ENABLED || !supported() || isBusy()) {
            resolve(call, "unavailable", false); return;
        }
        protectSession = Boolean.TRUE.equals(call.getBoolean("protectSession", false));
        if (protectSession && !biometricAvailable(activity)) { resolve(call, "unavailable", false); return; }
        final boolean rememberDevice=Boolean.TRUE.equals(call.getBoolean("rememberDevice",false))&&
            NativeDeviceKey.supported(activity)&&biometricAvailable(activity);
        pending = call; passwordAttempt = true;
        final long attempt = ++generation;
        android.widget.LinearLayout fields = new android.widget.LinearLayout(activity);
        fields.setOrientation(android.widget.LinearLayout.VERTICAL);
        int pad = (int)(24 * activity.getResources().getDisplayMetrics().density);
        fields.setPadding(pad, 0, pad, pad / 2);
        android.widget.ScrollView formScroll = new android.widget.ScrollView(activity);
        formScroll.setFillViewport(true);
        formScroll.addView(fields);
        android.widget.EditText email = new android.widget.EditText(activity);
        email.setHint("Email address"); email.setSingleLine(true);
        email.setId(android.view.View.generateViewId());
        email.setMinHeight(2 * pad);
        email.setSaveEnabled(false);
        email.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        email.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        android.widget.EditText password = new android.widget.EditText(activity);
        password.setHint("Adminerva password"); password.setSingleLine(true);
        password.setId(android.view.View.generateViewId());
        password.setMinHeight(2 * pad);
        password.setSaveEnabled(false);
        password.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        email.setNextFocusForwardId(password.getId());
        password.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            email.setAutofillHints(android.view.View.AUTOFILL_HINT_EMAIL_ADDRESS);
            password.setAutofillHints(android.view.View.AUTOFILL_HINT_PASSWORD);
        }
        android.widget.TextView emailLabel = new android.widget.TextView(activity);
        emailLabel.setText("Email address"); emailLabel.setLabelFor(email.getId());
        android.widget.TextView passwordLabel = new android.widget.TextView(activity);
        passwordLabel.setText("Password"); passwordLabel.setLabelFor(password.getId());
        passwordLabel.setPadding(0, pad / 2, 0, 0);
        fields.addView(emailLabel); fields.addView(email);
        fields.addView(passwordLabel); fields.addView(password);
        android.widget.CheckBox reveal = new android.widget.CheckBox(activity);
        reveal.setText("Show password");
        reveal.setMinHeight(2 * pad);
        reveal.setOnCheckedChangeListener((button, checked) -> {
            password.setTransformationMethod(checked ? null : android.text.method.PasswordTransformationMethod.getInstance());
            password.setSelection(password.getText().length());
        });
        fields.addView(reveal);
        passwordDialog = new android.app.AlertDialog.Builder(activity)
            .setTitle("Sign in with email and password").setMessage("Use your existing verified Adminerva account.")
            .setView(formScroll).setNegativeButton("Cancel", (d,w) -> close("canceled"))
            .setPositiveButton("Sign in", null).create();
        passwordDialog.setOnCancelListener(d -> close("canceled"));
        passwordDialog.setOnDismissListener(d -> { password.getText().clear(); email.getText().clear(); });
        passwordDialog.show();
        if (passwordDialog.getWindow() != null) {
            passwordDialog.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
            passwordDialog.getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        passwordDialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setMinHeight(2 * pad);
        passwordDialog.getButton(android.app.AlertDialog.BUTTON_NEGATIVE).setMinHeight(2 * pad);
        passwordDialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            if (generation != attempt || pending != call || !foreground) return;
            final String address = email.getText().toString().trim(), secret = password.getText().toString();
            email.setError(null); password.setError(null);
            if (address.length() > 254 || !android.util.Patterns.EMAIL_ADDRESS.matcher(address).matches()) {
                email.setError("Enter a valid account email address."); email.requestFocus(); return;
            }
            if (secret.isEmpty() || secret.length() > 1024) {
                password.setError("Enter your account password."); password.requestFocus(); return;
            }
            if (!PASSWORD_WORK_PENDING.compareAndSet(false, true)) {
                close("sign-in-finishing"); return;
            }
            android.app.AlertDialog old = passwordDialog; passwordDialog = null;
            try {
                old.dismiss();
                showPasswordProgress(attempt);
                network.execute(() -> {
                try {
                    if (generation != attempt) return;
                    // Official native SDK, initialized against the exact registered Android app.
                    // Its transient session is cleared before the private WebView grant is used.
                    String[] verified = authenticatePassword(attempt, address, secret);
                    String uid = verified[0], idToken = verified[1];
                    if (uid.isEmpty() || uid.length() > 128 || idToken.length() < 32 || idToken.length() > 16384)
                        throw new IllegalStateException("Invalid Firebase session");
                    if (generation != attempt) return;
                    ui.post(() -> {
                        if (generation == attempt && passwordProgress != null)
                            passwordProgress.setMessage("Verifying your Adminerva account access…");
                    });
                    JSONObject data = new JSONObject(); data.put("action", "password_sign_in");
                    data.put("clientKind", "android"); data.put("expectedUid", uid);
                    JSONObject envelope = new JSONObject(); envelope.put("data", data);
                    if (generation != attempt) return;
                    JSONObject result = passwordRequest(ENDPOINT, envelope, idToken).getJSONObject("result");
                    String token = result.optString("customToken");
                    if (!"authorized".equals(result.optString("state")) || !uid.equals(result.optString("uid")) || token.length() < 32 || token.length() > 16384)
                        throw new IllegalStateException("Invalid admission");
                    NativeDeviceKey.Enrollment candidate=null;
                    long candidateExpiry=0;
                    if(rememberDevice&&generation==attempt){
                        try{
                            candidate=NativeDeviceKey.create(activity);
                            JSONObject enrollmentFields=new JSONObject().put("expectedUid",uid).put("publicKey",candidate.publicKey);
                            JSONObject enrolled=deviceResumeRequest("enroll_native_resume",candidate.id,enrollmentFields,idToken);
                            if(!"enrolled".equals(enrolled.optString("state"))||!candidate.id.equals(enrolled.optString("credentialId")))
                                throw new IllegalStateException("Device enrollment unavailable");
                            candidateExpiry=enrolled.optLong("expiresAtMs",0);
                        }catch(Exception failure){
                            if(candidate!=null)NativeDeviceKey.removeKey(candidate.id);
                            candidate=null;
                        }
                    }
                    final NativeDeviceKey.Enrollment staged=candidate;
                    final long expiry=candidateExpiry;
                    ui.post(() -> {
                        if (disposed || generation != attempt || pending != call || !foreground) {
                            if(staged!=null)NativeDeviceKey.removeKey(staged.id);
                            return;
                        }
                        pendingDeviceKey=staged;pendingDeviceUid=uid;pendingDeviceExpiry=expiry;
                        if(rememberDevice&&staged==null)Toast.makeText(activity,"Biometric sign-in setup was unavailable. Ordinary sign-in continues.",Toast.LENGTH_LONG).show();
                        try { open(attempt, uid, token); } catch (Exception failure) { close("workspace-unavailable"); }
                    });
                } catch (PasswordFailure failure) {
                    ui.post(() -> { if (generation == attempt && pending == call) close(failure.state); });
                } catch (Exception failure) {
                    ui.post(() -> { if (generation == attempt && pending == call) close("unavailable"); });
                } finally {
                    PASSWORD_WORK_PENDING.set(false);
                }
                });
            } catch (RuntimeException failure) {
                // No worker was accepted; release the reservation on this path.
                PASSWORD_WORK_PENDING.set(false);
                close("unavailable");
            }
        });
    }
    private void showPasswordProgress(long attempt) {
        passwordProgress = new android.app.AlertDialog.Builder(activity)
            .setTitle("Signing in").setMessage("Checking your Firebase credentials…")
            .setNegativeButton("Cancel", (d,w) -> { if (generation == attempt) close("canceled"); }).create();
        passwordProgress.setOnCancelListener(d -> { if (generation == attempt) close("canceled"); });
        passwordProgress.show();
        if (passwordProgress.getWindow() != null)
            passwordProgress.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        passwordDeadline = () -> { if (generation == attempt && !active) close("request-timeout"); };
        ui.postDelayed(passwordDeadline, 45000);
    }
    private void finishPasswordProgress() {
        if (passwordDeadline != null) ui.removeCallbacks(passwordDeadline);
        passwordDeadline = null;
        if (passwordProgress != null) {
            android.app.AlertDialog old = passwordProgress; passwordProgress = null; old.dismiss();
        }
    }
    private String[] authenticatePassword(long attempt, String email, String password) throws Exception {
        // Serialize the transient SDK session even across Activity recreation.
        synchronized (SchoolSessionOwner.class) {
        if (generation != attempt) throw new PasswordFailure("canceled");
        com.google.firebase.FirebaseApp app;
            final android.content.Context context = activity.getApplicationContext();
            com.google.firebase.FirebaseOptions options = new com.google.firebase.FirebaseOptions.Builder()
                .setApplicationId(SchoolPilotBuild.FIREBASE_APP_ID)
                .setApiKey(SchoolPilotBuild.FIREBASE_API_KEY)
                .setProjectId(SchoolPilotBuild.FIREBASE_PROJECT_ID)
                .setGcmSenderId(SchoolPilotBuild.FIREBASE_SENDER_ID)
                .setStorageBucket(SchoolPilotBuild.FIREBASE_BUCKET).build();
            try { app = com.google.firebase.FirebaseApp.getInstance(); }
            catch (IllegalStateException missing) { app = com.google.firebase.FirebaseApp.initializeApp(context, options); }
            if (!options.equals(app.getOptions())) throw new PasswordFailure("firebase-configuration");
        com.google.firebase.auth.FirebaseAuth auth = com.google.firebase.auth.FirebaseAuth.getInstance(app);
        auth.signOut();
        try {
            if (generation != attempt) throw new PasswordFailure("canceled");
            com.google.firebase.auth.AuthResult result = com.google.android.gms.tasks.Tasks.await(auth.signInWithEmailAndPassword(email, password));
            if (generation != attempt) throw new PasswordFailure("canceled");
            com.google.firebase.auth.FirebaseUser user = result.getUser();
            if (user == null || !user.isEmailVerified()) throw new PasswordFailure("verification-required");
            String uid = user.getUid();
            String idToken = com.google.android.gms.tasks.Tasks.await(user.getIdToken(true)).getToken();
            if (idToken == null || auth.getCurrentUser() == null || !uid.equals(auth.getCurrentUser().getUid()))
                throw new PasswordFailure("verification-required");
            return new String[]{uid, idToken};
        } catch (java.util.concurrent.ExecutionException failure) {
            Throwable cause = failure.getCause();
            if (cause instanceof com.google.firebase.auth.FirebaseAuthException) {
                String code = ((com.google.firebase.auth.FirebaseAuthException)cause).getErrorCode();
                if (code.startsWith("ERROR_")) code = code.substring(6);
                throw new PasswordFailure(passwordErrorState(400, code, false));
            }
            if (cause instanceof com.google.firebase.FirebaseNetworkException) throw new PasswordFailure("network-error");
            if (cause instanceof com.google.firebase.FirebaseTooManyRequestsException) throw new PasswordFailure("rate-limited");
            throw new PasswordFailure("unavailable");
        } finally { auth.signOut(); }
        }
    }
    private static final class PasswordFailure extends Exception {
        final String state; PasswordFailure(String state) { this.state = state; }
    }
    static String passwordErrorState(int status, String code, boolean handoff) {
        if (status == 429 || "TOO_MANY_ATTEMPTS_TRY_LATER".equals(code) || "RESOURCE_EXHAUSTED".equals(code)) return "rate-limited";
        if (handoff) {
            if (status == 401) return "verification-required";
            if (status == 403 || "FAILED_PRECONDITION".equals(code)) return "not-enabled";
            return "admission-unavailable";
        }
        switch (code) {
            case "INVALID_LOGIN_CREDENTIALS": case "INVALID_CREDENTIAL": case "WRONG_PASSWORD": case "USER_NOT_FOUND": case "INVALID_PASSWORD": case "EMAIL_NOT_FOUND":
                return "credentials-rejected";
            case "USER_DISABLED": return "account-disabled";
            case "SECOND_FACTOR_REQUIRED": case "MFA_REQUIRED": case "MISSING_RECAPTCHA_TOKEN": case "INVALID_RECAPTCHA_TOKEN":
            case "CAPTCHA_CHECK_FAILED": case "RECAPTCHA_REQUIRED": case "INVALID_RECAPTCHA_ACTION":
                return "additional-verification";
            case "MISSING_CLIENT_TYPE": case "INVALID_CLIENT_TYPE": case "MISSING_RECAPTCHA_VERSION":
            case "INVALID_RECAPTCHA_VERSION": case "OPERATION_NOT_ALLOWED": case "API_KEY_INVALID":
            case "PROJECT_NOT_FOUND": case "INVALID_API_KEY": case "APP_NOT_AUTHORIZED":
                return "firebase-configuration";
            case "MISSING_EMAIL": case "MISSING_PASSWORD": case "INVALID_EMAIL":
                return "request-rejected";
            default: return status == 400 || status == 403 ? "request-rejected" : "unavailable";
        }
    }
    private JSONObject passwordRequest(String address, JSONObject payload, String idToken) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(address).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000); connection.setReadTimeout(15000);
            connection.setRequestMethod("POST"); connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Cache-Control", "no-store");
            if (idToken != null) connection.setRequestProperty("Authorization", "Bearer " + idToken);
            try (java.io.OutputStream output = connection.getOutputStream()) {
                output.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }
            int status = connection.getResponseCode();
            if (status != 200) {
                // Parse a bounded error body only to classify fixed provider codes.
                // Never retain, log, return or display the raw body or credentials.
                String code = "";
                try (InputStream input = connection.getErrorStream()) {
                    if (input != null) {
                        ByteArrayOutputStream errorBytes = new ByteArrayOutputStream();
                        byte[] buffer = new byte[1024]; int count;
                        while ((count = input.read(buffer)) != -1) {
                            if (errorBytes.size() + count > 8192) throw new IllegalStateException("Oversized authentication error");
                            errorBytes.write(buffer, 0, count);
                        }
                        JSONObject error = new JSONObject(errorBytes.toString("UTF-8")).optJSONObject("error");
                        if (error != null) code = error.optString(idToken == null ? "message" : "status", "").split(" : ", 2)[0];
                    }
                } catch (Exception ignored) { /* Unknown response remains generic. */ }
                throw new PasswordFailure(passwordErrorState(status, code, idToken != null));
            }
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream input = connection.getInputStream()) {
                byte[] chunk = new byte[4096]; int size;
                while ((size = input.read(chunk)) != -1) {
                    if (bytes.size() + size > 32768) throw new IllegalStateException("Invalid response");
                    bytes.write(chunk, 0, size);
                }
            }
            return new JSONObject(bytes.toString("UTF-8"));
        } finally { connection.disconnect(); }
    }
    void redeem(PluginCall call) {
        if (disposed || !SchoolPilotBuild.ENABLED || !supported() || isBusy()) {
            resolve(call, "unavailable", false); return;
        }
        String flow = call.getString("flowId"), verifier = call.getString("verifier");
        if (flow == null || verifier == null || !flow.matches("[A-Za-z0-9_-]{43}") || !verifier.matches("[A-Za-z0-9_-]{43}")) {
            call.reject("Invalid authorization reference"); return;
        }
        protectSession = Boolean.TRUE.equals(call.getBoolean("protectSession", false));
        if (protectSession && !biometricAvailable(activity)) { resolve(call, "unavailable", false); return; }
        pending = call;
        final long attempt = ++generation;
        network.execute(() -> {
            try {
                JSONObject result = exchange(flow, verifier);
                ui.post(() -> {
                    if (disposed || generation != attempt || pending != call) return;
                    String state = result.optString("state");
                    if ("waiting".equals(state) || "expired".equals(state) || "unavailable".equals(state)) {
                        pending = null; resolve(call, state, false); return;
                    }
                    String uid = result.optString("uid"), token = result.optString("customToken");
                    if (!"authorized".equals(state) || uid.isEmpty() || uid.length() > 128 || token.length() < 32 || token.length() > 16384) {
                        close("unavailable"); return;
                    }
                    try { open(attempt, uid, token); } catch (Exception failure) { close("unavailable"); }
                });
            } catch (Exception failure) {
                ui.post(() -> { if (generation == attempt && pending == call) {
                    pending = null; call.reject("Authorization connection unavailable");
                }});
            }
        });
    }
    private JSONObject exchange(String flow, String verifier) throws Exception {
        JSONObject data = new JSONObject();
        data.put("action", "redeem"); data.put("flowId", flow); data.put("verifier", verifier);
        JSONObject payload = new JSONObject(); payload.put("data", data);
        HttpsURLConnection connection = (HttpsURLConnection) new URL(ENDPOINT).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000); connection.setReadTimeout(12000);
            connection.setRequestMethod("POST"); connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Cache-Control", "no-store");
            try (java.io.OutputStream output = connection.getOutputStream()) {
                output.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (connection.getResponseCode() != 200) throw new IllegalStateException("Authorization unavailable");
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream input = connection.getInputStream()) {
                byte[] chunk = new byte[4096]; int size;
                while ((size = input.read(chunk)) != -1) {
                    if (bytes.size() + size > 32768) throw new IllegalStateException("Invalid response");
                    bytes.write(chunk, 0, size);
                }
            }
            JSONObject response = new JSONObject(bytes.toString("UTF-8"));
            if (response.has("error")) throw new IllegalStateException("Authorization unavailable");
            return response.getJSONObject("result");
        } finally { connection.disconnect(); }
    }
    private void open(long attempt, String uid, String token) throws Exception {
        finishPasswordProgress();
        if (activity.isFinishing() || activity.isDestroyed()) { close("unavailable"); return; }
        view = PilotHostPlugin.newAccountView(activity, uid);
        view.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        view.getSettings().setSupportMultipleWindows(false);
        view.getSettings().setJavaScriptCanOpenWindowsAutomatically(false);
        WebView.setWebContentsDebuggingEnabled(false);
        view.setVisibility(View.INVISIBLE);
        grant = new MobileGrantBridge(view, ORIGIN, BOOTSTRAP, uid, token, 60000, () -> {
            if (generation == attempt) {
                // Explicit sign-out or account revocation retires the saved key.
                if(active){NativeDeviceKey.forget(activity);NativePushSession.retire(activity.getApplicationContext());}
                close(passwordAttempt && !active ? "workspace-unavailable" : "unavailable");
            }
        });
        JSONObject config = new JSONObject();
        config.put("kind", "android"); config.put("channel", "restricted-pilot"); config.put("version", SchoolPilotBuild.VERSION);
        grant.attachBadge(count -> generation==attempt && active && MobileUnreadBadge.set(activity,count));
        config.put("badge", "true");
        if(NativePushSession.supported(activity)){
            config.put("nativePush","true");
            attachNativePush(view,attempt,uid);
        }
        NativeDeviceKey.Saved savedDevice=NativeDeviceKey.saved(activity);
        if(pendingDeviceKey!=null&&uid.equals(pendingDeviceUid))config.put("resumeCredential",pendingDeviceKey.id);
        else if(savedDevice!=null&&uid.equals(savedDevice.uid))config.put("resumeCredential",savedDevice.id);
        config.put("zipPicker", "true");
        config.put("zipSave", "true");
        config.put("documentSave", "true");
        config.put("admissionPicker", "true");
        config.put("admissionCamera", activity instanceof MainActivity && ((MainActivity)activity).admissionCameraAvailable() ? "true" : "false");
        attachStudioZipPicker(view, attempt);
        config.put("uid", uid); config.put("origin", ORIGIN); config.put("prefix", PREFIX); config.put("bootstrap", BOOTSTRAP);
        WebViewCompat.addDocumentStartJavaScript(view, MobileBridgeScript.make(config), Collections.singleton(ORIGIN));
        view.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) { callback.invoke(origin, false, false); }
        });
        view.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            if (generation == attempt && active && foreground && grant != null && grant.isConfirmed())
                notifyUnavailable("Native downloads are not available yet. Use the verified web workspace to export files.");
        });
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                if (generation != attempt || v != view) return true;
                if (!request.isForMainFrame()) return false;
                String address = request.getUrl().toString();
                if (isLogin(address)) { ui.post(() -> { if (generation == attempt && v == view) close("unavailable"); }); return true; }
                if (grant != null && grant.allowsNavigation(address)) return false;
                if (active && foreground && grant != null && grant.isConfirmed()
                    && request.hasGesture() && !request.isRedirect() && "GET".equals(request.getMethod())) {
                    if (publicRepositoryLink(address)) openPublicRepository(address);
                    else notifyUnavailable("This link cannot open in the school app. Use Adminerva in your browser for unsupported links.");
                }
                return true;
            }
            @Override public void onPageStarted(WebView v, String address, android.graphics.Bitmap icon) {
                if (generation == attempt && v == view) { ++documentEpoch; clearZipDestination(); }
                if (generation == attempt && v == view && (grant == null || !grant.allowsNavigation(address)))
                    ui.post(() -> { if (generation == attempt && v == view) close("unavailable"); });
            }
            @Override public void onPageFinished(WebView v, String address) {
                if (generation != attempt || v != view || grant == null || !address.equals(v.getUrl())) return;
                if (BOOTSTRAP.equals(address) && !active) return;
                if (!grant.isConfirmed() || !grant.allowsWorkspace(address)) { close("unavailable"); return; }
                if (!active) {
                    active = true; passwordAttempt = false; persistentAttempt=false; ui.removeCallbacks(deadline);
                    NativeDeviceKey.forgetOtherAccount(activity,uid);
                    NativePushSession.retireOtherAccount(activity.getApplicationContext(),uid);
                    if(pendingDeviceKey!=null){
                        boolean saved=NativeDeviceKey.remember(activity,pendingDeviceKey,pendingDeviceUid,pendingDeviceExpiry);
                        if(!saved)NativeDeviceKey.removeKey(pendingDeviceKey.id);
                        pendingDeviceKey=null;pendingDeviceUid=null;pendingDeviceExpiry=0;
                        Toast.makeText(activity,saved?"Biometric sign-in enabled for this device.":"Biometric sign-in could not be saved.",Toast.LENGTH_LONG).show();
                    }
                    if (dialog != null) {
                        FrameLayout content = (FrameLayout) view.getParent();
                        if (content != null && content.getChildCount() > 1) content.removeViewAt(1);
                    }
                    if (foreground) view.setVisibility(View.VISIBLE);
                    else if (protectSession) backgroundSince = android.os.SystemClock.elapsedRealtime();
                    view.evaluateJavascript("window.dispatchEvent(new Event('adminerva-native-workspace-visible'))",null);
                    PluginCall call = pending; pending = null;
                    if (call != null) resolve(call, "authorized", true);
                } else if (foreground && sessionLocked) {
                    showResumeLock();
                } else if (foreground && !sessionLocked && view.getVisibility() != View.VISIBLE) {
                    // Resume can precede an allowed page's load completion.
                    // Reveal only this validated current workspace; never reload it.
                    view.setVisibility(View.VISIBLE);
                    view.evaluateJavascript("window.dispatchEvent(new Event('adminerva-native-workspace-foreground'))", null);
                }
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (generation == attempt && v == view && request.isForMainFrame() && !active) close("unavailable");
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest request, WebResourceResponse error) {
                if (generation == attempt && v == view && request.isForMainFrame() && !active) close("unavailable");
            }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                if (generation == attempt && v == view) close("unavailable", "recovery-required"); return true;
            }
        });
        // Keep the private view invisible until Firebase and the native gate
        // confirm admission and the first allowed workspace actually loads.
        dialog = new Dialog(activity, android.R.style.Theme_Material_Light_NoActionBar);
        FrameLayout frame = new FrameLayout(activity);
        frame.setBackgroundColor(Color.rgb(16,38,61));
        frame.addView(view, new FrameLayout.LayoutParams(-1,-1));
        ProgressBar progress = new ProgressBar(activity);
        FrameLayout.LayoutParams centered = new FrameLayout.LayoutParams(-2,-2,android.view.Gravity.CENTER);
        frame.addView(progress, centered);
        dialog.setContentView(frame); dialog.setCancelable(false);
        dialog.setOnKeyListener((d,key,event) -> {
            if (key != android.view.KeyEvent.KEYCODE_BACK) return false;
            if (event.getAction() == android.view.KeyEvent.ACTION_UP && !event.isCanceled()) {
                if (!active) close("unavailable");
                else requestWorkspaceBack();
            }
            return true;
        });
        dialog.show();
        if (dialog.getWindow() != null) dialog.getWindow().setLayout(-1, -1);
        deadline = () -> { if (generation == attempt && !active) close(passwordAttempt ? "workspace-unavailable" : "unavailable"); };
        ui.postDelayed(deadline, 60000);
        view.loadUrl(BOOTSTRAP);
    }
    // Android Back dismisses a current HTML modal through its ordinary cancel
    // contract, never WebView history (which can revisit bootstrap or old school
    // context) or force a workspace exit. A native system picker owns its Back.
    private void requestWorkspaceBack() {
        final WebView owner = view;
        final long attempt = generation, epoch = documentEpoch;
        if (backPending || zipPending || !workspaceBackCurrent(owner, attempt, epoch)) return;
        backPending = true;
        owner.evaluateJavascript(BACK_MODAL_SCRIPT, result -> {
            if (generation != attempt || owner != view) return;
            backPending = false;
            if (workspaceBackCurrent(owner, attempt, epoch) && !"true".equals(result))
                notifyUnavailable("Use Adminerva navigation to change pages. Save your work before signing out.");
        });
    }
    private boolean workspaceBackCurrent(WebView owner, long attempt, long epoch) {
        return owner != null && owner == view && generation == attempt && documentEpoch == epoch &&
            active && foreground && !sessionLocked && grant != null && grant.isConfirmed() && grant.allowsWorkspace(owner.getUrl());
    }
    // Explicit public documentation links only. Never pass school URLs, tokens,
    // query strings or fragments from the UID-bound WebView to another app.
    private static boolean publicRepositoryLink(String address) {
        return address != null && address.matches("https://(?:www[.])?github[.]com/Adminerva-Org/Adminerva(?:/[A-Za-z0-9_.-]+)*/?")
            && !address.matches(".*(?:/\\.{1,2})(?:/|$).*");
    }
    private void notifyUnavailable(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_SHORT).show();
    }
    private void openPublicRepository(String address) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(address));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            activity.startActivity(intent);
        } catch (Exception failure) { notifyUnavailable("Could not open the browser. Try again."); }
    }
    private boolean studioZipContext(WebView owner, long attempt, long epoch) {
        return generation == attempt && documentEpoch == epoch && owner == view && active
            && grant != null && grant.isConfirmed() && grant.allowsWorkspace(owner.getUrl())
            && (PREFIX + "student-playground.html").equals(Uri.parse(owner.getUrl()).getEncodedPath());
    }

    // Document exports remain opt-in per verified route. The web page owns its
    // school/role authorization, record selection and generated document.
    private boolean documentExportContext(WebView owner, long attempt, long epoch) {
        if (generation != attempt || documentEpoch != epoch || owner != view || !active
            || grant == null || !grant.isConfirmed() || !grant.allowsWorkspace(owner.getUrl())) return false;
        String path = Uri.parse(owner.getUrl()).getEncodedPath();
        return (PREFIX + "teacher-advisory.html").equals(path) || (PREFIX + "class-record.html").equals(path)
            || (PREFIX + "school-student-records.html").equals(path) || (PREFIX + "school-enrollment.html").equals(path);
    }
    private boolean admissionPickContext(WebView owner, long attempt, long epoch) {
        return documentExportContext(owner, attempt, epoch)
            && (PREFIX + "school-enrollment.html").equals(Uri.parse(owner.getUrl()).getEncodedPath());
    }
    private boolean saveContext(WebView owner, long attempt, long epoch) {
        return studioZipContext(owner, attempt, epoch) || documentExportContext(owner, attempt, epoch);
    }
    private String allowedSaveFormat(WebView owner, long attempt, long epoch, String name) {
        if (name == null || !name.matches("[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}[.](zip|csv|xlsx|pdf|jpg|png)")) return null;
        String format = name.substring(name.lastIndexOf('.') + 1);
        if ("zip".equals(format)) return studioZipContext(owner, attempt, epoch) ? format : null;
        if (!documentExportContext(owner, attempt, epoch)) return null;
        String path = Uri.parse(owner.getUrl()).getEncodedPath();
        boolean registrar = (PREFIX + "school-student-records.html").equals(path) || (PREFIX + "school-enrollment.html").equals(path);
        if ("csv".equals(format) || "xlsx".equals(format)) return format;
        // Original admission evidence only on Registrar routes. No generic downloads.
        return registrar && ("pdf".equals(format) || "jpg".equals(format) || "png".equals(format)) ? format : null;
    }

    // Separate origin/main-frame transport; selecting a file cannot delay sign-out.
    // Only the system document picker can supply the URI. No persistent URI grant.
    private void attachNativePush(WebView owner,long attempt,String uid){
        WebViewCompat.addWebMessageListener(owner,"AdminervaNativePushTransport",Collections.singleton(ORIGIN),
            (sender,message,sourceOrigin,isMainFrame,reply)->{
                if(sender!=owner||!isMainFrame||sourceOrigin==null||
                   !"https".equals(sourceOrigin.getScheme())||!"adminerva-org.github.io".equals(sourceOrigin.getHost())||
                   (sourceOrigin.getPort()!=-1&&sourceOrigin.getPort()!=443)||
                   generation!=attempt||owner!=view||!active||!foreground||sessionLocked||
                   grant==null||!grant.isConfirmed()||!grant.allowsWorkspace(owner.getUrl()))return;
                final long epoch=documentEpoch;
                String raw=message.getData();
                if(raw==null||raw.length()>20000)return;
                try{
                    JSONObject request=new JSONObject(raw);
                    String id=request.optString("id"),action=request.optString("action");
                    if(!id.matches("[0-9]{1,12}")||!uid.equals(request.optString("uid")))return;
                    String path=Uri.parse(owner.getUrl()).getEncodedPath();
                    boolean settings=(PREFIX+"settings.html").equals(path)||(PREFIX+"student-settings.html").equals(path)||(PREFIX+"school-student-settings.html").equals(path);
                    java.util.function.Consumer<String> respond=state->{
                        if(generation!=attempt||documentEpoch!=epoch||owner!=view)return;
                        try{reply.postMessage(new JSONObject().put("id",id).put("state",state).toString());}catch(Exception ignored){}
                    };
                    if("status".equals(action)&&settings){respond.accept(NativePushSession.status(activity,uid));return;}
                    String bearer=request.optString("bearer","");
                    if("enable".equals(action)&&settings&&!zipPending&&!backPending){
                        NativePushSession.register(activity,uid,bearer,()->generation==attempt&&documentEpoch==epoch,respond);
                    }else if("disable".equals(action)){
                        NativePushSession.disable(activity.getApplicationContext(),uid,bearer,respond);
                    }
                }catch(Exception ignored){}
            });
    }
    private void attachStudioZipPicker(WebView owner, long attempt) {
        WebViewCompat.addWebMessageListener(owner, "AdminervaStudioFileTransport", Collections.singleton(ORIGIN),
            (sender, message, sourceOrigin, isMainFrame, reply) -> {
                if (sender != owner || !isMainFrame || sourceOrigin == null
                    || !"https".equals(sourceOrigin.getScheme()) || !"adminerva-org.github.io".equals(sourceOrigin.getHost())
                    || (sourceOrigin.getPort() != -1 && sourceOrigin.getPort() != 443)) return;
                String raw = message.getData();
                if (raw == null || raw.length() > 4000200) return;
                if (raw.startsWith("save:") || raw.startsWith("write:") || raw.startsWith("cancel:")) {
                    handleZipSave(owner, attempt, raw, reply); return;
                }
                if (raw.matches("capture-admission:[0-9]{1,12}")) {
                    captureAdmissionPhoto(owner, attempt, raw.substring(18), reply); return;
                }
                if (raw.matches("pick-admission:[0-9]{1,12}")) {
                    pickAdmissionDocument(owner, attempt, raw.substring(15), reply); return;
                }
                if (!raw.matches("pick:[0-9]{1,12}")) return;
                String id = raw.substring(5);
                final long epoch = documentEpoch;
                if (!foreground || sessionLocked || !studioZipContext(owner, attempt, epoch) || zipPending
                    || !(activity instanceof MainActivity)) {
                    replyZip(reply, id, "unavailable", null); return;
                }
                final long request = ++zipRequest;
                zipPending = true;
                boolean opened = ((MainActivity) activity).pickStudioZip(uri -> {
                    if (request != zipRequest || generation != attempt) return;
                    if (!studioZipContext(owner, attempt, epoch) || uri == null || !"content".equals(uri.getScheme())) {
                        zipPending = false;
                        if (studioZipContext(owner, attempt, epoch)) replyZip(reply, id, uri == null ? "canceled" : "unavailable", null);
                        return;
                    }
                    fileReader.execute(() -> {
                        String encoded = readZip(uri);
                        ui.post(() -> {
                            if (request != zipRequest || generation != attempt) return;
                            zipPending = false;
                            if (studioZipContext(owner, attempt, epoch))
                                replyZip(reply, id, encoded == null ? "invalid" : "selected", encoded);
                        });
                    });
                });
                if (!opened) { zipPending = false; replyZip(reply, id, "unavailable", null); }
            });
    }
    // Save As has two phases: select a destination, then commit bytes after the
    // web workspace rechecks its current school/project. Never accept a URI from JS.
    private void clearZipDestination() {
        if (zipSaveExpiry != null) ui.removeCallbacks(zipSaveExpiry);
        zipSaveExpiry = null;
        if (zipSaveId != null) { zipPending = false; ++zipRequest; }
        zipSaveId = null; zipSaveDestination = null; zipSaveFormat = null;
    }
    private void handleZipSave(WebView owner, long attempt, String raw, androidx.webkit.JavaScriptReplyProxy reply) {
        String[] parts = raw.split(":", 3);
        if (parts.length < 2 || !parts[1].matches("[0-9]{1,12}")) return;
        String action = parts[0], id = parts[1];
        long epoch = documentEpoch;
        if ("cancel".equals(action)) {
            if (saveContext(owner, attempt, epoch) && id.equals(zipSaveId)) clearZipDestination();
            replyZip(reply, id, "canceled", null); return;
        }
        if (!saveContext(owner, attempt, epoch) || parts.length != 3) {
            replyZip(reply, id, "unavailable", null); return;
        }
        if ("save".equals(action)) {
            final String format = allowedSaveFormat(owner, attempt, epoch, parts[2]);
            if (!foreground || sessionLocked || zipPending || !(activity instanceof MainActivity) || format == null) {
                replyZip(reply, id, "unavailable", null); return;
            }
            final long request = ++zipRequest;
            zipPending = true; zipSaveId = id; zipSaveEpoch = epoch; zipSaveFormat = format;
            zipSaveExpiry = () -> { if (request == zipRequest && id.equals(zipSaveId)) clearZipDestination(); };
            ui.postDelayed(zipSaveExpiry, 120000);
            java.util.function.Consumer<Uri> chosen = uri -> {
                if (request != zipRequest || generation != attempt || !id.equals(zipSaveId)) return;
                if (!saveContext(owner, attempt, epoch) || uri == null || !"content".equals(uri.getScheme())) {
                    clearZipDestination();
                    if (saveContext(owner, attempt, epoch)) replyZip(reply, id, uri == null ? "canceled" : "unavailable", null);
                    return;
                }
                zipSaveDestination = uri;
                replyZip(reply, id, "ready", null);
            };
            boolean opened = "zip".equals(format)
                ? ((MainActivity) activity).saveStudioZip(parts[2], chosen)
                : ((MainActivity) activity).saveSchoolDocument(parts[2], format, chosen);
            if (!opened) { clearZipDestination(); replyZip(reply, id, "unavailable", null); }
            return;
        }
        if (!"write".equals(action) || !id.equals(zipSaveId) || zipSaveDestination == null || zipSaveEpoch != epoch) {
            replyZip(reply, id, "unavailable", null); return;
        }
        final Uri destination = zipSaveDestination;
        final long request = zipRequest;
        final String encoded = parts[2];
        final String format = zipSaveFormat;
        // Consume this destination before queuing I/O. A repeated write cannot reuse it.
        if (zipSaveExpiry != null) ui.removeCallbacks(zipSaveExpiry);
        zipSaveExpiry = null; zipSaveFormat = null; zipSaveId = null; zipSaveDestination = null;
        fileReader.execute(() -> {
            String state = writeZip(destination, encoded, format, attempt, epoch, request);
            ui.post(() -> {
                if (request != zipRequest || generation != attempt) return;
                zipPending = false;
                if (saveContext(owner, attempt, epoch)) {
                    replyZip(reply, id, state, null);
                    if ("saved".equals(state) && foreground) notifyUnavailable("Document saved to the selected location.");
                }
            });
        });
    }
    private boolean zipWriteCurrent(long attempt, long epoch, long request) {
        return generation == attempt && documentEpoch == epoch && zipRequest == request;
    }
    private String writeZip(Uri destination, String encoded, String format, long attempt, long epoch, long request) {
        if (encoded.isEmpty() || encoded.length() > 4000000 || encoded.length() % 4 != 0
            || !encoded.matches("[A-Za-z0-9+/]+={0,2}")) return "invalid";
        try {
            byte[] data = android.util.Base64.decode(encoded, android.util.Base64.NO_WRAP);
            if (data.length > MAX_ZIP_BYTES || !documentSignature(data, format)) return "invalid";
            if (!zipWriteCurrent(attempt, epoch, request)) return "unavailable";
            try (java.io.OutputStream output = activity.getContentResolver().openOutputStream(destination, "wt")) {
                if (output == null) return "unavailable";
                for (int offset = 0; offset < data.length; offset += 8192) {
                    if (!zipWriteCurrent(attempt, epoch, request)) return "unavailable";
                    output.write(data, offset, Math.min(8192, data.length - offset));
                }
                output.flush();
            }
            return zipWriteCurrent(attempt, epoch, request) ? "saved" : "unavailable";
        } catch (Exception failure) { return "unavailable"; }
    }
    private static boolean documentSignature(byte[] data, String format) {
        if ("zip".equals(format) || "xlsx".equals(format)) return zipSignature(data);
        if ("pdf".equals(format)) return data.length >= 5 && data[0] == 37 && data[1] == 80 && data[2] == 68 && data[3] == 70 && data[4] == 45;
        if ("jpg".equals(format)) return data.length >= 3 && (data[0] & 255) == 255 && (data[1] & 255) == 216 && (data[2] & 255) == 255;
        if ("png".equals(format)) return data.length >= 8 && (data[0] & 255) == 137 && data[1] == 80 && data[2] == 78 && data[3] == 71 && data[4] == 13 && data[5] == 10 && data[6] == 26 && data[7] == 10;
        if (!"csv".equals(format) || data.length == 0) return false;
        try {
            java.nio.CharBuffer text = StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(data));
            for (int i = 0; i < text.length(); i++) {
                char c = text.charAt(i);
                if (c < 32 && c != 9 && c != 10 && c != 13) return false;
            }
            return true;
        } catch (java.nio.charset.CharacterCodingException invalid) { return false; }
    }
    private static boolean zipSignature(byte[] data) {
        if (data.length < 4 || data[0] != 80 || data[1] != 75) return false;
        return (data[2] == 3 && data[3] == 4) || (data[2] == 5 && data[3] == 6);
    }
    private void pickAdmissionDocument(WebView owner, long attempt, String id, androidx.webkit.JavaScriptReplyProxy reply) {
        final long epoch = documentEpoch;
        if (!foreground || sessionLocked || !admissionPickContext(owner, attempt, epoch) || zipPending || !(activity instanceof MainActivity)) {
            replyZip(reply, id, "unavailable", null); return;
        }
        final long request = ++zipRequest;
        zipPending = true;
        // Expire the response even if the provider hangs. The activity retains
        // its single outstanding picker until the OS returns.
        final Runnable expiry = () -> {
            if (request != zipRequest || generation != attempt) return;
            ++zipRequest; zipPending = false;
            if (admissionPickContext(owner, attempt, epoch)) replyZip(reply, id, "unavailable", null);
        };
        ui.postDelayed(expiry, 120000);
        boolean opened = ((MainActivity) activity).pickAdmissionDocument(uri -> {
            if (request != zipRequest || generation != attempt) return;
            if (!admissionPickContext(owner, attempt, epoch) || uri == null || !"content".equals(uri.getScheme())) {
                ui.removeCallbacks(expiry); zipPending = false;
                if (admissionPickContext(owner, attempt, epoch)) replyZip(reply, id, uri == null ? "canceled" : "invalid", null);
                return;
            }
            fileReader.execute(() -> {
                String encoded = readAdmissionDocument(uri, attempt, epoch, request);
                ui.post(() -> {
                    if (request != zipRequest || generation != attempt) return;
                    ui.removeCallbacks(expiry); zipPending = false;
                    if (admissionPickContext(owner, attempt, epoch))
                        replyZip(reply, id, encoded == null ? "invalid" : "selected", encoded);
                });
            });
        });
        if (!opened) { ui.removeCallbacks(expiry); zipPending = false; replyZip(reply, id, "unavailable", null); }
    }
    private void captureAdmissionPhoto(WebView owner, long attempt, String id, androidx.webkit.JavaScriptReplyProxy reply) {
        final long epoch = documentEpoch;
        if (!foreground || sessionLocked || !admissionPickContext(owner, attempt, epoch) || zipPending || !(activity instanceof MainActivity)) {
            replyZip(reply, id, "unavailable", null); return;
        }
        final long request = ++zipRequest;
        zipPending = true;
        final Runnable expiry = () -> {
            if (request != zipRequest || generation != attempt) return;
            ++zipRequest; zipPending = false;
            if (admissionPickContext(owner, attempt, epoch)) replyZip(reply, id, "unavailable", null);
        };
        ui.postDelayed(expiry, 120000);
        boolean opened = ((MainActivity)activity).captureAdmissionPhoto(file -> {
            if (!zipWriteCurrent(attempt, epoch, request)) {
                if (file != null) file.delete();
                if (generation == attempt && zipRequest == request) { ui.removeCallbacks(expiry); zipPending = false; }
                return;
            }
            if (file == null || !admissionPickContext(owner, attempt, epoch)) {
                if (file != null) file.delete();
                ui.removeCallbacks(expiry); zipPending = false;
                if (admissionPickContext(owner, attempt, epoch)) replyZip(reply, id, file == null ? "canceled" : "unavailable", null);
                return;
            }
            try {
                fileReader.execute(() -> {
                    String encoded;
                    try { encoded = normalizeAdmissionPhoto(file, attempt, epoch, request); }
                    finally { file.delete(); }
                    ui.post(() -> {
                        if (generation != attempt || zipRequest != request) return;
                        ui.removeCallbacks(expiry); zipPending = false;
                        if (admissionPickContext(owner, attempt, epoch))
                            replyZip(reply, id, encoded == null ? "invalid" : "selected", encoded);
                    });
                });
            } catch (Exception failure) {
                file.delete(); ui.removeCallbacks(expiry); zipPending = false;
                if (admissionPickContext(owner, attempt, epoch)) replyZip(reply, id, "unavailable", null);
            }
        });
        if (!opened) { ui.removeCallbacks(expiry); zipPending = false; replyZip(reply, id, "unavailable", null); }
    }
    private String normalizeAdmissionPhoto(java.io.File file, long attempt, long epoch, long request) {
        if (!zipWriteCurrent(attempt, epoch, request) || file.length() <= 0 || file.length() > 32L * 1024 * 1024) return null;
        android.graphics.Bitmap bitmap = null, rotated = null, scaled = null;
        try {
            android.graphics.BitmapFactory.Options options = new android.graphics.BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            android.graphics.BitmapFactory.decodeFile(file.getPath(), options);
            if (options.outWidth <= 0 || options.outHeight <= 0 || !"image/jpeg".equals(options.outMimeType)) return null;
            options.inSampleSize = 1;
            while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize > 3600) options.inSampleSize *= 2;
            options.inJustDecodeBounds = false;
            bitmap = android.graphics.BitmapFactory.decodeFile(file.getPath(), options);
            if (bitmap == null || !zipWriteCurrent(attempt, epoch, request)) return null;
            android.media.ExifInterface exif = new android.media.ExifInterface(file.getPath());
            int orientation = exif.getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, android.media.ExifInterface.ORIENTATION_NORMAL);
            android.graphics.Matrix matrix = new android.graphics.Matrix();
            switch (orientation) {
                case 2: matrix.setScale(-1, 1); break;
                case 3: matrix.setRotate(180); break;
                case 4: matrix.setScale(1, -1); break;
                case 5: matrix.setRotate(90); matrix.postScale(-1, 1); break;
                case 6: matrix.setRotate(90); break;
                case 7: matrix.setRotate(-90); matrix.postScale(-1, 1); break;
                case 8: matrix.setRotate(-90); break;
                default: break;
            }
            rotated = android.graphics.Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
            float factor = Math.min(1f, 1800f / Math.max(rotated.getWidth(), rotated.getHeight()));
            scaled = android.graphics.Bitmap.createScaledBitmap(rotated, Math.max(1, Math.round(rotated.getWidth()*factor)), Math.max(1, Math.round(rotated.getHeight()*factor)), true);
            for (int quality : new int[]{85,65,45}) {
                if (!zipWriteCurrent(attempt, epoch, request)) return null;
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (!scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, quality, bytes)) return null;
                byte[] data = bytes.toByteArray();
                if (data.length <= 2 * 1024 * 1024 && documentSignature(data, "jpg"))
                    return android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP);
            }
            return null;
        } catch (Exception | OutOfMemoryError failure) { return null; }
        finally {
            if (scaled != null && scaled != rotated && scaled != bitmap) scaled.recycle();
            if (rotated != null && rotated != bitmap) rotated.recycle();
            if (bitmap != null) bitmap.recycle();
        }
    }
    private String readAdmissionDocument(Uri uri, long attempt, long epoch, long request) {
        final int max = 2 * 1024 * 1024;
        if (!zipWriteCurrent(attempt, epoch, request)) return null;
        try (InputStream input = activity.getContentResolver().openInputStream(uri);
             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            if (input == null) return null;
            byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) {
                if (!zipWriteCurrent(attempt, epoch, request) || count == 0 || bytes.size() + count > max) return null;
                bytes.write(buffer, 0, count);
            }
            byte[] data = bytes.toByteArray();
            if (!documentSignature(data, "pdf") && !documentSignature(data, "jpg") && !documentSignature(data, "png")) return null;
            return zipWriteCurrent(attempt, epoch, request) ? android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP) : null;
        } catch (Exception failure) { return null; }
    }
    private String readZip(Uri uri) {
        try (InputStream input = activity.getContentResolver().openInputStream(uri);
             ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            if (input == null) return null;
            byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) {
                if (count == 0 || bytes.size() + count > MAX_ZIP_BYTES) return null;
                bytes.write(buffer, 0, count);
            }
            byte[] data = bytes.toByteArray();
            if (!zipSignature(data)) return null;
            return android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP);
        } catch (Exception failure) { return null; }
    }
    private static void replyZip(androidx.webkit.JavaScriptReplyProxy reply, String id, String state, String data) {
        try {
            JSONObject result = new JSONObject();
            result.put("id", id); result.put("state", state);
            if (data != null) result.put("base64", data);
            reply.postMessage(result.toString());
        } catch (Exception staleDocument) { /* Never log file contents or identifiers. */ }
    }
    private static boolean isLogin(String address) {
        Uri u = Uri.parse(address);
        return "https".equals(u.getScheme()) && "adminerva-org.github.io".equals(u.getHost())
            && (u.getPort() == -1 || u.getPort() == 443) && (PREFIX+"login.html").equals(u.getPath());
    }
    private static void resolve(PluginCall call, String state, boolean admitted) {
        JSObject result = new JSObject(); result.put("state", state);
        if (admitted) result.put("admitted", true);
        call.resolve(result);
    }
    void cancelAdmission(PluginCall call) {
        // Guest cancellation never destroys an already visible school workspace.
        if (active) { call.reject("Sign out of the school workspace first"); return; }
        close("unavailable");
        if (locked) { call.reject("Workspace cleanup incomplete"); return; }
        JSObject result = new JSObject(); result.put("closed", true); call.resolve(result);
    }
    void close(String state) { close(state, "session-ended"); }
    private void close(String state, String reason) {
        ++generation;
        passwordAttempt = false;
        finishPasswordProgress();
        persistentAttempt=false;
        if(persistentBiometric!=null){android.os.CancellationSignal old=persistentBiometric;persistentBiometric=null;old.cancel();}
        if(pendingDeviceKey!=null){NativeDeviceKey.removeKey(pendingDeviceKey.id);pendingDeviceKey=null;}
        pendingDeviceUid=null;pendingDeviceExpiry=0;
        protectSession = false; sessionLocked = false; backgroundSince = -1L;
        if (resumeBiometric != null) { android.os.CancellationSignal old = resumeBiometric; resumeBiometric = null; old.cancel(); }
        if (resumeCloseDialog != null) { android.app.AlertDialog old = resumeCloseDialog; resumeCloseDialog = null; old.dismiss(); }
        if (resumeLockDialog != null) { android.app.AlertDialog old = resumeLockDialog; resumeLockDialog = null; old.dismiss(); }
        if (passwordDialog != null) { android.app.AlertDialog old = passwordDialog; passwordDialog = null; old.dismiss(); }
        ++zipRequest; zipPending = false; backPending = false;
        clearZipDestination();
        MobileUnreadBadge.clear(activity);
        if (deadline != null) ui.removeCallbacks(deadline);
        deadline = null;
        boolean wasActive = active; active = false;
        if (grant != null) grant.invalidate(); grant = null;
        WebView old = view; view = null;
        if (old != null) {
            try {
                old.setVisibility(View.INVISIBLE);
                if (old.getParent() instanceof ViewGroup) ((ViewGroup)old.getParent()).removeView(old);
                // A terminated WebView renderer must be removed and destroyed, not reused.
                if (!"recovery-required".equals(reason)) old.stopLoading();
                old.destroy();
            } catch (Exception failure) { locked = true; }
        }
        if (dialog != null) {
            try { dialog.dismiss(); } catch (Exception failure) { locked = true; }
            dialog = null;
        }
        PluginCall call = pending; pending = null;
        if (call != null) {
            if (locked) call.reject("Workspace cleanup incomplete");
            else resolve(call,state,false);
        }
        if (wasActive || locked) onEnded.accept(locked ? "cleanup-failed" : reason);
    }
    void dispose() { disposed = true; close("unavailable"); network.shutdown(); fileReader.shutdownNow(); }
}
