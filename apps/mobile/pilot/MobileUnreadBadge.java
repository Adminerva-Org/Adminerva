package io.adminerva.mobilepilot;
import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;

/** Count-only local launcher indicator. No FCM token, school content or push delivery. */
final class MobileUnreadBadge {
    private static final String CHANNEL="adminerva_unread_indicator";
    private static final int ID=39101;
    private static int lastCount=-1;
    private static long lastPost=0;
    static boolean supported(){return SchoolPilotBuild.ENABLED && Build.VERSION.SDK_INT>=26;}
    static void clear(Context context){
        if(!SchoolPilotBuild.ENABLED)return;
        lastCount=-1;lastPost=0;
        try{context.getSystemService(NotificationManager.class).cancel(ID);}catch(Exception ignored){}
    }
    static boolean set(Context context,int count){
        if(!supported()||count<0||count>99)return false;
        if(count==0){clear(context);return true;}
        try{
            NotificationManager manager=context.getSystemService(NotificationManager.class);
            if(!manager.areNotificationsEnabled()||
               (Build.VERSION.SDK_INT>=33&&context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED))return false;
            long now=android.os.SystemClock.elapsedRealtime();
            if(count==lastCount&&now-lastPost<45000)return true;
            NotificationChannel channel=new NotificationChannel(CHANNEL,"Unread indicator",NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Generic unread notification indicator during a school session");
            channel.setShowBadge(true);channel.setSound(null,null);channel.enableVibration(false);
            manager.createNotificationChannel(channel);
            if(manager.getNotificationChannel(CHANNEL).getImportance()==NotificationManager.IMPORTANCE_NONE)return false;
            Notification notification=new Notification.Builder(context,CHANNEL)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("Adminerva").setContentText("Unread notifications")
                .setNumber(count).setVisibility(Notification.VISIBILITY_SECRET)
                .setLocalOnly(true).setOnlyAlertOnce(true).setShowWhen(false)
                .setTimeoutAfter(120000).build();
            manager.notify(ID,notification);lastCount=count;lastPost=now;return true;
        }catch(Exception error){return false;}
    }
    static boolean request(Activity activity){
        if(!supported())return false;
        try{
            if(Build.VERSION.SDK_INT>=33&&activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
                activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},39102);
            }else{
                activity.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,activity.getPackageName()));
            }
            return true;
        }catch(Exception error){return false;}
    }
}
