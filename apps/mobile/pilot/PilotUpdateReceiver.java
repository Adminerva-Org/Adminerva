package io.adminerva.mobilepilot;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;
import java.lang.ref.WeakReference;

/** Explicit non-exported callback; no external broadcast may approve an update. */
public final class PilotUpdateReceiver extends BroadcastReceiver {
    private static WeakReference<Activity> foreground=new WeakReference<>(null);
    static void resumed(Activity activity){foreground=new WeakReference<>(activity);}
    static void paused(Activity activity){if(foreground.get()==activity)foreground.clear();}
    @Override public void onReceive(Context context,Intent intent){
        if(!AndroidPilotUpdate.enabled()||!AndroidPilotUpdate.ACTION.equals(intent.getAction()))return;
        int id=intent.getIntExtra("expectedSession",-1);
        if(id<0||id!=AndroidPilotUpdate.pendingId(context)||id!=intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID,-1))return;
        int status=intent.getIntExtra(PackageInstaller.EXTRA_STATUS,PackageInstaller.STATUS_FAILURE);
        if(status==PackageInstaller.STATUS_PENDING_USER_ACTION){
            Activity activity=foreground.get();
            Intent confirmation=Build.VERSION.SDK_INT>=33?intent.getParcelableExtra(Intent.EXTRA_INTENT,Intent.class):null;
            if(activity!=null&&!activity.isFinishing()&&confirmation!=null){
                try{activity.startActivity(confirmation);return;}catch(Exception ignored){}
            }
            // Never launch an installer over a background school session.
            try{context.getPackageManager().getPackageInstaller().abandonSession(id);}catch(Exception ignored){}
            return;
        }
        // Only a terminal callback for the matching OS session releases the lock.
        AndroidPilotUpdate.prefs(context).edit().remove("session").commit();
    }
}
