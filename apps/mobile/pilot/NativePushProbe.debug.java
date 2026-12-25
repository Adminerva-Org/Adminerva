package io.adminerva.mobilepilot;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/** Debug school build only. An explicit, unbound SDK connection test, not a
 * school account registration. Never return, persist or log the token.
 * A cleanup marker survives interruption; no automatic token acquisition. */
final class NativePushProbe {
    private static final AtomicBoolean BUSY = new AtomicBoolean(false);
    private static final String PREFS = "adminerva_native_push_probe_v1", PENDING = "cleanup_pending";
    static boolean supported(Activity activity) {
        return SchoolPilotBuild.ENABLED && "io.adminerva.mobile.schoolpilot".equals(activity.getPackageName());
    }
    static boolean busy() { return BUSY.get(); }

    static void start(Activity activity, Consumer<String> reply) {
        if (!supported(activity) || activity.isFinishing() || activity.isDestroyed() ||
            !BUSY.compareAndSet(false, true)) { reply.accept("unavailable"); return; }
        final Context context = activity.getApplicationContext();
        final SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        final boolean cleanupOnly = prefs.getBoolean(PENDING, false);
        final AtomicBoolean answered = new AtomicBoolean(false), finished = new AtomicBoolean(false), launched = new AtomicBoolean(false);
        final Handler ui = new Handler(Looper.getMainLooper());
        final Consumer<String> answer = state -> {
            if (answered.compareAndSet(false, true)) reply.accept(state);
        };
        final Consumer<String> finish = state -> {
            if (finished.compareAndSet(false, true)) { BUSY.set(false); answer.accept(state); }
        };
        final Runnable timeout = () -> answer.accept("cleanup-pending");
        final Runnable run = () -> {
            if (activity.isFinishing() || activity.isDestroyed()) { finish.accept("canceled"); return; }
            launched.set(true);
            // The app must remain opt-in even on subsequent starts. The
            // manifest prevents automatic registration before this code runs.
            try {
                FirebaseOptions options = new FirebaseOptions.Builder()
                    .setApplicationId(SchoolPilotBuild.FIREBASE_APP_ID)
                    .setApiKey(SchoolPilotBuild.FIREBASE_API_KEY)
                    .setProjectId(SchoolPilotBuild.FIREBASE_PROJECT_ID)
                    .setGcmSenderId(SchoolPilotBuild.FIREBASE_SENDER_ID)
                    .setStorageBucket(SchoolPilotBuild.FIREBASE_BUCKET).build();
                FirebaseApp app;
                try { app = FirebaseApp.getInstance(); }
                catch (IllegalStateException missing) { app = FirebaseApp.initializeApp(context, options); }
                if (!options.equals(app.getOptions())) { finish.accept("configuration-error"); return; }
                FirebaseMessaging messaging = FirebaseMessaging.getInstance();
                messaging.setAutoInitEnabled(false);
                messaging.setDeliveryMetricsExportToBigQuery(false);
                messaging.setNotificationDelegationEnabled(false);
                // Record cleanup intent before asking FCM to generate a token.
                // No identifier, token, account or school data goes into prefs.
                if (!prefs.edit().putBoolean(PENDING, true).commit()) { finish.accept("unavailable"); return; }
                ui.postDelayed(timeout, 30000);
                Consumer<Boolean> cleanup = acquired -> {
                    try {
                        messaging.deleteToken().addOnCompleteListener(task -> {
                            ui.removeCallbacks(timeout);
                            boolean cleared = task.isSuccessful() && prefs.edit().remove(PENDING).commit();
                            finish.accept(!cleared ? "cleanup-pending" : cleanupOnly ? "cleaned" : acquired ? "passed" : "unavailable");
                        });
                    } catch (Exception failure) {
                        ui.removeCallbacks(timeout); finish.accept("cleanup-pending");
                    }
                };
                if (cleanupOnly) { cleanup.accept(false); return; }
                try {
                    messaging.getToken().addOnCompleteListener(task -> {
                        boolean acquired = task.isSuccessful() && task.getResult() != null && !task.getResult().isEmpty();
                        cleanup.accept(acquired);
                    });
                } catch (Exception failure) { cleanup.accept(false); }
            } catch (Exception failure) {
                ui.removeCallbacks(timeout);
                finish.accept(prefs.getBoolean(PENDING, false) ? "cleanup-pending" : "unavailable");
            }
        };
        try {
            if (!cleanupOnly) {
                NotificationManager manager = context.getSystemService(NotificationManager.class);
                if (manager == null || !manager.areNotificationsEnabled()) {
                    finish.accept("permission-required"); return;
                }
            }
            AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle(cleanupOnly ? "Clean up notification test" : "Test Android notification connection")
                .setMessage(cleanupOnly
                    ? "Remove the unfinished development test registration from Firebase. No school account is connected."
                    : "This development test contacts Firebase Cloud Messaging and temporarily creates a device registration. Adminerva will remove it after the test. No school account, messages or private records are sent. Firebase may retain an installation identifier.")
                .setNegativeButton("Cancel", (d,w) -> finish.accept("canceled"))
                .setPositiveButton(cleanupOnly ? "Clean up" : "Run test", (d,w) -> run.run())
                .create();
            dialog.setOnCancelListener(d -> finish.accept("canceled"));
            dialog.setOnDismissListener(d -> { if (!launched.get()) finish.accept("canceled"); });
            dialog.show();
        } catch (Exception failure) { finish.accept("unavailable"); }
    }
}
