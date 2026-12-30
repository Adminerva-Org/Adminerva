package io.adminerva.mobilepilot;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;

/** Non-exportable Android Keystore signing key. No Firebase credentials,
 * password, biometric templates or refresh tokens in persistent storage. */
final class NativeDeviceKey {
    private static final String PREFIX="adminerva.device.resume.v1.";
    private static final String PREFS="adminerva_device_resume_v1";
    private static final int FLAGS=Base64.URL_SAFE|Base64.NO_PADDING|Base64.NO_WRAP;
    private static final long MAX_LIFE=7L*24*60*60*1000;
    static final class Enrollment {
        final String id, publicKey;
        Enrollment(String id,String publicKey){this.id=id;this.publicKey=publicKey;}
    }
    static final class Saved {
        final String id, uid;
        final long expiresAt;
        Saved(String id,String uid,long expiresAt){this.id=id;this.uid=uid;this.expiresAt=expiresAt;}
    }
    private static SharedPreferences prefs(Context context){return context.getSharedPreferences(PREFS,Context.MODE_PRIVATE);}
    private static KeyStore store() throws Exception{
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);return store;
    }
    private static boolean validId(String id){return id!=null&&id.matches("[A-Za-z0-9_-]{43}");}
    static boolean supported(Context context){
        return SchoolPilotBuild.ENABLED&&android.os.Build.VERSION.SDK_INT>=30;
    }
    static Enrollment create(Context context) throws Exception{
        if(!supported(context))throw new IllegalStateException("Device key unavailable");
        byte[] random=new byte[32];new SecureRandom().nextBytes(random);
        String id=Base64.encodeToString(random,FLAGS),alias=PREFIX+id;
        try{
            KeyPairGenerator generator=KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(0,KeyProperties.AUTH_BIOMETRIC_STRONG)
                .setInvalidatedByBiometricEnrollment(true).build());
            KeyPair key=generator.generateKeyPair();
            return new Enrollment(id,Base64.encodeToString(key.getPublic().getEncoded(),FLAGS));
        }catch(Exception error){removeKey(id);throw error;}
    }
    static synchronized Saved saved(Context context){
        try{
            SharedPreferences p=prefs(context);
            String id=p.getString("id",""),uid=p.getString("uid","");
            long expiry=p.getLong("expiry",0);
            if(!validId(id)||uid==null||uid.isEmpty()||uid.length()>128||
               expiry<=System.currentTimeMillis()||!store().containsAlias(PREFIX+id))return null;
            return new Saved(id,uid,expiry);
        }catch(Exception failure){return null;}
    }
    static synchronized boolean remember(Context context,Enrollment enrollment,String uid,long expiry){
        if(enrollment==null||!validId(enrollment.id)||uid==null||uid.isEmpty()||uid.length()>128||
           expiry<=System.currentTimeMillis()||expiry>System.currentTimeMillis()+MAX_LIFE+60000)return false;
        SharedPreferences p=prefs(context);String previous=p.getString("id","");
        if(!p.edit().putString("id",enrollment.id).putString("uid",uid).putLong("expiry",expiry).commit())return false;
        if(!enrollment.id.equals(previous))removeKey(previous);
        return true;
    }
    static Signature signer(Saved saved) throws Exception{
        if(saved==null||!validId(saved.id)||saved.expiresAt<=System.currentTimeMillis())
            throw new IllegalStateException("Device credential expired");
        PrivateKey key=(PrivateKey)store().getKey(PREFIX+saved.id,null);
        if(key==null)throw new IllegalStateException("Device key unavailable");
        Signature signer=Signature.getInstance("SHA256withECDSA");signer.initSign(key);return signer;
    }
    static String sign(Signature authenticated,Saved saved,String nonce) throws Exception{
        if(authenticated==null||saved==null||!validId(saved.id)||!validId(nonce))
            throw new IllegalArgumentException("Invalid biometric challenge");
        authenticated.update(("adminerva-native-resume-v1:"+saved.id+":"+nonce).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        return Base64.encodeToString(authenticated.sign(),FLAGS);
    }
    static void removeKey(String id){
        if(validId(id))try{store().deleteEntry(PREFIX+id);}catch(Exception ignored){}
    }
    static synchronized void forget(Context context){
        SharedPreferences p=prefs(context);String id=p.getString("id","");
        // Remove the actual key as well as the nonsecret lookup metadata.
        removeKey(id);p.edit().clear().commit();
    }
    static synchronized void forgetOtherAccount(Context context,String uid){
        String prior=prefs(context).getString("uid","");
        if(!prior.isEmpty()&&!prior.equals(uid))forget(context);
    }
}
