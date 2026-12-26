package io.adminerva.mobilepilot;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;

/** Debug school-pilot native token custody. No token or Firebase ID token
 * leaves native code except the explicit HTTPS request to the canonical callable.
 * Only opaque device id, account binding and local consent lease are retained.
 */
final class NativePushSession {
    private static final String PREFS="adminerva_native_push_session_v1";
    private static final String CHANNEL="adminerva_inbox_refresh";
    private static final int NOTICE=39103;
    private static final long LEASE=86400000L;
    private static final Handler UI=new Handler(Looper.getMainLooper());
    private static final ExecutorService WORK=Executors.newSingleThreadExecutor();
    private static final AtomicBoolean BUSY=new AtomicBoolean(false);
    private static final AtomicLong EPOCH=new AtomicLong();
    private static volatile ArrayBlockingQueue<String> proof;
    private static long lastAlert=0;
    private static SharedPreferences prefs(Context context){return context.getSharedPreferences(PREFS,Context.MODE_PRIVATE);}
    static boolean supported(Context context){return SchoolPilotBuild.ENABLED&&android.os.Build.VERSION.SDK_INT>=26&&"io.adminerva.mobile.schoolpilot".equals(context.getPackageName());}
    static boolean busy(){return BUSY.get();}
    static boolean probeAllowed(Context context){return !busy()&&!prefs(context).getBoolean("cleanup",false)&&!prefs(context).getBoolean("active",false);}
    private static boolean validId(String value){return value!=null&&value.matches("[a-f0-9]{40}");}
    private static boolean validUid(String value){return value!=null&&!value.isEmpty()&&value.length()<=128;}
    private static boolean validBearer(String value){return value!=null&&value.length()>=32&&value.length()<=16384&&value.matches("[A-Za-z0-9_.-]+");}
    static synchronized String status(Context context,String uid){
        SharedPreferences p=prefs(context);
        if(!uid.equals(p.getString("uid","")))return p.getBoolean("cleanup",false)?"cleanup-pending":"off";
        NotificationManager manager=context.getSystemService(NotificationManager.class);
        if(manager==null||!manager.areNotificationsEnabled())return "permission-required";
        if(p.getBoolean("active",false)&&validId(p.getString("id",""))&&p.getLong("expiry",0)>System.currentTimeMillis())return "active";
        return p.getBoolean("cleanup",false)?"cleanup-pending":"off";
    }
    private static FirebaseMessaging messaging(Context context) throws Exception{
        FirebaseOptions options=new FirebaseOptions.Builder()
            .setApplicationId(SchoolPilotBuild.FIREBASE_APP_ID).setApiKey(SchoolPilotBuild.FIREBASE_API_KEY)
            .setProjectId(SchoolPilotBuild.FIREBASE_PROJECT_ID).setGcmSenderId(SchoolPilotBuild.FIREBASE_SENDER_ID)
            .setStorageBucket(SchoolPilotBuild.FIREBASE_BUCKET).build();
        FirebaseApp app;
        try{app=FirebaseApp.getInstance();}catch(IllegalStateException missing){app=FirebaseApp.initializeApp(context,options);}
        if(!options.equals(app.getOptions()))throw new IllegalStateException("Firebase configuration mismatch");
        FirebaseMessaging service=FirebaseMessaging.getInstance();
        service.setAutoInitEnabled(false);service.setDeliveryMetricsExportToBigQuery(false);service.setNotificationDelegationEnabled(false);
        return service;
    }
    private static String tokenId(String token) throws Exception{
        byte[] digest=MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
        StringBuilder hex=new StringBuilder();
        for(int i=0;i<20;i++)hex.append(String.format(java.util.Locale.ROOT,"%02x",digest[i]&255));
        return hex.toString();
    }
    private static JSONObject request(String action,String uid,String bearer,JSONObject fields) throws Exception{
        JSONObject data=new JSONObject().put("action",action).put("clientKind","android").put("expectedUid",uid);
        if(fields!=null){java.util.Iterator<String> keys=fields.keys();while(keys.hasNext()){String key=keys.next();data.put(key,fields.get(key));}}
        HttpsURLConnection connection=(HttpsURLConnection)new URL(SchoolSessionOwner.ENDPOINT).openConnection();
        try{
            connection.setInstanceFollowRedirects(false);connection.setConnectTimeout(10000);connection.setReadTimeout(15000);
            connection.setRequestMethod("POST");connection.setDoOutput(true);connection.setRequestProperty("Content-Type","application/json");
            connection.setRequestProperty("Cache-Control","no-store");connection.setRequestProperty("Authorization","Bearer "+bearer);
            try(java.io.OutputStream output=connection.getOutputStream()){
                output.write(new JSONObject().put("data",data).toString().getBytes(StandardCharsets.UTF_8));
            }
            if(connection.getResponseCode()!=200)throw new IllegalStateException("Native push request unavailable");
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            try(InputStream input=connection.getInputStream()){
                byte[] chunk=new byte[2048];int n;
                while((n=input.read(chunk))!=-1){if(bytes.size()+n>8192)throw new IllegalStateException("Invalid response");bytes.write(chunk,0,n);}
            }
            return new JSONObject(bytes.toString("UTF-8")).getJSONObject("result");
        }finally{connection.disconnect();}
    }
    private static boolean current(long epoch,BooleanSupplier owner){return EPOCH.get()==epoch&&owner.getAsBoolean();}
    private static synchronized void clearAlert(Context context){
        try{NotificationManager m=context.getSystemService(NotificationManager.class);if(m!=null)m.cancel(NOTICE);}catch(Exception ignored){}
    }
    private static synchronized void hideLease(Context context){
        prefs(context).edit().putBoolean("active",false).commit();clearAlert(context);
    }
    private static boolean deleteRegistration(Context context,String uid,String bearer){
        SharedPreferences p=prefs(context);String oldUid=p.getString("uid",""),old=p.getString("id","");
        hideLease(context);
        if(validId(old)&&oldUid.equals(uid)&&validBearer(bearer)){
            try{request("revoke_native_push",uid,bearer,new JSONObject().put("deviceId",old));}catch(Exception ignored){}
        }
        if(!p.getBoolean("cleanup",false)&&!validId(old))return true;
        try{
            Tasks.await(messaging(context).deleteToken());
            return p.edit().clear().commit();
        }catch(Exception failure){return false;}
    }
    static void register(Activity activity,String uid,String bearer,BooleanSupplier owner,Consumer<String> reply){
        if(!supported(activity)||!validUid(uid)||!validBearer(bearer)||!owner.getAsBoolean()||
           NativePushProbe.busy()||activity.getSharedPreferences("adminerva_native_push_probe_v1",Context.MODE_PRIVATE).getBoolean("cleanup_pending",false)||
           !BUSY.compareAndSet(false,true)){reply.accept("unavailable");return;}
        final Context context=activity.getApplicationContext();
        final long epoch=EPOCH.get();
        final AtomicBoolean answered=new AtomicBoolean(false),launched=new AtomicBoolean(false);
        final Consumer<String> answer=state->{if(answered.compareAndSet(false,true))UI.post(()->reply.accept(state));};
        final Runnable cancel=()->{if(!launched.get()){BUSY.set(false);answer.accept("canceled");}};
        try{
            NotificationManager manager=context.getSystemService(NotificationManager.class);
            if(manager==null||!manager.areNotificationsEnabled()){BUSY.set(false);answer.accept("permission-required");return;}
            AlertDialog dialog=new AlertDialog.Builder(activity).setTitle("Enable background alerts?")
                .setMessage("Register this device for your current Adminerva account. Alerts are generic and expire after 24 hours unless renewed. No school record or private message is displayed.")
                .setNegativeButton("Cancel",(d,w)->cancel.run())
                .setPositiveButton("Enable",(d,w)->{
                    launched.set(true);
                    UI.postDelayed(()->answer.accept("cleanup-pending"),150000);
                    WORK.execute(()->{
                        String result="unavailable",candidate=null;
                        boolean acquired=false,committed=false;
                        try{
                            if(!current(epoch,owner))return;
                            JSONObject ready=request("native_push_status",uid,bearer,null);
                            if(!ready.optBoolean("available",false)||!ready.optBoolean("delivery",false)){result="not-enabled";return;}
                            if(!deleteRegistration(context,uid,bearer)){result="cleanup-pending";return;}
                            if(!current(epoch,owner))return;
                            if(!prefs(context).edit().putBoolean("cleanup",true).putBoolean("active",false).putString("uid",uid).commit()){
                                result="cleanup-pending";return;
                            }
                            FirebaseMessaging sdk=messaging(context);
                            String token=Tasks.await(sdk.getToken());
                            acquired=true;
                            if(!current(epoch,owner)||token==null||token.length()<=20||token.length()>4096)return;
                            String id=tokenId(token);
                            JSONObject registered=request("register_native_push",uid,bearer,new JSONObject().put("token",token).put("consent",true));
                            if(!"pending-verification".equals(registered.optString("state"))||!id.equals(registered.optString("deviceId")))return;
                            candidate=id;
                            if(!prefs(context).edit().putString("id",id).commit()||!current(epoch,owner))return;
                            ArrayBlockingQueue<String> inbox=new ArrayBlockingQueue<>(1);proof=inbox;
                            JSONObject reference=new JSONObject().put("deviceId",id);
                            if(!"proof-requested".equals(request("request_native_push_proof",uid,bearer,reference).optString("state")))return;
                            String nonce=inbox.poll(75,TimeUnit.SECONDS);proof=null;
                            if(nonce==null||!current(epoch,owner)){result="proof-timeout";return;}
                            JSONObject confirmed=request("confirm_native_push",uid,bearer,new JSONObject().put("deviceId",id).put("nonce",nonce));
                            if(!"verified-inactive".equals(confirmed.optString("state"))||!id.equals(confirmed.optString("deviceId"))||!current(epoch,owner))return;
                            JSONObject activated=request("activate_native_push",uid,bearer,reference);
                            long expires=activated.optLong("expiresAtMs",0),now=System.currentTimeMillis();
                            if(!"active".equals(activated.optString("state"))||!id.equals(activated.optString("deviceId"))||
                               expires<=now||expires>now+LEASE+60000)return;
                            synchronized(NativePushSession.class){
                                if(!current(epoch,owner))return;
                                committed=prefs(context).edit().putBoolean("active",true).putLong("expiry",expires).commit();
                            }
                            if(committed)result="active";
                        }catch(Exception failure){/* Status only; never log credentials, tokens or payload. */}
                        finally{
                            proof=null;
                            if(!committed){
                                if(candidate!=null)try{request("revoke_native_push",uid,bearer,new JSONObject().put("deviceId",candidate));}catch(Exception ignored){}
                                if(acquired||prefs(context).getBoolean("cleanup",false)){
                                    if(!deleteRegistration(context,uid,bearer))result="cleanup-pending";
                                }
                            }
                            BUSY.set(false);answer.accept(result);
                        }
                    });
                }).create();
            dialog.setOnCancelListener(d->cancel.run());dialog.setOnDismissListener(d->cancel.run());dialog.show();
        }catch(Exception failure){BUSY.set(false);answer.accept("unavailable");}
    }
    static void disable(Context context,String uid,String bearer,Consumer<String> reply){
        if(!supported(context)||!validUid(uid)||!validBearer(bearer)){reply.accept("unavailable");return;}
        synchronized(NativePushSession.class){
            if(!uid.equals(prefs(context).getString("uid",""))&&!prefs(context).getString("uid","").isEmpty()){reply.accept("off");return;}
            EPOCH.incrementAndGet();hideLease(context);
        }
        WORK.execute(()->{String result=deleteRegistration(context,uid,bearer)?"off":"cleanup-pending";UI.post(()->reply.accept(result));});
    }
    static void retire(Context context){
        if(!supported(context))return;
        synchronized(NativePushSession.class){
            EPOCH.incrementAndGet();hideLease(context);
            if(!prefs(context).getBoolean("cleanup",false))return;
        }
        WORK.execute(()->deleteRegistration(context,"",""));
    }
    static void retireOtherAccount(Context context,String uid){
        if(!supported(context))return;
        String prior=prefs(context).getString("uid","");
        if(!prior.isEmpty()&&!prior.equals(uid))retire(context);
    }
    static synchronized void tokenChanged(Context context,String token){
        if(!supported(context))return;
        try{
            SharedPreferences p=prefs(context);
            if(p.getBoolean("active",false)&&!p.getString("id","").equals(tokenId(token))){
                EPOCH.incrementAndGet();hideLease(context);
            }
        }catch(Exception failure){hideLease(context);}
    }
    static synchronized void receive(Context context,Map<String,String> data){
        if(!supported(context)||data==null||!"1".equals(data.get("protocol")))return;
        String kind=data.get("adminervaKind");
        if("device_proof".equals(kind)&&data.size()==3){
            String nonce=data.get("nonce");ArrayBlockingQueue<String> inbox=proof;
            if(inbox!=null&&nonce!=null&&nonce.matches("[A-Za-z0-9_-]{43}"))inbox.offer(nonce);
            return;
        }
        if(!"inbox_refresh".equals(kind)||data.size()!=2)return;
        SharedPreferences p=prefs(context);
        if(!p.getBoolean("active",false)||!validUid(p.getString("uid",""))||!validId(p.getString("id",""))||p.getLong("expiry",0)<=System.currentTimeMillis())return;
        long now=android.os.SystemClock.elapsedRealtime();if(lastAlert>0&&now-lastAlert<30000)return;
        try{
            NotificationManager manager=context.getSystemService(NotificationManager.class);
            if(manager==null||!manager.areNotificationsEnabled())return;
            NotificationChannel channel=new NotificationChannel(CHANNEL,"Adminerva inbox alerts",NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription("Generic notification when your authorized inbox changes");
            manager.createNotificationChannel(channel);
            Intent launch=context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
            if(launch==null)return;
            PendingIntent intent=PendingIntent.getActivity(context,39104,launch,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
            Notification alert=new Notification.Builder(context,CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("Adminerva").setContentText("Open Adminerva to check your inbox.")
                .setContentIntent(intent).setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setTimeoutAfter(3600000).build();
            manager.notify(NOTICE,alert);lastAlert=now;
        }catch(Exception ignored){}
    }
}
