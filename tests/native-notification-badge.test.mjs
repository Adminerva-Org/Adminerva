import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {publishNativeUnreadBadge} from "../js/core/native-notification-badge.mjs";
import {captureNotificationRoute,notificationRouteCurrent} from "../js/core/notification-routing.mjs";
const require=createRequire(import.meta.url);
const {createDesktopBadge}=require("../apps/desktop/desktop-badge.cjs");
test("only the current account's bounded unread count is projected",()=>{
 const calls=[],native={kind:"desktop",protocol:1,channel:"restricted-pilot",setNotificationBadge:(...args)=>calls.push(args)};
 assert.equal(publishNativeUnreadBadge({native,uid:"a",currentUid:"b",count:7}),false);
 assert.equal(publishNativeUnreadBadge({native:{...native,channel:"public-preview"},uid:"a",currentUid:"a",count:7}),false);
 assert.equal(publishNativeUnreadBadge({native:{...native,accountUid:"b"},uid:"a",currentUid:"a",count:7}),false);
 assert.equal(publishNativeUnreadBadge({native,uid:"a",currentUid:"a",count:-1}),false);
 assert.equal(publishNativeUnreadBadge({native,uid:"a",currentUid:"a",count:400}),true);
 assert.deepEqual(calls,[["a",99]]);
});
test("macOS dock badge clears, invalid counts are ignored, repeated values are deduplicated",()=>{
 const calls=[],app={setBadgeCount:n=>calls.push(n)},win={};
 const badge=createDesktopBadge({app,platform:"darwin"});
 assert.equal(badge.set(win,4),true);
 assert.equal(badge.set(win,4),true);
 assert.equal(badge.set(win,100),false);
 badge.clear();
 assert.deepEqual(calls,[4,0]);
});
test("Windows displays only a generic overlay and clears it when leaving a workspace",()=>{
 const calls=[],win={isDestroyed:()=>false,setOverlayIcon:(icon,description)=>calls.push([icon,description])};
 const nativeImage={createFromBitmap:(pixels,options)=>{assert.equal(pixels.length,1024);assert.equal(options.width,16);return "dot";}};
 const badge=createDesktopBadge({platform:"win32",nativeImage});
 badge.set(win,3);badge.clear();
 assert.deepEqual(calls,[["dot","Unread Adminerva notifications"],[null,""]]);
});
test("native shell never registers browser web push, but browser path remains",()=>{
 const source=readFileSync("js/core/push-notifications.mjs","utf8");
 assert.match(source,/\["desktop","android","ios"\].includes\(window.adminervaClient\?\.kind\)\)return false/);
 assert.match(source,/native-push-not-configured/);
 assert.match(source,/navigator.serviceWorker.register/);
});


test("notification routes preserve the exact canonical destination and reject stale native context",()=>{
 const base={uid:"a",authUid:"a",epoch:1,contextEpoch:2,href:"https://example.test/student-home.html?schoolId=s1",roleReady:true};
 const target="student-assessments.html?schoolId=s1&assessmentId=exam-1";
 for(const kind of ["android","ios","desktop"]){
  const native={kind,channel:"restricted-pilot",protocol:1,...(kind==="desktop"?{}:{accountUid:"a"})};
  const context={...base,native},receipt=captureNotificationRoute(target,context);
  assert.equal(receipt.target,target);assert.equal(notificationRouteCurrent(receipt,context),true);
  for(const patch of [{authUid:"b"},{uid:"b"},{epoch:2},{contextEpoch:3},{roleReady:false},{href:"https://example.test/student-home.html?schoolId=s2"},{native:{...native,channel:"public-preview"}},{native:{...native,protocol:2}},{native:{...native,accountUid:"b"}},{native:undefined}])
   assert.equal(notificationRouteCurrent(receipt,{...context,...patch}),false);
  assert.equal(captureNotificationRoute("https://example.net/private",context).target,"issues.html");
  assert.equal(captureNotificationRoute("mobile-session.html",context).target,"issues.html");
 }
 assert.equal(captureNotificationRoute(target,{...base,native:{kind:"android",channel:"restricted-pilot",protocol:1}}),null);
 assert.equal(captureNotificationRoute(target,{...base,authUid:"b"}),null);
 const browser=captureNotificationRoute(target,base);assert.equal(browser.client,"browser");assert.equal(notificationRouteCurrent(browser,base),true);
});

