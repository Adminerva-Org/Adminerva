import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,mkdtempSync,rmSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createMobileHost} from "../apps/mobile/pilot/mobile-host.mjs";
const native={isNativePlatform:()=>true,getPlatform:()=>"android",isPluginAvailable:name=>name==="AdminervaPilotHost"};
test("real native bridge is required and diagnostic host never grants school access",async()=>{
 const calls=[];
 const host={capabilities:async()=>({platform:"android",protocol:1,profileSupported:true,privateSessionReady:true}),openAuthorization:async args=>{calls.push(args);return {completed:false};},openBrowserTest:async()=>({completed:true})};
 const app={addListener:async()=>({remove:async()=>{}})};
 assert.throws(()=>createMobileHost({capacitor:{...native,isNativePlatform:()=>false},app,host}));
 const adapter=createMobileHost({capacitor:native,app,host});
 assert.deepEqual(await adapter.capabilities(),{kind:"android",profileSupported:true,privateSessionReady:false});
 await adapter.openBrowserTest();
 await assert.rejects(adapter.openAuthorization("https://evil.example"));
 assert.equal(calls.length,0);
 await assert.rejects(adapter.openAuthorization("https://adminerva-org.github.io/Adminerva/native-connect.html?flow="+"A".repeat(43)));
 assert.equal(calls.length,1);
});
test("engineering build stages only local diagnostic assets under a separate app identity",()=>{
 const temp=mkdtempSync(join(tmpdir(),"adminerva-host-"));
 try{
  const output=join(temp,"pilot");
  execFileSync(process.execPath,[fileURLToPath(new URL("../apps/mobile/pilot/prepare-native-pilot.mjs",import.meta.url)),output]);
  const cfg=JSON.parse(readFileSync(join(output,"capacitor.config.json"),"utf8"));
  assert.equal(cfg.appId,"io.adminerva.mobilepilot");assert.equal(cfg.server,undefined);
  assert.deepEqual(readdirSync(join(output,"www")).sort(),["adminerva-emblem.png","index.html","mobile-host.mjs","pilot-entry.mjs"].sort());
  const packageJson=JSON.parse(readFileSync(join(output,"package.json"),"utf8"));
  assert.equal(packageJson.private,true);
  assert.equal(packageJson.dependencies["@capacitor/app"],"8.1.0");
  for(const file of ["index.html","pilot-entry.mjs"]){
   assert.doesNotMatch(readFileSync(join(output,"www",file),"utf8"),/firebase|nativeClientHandoff|customToken|mobile-signin-controller/);
  }
 }finally{rmSync(temp,{recursive:true,force:true});}
});
test("native diagnostic bridge uses synthetic storage profiles and rejects private authorization",()=>{
 const java=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.java",import.meta.url),"utf8");
 const swift=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.swift",import.meta.url),"utf8");
 assert.match(java,/WebViewFeature\.MULTI_PROFILE/);
 assert.match(java,/Intent\.ACTION_VIEW/);
 assert.match(swift,/#available\(iOS 17\.0, \*\)/);
 assert.match(swift,/UIApplication\.shared\.open/);
 for(const code of [java,swift]){
  assert.match(code,/Private session host is not enabled/);
  assert.match(code,/downloads\.html/);
  assert.doesNotMatch(code,/customToken|signInWithCustomToken|deleteAllData|clearAllData/);
 }
});

test("diagnostic isolation outcome is strictly validated and never enables private admission",async()=>{
 const app={addListener:async()=>({remove:async()=>{}})};
 let state="passed";
 const host={capabilities:async()=>({platform:"android",protocol:1,profileSupported:true}),openAuthorization:async()=>({completed:false}),testIsolation:async()=>({state,privateSessionReady:true})};
 const adapter=createMobileHost({capacitor:native,app,host});
 assert.deepEqual(await adapter.testIsolation(),{state:"passed"});
 assert.equal((await adapter.capabilities()).privateSessionReady,false);
 state="failed";assert.deepEqual(await adapter.testIsolation(),{state:"failed"});
 state="unsupported";assert.deepEqual(await adapter.testIsolation(),{state:"unsupported"});
 state="ready";await assert.rejects(adapter.testIsolation());
});
test("native isolation probes bind named stores before loading synthetic content",()=>{
 const java=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.java",import.meta.url),"utf8");
 const swift=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.swift",import.meta.url),"utf8");
 assert.match(java,/WebViewCompat\.setProfile\(view, accountProfileName\(uid\)\)/);
 assert.match(java,/synthetic-mobile-account-A/);
 assert.match(java,/synthetic-mobile-account-B/);
 assert.match(swift,/WKWebsiteDataStore\(forIdentifier: try identifier\(uid\)\)/);
 for(const source of [java,swift]){
  assert.match(source,/adminerva-isolation\.invalid/);
  assert.match(source,/localStorage\.setItem/);
  assert.match(source,/localStorage\.getItem/);
  assert.match(source,/markerA/);
  assert.match(source,/markerB/);
  assert.match(source,/finish\("passed"\)/);
  assert.match(source,/finish\("failed"\)/);
 }
});

test("UID-bound profile names use native SHA-256 and never the shared default store",()=>{
 const java=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.java",import.meta.url),"utf8");
 const swift=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.swift",import.meta.url),"utf8");
 assert.match(java,/MessageDigest.getInstance\("SHA-256"\)/);
 assert.match(java,/newAccountView\(getContext\(\), profile\)/);
 assert.match(swift,/SHA256.hash/);
 assert.match(swift,/MobileAccountProfile.makeView\(profile\)/);
 assert.doesNotMatch(swift,/WKWebsiteDataStore.default/);
 for(const source of [java,swift])assert.match(source,/adminerva\/mobile\/profile\/v1/);
});

test("native grant bridge is scoped to the exact main frame, origin, view and bootstrap",()=>{
 const java=readFileSync(new URL("../apps/mobile/pilot/MobileGrantBridge.java",import.meta.url),"utf8");
 const swift=readFileSync(new URL("../apps/mobile/pilot/MobileGrantBridge.swift",import.meta.url),"utf8");
 assert.match(java,/WebViewCompat.addWebMessageListener/);
 assert.match(java,/sender != view \|\| !isMainFrame \|\| !trustedOrigin/);
 assert.match(java,/boolean atBootstrap = bootstrap.equals\(address\)/);
 assert.match(java,/!atBootstrap && !"revoke".equals\(action\)/);
 assert.match(java,/grant = null/);
 assert.match(java,/SystemClock.elapsedRealtime/);
 assert.match(swift,/WKScriptMessageHandlerWithReply/);
 assert.match(swift,/message.webView === view, frame.isMainFrame/);
 assert.match(swift,/let address = frame.request.url, address == view.url/);
 assert.match(swift,/let atBootstrap = address == bootstrap/);
 assert.match(swift,/atBootstrap \|\| action == "revoke"/);
 assert.match(swift,/self.grant = nil/);
 assert.match(swift,/systemUptime/);
 for(const source of [java,swift]){
  assert.match(source,/consumed/);assert.match(source,/confirmed/);assert.match(source,/invalidate/);
  assert.doesNotMatch(source,/addJavascriptInterface|localStorage|sessionStorage|clearAllData|deleteAllData/);
 }
 const wire=readFileSync(new URL("../apps/mobile/pilot/wire-native-pilot.mjs",import.meta.url),"utf8");
 assert.match(wire,/MobileGrantBridge.java/);assert.match(wire,/MobileGrantBridge.swift/);
});
test("diagnostic returns only a validated outcome, never a grant or school access",async()=>{
 const app={addListener:async()=>({remove:async()=>{}})};
 let state="passed";
 const host={capabilities:async()=>({platform:"android",protocol:1,profileSupported:true}),openAuthorization:async()=>({completed:false}),testGrantBridge:async()=>({state,grant:"not returned",privateSessionReady:true})};
 const adapter=createMobileHost({capacitor:native,app,host});
 assert.deepEqual(await adapter.testGrantBridge(),{state:"passed"});
 assert.equal((await adapter.capabilities()).privateSessionReady,false);
 state="unsupported";assert.deepEqual(await adapter.testGrantBridge(),{state:"unsupported"});
 state="invalid";await assert.rejects(adapter.testGrantBridge());
});

test("engineering host uses document-start injection, then a second isolated revoke-only workspace",()=>{
 const java=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.java",import.meta.url),"utf8");
 const swift=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.swift",import.meta.url),"utf8");
 assert.match(java,/WebViewCompat.addDocumentStartJavaScript/);
 assert.match(swift,/injectionTime: .atDocumentStart, forMainFrameOnly: true/);
 for(const source of [java,swift]){
  assert.match(source,/workspace.html/);
  assert.match(source,/engineering-test/);
  assert.match(source,/reportSignedOut/);
  assert.match(source,/allowsNavigation/);
 }
});

test("restricted Android candidate has a separate local bundle and is not the engineering app",()=>{
 const temp=mkdtempSync(join(tmpdir(),"adminerva-school-pilot-"));
 try{
  const output=join(temp,"school");
  execFileSync(process.execPath,[fileURLToPath(new URL("../apps/mobile/pilot/prepare-native-pilot.mjs",import.meta.url)),output,"school-android"]);
  const cfg=JSON.parse(readFileSync(join(output,"capacitor.config.json"),"utf8"));
  assert.equal(cfg.appId,"io.adminerva.mobile.schoolpilot");
  assert.equal(JSON.parse(readFileSync(join(output,"package.json"),"utf8")).version,"0.2.4");
  assert.equal(cfg.appName,"Adminerva");
  assert.match(readFileSync(join(output,"www/index.html"),"utf8"),/<title>Adminerva<\/title>/);
  assert.equal(cfg.server,undefined);
  const entry=readFileSync(join(output,"www/school-entry.mjs"),"utf8");
  assert.match(entry,/mountMobileSignIn/);
  assert.match(entry,/redeemSchoolSession/);
  assert.match(entry,/cancelSchoolAdmission/);
  assert.match(entry,/privateSessionEnded/);
  assert.doesNotMatch(entry,/signInWithCustomToken|localStorage|sessionStorage/);
  assert.ok(!readdirSync(join(output,"www")).includes("pilot-entry.mjs"));
 }finally{rmSync(temp,{recursive:true,force:true});}
});
test("Android private owner only redeems via the fixed HTTPS endpoint and reveals a confirmed view",()=>{
 const owner=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.java",import.meta.url),"utf8");
 const plugin=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.java",import.meta.url),"utf8");
 assert.match(owner,/SchoolPilotBuild.ENABLED/);
 assert.match(owner,/nativeClientHandoff/);
 assert.match(owner,/setInstanceFollowRedirects\(false\)/);
 assert.match(owner,/newAccountView\(activity, uid\)/);
 assert.match(owner,/setVisibility\(View.INVISIBLE\)/);
 assert.match(owner,/grant.isConfirmed\(\)/);
 assert.match(owner,/if \(generation != attempt \|\| v != view/);
 assert.match(owner,/if \(active\) \{ call.reject/);
 assert.doesNotMatch(owner,/clearAllData|deleteAllData|addJavascriptInterface/);
 assert.match(plugin,/SchoolPilotBuild.ENABLED && SchoolSessionOwner.supported/);
 const wire=readFileSync(new URL("../apps/mobile/pilot/wire-native-pilot.mjs",import.meta.url),"utf8");
 assert.match(wire,/channel!=="school-"\+kind/);
 assert.match(wire,/SchoolPilotBuild.java/);
 const wf=readFileSync(new URL("../.github/workflows/native-android-school-pilot.yml",import.meta.url),"utf8");
 assert.match(wf,/workflow_dispatch:/);assert.match(wf,/github.ref == 'refs\/heads\/main'/);
 assert.match(wf,/environment: android-school-pilot/);assert.match(wf,/apksigner/);
 assert.match(wf,/EXPECTED_CERT_SHA256/);assert.match(wf,/verify-android-publisher\.sh digest/);assert.match(wf,/VerifyAndroidApk\.java/);
 assert.doesNotMatch(wf,/pull_request:|gh release|firebase deploy/);
});

test("iOS school candidate stages the same local sign-in interface with platform-specific build marker",()=>{
 const temp=mkdtempSync(join(tmpdir(),"adminerva-school-ios-"));
 try{
  const output=join(temp,"school");
  execFileSync(process.execPath,[fileURLToPath(new URL("../apps/mobile/pilot/prepare-native-pilot.mjs",import.meta.url)),output,"school-ios"]);
  const cfg=JSON.parse(readFileSync(join(output,"capacitor.config.json"),"utf8"));
  assert.equal(cfg.appId,"io.adminerva.mobile.schoolpilot");
  assert.equal(cfg.server,undefined);
  assert.equal(JSON.parse(readFileSync(join(output,"adminerva-pilot-build.json"),"utf8")).channel,"school-ios");
  const entry=readFileSync(join(output,"www/school-entry.mjs"),"utf8");
  assert.match(entry,/\["android","ios"\].includes\(kind\)/);
  assert.match(entry,/redeemSchoolSession/);
  assert.ok(!readdirSync(join(output,"www")).includes("pilot-entry.mjs"));
 }finally{rmSync(temp,{recursive:true,force:true});}
});
test("iOS native owner hides isolated workspace until exact native confirmation and denies redirects in redemption",()=>{
 const owner=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.swift",import.meta.url),"utf8");
 const plugin=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.swift",import.meta.url),"utf8");
 assert.match(owner,/URLSessionConfiguration.ephemeral/);
 assert.match(owner,/completionHandler\(nil\)/);
 assert.match(owner,/nativeClientHandoff/);
 assert.match(owner,/WKWebsiteDataStore\(forIdentifier: try MobileAccountProfile.identifier\(uid\)\)/);
 assert.match(owner,/web.isHidden = true/);
 assert.match(owner,/gate.confirmed, !gate.closed/);
 assert.match(owner,/self.generation == attempt/);
 assert.match(owner,/guard !active else/);
 assert.match(owner,/willResignActiveNotification/);
 assert.match(owner,/removeScriptMessageHandler/);
 assert.doesNotMatch(owner,/removeData\(|removeDataStore|signInWithCustomToken/);
 assert.match(plugin,/SchoolPilotBuild.enabled && supported/);
 assert.match(plugin,/guard SchoolPilotBuild.enabled/);
 const wire=readFileSync(new URL("../apps/mobile/pilot/wire-native-pilot.mjs",import.meta.url),"utf8");
 assert.match(wire,/SchoolSessionOwner.swift/);
 assert.match(wire,/SchoolPilotBuild/);
});

test("Apple device archive verification is gated and never publishes provisioning material",()=>{
 const wf=readFileSync(new URL("../.github/workflows/native-ios-school-pilot.yml",import.meta.url),"utf8");
 assert.match(wf,/workflow_dispatch:/);assert.match(wf,/github.ref == 'refs\/heads\/main'/);
 assert.match(wf,/environment: ios-school-pilot/);assert.match(wf,/codesign --verify --deep --strict/);
 assert.match(wf,/Apple pilot publisher mismatch/);assert.match(wf,/TARGETED_DEVICE_FAMILY="1,2"/);
 assert.doesNotMatch(wf,/pull_request:|upload-artifact|gh release|firebase deploy/);
});

test("Android update is native, school-pilot-only and guarded by an OS installer session",()=>{
 const source=readFileSync(new URL("../apps/mobile/pilot/AndroidPilotUpdate.java",import.meta.url),"utf8");
 const receiver=readFileSync(new URL("../apps/mobile/pilot/PilotUpdateReceiver.java",import.meta.url),"utf8");
 const plugin=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.java",import.meta.url),"utf8");
 const wire=readFileSync(new URL("../apps/mobile/pilot/wire-native-pilot.mjs",import.meta.url),"utf8");
 const entry=readFileSync(new URL("../apps/mobile/pilot/school-entry.mjs",import.meta.url),"utf8");
 assert.match(source,/SchoolPilotBuild.ENABLED && Build.VERSION.SDK_INT >= 33/);
 assert.match(source,/KeyFactory.getInstance\("Ed25519"\)/);
 assert.match(source,/!check.verify\(sig\)/);
 assert.match(source,/setInstanceFollowRedirects\(false\)/);
 assert.match(source,/total!=release.bytes/);
 assert.match(source,/release.code<=current.getLongVersionCode\(\)/);
 assert.match(source,/PUBLISHER_SHA256.equals\(signer\(candidate\)\)/);
 assert.match(source,/USER_ACTION_REQUIRED/);
 assert.match(source,/putInt\("session",id\).commit\(\)/);
 assert.ok(source.indexOf('putInt("session",id).commit()')<source.indexOf("session.commit("));
 assert.match(source,/installer.abandonSession/);
 assert.match(receiver,/STATUS_PENDING_USER_ACTION/);
 assert.match(receiver,/id!=AndroidPilotUpdate.pendingId\(context\)/);
 assert.match(plugin,/if \(updateBlocked\(\) \|\| probeBusy/);
 assert.match(wire,/if\(spki\)/);
 assert.match(wire,/android:exported="false"/);
 assert.match(wire,/REQUEST_INSTALL_PACKAGES/);
 // The combined gate must remain locked for either updater state or password work.
 assert.match(entry,/root.inert=passwordBusy\|\|updateBusy\|\|biometricBusy\|\|updateBlocked/);
 assert.match(entry,/updateBlocked=blocked;updateBusy=running;syncShell\(\)/);
 const sync=entry.match(/const syncShell=\(\)=>\{([^}]+)\}/)?.[1];
 assert.ok(sync);
 const root={inert:false},protectControl={disabled:false};
 const apply=new Function("root","protectControl","passwordBusy","updateBusy","biometricBusy","updateBlocked",sync);
 for(const passwordBusy of [false,true])for(const updateBusy of [false,true])for(const biometricBusy of [false,true])for(const updateBlocked of [false,true]){
  apply(root,protectControl,passwordBusy,updateBusy,biometricBusy,updateBlocked);
  assert.equal(root.inert,passwordBusy||updateBusy||biometricBusy||updateBlocked);
  assert.equal(protectControl.disabled,root.inert);
 }
 assert.doesNotMatch(source,/clearApplicationUserData|deleteData|ACTION_DELETE|pm install/);
});

test("internal TestFlight upload is explicit, private and bound to the verified exported IPA",()=>{
 const wf=readFileSync(new URL("../.github/workflows/native-ios-school-pilot.yml",import.meta.url),"utf8");
 const plugin=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.swift",import.meta.url),"utf8");
 const wire=readFileSync(new URL("../apps/mobile/pilot/wire-native-pilot.mjs",import.meta.url),"utf8");
 const entry=readFileSync(new URL("../apps/mobile/pilot/school-entry.mjs",import.meta.url),"utf8");
 assert.match(wf,/upload_internal_testflight:[\s\S]{0,200}default: false/);
 assert.match(wf,/testFlightInternalTestingOnly":True/);
 assert.match(wf,/ProvisionedDevices/);
 assert.match(wf,/codesign --verify --deep --strict "\$exported"/);
 assert.match(wf,/--upload-package "\$ipa"/);
 assert.match(wf,/if: inputs.upload_internal_testflight/);
 assert.match(wf,/CFBundleVersion/);
 assert.match(wf,/if: always\(\)/);
 assert.doesNotMatch(wf,/upload-artifact|gh release|firebase deploy/);
 assert.match(wire,/school&&process.env.ADMINERVA_IOS_TESTFLIGHT==="true"/);
 assert.match(plugin,/SchoolPilotBuild.enabled, SchoolPilotBuild.testflight, !self.schoolBusy/);
 assert.match(entry,/info.testFlightEnabled===true/);
 assert.match(entry,/Finish or cancel sign-in before updating/);
});

test("mobile count-only badge sinks require confirmed workspace, exact UID and live owner",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const java=read("MobileGrantBridge.java"),swift=read("MobileGrantBridge.swift");
 assert.match(java,/inWorkspace && badgeSink!=null && uid.equals/);
 assert.match(swift,/case "badge":[\s\S]{0,180}!atBootstrap, confirmed, request\["uid"\]/);
 assert.match(read("SchoolSessionOwner.java"),/generation==attempt && active && MobileUnreadBadge.set/);
 assert.match(read("SchoolSessionOwner.java"),/MobileUnreadBadge.clear\(activity\)/);
 assert.match(read("SchoolSessionOwner.swift"),/self.generation == attempt, self.active/);
 assert.match(read("SchoolSessionOwner.swift"),/MobileUnreadBadge.shared.set\(0\)/);
 assert.match(read("MobileUnreadBadge.java"),/Notification.VISIBILITY_SECRET/);
 assert.match(read("MobileUnreadBadge.java"),/setTimeoutAfter\(120000\)/);
 assert.match(read("MobileUnreadBadge.swift"),/requestAuthorization\(options: \[.badge\]/);
 assert.match(read("MobileUnreadBadge.swift"),/self.revision != sent/);
 assert.match(read("wire-native-pilot.mjs"),/POST_NOTIFICATIONS/);
 assert.match(read("school-entry.mjs"),/info.nativeBadgeSupported===true/);
});

test("mobile native Companion status uses confirmed Studio only and keeps capture permission denied",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const java=read("MobileGrantBridge.java"),swift=read("MobileGrantBridge.swift");
 assert.match(java,/"companion-status"\.equals\(action\)/);
 assert.match(java,/inWorkspace && !atBootstrap && .*student-playground\.html/);
 assert.match(swift,/case "companion-status":[\s\S]*?!atBootstrap, confirmed,[\s\S]*?prefix \+ "student-playground\.html"/);
 for(const source of [java,swift]){
  assert.match(source,/monitoring-not-released/);
  assert.match(source,/captureActive"[,\s:]+false/);
  assert.match(source,/permissionsRequested"[,\s:]+false/);
 }
 assert.match(read("SchoolSessionOwner.java"),/onPermissionRequest\(PermissionRequest request\) \{ request\.deny\(\); \}/);
 assert.match(read("SchoolSessionOwner.swift"),/requestMediaCapturePermissionFor[\s\S]{0,300}decisionHandler\(\.deny\)/);
});


test("signed Android initial installation does not require updater trust but publisher verification is mandatory",()=>{
 const wf=readFileSync(new URL("../.github/workflows/native-android-school-pilot.yml",import.meta.url),"utf8");
 assert.match(wf,/enable_in_app_updates:[\s\S]{0,180}default: false/);
 assert.ok(wf.includes("!inputs.enable_in_app_updates || vars.ANDROID_PILOT_UPDATE_PUBLIC_KEY != ''"));
 assert.ok(wf.includes("inputs.enable_in_app_updates && vars.ANDROID_PILOT_UPDATE_PUBLIC_KEY || ''"));
 assert.ok(wf.includes("inputs.enable_in_app_updates && secrets.ANDROID_PILOT_CERT_SHA256 || ''"));
 assert.match(wf,/Unexpected update trust in initial-install build/);
 assert.match(wf,/EXPECTED_CERT_SHA256: \$\{\{ secrets\.ANDROID_PILOT_CERT_SHA256 \}\}/);
 assert.match(wf,/apksigner/);assert.match(wf,/verify-android-publisher\.sh digest/);assert.match(wf,/VerifyAndroidApk\.java/);
 const verifier=readFileSync(new URL("../scripts/verify-android-publisher.sh",import.meta.url),"utf8");
 assert.match(verifier,/Android publisher fingerprint mismatch/);
 const apkVerifier=readFileSync(new URL("../scripts/VerifyAndroidApk.java",import.meta.url),"utf8");
 assert.match(apkVerifier,/getSignerCertificates\(\)/);
 assert.match(apkVerifier,/Expected exactly one APK signer/);
 assert.match(apkVerifier,/MessageDigest\.isEqual/);
 assert.match(wf,/verify-android-signature-fixture\.sh/);
 assert.match(wf,/tests\/native-android-publisher\.test\.mjs/);
});

test("native lifecycle emits only recovery outcomes and uses staged application version",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const android=read("SchoolSessionOwner.java"),ios=read("SchoolSessionOwner.swift"),wire=read("wire-native-pilot.mjs");
 assert.match(android,/onRenderProcessGone[\s\S]{0,260}close\("unavailable", "recovery-required"\)/);
 assert.match(android,/if \(wasActive \|\| locked\) onEnded.accept\(locked \? "cleanup-failed" : reason\)/);
 assert.match(ios,/webViewWebContentProcessDidTerminate[\s\S]{0,180}close\(reason: "recovery-required"\)/);
 assert.match(android,/config.put\("version", SchoolPilotBuild.VERSION\)/);
 assert.match(ios,/"version": SchoolPilotBuild.version/);
 assert.match(wire,/static final String VERSION = "\+JSON.stringify\(version\)/);
 assert.match(read("PilotHostPlugin.java"),/event.put\("reason", reason\)/);
 assert.match(read("PilotHostPlugin.swift"),/data: \["reason": reason\]/);
 for(const source of [android,ios])assert.doesNotMatch(source,/clearAllData|deleteAllData/);
});

test("mobile background lifecycle preserves the workspace and only sends bounded hints",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const plugin=read("PilotHostPlugin.java"),android=read("SchoolSessionOwner.java"),ios=read("SchoolSessionOwner.swift");
 assert.match(plugin,/handleOnPause\(\)[\s\S]{0,240}schoolSession.setForeground\(false\)/);
 assert.match(plugin,/handleOnResume\(\)[\s\S]{0,240}schoolSession.setForeground\(true\)/);
 const lifecycle=android.slice(android.indexOf("void setForeground("),android.indexOf("void redeem("));
 assert.match(lifecycle,/view.setVisibility\(View.INVISIBLE\)/);
 assert.match(lifecycle,/grant == null \|\| !grant.isConfirmed\(\) \|\| !grant.allowsWorkspace\(view.getUrl\(\)\)/);
 assert.match(android,/if \(foreground\) view.setVisibility\(View.VISIBLE\)/);
 assert.match(ios,/privateView\?\.accessibilityElementsHidden = true/);
 assert.match(ios,/gate.confirmed, !gate.closed, gate.allowsWorkspace\(address\)/);
 const iosLifecycle=ios.slice(ios.indexOf("private func concealForBackground"),ios.indexOf("private func resolve"));
 for(const source of [lifecycle,iosLifecycle]){
  assert.match(source,/adminerva-native-workspace-background/);assert.match(source,/adminerva-native-workspace-foreground/);
  assert.doesNotMatch(source,/loadUrl\(|reload\(|\.load\(|destroy\(|clearAllData|deleteAllData/);
 }
});

test("mobile school link handoff is deliberate, scoped to public repository URLs and does not export credentials",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const android=read("SchoolSessionOwner.java"),ios=read("SchoolSessionOwner.swift");
 assert.match(android,/request.hasGesture\(\) && !request.isRedirect\(\) && "GET".equals\(request.getMethod\(\)\)/);
 assert.match(android,/active && foreground && grant != null && grant.isConfirmed\(\)/);
 assert.match(ios,/navigationAction.sourceFrame.isMainFrame, navigationAction.navigationType == .linkActivated/);
 assert.match(ios,/navigationAction.request.httpMethod == "GET"/);
 const javaPattern=android.match(/address\.matches\("([^"]+github[^"]+)"\)/)?.[1];
 const swiftPattern=ios.match(/raw\.range\(of: "([^"]+github[^"]+)", options: .regularExpression\)/)?.[1];
 assert.ok(javaPattern&&swiftPattern);
 const valid=["https://github.com/Adminerva-Org/Adminerva","https://github.com/Adminerva-Org/Adminerva/actions","https://www.github.com/Adminerva-Org/Adminerva/pull/295"];
 const rejected=["http://github.com/Adminerva-Org/Adminerva","https://github.com/Adminerva-Org/Adminerva?token=secret","https://github.com/Adminerva-Org/Adminerva#secret","https://github.com/Adminerva-Org/Adminerva-Other","https://github.com.evil.example/Adminerva-Org/Adminerva","https://user@github.com/Adminerva-Org/Adminerva","https://github.com/Adminerva-Org/Adminerva/%2e%2e","https://adminerva-org.github.io/Adminerva/student-playground.html?student=x","file:///tmp/x","javascript:alert(1)"];
 for(const pattern of [javaPattern,swiftPattern]){
  const allow=new RegExp("^(?:"+pattern+")$");
  for(const url of valid)assert.equal(allow.test(url),true,url);
  for(const url of rejected)assert.equal(allow.test(url),false,url);
 }
 assert.match(android,/setDownloadListener/);
 assert.match(ios,/!navigationResponse.canShowMIMEType/);
 for(const source of [android,ios]){
  assert.match(source,/Native downloads are not available yet/);
  assert.match(source,/This link cannot open in the school app/);
 }
});

test("Android ZIP selection is origin-bound, single-flight, scoped to the current document and bounded",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const owner=read("SchoolSessionOwner.java"),wire=read("wire-native-pilot.mjs");
 assert.match(wire,/new ActivityResultContracts.GetContent\(\)/);
 assert.match(wire,/studioZipLauncher.launch\("application\/zip"\)/);
 assert.match(wire,/SchoolPilotBuild.ENABLED \|\| studioZipResult != null/);
 assert.match(owner,/addWebMessageListener\(owner, "AdminervaStudioFileTransport", Collections.singleton\(ORIGIN\)/);
 assert.match(owner,/sender != owner \|\| !isMainFrame/);
 assert.match(owner,/generation == attempt && documentEpoch == epoch && owner == view && active/);
 assert.match(owner,/grant.isConfirmed\(\) && grant.allowsWorkspace\(owner.getUrl\(\)\)/);
 assert.match(owner,/PREFIX \+ "student-playground.html"/);
 assert.match(owner,/!foreground \|\| sessionLocked \|\| !studioZipContext/);
 assert.match(owner,/request != zipRequest \|\| generation != attempt/);
 assert.match(owner,/"content".equals\(uri.getScheme\(\)\)/);
 assert.match(owner,/bytes.size\(\) \+ count > MAX_ZIP_BYTES/);
 assert.match(owner,/MAX_ZIP_BYTES = 3000000/);
 assert.match(owner,/data\[0\] != 80 \|\| data\[1\] != 75/);
 assert.match(owner,/\+\+zipRequest; zipPending = false/);
 assert.doesNotMatch(owner,/takePersistableUriPermission|READ_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE|onShowFileChooser/);
});

test("Android Save As writes only a selected and unconsumed content destination",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const owner=read("SchoolSessionOwner.java"),wire=read("wire-native-pilot.mjs");
 assert.match(wire,/new ActivityResultContracts.CreateDocument\("application\/zip"\)/);
 assert.match(wire,/studioZipSaveLauncher.launch\(name\)/);
 assert.match(owner,/zipSaveDestination = uri/);
 assert.match(owner,/!id.equals\(zipSaveId\) \|\| zipSaveDestination == null \|\| zipSaveEpoch != epoch/);
 assert.match(owner,/zipSaveId = null; zipSaveDestination = null;\s+fileReader.execute/);
 assert.match(owner,/zipWriteCurrent\(attempt, epoch, request\)/);
 assert.match(owner,/data.length > MAX_ZIP_BYTES \|\| !documentSignature\(data, format\)/);
 assert.match(owner,/openOutputStream\(destination, "wt"\)/);
 assert.match(owner,/output.flush\(\)/);
 assert.match(owner,/return zipWriteCurrent\(attempt, epoch, request\) \? "saved" : "unavailable"/);
 assert.match(owner,/ui.postDelayed\(zipSaveExpiry, 120000\)/);
 assert.match(owner,/\+\+documentEpoch; clearZipDestination\(\)/);
 assert.doesNotMatch(owner,/takePersistableUriPermission|MANAGE_EXTERNAL_STORAGE/);
});

test("school exports share the existing native picker without broad route or format privileges",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const owner=read("SchoolSessionOwner.java"),wire=read("wire-native-pilot.mjs");
 assert.match(owner,/PREFIX \+ "teacher-advisory.html"/);
 assert.match(owner,/PREFIX \+ "class-record.html"/);
 assert.match(owner,/if \(!documentExportContext\(owner, attempt, epoch\)\) return null/);
 assert.match(owner,/registrar && \("pdf".equals\(format\) \|\| "jpg".equals\(format\) \|\| "png".equals\(format\)\)/);
 assert.match(owner,/if \("zip".equals\(format\)\) return studioZipContext/);
 assert.match(owner,/newDecoder\(\).decode/);
 assert.match(owner,/zipSaveFormat = format/);
 assert.match(wire,/CreateDocument\("text\/csv"\)/);
 assert.match(wire,/CreateDocument\("application\/vnd.openxmlformats-officedocument.spreadsheetml.sheet"\)/);
 assert.match(wire,/CreateDocument\("application\/pdf"\)/);
 assert.doesNotMatch(owner,/takePersistableUriPermission|MANAGE_EXTERNAL_STORAGE/);
});
test("shared school document export requires an exact current school lease and source context",async()=>{
 const {captureSchoolDocumentExport,saveSchoolDocument,documentFilename}=await import("../js/core/native-document-export.mjs");
 let user="teacher",generation=1,context=["section-a","month-a"];
 const scope={current:{uid:user,schoolId:"school"},lease:()=>generation,assertLease:lease=>{if(lease!==generation)throw Error("stale");}};
 const capture=()=>captureSchoolDocumentExport(scope,()=>user,()=>context);
 const blob=new Blob(["student,attendance"],{type:"text/csv;charset=utf-8"});
 const calls=[],client={kind:"android",protocol:1,accountUid:"teacher",saveSchoolDocument:async(name,data,current)=>{
  calls.push(name);assert.equal(current(),true);assert.equal(atob(data),"student,attendance");return {state:"saved"};
 }};
 assert.equal(documentFilename("../report.csv","csv"),"report.csv");
 assert.equal(await saveSchoolDocument(blob,"attendance.csv","csv",capture(),{client}),"saved");
 let receipt=capture();context=["section-b","month-a"];
 assert.equal(await saveSchoolDocument(blob,"attendance.csv","csv",receipt,{client}),"canceled");
 receipt=capture();generation++;
 assert.equal(await saveSchoolDocument(blob,"attendance.csv","csv",receipt,{client}),"canceled");
 await assert.rejects(saveSchoolDocument(blob,"attendance.csv","csv",capture(),{client:{...client,accountUid:"other"}}));
 await assert.rejects(saveSchoolDocument(blob,"attendance.xlsx","xlsx",capture(),{client}));
 await assert.rejects(saveSchoolDocument(new Blob([new Uint8Array(3000001)],{type:"text/csv"}),"attendance.csv","csv",capture(),{client}));
 assert.equal(calls.length,1);
});

test("Registrar native export preserves original custody format and server receipt",async()=>{
 const read=name=>readFileSync(new URL("../"+name,import.meta.url),"utf8");
 const owner=read("apps/mobile/pilot/SchoolSessionOwner.java"),wire=read("apps/mobile/pilot/wire-native-pilot.mjs");
 assert.match(owner,/PREFIX \+ "school-student-records.html"/);
 assert.match(owner,/PREFIX \+ "school-enrollment.html"/);
 assert.match(wire,/CreateDocument\("image\/jpeg"\)/);
 assert.match(wire,/CreateDocument\("image\/png"\)/);
 for(const path of ["js/school-admin/student-records.mjs","js/school-admin/enrollment.mjs"]){
  const src=read(path);
  assert.match(src,/const result=await perform\("download_admission_document"/);
  assert.match(src,/admissionDocumentBlob\(result,row\)/);
  assert.match(src,/if\(!receipt.stillCurrent\(\)\)return;/);
  assert.match(src,/saveSchoolDocument\(blob,"admission-document\."\+format,format,receipt\)/);
  assert.match(src,/platformOverride/);
 }
 const {admissionDocumentBlob}=await import("../js/core/native-document-export.mjs");
 for(const [contentType,signature,format] of [["application/pdf",[37,80,68,70,45],"pdf"],["image/jpeg",[255,216,255],"jpg"],["image/png",[137,80,78,71,13,10,26,10],"png"]]){
  const bytes=Uint8Array.from(signature),row={documentId:"document",size:bytes.length,contentType};
  const result={documentId:row.documentId,contentType,base64:btoa(String.fromCharCode(...bytes))};
  const {blob,format:actual}=admissionDocumentBlob(result,row);
  assert.equal(actual,format);assert.equal(blob.type,contentType);
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())],signature);
  for(const bad of [{...result,documentId:"other"},{...result,contentType:"text/html"},{...result,base64:"AAAA"},{...result,base64:"%%%%"}])
   assert.throws(()=>admissionDocumentBlob(bad,row));
  assert.throws(()=>admissionDocumentBlob(result,{...row,size:2097153}));
 }
});

test("iOS Files picker stays bound to confirmed main-frame workspace, operation and private staging",()=>{
 const source=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.swift",import.meta.url),"utf8");
 assert.match(source,/WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate/);
 assert.match(source,/message.webView === web, message.name == "AdminervaStudioFileTransport"/);
 assert.match(source,/frame.isMainFrame, frame.securityOrigin.protocol == "https"/);
 assert.match(source,/frame.request.url == web.url/);
 assert.match(source,/generation == attempt, documentEpoch == epoch, fileId == id/);
 assert.match(source,/gate.confirmed, !gate.closed/);
 assert.match(source,/route == "student-playground.html", fileId == nil/);
 assert.match(source,/UIDocumentPickerViewController\(forOpeningContentTypes: \[.zip\], asCopy: false\)/);
 assert.match(source,/startAccessingSecurityScopedResource\(\)/);
 assert.match(source,/defer \{ url.stopAccessingSecurityScopedResource\(\) \}/);
 assert.match(source,/NSFileCoordinator\(filePresenter: nil\)/);
 assert.match(source,/bytes.count \+ chunk.count <= maxFileBytes/);
 assert.match(source,/bytes.count <= Self.maxFileBytes/);
 assert.match(source,/bytes.base64EncodedString\(\) == encoded/);
 assert.match(source,/bytes.write\(to: file, options: \[.atomic, .completeFileProtection\]\)/);
 assert.match(source,/UIDocumentPickerViewController\(forExporting: \[file\], asCopy: true\)/);
 assert.match(source,/AdminervaNativeExport-v1/);
 assert.match(source,/removeItem\(at: directory\)/);
 assert.match(source,/documentEpoch &\+= 1; documentReady = false\s+finishFile\("unavailable"\)/);
 assert.match(source,/removeScriptMessageHandler\(forName: "AdminervaStudioFileTransport"/);
 assert.doesNotMatch(source,/bookmarkData\(|resolvingBookmarkData|removeItem\(at: url\)/);
});

test("admission picker is bounded, route-specific, read-only and does not grant upload authority",async()=>{
 const read=name=>readFileSync(new URL("../"+name,import.meta.url),"utf8");
 const java=read("apps/mobile/pilot/SchoolSessionOwner.java"),swift=read("apps/mobile/pilot/SchoolSessionOwner.swift"),wire=read("apps/mobile/pilot/wire-native-pilot.mjs");
 assert.match(java,/raw.matches\("pick-admission:\[0-9\]\{1,12\}"\)/);
 assert.match(java,/admissionPickContext\(owner, attempt, epoch\)/);
 assert.match(java,/readAdmissionDocument\(uri, attempt, epoch, request\)/);
 assert.match(java,/final int max = 2 \* 1024 \* 1024/);
 assert.match(wire,/admissionDocumentLauncher.launch\(new String\[\]\{"application\/pdf","image\/jpeg","image\/png"\}\)/);
 assert.match(swift,/route == "school-enrollment.html", fileId == nil/);
 assert.match(swift,/forOpeningContentTypes: \[.pdf, .jpeg, .png\], asCopy: false/);
 assert.match(swift,/admission && bytes.count \+ chunk.count > 2 \* 1024 \* 1024/);
 const ui=read("js/school-admin/enrollment.mjs");
 assert.match(ui,/documentReview\?\.revision,documentRun/);
 assert.match(ui,/selectedAdmission=\{receipt,payload\}/);
 assert.match(ui,/if\(!payload\|\|!receipt.stillCurrent\(\)\)return;/);
 assert.match(ui,/await perform\("save_admission_document",\{applicationId:item.applicationId,expectedRevision:item.revision,label,contentType:payload.contentType,base64:payload.base64\}\)/);
 assert.match(ui,/finally\{clearAdmissionSelection\(\);setSaving\(false\);\}/);
 const {admissionUploadPayload,readAdmissionUpload,chooseAdmissionUpload}=await import("../js/core/native-document-export.mjs");
 const raw="JVBERi0=",pdf=admissionUploadPayload(raw);
 assert.equal(pdf.contentType,"application/pdf");assert.equal(pdf.size,5);
 for(const bad of ["UEsDBA==","%%%%","A".repeat(2796208)])assert.throws(()=>admissionUploadPayload(bad));
 assert.throws(()=>admissionUploadPayload(raw,"image/png"));
 let current=true,receipt={uid:"registrar",stillCurrent:()=>current};
 const client={kind:"ios",protocol:1,accountUid:"registrar",pickAdmissionDocument:async()=>({state:"selected",base64:raw})};
 assert.deepEqual(await chooseAdmissionUpload(receipt,{client}),pdf);
 assert.deepEqual(await readAdmissionUpload(new Blob(["%PDF-"],{type:"application/pdf"}),receipt),pdf);
 await assert.rejects(chooseAdmissionUpload(receipt,{client:{...client,accountUid:"other"}}));
 const switched={...client,pickAdmissionDocument:async()=>{current=false;return {state:"selected",base64:raw};}};
 assert.equal(await chooseAdmissionUpload(receipt,{client:switched}),null);
});


test("native export independently rejects a same-UID school switch even if the lease is unchanged",async()=>{
 const {captureSchoolDocumentExport,saveSchoolDocument}=await import("../js/core/native-document-export.mjs");
 const scope={current:{uid:"registrar",schoolId:"school-a"},lease:()=>1,assertLease:()=>{}};
 const capture=()=>captureSchoolDocumentExport(scope,()=>"registrar",()=>["same-report"]);
 const receipt=capture();
 scope.current={uid:"registrar",schoolId:"school-b"};
 assert.equal(receipt.stillCurrent(),false);
 let writes=0;
 const client={kind:"ios",protocol:1,accountUid:"registrar",saveSchoolDocument:async()=>{writes++;return {state:"saved"};}};
 const blob=new Blob(["registration"],{type:"text/csv"});
 assert.equal(await saveSchoolDocument(blob,"report.csv","csv",receipt,{client}),"canceled");
 assert.equal(writes,0);
 assert.equal(await saveSchoolDocument(blob,"report.csv","csv",capture(),{client}),"saved");
 assert.equal(writes,1);
 scope.current={uid:"registrar"};
 assert.throws(capture,/Verified export context/);
});

test("annual Registrar coverage and native CSV save use the same guarded report action",()=>{
 const src=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
 const page=readFileSync(new URL("../school-enrollment.html",import.meta.url),"utf8");
 const handler=src.split('get("en-report-export").addEventListener("click",async()=>{')[1]?.split("\nlet applications=")[0];
 assert.ok(handler);
 assert.match(src,/perform\("annual_registration_coverage",\{yearId\}\)/);
 assert.match(handler,/picker\.scope\.current\?\.schoolId!==reportData\.schoolId/);
 assert.match(handler,/annual_coverage/);
 assert.match(handler,/registrarExportScope\(\(\)=>\[reportData,reportRun/);
 assert.match(handler,/await saveSchoolDocument\(new Blob\(\[csv\]/);
 assert.doesNotMatch(handler,/URL\.createObjectURL/);
 assert.match(page,/id="en-report-annual"/);
});


test("Android Back only requests cancellation of the focused or sole modal, never native navigation",()=>{
 const java=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.java",import.meta.url),"utf8");
 const literal=java.match(/private static final String BACK_MODAL_SCRIPT = (".*");/)?.[1];
 assert.ok(literal);const script=JSON.parse(literal);
 const run=(dialogs,focused)=>new Function("document","Event","return "+script)({querySelectorAll:()=>dialogs,activeElement:{closest:()=>focused}},class {constructor(type,options){this.type=type;this.cancelable=options.cancelable;}});
 let requested=0,closed=0;
 const first={requestClose:()=>requested++},veto={dispatchEvent:event=>{assert.equal(event.type,"cancel");assert.equal(event.cancelable,true);return false;},close:()=>closed++};
 const allowed={dispatchEvent:()=>true,close:()=>closed++};
 assert.equal(run([],null),false);
 assert.equal(run([first,veto],null),false);
 assert.equal(run([first,veto],first),true);assert.equal(requested,1);
 assert.equal(run([veto],null),true);assert.equal(closed,0);
 assert.equal(run([allowed],null),true);assert.equal(closed,1);
 assert.match(java,/backPending \|\| zipPending \|\| !workspaceBackCurrent/);
 assert.match(java,/generation == attempt && documentEpoch == epoch &&\s+active && foreground && !sessionLocked && grant != null && grant.isConfirmed\(\)/);
 assert.doesNotMatch(java,/\.goBack\(|\.goBackOrForward\(/);
});


test("Android restores a concealed workspace after a verified foreground navigation finishes",()=>{
 const java=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.java",import.meta.url),"utf8");
 const finish=java.slice(java.indexOf("void onPageFinished("),java.indexOf("void onReceivedError("));
 assert.match(finish,/generation != attempt \|\| v != view \|\| grant == null \|\| !address.equals\(v.getUrl\(\)\)/);
 assert.match(finish,/!grant.isConfirmed\(\) \|\| !grant.allowsWorkspace\(address\)/);
 assert.match(finish,/else if \(foreground && !sessionLocked && view.getVisibility\(\) != View.VISIBLE\) \{[\s\S]*view.setVisibility\(View.VISIBLE\);[\s\S]*adminerva-native-workspace-foreground/);
 assert.doesNotMatch(finish,/loadUrl\(|reload\(/);
});

test("Android password flow uses native credential entry and Firebase-authenticated account-bound admission",()=>{
 const owner=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.java",import.meta.url),"utf8");
 const plugin=readFileSync(new URL("../apps/mobile/pilot/PilotHostPlugin.java",import.meta.url),"utf8");
 const entry=readFileSync(new URL("../apps/mobile/pilot/school-entry.mjs",import.meta.url),"utf8");
 assert.match(owner,/auth.signInWithEmailAndPassword\(email, password\)/);
 assert.match(owner,/user.getIdToken\(true\)/);
 assert.match(owner,/finally \{ auth.signOut\(\); \}/);
 assert.doesNotMatch(owner,/accounts:signInWithPassword\?key=/);
 assert.match(owner,/data.put\("action", "password_sign_in"\)/);
 assert.match(owner,/connection.setRequestProperty\("Authorization", "Bearer " \+ idToken\)/);
 assert.match(owner,/uid.equals\(result.optString\("uid"\)\)/);
 assert.match(owner,/FLAG_SECURE/);
 assert.match(plugin,/schoolSession\(\).signInWithPassword\(call\)/);
 assert.match(entry,/await host.signInWithPassword\(\{protectSession:protectSession\(\),rememberDevice:persistentAvailable&&remember.checked&&!rememberOption.hidden\}\)/);
 assert.doesNotMatch(entry,/host.signInWithPassword\(\{[^}]*\b(?:email|password|token)\s*:/);
});


test("Android password rejection reports provider categories, not every HTTP 400 as a bad password",()=>{
 const owner=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.java",import.meta.url),"utf8");
 const entry=readFileSync(new URL("../apps/mobile/pilot/school-entry.mjs",import.meta.url),"utf8");
 assert.match(owner,/com.google.firebase.FirebaseOptions.Builder/);
 assert.match(owner,/FirebaseAuth.getInstance\(app\)/);
 assert.match(owner,/getErrorStream\(\)/);
 assert.match(owner,/errorBytes.size\(\) \+ count > 8192/);
 assert.match(owner,/case "INVALID_LOGIN_CREDENTIALS"/);
 assert.match(owner,/case "MISSING_CLIENT_TYPE"/);
 assert.match(owner,/case "MISSING_RECAPTCHA_TOKEN"/);
 assert.match(owner,/default: return status == 400 \|\| status == 403 \? "request-rejected"/);
 assert.doesNotMatch(owner,/idToken == null && status == 400/);
 assert.match(entry,/"admission-unavailable"/);
 assert.match(entry,/"additional-verification"/);
});


test("production Android staging keeps the permanent registered package separate from pilot",()=>{
 const temp=mkdtempSync(join(tmpdir(),"adminerva-production-"));
 try{
  const output=join(temp,"production");
  execFileSync(process.execPath,[fileURLToPath(new URL("../apps/mobile/pilot/prepare-native-pilot.mjs",import.meta.url)),output,"production-android"]);
  const cfg=JSON.parse(readFileSync(join(output,"capacitor.config.json"),"utf8"));
  assert.equal(cfg.appId,"io.adminerva.mobile");assert.equal(cfg.appName,"Adminerva");assert.equal(cfg.server,undefined);
  assert.equal(JSON.parse(readFileSync(join(output,"package.json"),"utf8")).version,"0.2.2");
  const registration=JSON.parse(readFileSync(new URL("../apps/mobile/pilot/firebase-android-apps.json",import.meta.url),"utf8"));
  assert.equal(registration.projectId,"reporeview-e7ca4");assert.notEqual(registration.clients[cfg.appId],registration.clients["io.adminerva.mobile.schoolpilot"]);
 }finally{rmSync(temp,{recursive:true,force:true});}
});

test("interrupted Android password work cannot replay or overlap across Activity recreation",()=>{
 const owner=readFileSync(new URL("../apps/mobile/pilot/SchoolSessionOwner.java",import.meta.url),"utf8");
 const entry=readFileSync(new URL("../apps/mobile/pilot/school-entry.mjs",import.meta.url),"utf8");
 assert.match(owner,/static final java\.util\.concurrent\.atomic\.AtomicBoolean PASSWORD_WORK_PENDING/);
 assert.match(owner,/PASSWORD_WORK_PENDING\.compareAndSet\(false, true\)/);
 assert.match(owner,/if \(PASSWORD_WORK_PENDING\.get\(\)\) \{ resolve\(call, "sign-in-finishing", false\)/);
 assert.match(owner,/if \(!visible && passwordAttempt && !active\) \{ close\("interrupted"\)/);
 assert.match(owner,/ui\.postDelayed\(passwordDeadline, 45000\)/);
 assert.match(owner,/synchronized \(SchoolSessionOwner.class\) \{\s*if \(generation != attempt\)/);
 assert.match(owner,/finally \{ auth.signOut\(\); \}/);
 assert.match(owner,/finally \{\s*PASSWORD_WORK_PENDING\.set\(false\);/);
 const close=owner.slice(owner.indexOf("private void close(String state, String reason)"));
 assert.match(close,/\+\+generation;\s*passwordAttempt = false;\s*finishPasswordProgress\(\)/);
 assert.doesNotMatch(close,/PASSWORD_WORK_PENDING\.set\(false\)/);
 // A retired password attempt must also dispose of any staged Keystore key.
 const passwordFlow=owner.slice(owner.indexOf("void signInWithPassword"),owner.indexOf("private void showPasswordProgress"));
 assert.match(passwordFlow,/if \(disposed \|\| generation != attempt \|\| pending != call \|\| !foreground\) \{\s*if\(staged!=null\)NativeDeviceKey.removeKey\(staged.id\);\s*return;\s*\}/);
 assert.ok(passwordFlow.indexOf("NativeDeviceKey.removeKey(staged.id)")<passwordFlow.indexOf("pendingDeviceKey=staged"));
 assert.ok(passwordFlow.indexOf("pendingDeviceKey=staged")<passwordFlow.indexOf("open(attempt, uid, token)"));
 assert.match(entry,/root.inert=passwordBusy\|\|updateBusy\|\|biometricBusy\|\|updateBlocked/);
 assert.match(entry,/if\(generation!==refreshGeneration\)return/);
 assert.match(entry,/if\(running\|\|passwordBusy\|\|biometricBusy\|\|!idle\(\)\)/);
 assert.match(entry,/"request-timeout"/);assert.match(entry,/"sign-in-finishing"/);assert.match(entry,/"workspace-unavailable"/);
});

test("new pilot acceptance candidate is explicitly signed from reviewed main and never auto-published",()=>{
 const signing=readFileSync(new URL("../.github/workflows/native-android-school-pilot.yml",import.meta.url),"utf8");
 const publishing=readFileSync(new URL("../.github/workflows/native-android-direct-download.yml",import.meta.url),"utf8");
 assert.doesNotMatch(signing,/^  push:/m);
 assert.match(signing,/expected_source_commit:/);
 const pin="504fd038d9d965276d93c3fa735d4e2cc05b2a66";
 assert.ok(signing.includes('APPROVED_SOURCE: "'+pin+'"'));
 assert.ok(publishing.includes('APPROVED_SOURCE: "'+pin+'"'));
 assert.match(signing,/"\$EXPECTED_SOURCE" == "\$APPROVED_SOURCE"/);
 assert.match(signing,/git merge-base --is-ancestor "\$APPROVED_SOURCE" "\$GITHUB_SHA"/);
 assert.match(signing,/git checkout --detach "\$APPROVED_SOURCE"/);
 assert.match(signing,/\[\[ "\$\(git rev-parse HEAD\)" == "\$APPROVED_SOURCE" \]\]/);
 assert.match(signing,/GITHUB_SHA="\$APPROVED_SOURCE" node scripts\/create-native-candidate-receipt\.mjs/);
 assert.match(publishing,/git merge-base --is-ancestor "\$APPROVED_SOURCE" "\$workflow_source"/);
 assert.match(publishing,/git merge-base --is-ancestor "\$workflow_source" "\$GITHUB_SHA"/);
 assert.match(publishing,/--arg sha "\$workflow_source"/);
 assert.match(publishing,/\.workflow_run\.head_sha == \$sha/);
 assert.match(publishing,/SOURCE_SHA=\$APPROVED_SOURCE/);
 assert.match(publishing,/verify "\$dir" android "\$VERSION" "\$expected" "\$SOURCE_SHA" "\$RUN_ID" "\$RUN_ATTEMPT" false/);
 assert.match(publishing,/--target "\$SOURCE_SHA"/);
 assert.match(signing,/if: github\.ref == 'refs\/heads\/main'/);
 assert.match(publishing,/if: github\.ref == 'refs\/heads\/main'/);
 assert.match(signing,/"\$version" == "0\.2\.4"/);
 assert.match(signing,/environment: android-school-pilot/);
 assert.match(signing,/Adminerva-Android-Signed-Release-PENDING-ACCEPTANCE/);
 assert.doesNotMatch(publishing,/^  workflow_run:/m);
 assert.match(publishing,/TAG: android-pilot-v0\.2\.4/);
 assert.match(publishing,/cmp "\$dir\/Adminerva-Pilot-\$VERSION-android-universal\.apk"/);
});


test("admission picker and browser read discard failed results from retired context only",async()=>{
 const {readAdmissionUpload,chooseAdmissionUpload}=await import("../js/core/native-document-export.mjs");
 let current=true;const receipt={uid:"registrar",stillCurrent:()=>current};
 const base={kind:"android",protocol:1,accountUid:"registrar"};
 const error=Error("File unavailable");
 const failed={...base,pickAdmissionDocument:async()=>{throw error;}};
 await assert.rejects(chooseAdmissionUpload(receipt,{client:failed}),/File unavailable/);
 const switched={...base,pickAdmissionDocument:async()=>{current=false;throw error;}};
 assert.equal(await chooseAdmissionUpload(receipt,{client:switched}),null);
 current=true;
 const file=new Blob(["%PDF-"],{type:"application/pdf"});
 file.arrayBuffer=async()=>{throw error;};
 await assert.rejects(readAdmissionUpload(file,receipt),/File unavailable/);
 file.arrayBuffer=async()=>{current=false;throw error;};
 assert.equal(await readAdmissionUpload(file,receipt),null);
});


test("admission image preview is limited to validated selected images and exact picker owner",async()=>{
 const {admissionPickerAvailable,admissionImagePreview,admissionUploadPayload}=await import("../js/core/native-document-export.mjs");
 const client={kind:"android",protocol:1,accountUid:"registrar",pickAdmissionDocument:()=>{}};
 assert.equal(admissionPickerAvailable("registrar",client),true);
 for(const value of [{...client,accountUid:"other"},{...client,protocol:2},{...client,pickAdmissionDocument:null}])
  assert.equal(admissionPickerAvailable("registrar",value),false);
 const png=admissionUploadPayload("iVBORw0KGgo=");
 const image=admissionImagePreview(png);
 assert.equal(image.type,"image/png");assert.equal(image.size,png.size);
 assert.equal(admissionImagePreview(admissionUploadPayload("JVBERi0=")),null);
 assert.throws(()=>admissionImagePreview({...png,size:999}));
 assert.throws(()=>admissionImagePreview({...png,base64:"JVBERi0="}));
 const ui=readFileSync(new URL("../js/school-admin/enrollment.mjs",import.meta.url),"utf8");
 assert.ok(ui.includes("URL.revokeObjectURL(admissionPreviewUrl)"));
 assert.ok(ui.includes('image.removeAttribute("src")'));
 assert.ok(ui.includes('document.addEventListener("adminerva:context-changed"'));
 assert.ok(ui.includes('get("en-documents-native-remove").addEventListener("click"'));
});


test("biometric verification is an explicit local diagnostic, never school admission",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const android=read("PilotHostPlugin.java"),ios=read("PilotHostPlugin.swift"),entry=read("school-entry.mjs"),wire=read("wire-native-pilot.mjs");
 const java=android.slice(android.indexOf("private boolean biometricReady()"),android.indexOf("private AndroidPilotUpdate updater"));
 const swift=ios.slice(ios.indexOf("private func biometricReady()"),ios.indexOf("private var isolationProbe"));
 assert.match(java,/BIOMETRIC_STRONG/);assert.match(java,/BiometricPrompt/);
 assert.match(java,/biometricTest!=null/);assert.match(java,/schoolSession.isBusy\(\)/);
 assert.match(java,/handler.postDelayed/);assert.match(java,/signal.cancel\(\)/);
 assert.match(swift,/deviceOwnerAuthenticationWithBiometrics/);
 assert.match(swift,/!self.schoolBusy/);assert.match(swift,/context.invalidate\(\)/);
 assert.match(swift,/self.biometricTest === context/);
 for(const source of [java,swift])assert.doesNotMatch(source,/customToken|signInWithPassword|redeem\(|confirmSignIn|allowsWorkspace|FirebaseAuth/);
 assert.match(wire,/android.permission.USE_BIOMETRIC/);
 assert.match(wire,/NSFaceIDUsageDescription/);
 assert.match(entry,/await host.testDeviceBiometrics\(\)/);
 assert.match(entry,/Adminerva sign-in is still required/);
});

test("Android resume lock is optional, local, and bound to the existing admitted view",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const owner=read("SchoolSessionOwner.java"),entry=read("school-entry.mjs"),page=read("school-index.html");
 const lock=owner.slice(owner.indexOf("private boolean resumeLockCurrent"),owner.indexOf("private JSONObject deviceResumeRequest"));
 assert.match(owner,/LOCK_AFTER_MS = 60000L/);
 assert.match(owner,/elapsedRealtime\(\) - backgroundSince >= LOCK_AFTER_MS\) sessionLocked = true/);
 assert.match(owner,/if \(sessionLocked\) \{ showResumeLock\(\); return; \}/);
 assert.match(owner,/else if \(foreground && !sessionLocked && view.getVisibility/);
 assert.match(lock,/generation == attempt && owner != null && owner == view && active && foreground/);
 assert.match(lock,/grant.isConfirmed\(\) && grant.allowsWorkspace\(owner.getUrl\(\)\)/);
 assert.match(lock,/if \(!success\)/);
 assert.match(lock,/sessionLocked = false;[\s\S]*owner.setVisibility\(View.VISIBLE\)/);
 assert.match(lock,/Unsaved work may be lost/);
 assert.doesNotMatch(lock,/customToken|FirebaseAuth|redeem\(|loadUrl\(/);
 assert.match(owner,/protectSession = false; sessionLocked = false; backgroundSince = -1L/);
 assert.match(entry,/protectSession:protectSession\(\)/);
 assert.match(page,/id="pilot-resume-lock" type="checkbox"/);
 assert.doesNotMatch(page,/id="pilot-resume-lock"[^>]*checked/);
});

test("iOS resume protection keeps the existing view covered until matching local biometric verification",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const owner=read("SchoolSessionOwner.swift"),entry=read("school-entry.mjs"),plugin=read("PilotHostPlugin.swift");
 assert.match(owner,/private static let lockAfter: TimeInterval = 60/);
 assert.match(owner,/call.getBool\("protectSession"\) == true/);
 assert.match(owner,/ProcessInfo.processInfo.systemUptime - since >= Self.lockAfter/);
 assert.match(owner,/if sessionLocked \{[\s\S]*?if resumeVerified \{/);
 assert.match(owner,/self.resumeContext === context/);
 assert.match(owner,/self.resumeLockCurrent\(attempt, web\)/);
 assert.match(owner,/generation == attempt, web === privateView, active, sessionLocked/);
 assert.match(owner,/gate.confirmed, !gate.closed, let address = web.url/);
 assert.match(owner,/didEnterBackgroundNotification/);
 assert.match(owner,/self.resumeContext\?\.invalidate\(\); self.resumeContext = nil; self.resumeVerified = false/);
 assert.match(owner,/if sessionLocked && action != "cancel"/);
 assert.match(owner,/Unsaved work may be lost/);
 assert.match(plugin,/"biometricResumeSupported": supported && self.biometricReady\(\)/);
 assert.match(entry,/const resumeSupported=info.biometricResumeSupported===true/);
 const lock=owner.slice(owner.indexOf("private func resumeLockCurrent"),owner.indexOf("private func resolve"));
 assert.doesNotMatch(lock,/customToken|FirebaseAuth|redeem\(|web.load\(/);
});

test("native camera returns only bounded JPEG selection through the existing Registrar document flow",async()=>{
 const {admissionCameraAvailable,chooseAdmissionUpload}=await import("../js/core/native-document-export.mjs");
 const read=name=>readFileSync(new URL("../"+name,import.meta.url),"utf8");
 let current=true,calls=0;
 const receipt={uid:"registrar",stillCurrent:()=>current};
 const client={kind:"ios",channel:"restricted-pilot",protocol:1,accountUid:"registrar",
  pickAdmissionDocument:async()=>{throw Error("wrong picker");},
  captureAdmissionPhoto:async()=>{calls++;return {state:"selected",base64:"/9j/"};}};
 assert.equal(admissionCameraAvailable("registrar",client),true);
 assert.equal(admissionCameraAvailable("registrar",{...client,kind:"android"}),true);
 for(const value of [{...client,kind:"desktop"},{...client,channel:"public-preview"},{...client,accountUid:"other"},{...client,protocol:2}]){
  assert.equal(admissionCameraAvailable("registrar",value),false);
  await assert.rejects(chooseAdmissionUpload(receipt,{client:value,camera:true}));
 }
 assert.equal(calls,0);
 assert.deepEqual(await chooseAdmissionUpload(receipt,{client,camera:true}),{base64:"/9j/",contentType:"image/jpeg",size:3});
 await assert.rejects(chooseAdmissionUpload(receipt,{client:{...client,captureAdmissionPhoto:async()=>({state:"selected",base64:"JVBERi0="})},camera:true}));
 await assert.rejects(chooseAdmissionUpload(receipt,{client:{...client,captureAdmissionPhoto:async()=>({state:"denied"})},camera:true}),/Camera access is not allowed/);
 assert.equal(await chooseAdmissionUpload(receipt,{client:{...client,captureAdmissionPhoto:async()=>({state:"canceled"})},camera:true}),null);
 assert.equal(await chooseAdmissionUpload(receipt,{client:{...client,captureAdmissionPhoto:async()=>{current=false;return {state:"selected",base64:"/9j/"};}},camera:true}),null);
 const swift=read("apps/mobile/pilot/SchoolSessionOwner.swift"),wire=read("apps/mobile/pilot/wire-native-pilot.mjs"),bridge=read("apps/mobile/pilot/mobile-bridge-runtime.js"),ui=read("js/school-admin/enrollment.mjs");
 assert.match(swift,/action == "capture-admission"[\s\S]{0,220}route == "school-enrollment.html"/);
 assert.match(swift,/AVCaptureDevice.requestAccess\(for: .video\)/);
 assert.match(swift,/picker === admissionCamera, let id = fileId/);
 assert.match(swift,/data.count <= 2 \* 1024 \* 1024/);
 assert.match(swift,/camera.delegate = nil/);
 assert.doesNotMatch(swift,/UIImageWriteToSavedPhotosAlbum|PHPhotoLibrary/);
 assert.match(wire,/NSCameraUsageDescription/);
 assert.match(bridge,/admissionPicker&&config.admissionCamera==="true"/);
 assert.match(bridge,/exchangeFile\("capture-admission:"\+id/);
 assert.match(ui,/chooseAdmissionUpload\(receipt,\{camera\}\)/);
 assert.match(ui,/get\("en-documents-native-camera"\).addEventListener\("click",\(\)=>void pickNativeAdmission\(true\)\)/);
 assert.match(ui,/await perform\("save_admission_document"/);
});

test("Android capture uses private camera output, bounded normalization and existing owner receipts",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const wire=read("wire-native-pilot.mjs"),owner=read("SchoolSessionOwner.java");
 assert.match(wire,/ActivityResultContracts.TakePicture\(\)/);
 assert.match(wire,/getPackageName\(\)\+"[.]admissioncamera"/);
 assert.match(wire,/android:exported="false" android:grantUriPermissions="true"/);
 assert.match(wire,/path="admission-camera-v1\/"/);
 assert.match(wire,/cameraResult != null/);
 assert.match(owner,/capture-admission:\[0-9\]/);
 assert.match(owner,/!foreground \|\| sessionLocked \|\| !admissionPickContext/);
 assert.match(owner,/zipWriteCurrent\(attempt, epoch, request\)/);
 assert.match(owner,/finally \{ file.delete\(\); \}/);
 assert.match(owner,/options.inJustDecodeBounds = true/);
 assert.match(owner,/android.media.ExifInterface/);
 assert.match(owner,/1800f/);
 assert.match(owner,/data.length <= 2 \* 1024 \* 1024 && documentSignature\(data, "jpg"\)/);
 assert.doesNotMatch(wire,/android.permission.CAMERA|READ_MEDIA_IMAGES|WRITE_EXTERNAL_STORAGE/);
});

test("Android generated activity keeps public lifecycle override visibility",()=>{
 const wire=readFileSync(new URL("../apps/mobile/pilot/wire-native-pilot.mjs",import.meta.url),"utf8");
 assert.match(wire,/@Override public void onDestroy\(\)/);
 assert.doesNotMatch(wire,/@Override protected void onDestroy\(\)/);
});


test("Android FCM connection probe exists only in debug school build and never enables school push",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const wire=read("wire-native-pilot.mjs"),probe=read("NativePushProbe.debug.java"),plugin=read("PilotHostPlugin.java"),entry=read("school-entry.mjs");
 assert.match(wire,/variant==="debug"&&channel==="school-android"/);
 assert.match(wire,/debugImplementation "com.google.firebase:firebase-messaging:25.0.1"/);
 assert.match(wire,/firebase_messaging_auto_init_enabled" android:value="false"/);
 assert.match(wire,/firebase_analytics_collection_enabled" android:value="false"/);
 assert.match(wire,/static boolean supported\(android.app.Activity a\)\{return false;\}/);
 assert.match(probe,/BUSY.compareAndSet\(false, true\)/);
 assert.match(probe,/setPositiveButton\(cleanupOnly \? "Clean up" : "Run test"/);
 assert.match(probe,/if \(!options.equals\(app.getOptions\(\)\)\)/);
 assert.match(probe,/messaging.setAutoInitEnabled\(false\)/);
 assert.match(probe,/putBoolean\(PENDING, true\).commit\(\)/);
 assert.match(probe,/messaging.getToken\(\).addOnCompleteListener/);
 assert.match(probe,/messaging.deleteToken\(\).addOnCompleteListener/);
 assert.match(probe,/if \(cleanupOnly\) \{ cleanup.accept\(false\); return; \}/);
 assert.match(probe,/ui.postDelayed\(timeout, 30000\)/);
 assert.doesNotMatch(probe,/setAutoInitEnabled\(true\)|FirebaseAuth|httpsCallable|register_native_push|subscribeToTopic|Log\./);
 assert.match(plugin,/NativePushProbe.start\(getActivity\(\),state->/);
 assert.match(plugin,/NativePushProbe.busy\(\)/);
 assert.match(entry,/info.nativePushConnectionTest===true/);
 assert.match(entry,/await host.testNativePushConnection\(\)/);
 assert.match(entry,/Background alerts remain disabled/);
});


test("persistent Android biometric sign-in uses a per-use Keystore signature and fresh admission",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const key=read("NativeDeviceKey.java"),owner=read("SchoolSessionOwner.java"),plugin=read("PilotHostPlugin.java"),entry=read("school-entry.mjs"),wire=read("wire-native-pilot.mjs"),bridge=read("mobile-bridge-runtime.js");
 assert.match(key,/KeyPairGenerator.getInstance\(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore"\)/);
 assert.match(key,/setUserAuthenticationRequired\(true\)/);
 assert.match(key,/setUserAuthenticationParameters\(0,KeyProperties.AUTH_BIOMETRIC_STRONG\)/);
 assert.match(key,/setInvalidatedByBiometricEnrollment\(true\)/);
 assert.doesNotMatch(key,/getPrivate\(\).getEncoded|putString\("password"|putString\("token"|refreshToken/);
 assert.match(owner,/deviceResumeRequest\("enroll_native_resume",candidate.id,enrollmentFields,idToken\)/);
 assert.match(owner,/new android.hardware.biometrics.BiometricPrompt.CryptoObject\(signer\)/);
 assert.match(owner,/if\(authenticated!=signer\)/);
 assert.match(owner,/NativeDeviceKey.sign\(authenticated,saved,nonce\)/);
 assert.match(owner,/deviceResumeRequest\("redeem_native_resume",saved.id,fields,null\)/);
 assert.match(owner,/!saved.uid.equals\(uid\)/);
 assert.match(owner,/if\(active\)\{NativeDeviceKey.forget\(activity\);NativePushSession.retire/);
 assert.match(owner,/NativeDeviceKey.remember\(activity,pendingDeviceKey,pendingDeviceUid,pendingDeviceExpiry\)/);
 assert.match(plugin,/schoolSession\(\).resumePersistentSession\(call\)/);
 assert.match(entry,/state\?\.available===true/);
 assert.match(entry,/await host.resumePersistentSession\(\)/);
 assert.match(wire,/"NativeDeviceKey.java"/);
 assert.match(bridge,/api.resumeCredentialId=config.resumeCredential/);
});


test("Android debug push uses the native SDK and verified lease, not browser token storage or remote message content",()=>{
 const read=name=>readFileSync(new URL("../apps/mobile/pilot/"+name,import.meta.url),"utf8");
 const push=read("NativePushSession.debug.java"),receiver=read("NativePushReceiver.debug.java"),owner=read("SchoolSessionOwner.java"),wire=read("wire-native-pilot.mjs"),bridge=read("mobile-bridge-runtime.js");
 for(const action of ["native_push_status","register_native_push","request_native_push_proof","confirm_native_push","activate_native_push","revoke_native_push"])assert.ok(push.includes(action),action);
 assert.match(push,/Tasks.await\(sdk.getToken\(\)\)/);
 assert.match(push,/Tasks.await\(messaging\(context\).deleteToken\(\)\)/);
 assert.match(push,/proof=inbox/);assert.match(push,/inbox.poll\(75,TimeUnit.SECONDS\)/);
 assert.match(push,/committed=prefs\(context\).edit\(\).putBoolean\("active",true\)/);
 assert.match(push,/if\(!current\(epoch,owner\)\)return/);
 assert.match(push,/setContentText\("Open Adminerva to check your inbox."\)/);
 assert.match(push,/p.getLong\("expiry",0\)<=System.currentTimeMillis\(\)/);
 assert.doesNotMatch(push,/putString\("token"|putString\("bearer"|data.get\("title"\)|data.get\("body"\)|subscribeToTopic/);
 assert.match(receiver,/message.getNotification\(\)==null/);
 assert.match(wire,/service android:name=".NativePushReceiver" android:exported="false"/);
 assert.match(owner,/attachNativePush\(view,attempt,uid\)/);
 assert.match(owner,/!uid.equals\(request.optString\("uid"\)\)/);
 assert.match(owner,/NativePushSession.retire\(activity.getApplicationContext\(\)\)/);
 assert.match(bridge,/api.enableNativePush=\(uid,bearer\)=>exchangePush\("enable",uid,bearer\)/);
});
