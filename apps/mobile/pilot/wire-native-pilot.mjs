/** Called after npm install and cap add in the isolated pilot directory. */
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync} from "node:fs";
import {createPublicKey} from "node:crypto";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {firebaseConfig} from "../../../js/core/firebase-config.mjs";
const androidFirebase=JSON.parse(readFileSync(new URL("./firebase-android-apps.json",import.meta.url),"utf8"));
if(androidFirebase.projectId!==firebaseConfig.projectId||androidFirebase.projectNumber!==firebaseConfig.messagingSenderId||androidFirebase.storageBucket!==firebaseConfig.storageBucket)throw Error("Android Firebase project differs from canonical web project");
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(process.argv[2]||"."),kind=process.argv[3];
const cfg=JSON.parse(readFileSync(path.join(root,"capacitor.config.json"),"utf8"));
const production=cfg.appId==="io.adminerva.mobile";
const school=production||cfg.appId==="io.adminerva.mobile.schoolpilot";
const {channel}=JSON.parse(readFileSync(path.join(root,"adminerva-pilot-build.json"),"utf8"));
if((!school&&cfg.appId!=="io.adminerva.mobilepilot")||cfg.server?.url||
 (production?(channel!=="production-android"||kind!=="android"):school?channel!=="school-"+kind:channel!=="engineering"))throw Error("Not an isolated supported pilot project");
