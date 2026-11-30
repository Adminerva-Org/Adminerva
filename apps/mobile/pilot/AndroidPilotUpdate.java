package io.adminerva.mobilepilot;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import org.json.JSONObject;
import java.io.*;
import java.net.URL;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;

/** Native-only signed APK update. Guest receives status, not URLs or file paths.
 * All writes are confined to the OS installer and disposable private cache.
 */
final class AndroidPilotUpdate {
    static final String APP_ID = "io.adminerva.mobile.schoolpilot";
    static final String INDEX = "https://adminerva-org.github.io/Adminerva/native-android-pilot-update.json";
    static final String ACTION = "io.adminerva.mobile.schoolpilot.UPDATE_RESULT";
    private static final String PREF = "adminerva_pilot_update";
    private static final long MAX = 128L * 1024 * 1024;
    private final Activity activity;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private boolean busy;
    private volatile boolean disposed;
    AndroidPilotUpdate(Activity activity) { this.activity = activity; }
    static boolean enabled() {
        return SchoolPilotBuild.ENABLED && Build.VERSION.SDK_INT >= 33
            && !SchoolPilotBuild.UPDATE_KEY.isEmpty() && SchoolPilotBuild.PUBLISHER_SHA256.matches("[a-f0-9]{64}");
    }
    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREF, Context.MODE_PRIVATE); }
    static int pendingId(Context c) { return prefs(c).getInt("session", -1); }
    static boolean pending(Context c) {
        int id = pendingId(c);
        if (id < 0) return false;
        try {
            if (c.getPackageManager().getPackageInstaller().getSessionInfo(id) != null) return true;
            return !prefs(c).edit().remove("session").commit();
        } catch (Exception e) { return true; }
    }
    boolean blocked() { return busy || pending(activity); }
    private void finish(PluginCall call, String state) {
        busy = false;
        JSObject result = new JSObject(); result.put("state",state); call.resolve(result);
    }
    static String hex(byte[] bytes) {
        StringBuilder s = new StringBuilder();
        for (byte b: bytes) s.append(String.format(java.util.Locale.ROOT,"%02x", b & 255));
        return s.toString();
    }
    static long versionCode(String version) {
        if (version == null || !version.matches("(0|[1-9][0-9]{0,4})[.](0|[1-9][0-9]{0,1})[.](0|[1-9][0-9]{0,1})")) throw new IllegalArgumentException();
        String[] parts = version.split("[.]");
        long code = Long.parseLong(parts[0])*10000+Long.parseLong(parts[1])*100+Long.parseLong(parts[2]);
        if (code <= 0) throw new IllegalArgumentException();
        return code;
    }
    static final class Release {
        final String version, url, hash; final long code, bytes, expires;
        Release(JSONObject r) throws Exception {
            version=r.getString("version"); code=versionCode(version);
            bytes=r.getLong("bytes"); expires=r.getLong("expiresAtMs");
            long issued=r.getLong("issuedAtMs"), now=System.currentTimeMillis();
            hash=r.getString("sha256"); url=r.getString("url");
            String filename="Adminerva-School-Pilot-"+version+"-android.apk";
            if (r.getInt("schema")!=1 || !"restricted-pilot".equals(r.getString("channel"))
                || !APP_ID.equals(r.getString("appId")) || !"android".equals(r.getString("platform"))
                || !"universal".equals(r.getString("arch")) || r.getLong("versionCode")!=code
                || !filename.equals(r.getString("filename")) || !url.equals("https://github.com/Adminerva-Org/Adminerva/releases/download/android-pilot-v"+version+"/"+filename)
                || !hash.matches("[a-f0-9]{64}") || bytes<=0 || bytes>MAX || issued>now+60000
                || expires<=now || expires<=issued || expires-issued>30L*86400000) throw new IllegalArgumentException();
        }
    }
    private static HttpsURLConnection connect(String address, boolean asset) throws Exception {
        URL url=new URL(address);
        for(int i=0;i<4;i++) {
            if(!"https".equals(url.getProtocol()) || url.getUserInfo()!=null || (url.getPort()!=-1&&url.getPort()!=443))throw new IOException();
            String host=url.getHost();
            if(asset ? !("github.com".equals(host)||"release-assets.githubusercontent.com".equals(host)||"objects.githubusercontent.com".equals(host))
                     : !"adminerva-org.github.io".equals(host))throw new IOException();
            HttpsURLConnection c=(HttpsURLConnection)url.openConnection();
            c.setInstanceFollowRedirects(false); c.setConnectTimeout(10000);c.setReadTimeout(15000);
            c.setRequestProperty("Cache-Control","no-store");
            int status=c.getResponseCode();
            if(status==200)return c;
            String next=c.getHeaderField("Location"); c.disconnect();
            if(!asset || status<300 || status>=400 || next==null)throw new IOException();
            url=new URL(url,next);
        }
        throw new IOException();
    }
    private static byte[] fetchSmall(String address,int limit) throws Exception {
        HttpsURLConnection c=connect(address,false);
        try(InputStream in=c.getInputStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[1024]; int n;
            while((n=in.read(b))!=-1){if(out.size()+n>limit)throw new IOException();out.write(b,0,n);}
            return out.toByteArray();
        }finally{c.disconnect();}
    }
    private static Release fetchRelease() throws Exception {
        byte[] bytes=fetchSmall(INDEX,8192), sig=fetchSmall(INDEX+".sig",64);
        PublicKey key=KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(SchoolPilotBuild.UPDATE_KEY)));
        java.security.Signature check=java.security.Signature.getInstance("Ed25519");
        check.initVerify(key);check.update(bytes);
        if(sig.length!=64||!check.verify(sig))throw new SecurityException();
        return new Release(new JSONObject(new String(bytes,java.nio.charset.StandardCharsets.UTF_8)));
    }
    private PackageInfo installed() throws Exception {
        return activity.getPackageManager().getPackageInfo(APP_ID,PackageManager.GET_SIGNING_CERTIFICATES);
    }
    private static String signer(PackageInfo info) throws Exception {
        if(info==null||info.signingInfo==null||info.signingInfo.hasMultipleSigners())throw new SecurityException();
        Signature[] signers=info.signingInfo.getApkContentsSigners();
        if(signers==null||signers.length!=1)throw new SecurityException();
        return hex(MessageDigest.getInstance("SHA-256").digest(signers[0].toByteArray()));
    }
    void check(PluginCall call) {
        if(!enabled()||disposed){finish(call,"unsupported");return;}
        if(blocked()){JSObject result=new JSObject();result.put("state","blocked");call.resolve(result);return;}
        busy=true;
        executor.execute(()->{
            try{
                Release release=fetchRelease(); PackageInfo current=installed();
                if(!SchoolPilotBuild.PUBLISHER_SHA256.equals(signer(current)))throw new SecurityException();
                activity.runOnUiThread(()->{
                    if(disposed||activity.isFinishing()){finish(call,"unavailable");return;}
                    if(release.code<=current.getLongVersionCode()){finish(call,"current");return;}
                    new AlertDialog.Builder(activity).setTitle("Adminerva update")
                        .setMessage("Version "+release.version+" is available. Download and install using Android's installer?")
                        .setNegativeButton("Cancel",(d,w)->finish(call,"declined"))
                        .setOnCancelListener(d->finish(call,"declined"))
                        .setPositiveButton("Update",(d,w)->{
                            if(!activity.getPackageManager().canRequestPackageInstalls()){
                                try{activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+APP_ID)));finish(call,"permission-required");}
                                catch(Exception error){finish(call,"unavailable");}
                                return;
                            }
                            executor.execute(()->download(call,release));
                        }).show();
                });
            }catch(Exception error){activity.runOnUiThread(()->finish(call,"unavailable"));}
        });
    }
    private void download(PluginCall call,Release release) {
        File file=null; int id=-1; boolean committed=false;
        PackageInstaller installer=activity.getPackageManager().getPackageInstaller();
        try{
            file=File.createTempFile("pilot-update-", ".apk",activity.getCacheDir());
            HttpsURLConnection c=connect(release.url,true);
            MessageDigest digest=MessageDigest.getInstance("SHA-256");long total=0;
            try(InputStream in=c.getInputStream();FileOutputStream out=new FileOutputStream(file)){
                byte[] b=new byte[65536];int n;
                while((n=in.read(b))!=-1){total+=n;if(total>release.bytes)throw new IOException();digest.update(b,0,n);out.write(b,0,n);}
                out.getFD().sync();
            }finally{c.disconnect();}
            if(total!=release.bytes||!release.hash.equals(hex(digest.digest())))throw new SecurityException();
            PackageInfo candidate=activity.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(),PackageManager.GET_SIGNING_CERTIFICATES);
            PackageInfo current=installed();
            if(candidate==null||!APP_ID.equals(candidate.packageName)||!release.version.equals(candidate.versionName)
                ||candidate.getLongVersionCode()!=release.code||release.code<=current.getLongVersionCode()
                ||!SchoolPilotBuild.PUBLISHER_SHA256.equals(signer(candidate))||!signer(current).equals(signer(candidate))
                ||release.expires<=System.currentTimeMillis())throw new SecurityException();
            if(disposed||Thread.currentThread().isInterrupted())throw new IOException();
            PackageInstaller.SessionParams params=new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(APP_ID);params.setSize(release.bytes);
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
            id=installer.createSession(params);
            if(!prefs(activity).edit().putInt("session",id).commit())throw new IOException();
            try(PackageInstaller.Session session=installer.openSession(id);InputStream in=new FileInputStream(file)){
                try(OutputStream out=session.openWrite("base.apk",0,release.bytes)){
                    byte[] b=new byte[65536];int n;while((n=in.read(b))!=-1)out.write(b,0,n);
                    session.fsync(out);
                }
                if(disposed||Thread.currentThread().isInterrupted()||release.expires<=System.currentTimeMillis())throw new IOException();
                Intent callback=new Intent(activity,PilotUpdateReceiver.class).setAction(ACTION).putExtra("expectedSession",id);
                PendingIntent pending=PendingIntent.getBroadcast(activity,id,callback,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_MUTABLE);
                session.commit(pending.getIntentSender());committed=true;
            }
            activity.runOnUiThread(()->finish(call,"installer-pending"));
        }catch(Exception e){
            if(id>=0&&!committed)try{installer.abandonSession(id);}catch(Exception ignored){}
            activity.runOnUiThread(()->finish(call,pending(activity)?"installer-pending":"unavailable"));
        }finally{if(file!=null)file.delete();}
    }
    void cancelPending(PluginCall call){
        if(busy){JSObject r=new JSObject();r.put("state","blocked");call.resolve(r);return;}
        int id=pendingId(activity);
        if(id>=0)try{activity.getPackageManager().getPackageInstaller().abandonSession(id);}catch(Exception ignored){}
        finish(call,pending(activity)?"installer-pending":"idle");
    }
    void dispose(){disposed=true;executor.shutdownNow();}
}