test("in-app notification clicks check current receipt before reads and again before navigation",()=>{
 const source=readFileSync("js/core/notifications.mjs","utf8");
 const click=source.slice(source.indexOf('link.addEventListener("click"'),source.indexOf('const meta=make("div"'));
 assert.match(click,/if\(!notificationRouteCurrent\(receipt,routeContext\(\)\)\)\{event.preventDefault\(\);return;\}/);
 assert.match(click,/receipt.client==="browser"&&/);
 assert.match(click,/request===openRequest&&notificationRouteCurrent\(receipt,routeContext\(\)\)\)window.location.assign\(receipt.target\)/);
 assert.doesNotMatch(click,/window.open\(|openExternal\(/);
});


test("mobile badge projection requires exact native owner UID even when absent",()=>{
 const calls=[];
 for(const kind of ["android","ios"]){
  const native={kind,protocol:1,channel:"restricted-pilot",setNotificationBadge:(...args)=>calls.push(args)};
  for(const accountUid of [undefined,"","other"])assert.equal(publishNativeUnreadBadge({native:{...native,accountUid},uid:"a",currentUid:"a",count:3}),false);
  assert.equal(publishNativeUnreadBadge({native:{...native,accountUid:"a"},uid:"a",currentUid:"a",count:3}),true);
 }
 assert.deepEqual(calls,[["a",3],["a",3]]);
});
test("mobile notification center reprojects on native resume and discloses push boundary",()=>{
 const source=readFileSync("js/core/notifications.mjs","utf8");
 assert.ok(source.includes('window.addEventListener("adminerva-native-workspace-foreground",projectBadge)'));
 assert.ok(source.includes('native.accountUid===state.user.uid'));
 assert.ok(source.includes('Background push notifications are not enabled'));
 assert.ok(source.includes('close.setAttribute("aria-label","Close notification center")'));
});


test("in-app notification links reject duplicate scope selectors including encoded aliases",()=>{
 const context={uid:"a",authUid:"a",epoch:1,contextEpoch:2,href:"https://example.test/student-home.html",roleReady:true,native:{kind:"android",channel:"restricted-pilot",protocol:1,accountUid:"a"}};
 const valid="student-subject.html?offeringId=class-1&schoolId=school-a#class-stream";
 assert.equal(captureNotificationRoute(valid,context).target,valid);
 for(const target of ["student-subject.html?offeringId=a&offeringId=b","student-assessments.html?schoolId=a&%73choolId=b","student-assessments.html?assessmentId=a&assessmentId=b","people-access.html?personId=a&personId=b","student-dashboard.html?studentId=a&studentId=b"]){
  assert.equal(captureNotificationRoute(target,context).target,"issues.html");
 }
});


test("native push status and explicit controls fail before browser registration side effects",()=>{
 const source=readFileSync("js/core/push-notifications.mjs","utf8");
 const state=source.slice(source.indexOf("export async function getDevicePushState"),source.indexOf("export async function enableDevicePush"));
 assert.ok(state.indexOf('reason:"native-push-not-configured"')>=0);
 assert.ok(state.indexOf('reason:"native-push-not-configured"')<state.indexOf("await loadPushConfig()"));
 const enable=source.slice(source.indexOf("export async function enableDevicePush"),source.indexOf("async function currentDeviceId"));
 assert.ok(enable.indexOf("Background push is not enabled")<enable.indexOf("setDeviceOptOut(uid,false)"));
 const disable=source.slice(source.indexOf("export async function disableDevicePush"),source.indexOf("export async function sendTestPush"));
 assert.ok(disable.indexOf("Background push is not enabled")<disable.indexOf("setDeviceOptOut(uid,true)"));
 const settings=readFileSync("js/settings/account-preferences.mjs","utf8");
 assert.ok(settings.includes('state.reason==="native-push-not-configured"'));
 const click=settings.slice(settings.indexOf('enablePush?.addEventListener("click"'),settings.indexOf('testPush?.addEventListener("click"'));
 assert.doesNotMatch(click,/savePushPreferences\(/);
 assert.ok(click.includes("result?.enabled"));
});

test("legacy browser push excludes native or unknown transports, including test and release fan-out",()=>{
 const {browserPushEligible,nativeInboxSignal}=require("../functions/push-transport-policy.js");
 const record={ownerUid:"a",enabled:true,token:"synthetic-token-".repeat(3),platform:"Android"};
 assert.equal(browserPushEligible(record,"a"),true);
 for(const patch of [{transport:"native-android"},{transport:"native-ios"},{transport:null},{transport:"unknown"},{ownerUid:"b"},{enabled:false},{token:"short"},{token:"x".repeat(4097)}])
  assert.equal(browserPushEligible({...record,...patch},"a"),false);
 const source=readFileSync("functions/index.js","utf8");
 assert.ok(source.includes("filter(device=>browserPushEligible(device.data(),uid))"));
 assert.ok(source.includes("if(!browser&&!native)return"));
 assert.ok(source.includes("await messaging.send({...nativeInboxSignal(data.platform),token})"));
 assert.ok(source.includes("filter(data=>browserPushEligible(data,data?.ownerUid))"));
 for(const platform of ["android","ios"]){
  const signal=nativeInboxSignal(platform);
  assert.deepEqual(signal.data,{adminervaKind:"inbox_refresh",protocol:"1"});
  assert.equal(Object.hasOwn(signal,"notification"),false);
  assert.doesNotMatch(JSON.stringify(signal),/token|ownerUid|schoolId|sourceId|title|body|target/);
 }
 assert.equal(nativeInboxSignal("web"),null);
 const rules=readFileSync("firestore.rules","utf8");
 const deviceRules=rules.slice(rules.indexOf("match /push_devices/"),rules.indexOf("function practiceMissionIds"));
 assert.match(deviceRules,/data.keys\(\).hasOnly\(\["ownerUid","token","enabled","platform","userAgent","updatedAt"\]\)/);
 assert.match(deviceRules,/!resource.data.keys\(\).hasAny\(\["transport"\]\)/);
 assert.match(deviceRules,/allow update: if signedIn\(\) && existingBrowserDevice\(\)/);
});


test("native push registration uses canonical validation and atomic ownership, rotation and revoke",async()=>{
 const {createNativePushRegistration,LEASE_MS}=require("../functions/native-push-registration.js");
 const rows=new Map(),writes=[];
 const db={doc:path=>path,runTransaction:async fn=>{
  const pending=[];
  const result=await fn({get:async path=>({exists:rows.has(path),data:()=>rows.get(path)}),
    set:(path,value)=>pending.push(["set",path,value]),delete:path=>pending.push(["delete",path])});
  for(const [op,path,value] of pending){writes.push(op);if(op==="set")rows.set(path,value);else rows.delete(path);}
  return result;
 }};
 const clock=1700000000000,epoch=clock/1000;
 let validationCalls=0,revocationCalls=0,verdict="valid",active=false;
 const service=createNativePushRegistration({db,Timestamp:{fromMillis:ms=>ms},now:()=>clock,enabled:()=>active,
  validateSession:async request=>{validationCalls++;assert.equal(request.data.action,"validate");return {state:verdict};},
  limitRevocation:async()=>{revocationCalls++;}});
 const token="synthetic_registration_token_"+ "a".repeat(32);
 const auth={uid:"a",token:{adminerva_native_handoff:1,adminerva_native_kind:"android",firebase:{sign_in_provider:"custom"},email_verified:true,auth_time:epoch}};
 const request=(action,extra={},identity=auth)=>({auth:identity,data:{action,expectedUid:identity.uid,clientKind:identity.token.adminerva_native_kind,...extra}});
 const registration=request("register_native_push",{token,consent:true});
 await assert.rejects(service(registration),{code:"failed-precondition"});
 assert.equal(validationCalls,0);assert.equal(writes.length,0);
 active=true;
 await assert.rejects(service({...registration,auth:{...auth,token:{...auth.token,adminerva_native_handoff:0}}}),{code:"unauthenticated"});
 verdict="revoked";await assert.rejects(service(registration),{code:"permission-denied"});verdict="valid";
 await assert.rejects(service(request("register_native_push",{token,consent:false})),{code:"invalid-argument"});
 await assert.rejects(service(request("register_native_push",{token,consent:true,ownerUid:"b"})),{code:"invalid-argument"});
 assert.equal(writes.length,0);
 const result=await service(registration),path="push_devices/"+result.deviceId;
 assert.equal(result.state,"pending-verification");assert.equal(result.expiresAtMs,clock+LEASE_MS);
 assert.match(result.deviceId,/^[a-f0-9]{40}$/);assert.equal(Object.hasOwn(result,"token"),false);
 assert.equal(rows.get(path).enabled,false);assert.equal(rows.get(path).transport,"native-android");
 assert.equal(rows.get(path).nativeLeaseExpiresAt,clock+LEASE_MS);
 assert.equal(Object.hasOwn(rows.get(path),"expiresAt"),false);
 const other={...auth,uid:"b"};
 await assert.rejects(service(request("register_native_push",{token,consent:true},other)),{code:"permission-denied"});
 await assert.rejects(service(request("revoke_native_push",{deviceId:result.deviceId},other)),{code:"permission-denied"});
 const older={...auth,token:{...auth.token,auth_time:epoch-1}};
 await assert.rejects(service(request("register_native_push",{token,consent:true},older)),{code:"permission-denied"});
 const rotated=await service(request("register_native_push",{token:token+"b",consent:true,previousDeviceId:result.deviceId}));
 assert.equal(rows.has(path),false);assert.equal(rows.size,1);
 await assert.rejects(service(request("revoke_native_push",{deviceId:rotated.deviceId},older)),{code:"permission-denied"});
 active=false;verdict="revoked";
 const beforeCleanup=validationCalls;
 assert.deepEqual(await service(request("revoke_native_push",{deviceId:rotated.deviceId})),{state:"revoked"});
 assert.deepEqual(await service(request("revoke_native_push",{deviceId:rotated.deviceId})),{state:"revoked"});
 assert.equal(validationCalls,beforeCleanup);
 assert.ok(revocationCalls>=2);
 assert.equal(rows.size,0);
 active=true;verdict="valid";
 // Existing browser token hash must never be adopted by native registration.
 rows.set(path,{ownerUid:"a",token,enabled:true});
 await assert.rejects(service(registration),{code:"permission-denied"});
 assert.equal(rows.get(path).enabled,true);
 const index=readFileSync("functions/index.js","utf8");
 assert.match(index,/validateSession:validateNativeAdmission/);
 assert.match(index,/nativePushRegistration=createNativePushRegistration\([\s\S]{0,750}enabled:nativePilot.nativePushEnabled/);
});


test("native token expiration uses a dedicated server-only TTL and legacy admin wildcard excludes push devices",()=>{
 const rules=readFileSync("firestore.rules","utf8"),indexes=JSON.parse(readFileSync("firestore.indexes.json","utf8"));
 const wildcard=rules.slice(rules.indexOf("match /{collection}/{document}"),rules.indexOf("// V4 school collections"));
 assert.match(wildcard,/collection != "push_devices"/);
 assert.deepEqual(indexes.fieldOverrides.find(row=>row.collectionGroup==="push_devices"&&row.fieldPath==="nativeLeaseExpiresAt"),
  {collectionGroup:"push_devices",fieldPath:"nativeLeaseExpiresAt",ttl:true,indexes:[]});
 const source=readFileSync("js/core/push-notifications.mjs","utf8");
 const depart=source.slice(source.indexOf("export async function departPushAccount"),source.indexOf("export async function disableDevicePush"));
 assert.ok(depart.indexOf("native-push-not-configured")<depart.indexOf("await currentDeviceId"));
});

test("native push possession proof is transport-only, expiring, bounded, and does not enable delivery",async()=>{
 const {createNativePushRegistration,PROOF_MS}=require("../functions/native-push-registration.js");
 const {nativePushProofMessage,nativePushEligible}=require("../functions/push-transport-policy.js");
 const rows=new Map(),sent=[];
 const db={doc:path=>path,runTransaction:async fn=>{
  const pending=[];
  const result=await fn({get:async path=>({exists:rows.has(path),data:()=>structuredClone(rows.get(path))}),
   set:(path,value)=>pending.push(["set",path,structuredClone(value)]),delete:path=>pending.push(["delete",path])});
  for(const [op,path,value] of pending){if(op==="set")rows.set(path,value);else rows.delete(path);}
  return result;
 }};
 let clock=1700000000000,enabled=false,delivery=false,verdict="valid",failTransport=false;
 const auth={uid:"a",token:{adminerva_native_handoff:1,adminerva_native_kind:"android",firebase:{sign_in_provider:"custom"},email_verified:true,auth_time:clock/1000}};
 const token="synthetic_registration_token_"+ "b".repeat(32);
 const request=(action,extra={},identity=auth)=>({auth:identity,data:{action,expectedUid:identity.uid,clientKind:identity.token.adminerva_native_kind,...extra}});
 const service=createNativePushRegistration({db,Timestamp:{fromMillis:ms=>ms},now:()=>clock,enabled:()=>enabled,deliveryEnabled:()=>delivery,
  validateSession:async()=>({state:verdict}),limitRevocation:async()=>{},
  sendProof:async payload=>{if(failTransport)throw Error("synthetic transport failure");sent.push(payload);}});
 const register=()=>service(request("register_native_push",{token,consent:true}));
 const ask=(deviceId,identity=auth)=>service(request("request_native_push_proof",{deviceId},identity));
 const confirm=(deviceId,nonce,identity=auth)=>service(request("confirm_native_push",{deviceId,nonce},identity));
 await assert.rejects(register(),{code:"failed-precondition"});
 assert.equal(sent.length,0);enabled=true;
 const {deviceId}=await register(),path="push_devices/"+deviceId;
 const other={...auth,uid:"b"};
 await assert.rejects(ask(deviceId,other),{code:"permission-denied"});
 await assert.rejects(confirm(deviceId,"x".repeat(43)),{code:"failed-precondition"});
 const proof=await ask(deviceId),nonce=sent.at(-1).nonce;
 assert.deepEqual(proof,{state:"proof-requested",deviceId,expiresAtMs:clock+PROOF_MS});
 assert.equal(sent.at(-1).token,token);
 assert.match(nonce,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(JSON.stringify(proof).includes(nonce),false);
 assert.equal(JSON.stringify(rows.get(path)).includes(nonce),false);
 assert.match(rows.get(path).proofDigest,/^[a-f0-9]{64}$/);
 assert.equal(rows.get(path).enabled,false);
 await assert.rejects(ask(deviceId),{code:"failed-precondition"});
 await assert.rejects(confirm(deviceId,nonce,other),{code:"permission-denied"});
 const old={...auth,token:{...auth.token,auth_time:auth.token.auth_time-1}};
 await assert.rejects(confirm(deviceId,nonce,old),{code:"permission-denied"});
 for(let i=0;i<5;i++)await assert.rejects(confirm(deviceId,"x".repeat(43)),{code:"permission-denied"});
 assert.equal(rows.get(path).proofAttempts,5);
 await assert.rejects(confirm(deviceId,nonce),{code:"failed-precondition"});
 clock+=PROOF_MS;
 await assert.rejects(confirm(deviceId,nonce),{code:"failed-precondition"});
 await ask(deviceId);const replacement=sent.at(-1).nonce;
 assert.notEqual(nonce,replacement);
 await assert.rejects(confirm(deviceId,nonce),{code:"permission-denied"});
 verdict="revoked";await assert.rejects(confirm(deviceId,replacement),{code:"permission-denied"});verdict="valid";
 assert.deepEqual(await confirm(deviceId,replacement),{state:"verified-inactive",deviceId});
 assert.equal(rows.get(path).enabled,false);
 assert.equal(rows.get(path).state,"verified-inactive");
 assert.equal(Object.hasOwn(rows.get(path),"proofDigest"),false);
 await assert.rejects(confirm(deviceId,replacement),{code:"permission-denied"});
 const activate=()=>service(request("activate_native_push",{deviceId}));
 await assert.rejects(activate(),{code:"failed-precondition"});
 assert.equal(nativePushEligible(rows.get(path),"a",clock),false);
 delivery=true;
 assert.deepEqual(await activate(),{state:"active",deviceId,expiresAtMs:rows.get(path).expiresAtMs});
 assert.equal(nativePushEligible(rows.get(path),"a",clock),true);
 assert.equal(nativePushEligible(rows.get(path),"b",clock),false);
 assert.equal(nativePushEligible(rows.get(path),"a",rows.get(path).expiresAtMs),false);
 assert.equal(browserPushEligibleForNativeRecord(rows.get(path)),false);
 function browserPushEligibleForNativeRecord(row){return require("../functions/push-transport-policy.js").browserPushEligible(row,"a");}
 // A failed send retains a disabled candidate until timeout; no nonce leaks.
 await register();failTransport=true;
 await assert.rejects(ask(deviceId),{code:"unavailable"});
 assert.equal(rows.get(path).enabled,false);
 assert.equal(rows.get(path).state,"pending-verification");
 await assert.rejects(ask(deviceId),{code:"failed-precondition"});
 enabled=false;
 await assert.rejects(ask(deviceId),{code:"failed-precondition"});
 await service(request("revoke_native_push",{deviceId}));assert.equal(rows.size,0);
 for(const kind of ["android","ios"]){
  const message=nativePushProofMessage(kind,"z".repeat(43));
  assert.deepEqual(message.data,{adminervaKind:"device_proof",protocol:"1",nonce:"z".repeat(43)});
  assert.doesNotMatch(JSON.stringify(message),/ownerUid|schoolId|sourceId|title|body|target|notification/);
 }
 assert.equal(nativePushProofMessage("android","invalid"),null);
 const source=readFileSync("functions/index.js","utf8");
 assert.match(source,/enabled:nativePilot.nativePushEnabled,accountAllowed:nativePilot.nativePushAccountAllowed,deliveryEnabled:nativePilot.nativePushDeliveryEnabled/);
 assert.match(source,/await messaging.send\(\{\.\.\.message,token\}\)/);
});