function replaceOne(source,pattern,replacement){
 if((source.match(new RegExp(pattern.source,pattern.flags.includes("g")?pattern.flags:pattern.flags+"g"))||[]).length!==1)throw Error("Unexpected native template");
 return source.replace(pattern,replacement);
}
// Same document-start adapter in both native builds; no runtime network dependency.
const adapter=readFileSync(path.join(here,"mobile-bridge-runtime.js"),"utf8");
const encoded=Buffer.from(adapter,"utf8").toString("base64");
// Capacitor's ESM core bundle is staged locally; no CDN/native bridge fallback.
copyFileSync(path.join(root,"node_modules/@capacitor/core/dist/index.js"),path.join(root,"www/capacitor-core.js"));
if(kind==="android"){
 const pkg=JSON.parse(readFileSync(path.join(root,"package.json"),"utf8"));
 const version=String(pkg.version);
 if(!/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,1})\.(0|[1-9]\d{0,1})$/.test(version))throw Error("Invalid pilot package version");
 const [major,minor,patch]=version.split(".").map(Number);
 const versionCode=major*10000+minor*100+patch;
 if(versionCode<=0)throw Error("Invalid pilot version code");
 const dir=path.join(root,"android/app/src/main/java",...cfg.appId.split("."));
 const activity=path.join(dir,"MainActivity.java");
 const source=readFileSync(activity,"utf8");
 if(!source.includes("extends BridgeActivity"))throw Error("Unexpected Android activity");
 writeFileSync(activity,"package "+cfg.appId+";\n"+`import android.os.Bundle;
import android.net.Uri;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {
 private java.util.function.Consumer<Uri> studioZipResult;
 private java.util.function.Consumer<java.io.File> cameraResult;
 private java.io.File cameraFile;
 private final ActivityResultLauncher<Uri> admissionCameraLauncher = registerForActivityResult(new ActivityResultContracts.TakePicture(), success -> {
  java.util.function.Consumer<java.io.File> callback = cameraResult; cameraResult = null;
  java.io.File file = cameraFile; cameraFile = null;
  if(file != null) {
   try { revokeUriPermission(androidx.core.content.FileProvider.getUriForFile(this, getPackageName()+".admissioncamera", file),
      android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION | android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
   catch(Exception ignored) {}
  }
  if(callback != null && Boolean.TRUE.equals(success) && file != null) callback.accept(file);
  else {
   if(file != null) file.delete();
   if(callback != null) callback.accept(null);
  }
 });
 boolean admissionCameraAvailable() {
  return SchoolPilotBuild.ENABLED && getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_ANY);
 }
 boolean captureAdmissionPhoto(java.util.function.Consumer<java.io.File> callback) {
  if(!admissionCameraAvailable() || studioZipResult != null || cameraResult != null || isFinishing() || isDestroyed()) return false;
  try {
   java.io.File directory = new java.io.File(getCacheDir(), "admission-camera-v1");
   if(!directory.isDirectory() && !directory.mkdirs()) return false;
   cameraFile = java.io.File.createTempFile("capture-", ".jpg", directory);
   Uri destination = androidx.core.content.FileProvider.getUriForFile(this, getPackageName()+".admissioncamera", cameraFile);
   cameraResult = callback;
   admissionCameraLauncher.launch(destination); return true;
  } catch(Exception failure) {
   if(cameraFile != null) cameraFile.delete();
   cameraFile = null; cameraResult = null; return false;
  }
 }
 private final ActivityResultLauncher<String> studioZipLauncher = registerForActivityResult(new ActivityResultContracts.GetContent(), uri -> {
  java.util.function.Consumer<Uri> callback = studioZipResult; studioZipResult = null;
  if(callback != null) callback.accept(uri);
 });
 private final ActivityResultLauncher<String> studioZipSaveLauncher = registerForActivityResult(new ActivityResultContracts.CreateDocument("application/zip"), uri -> {
  java.util.function.Consumer<Uri> callback = studioZipResult; studioZipResult = null;
  if(callback != null) callback.accept(uri);
 });
 private final ActivityResultLauncher<String[]> admissionDocumentLauncher = registerForActivityResult(new ActivityResultContracts.OpenDocument(), this::finishDocument);
 private final ActivityResultLauncher<String> schoolCsvLauncher = registerForActivityResult(new ActivityResultContracts.CreateDocument("text/csv"), this::finishDocument);
 private final ActivityResultLauncher<String> schoolXlsxLauncher = registerForActivityResult(new ActivityResultContracts.CreateDocument("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), this::finishDocument);
 private final ActivityResultLauncher<String> schoolPdfLauncher = registerForActivityResult(new ActivityResultContracts.CreateDocument("application/pdf"), this::finishDocument);
 private final ActivityResultLauncher<String> schoolJpegLauncher = registerForActivityResult(new ActivityResultContracts.CreateDocument("image/jpeg"), this::finishDocument);
 private final ActivityResultLauncher<String> schoolPngLauncher = registerForActivityResult(new ActivityResultContracts.CreateDocument("image/png"), this::finishDocument);
 private void finishDocument(Uri uri) {
  java.util.function.Consumer<Uri> callback = studioZipResult; studioZipResult = null;
  if(callback != null) callback.accept(uri);
 }
 @Override public void onCreate(Bundle state) {
  registerPlugin(PilotHostPlugin.class); super.onCreate(state);
  // Abandoned captures belong only to this dedicated private cache directory.
  java.io.File[] abandoned = new java.io.File(getCacheDir(), "admission-camera-v1").listFiles();
  if(abandoned != null) for(java.io.File file : abandoned) if(file.isFile() && file.getName().matches("capture-[A-Za-z0-9_-]+[.]jpg")) file.delete();
 }
 @Override public void onDestroy() {
  cameraResult = null;
  if(cameraFile != null) cameraFile.delete();
  cameraFile = null;
  super.onDestroy();
 }
 boolean pickStudioZip(java.util.function.Consumer<Uri> callback) {
  if(!SchoolPilotBuild.ENABLED || studioZipResult != null || cameraResult != null || isFinishing() || isDestroyed()) return false;
  studioZipResult = callback;
  try { studioZipLauncher.launch("application/zip"); return true; }
  catch(Exception failure) { studioZipResult = null; return false; }
 }
 boolean pickAdmissionDocument(java.util.function.Consumer<Uri> callback) {
  if(!SchoolPilotBuild.ENABLED || studioZipResult != null || cameraResult != null || isFinishing() || isDestroyed()) return false;
  studioZipResult = callback;
  try { admissionDocumentLauncher.launch(new String[]{"application/pdf","image/jpeg","image/png"}); return true; }
  catch(Exception failure) { studioZipResult = null; return false; }
 }
 boolean saveStudioZip(String name, java.util.function.Consumer<Uri> callback) {
  if(!SchoolPilotBuild.ENABLED || studioZipResult != null || cameraResult != null || isFinishing() || isDestroyed()) return false;
  studioZipResult = callback;
  try { studioZipSaveLauncher.launch(name); return true; }
  catch(Exception failure) { studioZipResult = null; return false; }
 }
 boolean saveSchoolDocument(String name, String format, java.util.function.Consumer<Uri> callback) {
  if(!SchoolPilotBuild.ENABLED || studioZipResult != null || cameraResult != null || isFinishing() || isDestroyed()) return false;
  ActivityResultLauncher<String> launcher;
  switch(format) {
   case "csv": launcher = schoolCsvLauncher; break;
   case "xlsx": launcher = schoolXlsxLauncher; break;
   case "pdf": launcher = schoolPdfLauncher; break;
   case "jpg": launcher = schoolJpegLauncher; break;
   case "png": launcher = schoolPngLauncher; break;
   default: return false;
  }
  studioZipResult = callback;
  try { launcher.launch(name); return true; }
  catch(Exception failure) { studioZipResult = null; return false; }
 }
}
`);
 for(const file of ["PilotHostPlugin.java","MobileGrantBridge.java","SchoolSessionOwner.java","AndroidPilotUpdate.java","PilotUpdateReceiver.java","MobileUnreadBadge.java","NativeDeviceKey.java"]){
  const source=readFileSync(path.join(here,file),"utf8").replace("package io.adminerva.mobilepilot;","package "+cfg.appId+";");
  writeFileSync(path.join(dir,file),source);
 }
 // Only the debug school-pilot variant can compile the FCM connection probe.
 // Release, engineering and production variants use the inert class below.
 const probeStub="package "+cfg.appId+";\nfinal class NativePushProbe { static boolean supported(android.app.Activity a){return false;} static boolean busy(){return false;} static void start(android.app.Activity a,java.util.function.Consumer<String> reply){reply.accept(\"unavailable\");} }\n";
 const pushStub="package "+cfg.appId+";\nfinal class NativePushSession { static boolean supported(android.content.Context c){return false;} static boolean busy(){return false;} static boolean probeAllowed(android.content.Context c){return true;} static String status(android.content.Context c,String u){return \"off\";} static void register(android.app.Activity a,String u,String b,java.util.function.BooleanSupplier o,java.util.function.Consumer<String> r){r.accept(\"unavailable\");} static void disable(android.content.Context c,String u,String b,java.util.function.Consumer<String> r){r.accept(\"off\");} static void retire(android.content.Context c){} static void retireOtherAccount(android.content.Context c,String u){} }\n";
 for(const variant of ["debug","release"]){
  const variantDir=path.join(root,"android/app/src",variant,"java",...cfg.appId.split("."));
  mkdirSync(variantDir,{recursive:true});
  const probe=variant==="debug"&&channel==="school-android"
   ?readFileSync(path.join(here,"NativePushProbe.debug.java"),"utf8").replace("package io.adminerva.mobilepilot;","package "+cfg.appId+";"):probeStub;
  writeFileSync(path.join(variantDir,"NativePushProbe.java"),probe);
  const actual=variant==="debug"&&channel==="school-android";
  writeFileSync(path.join(variantDir,"NativePushSession.java"),actual
   ?readFileSync(path.join(here,"NativePushSession.debug.java"),"utf8").replace("package io.adminerva.mobilepilot;","package "+cfg.appId+";"):pushStub);
  if(actual)writeFileSync(path.join(variantDir,"NativePushReceiver.java"),readFileSync(path.join(here,"NativePushReceiver.debug.java"),"utf8").replace("package io.adminerva.mobilepilot;","package "+cfg.appId+";"));
 }
 if(channel==="school-android"){
  const debugDir=path.join(root,"android/app/src/debug");
  const debugManifest=path.join(debugDir,"AndroidManifest.xml");
  const metadata='<meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" /><meta-data android:name="firebase_analytics_collection_enabled" android:value="false" /><meta-data android:name="firebase_messaging_notification_delegation_enabled" android:value="false" /><service android:name=".NativePushReceiver" android:exported="false"><intent-filter><action android:name="com.google.firebase.MESSAGING_EVENT" /></intent-filter></service>';
  let debugXml=existsSync(debugManifest)?readFileSync(debugManifest,"utf8"):'<manifest xmlns:android="http://schemas.android.com/apk/res/android"></manifest>\n';
  if(/firebase_messaging_auto_init_enabled|firebase_analytics_collection_enabled|firebase_messaging_notification_delegation_enabled/.test(debugXml))throw Error("Unexpected existing debug messaging settings");
  if(/<\/application>/.test(debugXml))debugXml=replaceOne(debugXml,/<\/application>/,metadata+"</application>");
  else if(/<application\b/.test(debugXml))throw Error("Unexpected debug application manifest template");
  else debugXml=replaceOne(debugXml,/<\/manifest>/,"<application>"+metadata+"</application></manifest>");
  writeFileSync(debugManifest,debugXml);
 }
 if(production&&(process.env.ANDROID_PILOT_UPDATE_PUBLIC_KEY||process.env.ANDROID_PILOT_CERT_SHA256))throw Error("Pilot updater is not supported in production Android");
 const key=school?process.env.ANDROID_PILOT_UPDATE_PUBLIC_KEY||"":"";
 const publisher=school?(process.env.ANDROID_PILOT_CERT_SHA256||"").replaceAll(":","").toLowerCase():"";
 let spki="";
 if(key||publisher){
  if(!school||!key||!/^[a-f0-9]{64}$/.test(publisher))throw Error("Incomplete Android update trust");
  const parsed=createPublicKey(key);
  if(parsed.asymmetricKeyType!=="ed25519")throw Error("Invalid Android update key");
  spki=parsed.export({type:"spki",format:"der"}).toString("base64");
 }
 writeFileSync(path.join(dir,"SchoolPilotBuild.java"),"package "+cfg.appId+";\nfinal class SchoolPilotBuild { static final boolean ENABLED = "+school+"; static final String VERSION = "+JSON.stringify(version)+"; static final String FIREBASE_API_KEY = "+JSON.stringify(school?androidFirebase.apiKey:"")+"; static final String FIREBASE_APP_ID = "+JSON.stringify(school?androidFirebase.clients[cfg.appId]:"")+"; static final String FIREBASE_PROJECT_ID = "+JSON.stringify(androidFirebase.projectId)+"; static final String FIREBASE_SENDER_ID = "+JSON.stringify(androidFirebase.projectNumber)+"; static final String FIREBASE_BUCKET = "+JSON.stringify(androidFirebase.storageBucket)+"; static final String UPDATE_KEY = "+JSON.stringify(spki)+"; static final String PUBLISHER_SHA256 = "+JSON.stringify(spki?publisher:"")+"; }\n");
 if(school){
  const manifest=path.join(root,"android/app/src/main/AndroidManifest.xml");
  const xml=readFileSync(manifest,"utf8");
  let permissions=xml;
  for(const name of ["android.permission.POST_NOTIFICATIONS","android.permission.USE_BIOMETRIC"]){
   if(!permissions.includes(name))permissions=replaceOne(permissions,/<\/manifest>/,'<uses-permission android:name="'+name+'" />\n</manifest>');
  }
  permissions=replaceOne(permissions,/<\/application>/,'<provider android:name=".AdmissionPhotoProvider" android:authorities="'+cfg.appId+'.admissioncamera" android:exported="false" android:grantUriPermissions="true"><meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/adminerva_admission_camera_paths" /></provider>\n</application>');
  writeFileSync(manifest,permissions);
  const xmlDir=path.join(root,"android/app/src/main/res/xml");
  mkdirSync(xmlDir,{recursive:true});
  writeFileSync(path.join(xmlDir,"adminerva_admission_camera_paths.xml"),'<paths xmlns:android="http://schemas.android.com/apk/res/android"><cache-path name="admission_camera" path="admission-camera-v1/" /></paths>\n');
  writeFileSync(path.join(dir,"AdmissionPhotoProvider.java"),"package "+cfg.appId+";\npublic final class AdmissionPhotoProvider extends androidx.core.content.FileProvider {}\n");
 }
 if(spki){
  const manifest=path.join(root,"android/app/src/main/AndroidManifest.xml");
  let xml=readFileSync(manifest,"utf8");
  xml=replaceOne(xml,/<\/application>/,'<receiver android:name=".PilotUpdateReceiver" android:exported="false" />\n    </application>');
  xml=replaceOne(xml,/<\/manifest>/,'<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n</manifest>');
  writeFileSync(manifest,xml);
 }
 writeFileSync(path.join(dir,"MobileBridgeScript.java"),'package '+cfg.appId+';\nfinal class MobileBridgeScript {\n static String make(org.json.JSONObject config) { return new String(android.util.Base64.decode("'+encoded+'", android.util.Base64.DEFAULT), java.nio.charset.StandardCharsets.UTF_8).replace("/*__NATIVE_CONFIG__*/",config.toString()); }\n}\n');
 if(school&&!androidFirebase.clients[cfg.appId])throw Error("Missing registered Firebase Android app");
 const gradle=path.join(root,"android/app/build.gradle");
 let gradleSource=replaceOne(readFileSync(gradle,"utf8"),/^dependencies\s*\{/m,'dependencies {\n    implementation "androidx.webkit:webkit:1.14.0"\n    implementation "com.google.firebase:firebase-auth:25.0.0"');
 if(channel==="school-android")gradleSource=replaceOne(gradleSource,/^dependencies\s*\{/m,'dependencies {\n    debugImplementation "com.google.firebase:firebase-messaging:25.0.1"');
 gradleSource=replaceOne(gradleSource,/versionCode\s+\d+/,"versionCode "+versionCode);
 gradleSource=replaceOne(gradleSource,/versionName\s+["'][^"']+["']/,'versionName "'+version+'"');
 writeFileSync(gradle,gradleSource);
}else if(kind==="ios"){
 const dir=path.join(root,"ios/App/App");
 const version=JSON.parse(readFileSync(path.join(root,"package.json"),"utf8")).version;
 if(!/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,1})\.(0|[1-9]\d{0,1})$/.test(version))throw Error("Invalid iOS pilot version");
 const testflight=school&&process.env.ADMINERVA_IOS_TESTFLIGHT==="true";
 const delegate=path.join(dir,"AppDelegate.swift"),storyboard=path.join(dir,"Base.lproj/Main.storyboard");
 const source=readFileSync(delegate,"utf8");
 if(!source.includes("import Capacitor")||source.includes("class PilotHostPlugin"))throw Error("Unexpected iOS delegate");
 writeFileSync(delegate,source+readFileSync(path.join(here,"PilotHostPlugin.swift"),"utf8")+readFileSync(path.join(here,"MobileGrantBridge.swift"),"utf8")+readFileSync(path.join(here,"SchoolSessionOwner.swift"),"utf8")+readFileSync(path.join(here,"MobileUnreadBadge.swift"),"utf8")+'\nprivate enum SchoolPilotBuild { static let enabled = '+school+'; static let version = '+JSON.stringify(version)+'; static let testflight = '+testflight+' }\n'+'\nprivate enum MobileBridgeScript {\n static func make(_ config: [String: String]) throws -> String {\n let data = try JSONSerialization.data(withJSONObject: config, options: [])\n guard let json = String(data: data, encoding: .utf8), let raw = Data(base64Encoded: "'+encoded+'"), let source = String(data: raw, encoding: .utf8) else { throw NSError(domain: "AdminervaBridge", code: 1) }\n return source.replacingOccurrences(of: "/*__NATIVE_CONFIG__*/", with: json)\n }\n}\n');
 if(school){
  const plist=path.join(dir,"Info.plist");
  let info=readFileSync(plist,"utf8");
  for(const [key,purpose] of [["NSFaceIDUsageDescription","Verify your device to test biometrics or resume an open Adminerva workspace."],["NSCameraUsageDescription","Photograph an admission document for your review before you choose to upload it."]]){
   if(!info.includes("<key>"+key+"</key>"))info=replaceOne(info,/<\/dict>\s*<\/plist>/,"<key>"+key+"</key>\n<string>"+purpose+"</string>\n</dict>\n</plist>");
  }
  writeFileSync(plist,info);
 }
 const xml=readFileSync(storyboard,"utf8");
 writeFileSync(storyboard,replaceOne(xml,/customClass="CAPBridgeViewController" customModule="Capacitor"/,'customClass="PilotViewController" customModule="App" customModuleProvider="target"'));
}else throw Error("Unsupported platform");
