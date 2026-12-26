import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {validFlowId,recentProviderAuth,currentApprovalProof} from "../js/core/native-connect-model.mjs";
const require=createRequire(import.meta.url);
const {generatePairing}=require("../apps/desktop/native-auth-protocol.cjs");
const {createNativeClientHandoffService}=require("../functions/native-client-handoff.js");
const {parse}=JSON;
function fakeDb(){
 const data=new Map();
 const clone=x=>structuredClone(x);
 function ref(path){return {
  path,
  async get(){const row=data.get(path);return {exists:!!row,data:()=>clone(row)};},
  async create(row){if(data.has(path))throw Object.assign(Error("exists"),{code:6});data.set(path,clone(row));}
 };}
 return {
  data,
  doc:ref,
  collection(path){return {doc:id=>({...ref(path+"/"+id),collection:child=>({limit:count=>({get:async()=>({docs:[...data.keys()].filter(k=>k.startsWith(path+"/"+id+"/"+child+"/")&&k.split("/").length===4).slice(0,count).map(k=>({id:k.split("/").at(-1)}))})})})})};},
  async runTransaction(fn){
   const updates=[];
   const tx={
    get:r=>r.get(),
    update:(r,fields)=>updates.push([r.path,fields])
   };
   const result=await fn(tx);
   for(const [path,fields] of updates)data.set(path,{...data.get(path),...clone(fields)});
   return result;
  }
 };
}
const Timestamp={fromMillis:ms=>({epochMillis:ms})};
const users=new Map([["student-uid",{uid:"student-uid",email:"student@example.edu",emailVerified:true,disabled:false}]]);
const auth={
 async getUser(uid){return users.get(uid)||{uid,disabled:true};},
 async createCustomToken(uid,claims){
  assert.equal(claims?.adminerva_native_handoff,1);
  assert.ok(["desktop","android","ios"].includes(claims?.adminerva_native_kind));
  assert.deepEqual(Object.keys(claims).sort(),["adminerva_native_handoff","adminerva_native_kind"]);
  return "private-custom-token-for-"+uid;
 }
};
let now=1700000000000;
const clock=()=>now;
const enabled=()=>true;
const signed={auth:{uid:"student-uid",token:{email_verified:true,email:"student@example.edu",auth_time:Math.floor(now/1000)}}};
function service(db,flag=enabled,pilotAccountAllowed=uid=>uid==="student-uid"){return createNativeClientHandoffService({db,auth,Timestamp,now:clock,enabled:flag,limiter:async()=>true,pilotAccountAllowed});}
function request(pairing,action,extra={},signedIn=false){
 return {data:{action,flowId:pairing.flowId,...(action==="authorize"&&signedIn?{expectedUid:signed.auth.uid}:{}),...extra},...(signedIn?signed:{})};
}
test("native pairing keeps verifier and confirmation code out of the system-browser link",()=>{
 const p=generatePairing();
 assert.ok(validFlowId(p.flowId));assert.match(p.challenge,/^[A-Za-z0-9_-]{43}$/);
 assert.match(p.confirmationCode,/^\d{8}$/);
 assert.equal(p.browserUrl,"https://adminerva-org.github.io/Adminerva/native-connect.html?flow="+p.flowId);
 assert.doesNotMatch(p.browserUrl,new RegExp(p.verifier+"|"+p.confirmationCode));
 assert.equal(createHash("sha256").update(Buffer.from(p.verifier,"base64url")).digest("base64url"),p.challenge);
});
test("handoff is disabled by default without any Firestore write or token issuance",async()=>{
 const db=fakeDb(),p=generatePairing(),h=service(db,()=>false);
 await assert.rejects(h(request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode})),
  {code:"failed-precondition"});
 assert.equal(db.data.size,0);
});
test("fresh verified browser approval and original verifier yield one token, no school state mutation",async()=>{
 const db=fakeDb(),h=service(db),p=generatePairing();
 now=1700000000000;
 const begin=request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode});
 assert.equal((await h(begin)).state,"waiting");
 const stored=db.data.get("native_client_handoffs/"+p.flowId);
 assert.equal(stored.authorizedUid,null);assert.equal(stored.challenge,p.challenge);
 assert.equal(stored.confirmationCode,undefined);assert.equal(stored.verifier,undefined);
 assert.equal((await h(request(p,"redeem",{verifier:p.verifier}))).state,"waiting");
 await assert.rejects(h(request(p,"authorize",{confirmationCode:p.confirmationCode},false)),
  {code:"unauthenticated"});
 assert.equal((await h(request(p,"authorize",{confirmationCode:p.confirmationCode},true))).state,"approved");
 const result=await h(request(p,"redeem",{verifier:p.verifier}));
 assert.deepEqual(result,{state:"authorized",uid:"student-uid",customToken:"private-custom-token-for-student-uid"});
 assert.deepEqual(await h(request(p,"redeem",{verifier:p.verifier})),{state:"unavailable"});
 assert.deepEqual([...db.data.keys()],["native_client_handoffs/"+p.flowId]);
});
test("wrong code attempts lock a pairing; a wrong verifier never grants access",async()=>{
 const db=fakeDb(),h=service(db),p=generatePairing();
 await h(request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode}));
 for(let i=0;i<5;i++)await assert.rejects(
  h(request(p,"authorize",{confirmationCode:p.confirmationCode==="00000000"?"11111111":"00000000"},true)),
  {code:"permission-denied"});
 await assert.rejects(h(request(p,"authorize",{confirmationCode:p.confirmationCode},true)),
  {code:"resource-exhausted"});
 assert.equal(db.data.get("native_client_handoffs/"+p.flowId).status,"locked");
 const other=generatePairing();
 await h(request(other,"begin",{clientKind:"desktop",challenge:other.challenge,confirmationCode:other.confirmationCode}));
 await h(request(other,"authorize",{confirmationCode:other.confirmationCode},true));
 await assert.rejects(h(request(other,"redeem",{verifier:p.verifier})),{code:"permission-denied"});
 assert.equal((await h(request(other,"redeem",{verifier:other.verifier}))).state,"authorized");
});
test("expired, disabled, stale-session and canceled handoffs cannot issue tokens",async()=>{
 const db=fakeDb(),h=service(db),p=generatePairing();
 now=1700000000000;
 await h(request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode}));
 const old=signed.auth.token.auth_time;
 signed.auth.token.auth_time=Math.floor((now-700000)/1000);
 await assert.rejects(h(request(p,"authorize",{confirmationCode:p.confirmationCode},true)),{code:"failed-precondition"});
 signed.auth.token.auth_time=old;
 assert.equal((await h(request(p,"cancel",{verifier:p.verifier}))).state,"canceled");
 assert.equal((await h(request(p,"redeem",{verifier:p.verifier}))).state,"unavailable");
 const expired=generatePairing();
 await h(request(expired,"begin",{clientKind:"desktop",challenge:expired.challenge,confirmationCode:expired.confirmationCode}));
 now+=300001;
 await assert.rejects(h(request(expired,"authorize",{confirmationCode:expired.confirmationCode},true)),{code:"failed-precondition"});
 assert.equal((await h(request(expired,"redeem",{verifier:expired.verifier}))).state,"expired");
 now=1700000000000;
});
test("browser authorization UI never inserts an OS credential into query strings",()=>{
 const html=readFileSync(new URL("../native-connect.html",import.meta.url),"utf8");
 const js=readFileSync(new URL("../js/core/native-connect.mjs",import.meta.url),"utf8");
 assert.match(html,/id="native-pair-code"/);
 assert.match(js,/getFunctions\(app,"asia-southeast1"\)/);
 assert.doesNotMatch(js,/createCustomToken|signInWithCustomToken|localStorage\.setItem/);
 assert.doesNotMatch(html,/auth-guard/);
 assert.match(html,/adminerva-loader\.js/);
});

test("native handoff records have TTL, and are denied to every browser role",()=>{
 const indexes=JSON.parse(readFileSync(new URL("../firestore.indexes.json",import.meta.url),"utf8"));
 assert.deepEqual(indexes.fieldOverrides.filter(row=>row.collectionGroup==="native_client_handoffs"),
  [{collectionGroup:"native_client_handoffs",fieldPath:"expiresAt",ttl:true,indexes:[]}]);
 const rules=readFileSync(new URL("../firestore.rules",import.meta.url),"utf8");
 assert.match(rules,/match \/native_client_handoffs\/\{handoffId\} \{ allow read, write: if false; \}/);
});

test("account disable and provider token revocation prevent credential issuance",async()=>{
 now=1700000000000;
 signed.auth.token.auth_time=Math.floor(now/1000);
 const db=fakeDb(),h=service(db),p=generatePairing();
 await h(request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode}));
 await h(request(p,"authorize",{confirmationCode:p.confirmationCode},true));
 const account=users.get("student-uid");
 try{
  account.disabled=true;
  await assert.rejects(h(request(p,"redeem",{verifier:p.verifier})),{code:"permission-denied"});
  account.disabled=false;
  account.tokensValidAfterTime=new Date(now+1000).toUTCString();
  await assert.rejects(h(request(p,"redeem",{verifier:p.verifier})),{code:"unauthenticated"});
  assert.equal(db.data.get("native_client_handoffs/"+p.flowId).status,"approved");
 }finally{
  account.disabled=false;
  delete account.tokensValidAfterTime;
 }
 const second=generatePairing();
 await h(request(second,"begin",{clientKind:"desktop",challenge:second.challenge,confirmationCode:second.confirmationCode}));
 const account2=users.get("student-uid");
 try{
  account2.tokensValidAfterTime=new Date(now+1000).toUTCString();
  await assert.rejects(h(request(second,"authorize",{confirmationCode:second.confirmationCode},true)),{code:"unauthenticated"});
 }finally{delete account2.tokensValidAfterTime;}
});

test("native sign-in refuses to run enabled without a server rate limiter",async()=>{
 const db=fakeDb(),p=generatePairing();
 const noLimiter=createNativeClientHandoffService({db,auth,Timestamp,now:clock,enabled:()=>true});
 await assert.rejects(noLimiter(request(p,"begin",{
  clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode
 })),{code:"failed-precondition"});
 assert.equal(db.data.size,0);
});

test("browser approval uses separate in-memory Auth and explicit fresh OAuth verification",()=>{
 const js=readFileSync(new URL("../js/core/native-connect.mjs",import.meta.url),"utf8");
 const html=readFileSync(new URL("../native-connect.html",import.meta.url),"utf8");
 const core=readFileSync(new URL("../js/core/firebase-core.js",import.meta.url),"utf8");
 assert.match(js,/initializeApp\(firebaseConfig,"adminerva-device-approval"\)/);
 assert.match(js,/initializeAuth\(app,\{persistence:inMemoryPersistence/);
 assert.match(js,/signInWithPopup\(approvalAuth,provider\)/);
 assert.match(js,/getIdTokenResult\(true\)/);
 assert.match(js,/freshProof\(user\)/);
 assert.match(js,/prompt:"select_account"/);
 assert.match(js,/confirmationCode,expectedUid/);
 assert.match(js,/signOut\(approvalAuth\)/);
 assert.doesNotMatch(js,/firebase-core\.js|getAuth\(|signOut\(auth\)|localStorage\.setItem|sessionStorage\.setItem|signInWithCustomToken/);
 assert.match(core,/import \{ firebaseConfig \} from "\.\/firebase-config\.mjs"/);
 assert.match(html,/id="native-use-another"/);
 assert.match(html,/does not sign out your existing Adminerva website account/);
});
test("device approval proof expires and rejects account or email changes",()=>{
 const now=1700000000000,user={uid:"a",email:"a@example.edu",emailVerified:true};
 const proof={uid:"a",email:user.email,verifiedAt:now};
 const valid=(patch={})=>currentApprovalProof({user,currentUser:user,proof,now,...patch});
 assert.equal(valid(),true);
 assert.equal(valid({currentUser:{...user,uid:"b"}}),false);
 assert.equal(valid({currentUser:{...user,email:"b@example.edu"}}),false);
 assert.equal(valid({user:{...user,emailVerified:false}}),false);
 assert.equal(valid({now:now+240000}),false);
 assert.equal(valid({now:now-1}),false);
 assert.equal(valid({proof:null}),false);
 for(const [age,expected] of [[0,true],[239999,true],[240000,false],[-30001,false]])assert.equal(recentProviderAuth(new Date(now-age).toISOString(),now),expected);
 assert.equal(recentProviderAuth("invalid",now),false);
});
test("approval must match the displayed UID before the code can consume an attempt",async()=>{
 now=1700000000000;signed.auth.token.auth_time=Math.floor(now/1000);
 const db=fakeDb(),h=service(db),p=generatePairing();
 await h(request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode}));
 for(const expectedUid of [undefined,"other-account",["student-uid"]]){
  await assert.rejects(h(request(p,"authorize",{confirmationCode:p.confirmationCode,expectedUid},true)),{code:"unauthenticated"});
  const row=db.data.get("native_client_handoffs/"+p.flowId);
  assert.equal(row.status,"waiting");assert.equal(row.attempts,0);assert.equal(row.authorizedUid,null);
 }
 assert.equal((await h(request(p,"authorize",{confirmationCode:p.confirmationCode},true))).state,"approved");
});

test("native pilot admission defaults to deny and removal prevents token issuance",async()=>{
 now=1700000000000;
 signed.auth.token.auth_time=Math.floor(now/1000);
 const db=fakeDb(),p=generatePairing();
 const closed=createNativeClientHandoffService({db,auth,Timestamp,now:clock,enabled,limiter:async()=>true});
 const begin=request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode});
 await closed(begin);
 const approve=request(p,"authorize",{confirmationCode:p.confirmationCode},true);
 await assert.rejects(closed(approve),{code:"permission-denied"});
 let allowed=true;
 const pilot=service(db,enabled,uid=>allowed&&uid==="student-uid");
 await pilot(approve);
 allowed=false;
 await assert.rejects(pilot(request(p,"redeem",{verifier:p.verifier})),{code:"permission-denied"});
 assert.equal(db.data.get("native_client_handoffs/"+p.flowId).status,"approved");
});

test("mobile pairing is independently disabled by default, even when desktop is enabled",async()=>{
 const db=fakeDb(),h=service(db);
 for(const clientKind of ["android","ios"]){
  const p=generatePairing();
  await assert.rejects(h(request(p,"begin",{clientKind,challenge:p.challenge,confirmationCode:p.confirmationCode})),{code:"failed-precondition"});
 }
 assert.equal(db.data.size,0);
});
test("mobile pilot reuses canonical identity, challenge and one-use exchange, with a platform kill switch",async()=>{
 now=1700000000000;
 signed.auth.token.auth_time=Math.floor(now/1000);
 const db=fakeDb();
 let allowed=true;
 const h=createNativeClientHandoffService({db,auth,Timestamp,now:clock,enabled,
  limiter:async()=>true,pilotAccountAllowed:uid=>uid==="student-uid",
  clientKindEnabled:kind=>kind==="desktop"||(allowed&&kind==="android")});
 const p=generatePairing();
 await h(request(p,"begin",{clientKind:"android",challenge:p.challenge,confirmationCode:p.confirmationCode}));
 assert.equal(db.data.get("native_client_handoffs/"+p.flowId).clientKind,"android");
 const approve=request(p,"authorize",{confirmationCode:p.confirmationCode},true);
 allowed=false;
 await assert.rejects(h(approve),{code:"failed-precondition"});
 allowed=true;
 await h(approve);
 allowed=false;
 assert.deepEqual(await h(request(p,"redeem",{verifier:p.verifier})),{state:"unavailable"});
 allowed=true;
 assert.deepEqual(await h(request(p,"redeem",{verifier:p.verifier})),{state:"authorized",uid:"student-uid",customToken:"private-custom-token-for-student-uid"});
 assert.deepEqual(await h(request(p,"redeem",{verifier:p.verifier})),{state:"unavailable"});
});

test("native provenance claims originate from the redeemed handoff and are not account-wide permissions",()=>{
 const source=readFileSync(new URL("../functions/native-client-handoff.js",import.meta.url),"utf8");
 assert.match(source,/auth\.createCustomToken\(outcome,\{adminerva_native_handoff:1,adminerva_native_kind:row\.clientKind\}\)/);
 assert.doesNotMatch(source,/setCustomUserClaims/);
});


test("native rollout refuses partial deployment configuration and selects platforms independently",()=>{
 const {nativePilotConfiguration}=require("../functions/native-pilot-configuration.js");
 const ready={ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"true",ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true",ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"synthetic-test-key".repeat(3),ADMINERVA_NATIVE_PILOT_UIDS:"test-a, test-b",ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED:"true"};
 const complete=nativePilotConfiguration(ready);
 assert.equal(complete.enabled(),true);assert.equal(complete.clientKindEnabled("desktop"),true);
 assert.equal(complete.clientKindEnabled("android"),false);assert.equal(complete.clientKindEnabled("ios"),false);
 assert.equal(complete.pilotAccountAllowed("test-a"),true);assert.equal(complete.pilotAccountAllowed("test-b"),true);
 assert.equal(complete.pilotAccountAllowed("test"),false);assert.equal(complete.pilotAccountAllowed("test-a "),false);
 for(const patch of [{ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"false"},{ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"false"},{ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"short"},{ADMINERVA_NATIVE_PILOT_UIDS:" , "},{ADMINERVA_NATIVE_PILOT_UIDS:"bad\nuid"},{ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED:"false"}]){
  const disabled=nativePilotConfiguration({...ready,...patch});
  assert.equal(disabled.enabled(),false);assert.equal(disabled.clientKindEnabled("desktop"),false);
  assert.equal(disabled.pilotAccountAllowed("test-a"),false);
 }
 const mobile=nativePilotConfiguration({...ready,ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED:"false",ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED:"true"});
 assert.equal(mobile.enabled(),true);assert.equal(mobile.clientKindEnabled("desktop"),false);
 assert.equal(mobile.clientKindEnabled("android"),true);assert.equal(mobile.clientKindEnabled("ios"),false);
 assert.equal(nativePilotConfiguration({}).enabled(),false);
});
test("partially configured native rollout cannot create even a pairing record",async()=>{
 const {nativePilotConfiguration}=require("../functions/native-pilot-configuration.js");
 const db=fakeDb(),p=generatePairing(),cfg=nativePilotConfiguration({ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"true"});
 const h=createNativeClientHandoffService({db,auth,Timestamp,now:clock,enabled:cfg.enabled,clientKindEnabled:cfg.clientKindEnabled,pilotAccountAllowed:cfg.pilotAccountAllowed,limiter:async()=>{throw Error("unexpected quota write");}});
 await assert.rejects(h(request(p,"begin",{clientKind:"desktop",challenge:p.challenge,confirmationCode:p.confirmationCode})),{code:"failed-precondition"});
 assert.equal(db.data.size,0);
});


test("native continuation validates only the verified handoff account and platform without issuing a token",async()=>{
 now=1700000000000;
 const db=fakeDb(),h=service(db);
 const token={...signed.auth.token,auth_time:Math.floor(now/1000),adminerva_native_handoff:1,adminerva_native_kind:"desktop"};
 const req={auth:{uid:"student-uid",token},data:{action:"validate",expectedUid:"student-uid",clientKind:"desktop"}};
 assert.deepEqual(await h(req),{state:"valid"});
 for(const patch of [{expectedUid:"other"},{clientKind:"android"},{expectedUid:undefined}]){
  await assert.rejects(h({...req,data:{...req.data,...patch}}),{code:"unauthenticated"});
 }
 await assert.rejects(h({...req,auth:{...req.auth,token:signed.auth.token}}),{code:"unauthenticated"});
 assert.deepEqual(await service(db,()=>false)(req),{state:"revoked"});
 assert.deepEqual(await service(db,enabled,()=>false)(req),{state:"revoked"});
 const account=users.get("student-uid");
 try{
  account.disabled=true;assert.deepEqual(await h(req),{state:"revoked"});
  account.disabled=false;account.tokensValidAfterTime=new Date(now+1000).toUTCString();
  assert.deepEqual(await h(req),{state:"revoked"});
 }finally{account.disabled=false;delete account.tokensValidAfterTime;}
 assert.equal(db.data.size,0);
});
test("native continuation does not convert infrastructure failure into revocation",async()=>{
 now=1700000000000;
 const db=fakeDb(),token={...signed.auth.token,auth_time:Math.floor(now/1000),adminerva_native_handoff:1,adminerva_native_kind:"desktop"};
 const h=createNativeClientHandoffService({db,auth:{...auth,getUser:async()=>{throw Error("network");}},Timestamp,now:clock,enabled,limiter:async()=>true,pilotAccountAllowed:()=>true});
 await assert.rejects(h({auth:{uid:"student-uid",token},data:{action:"validate",expectedUid:"student-uid",clientKind:"desktop"}}),/network/);
});


test("Android school rollout uses active canonical membership, not individual UID or platform override",async()=>{
 now=1700000000000;signed.auth.token.auth_time=Math.floor(now/1000);
 const {nativePilotConfiguration}=require("../functions/native-pilot-configuration.js");
 const db=fakeDb(),env={ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"true",ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true",ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"s".repeat(32),ADMINERVA_NATIVE_ANDROID_RELEASE_ENABLED:"true",ADMINERVA_NATIVE_ANDROID_RELEASE_SCHOOLS:"school-a"};
 db.data.set("platform_schools/school-a",{state:"active",productionAuthorized:true});
 db.data.set("schools/school-a/memberships/student-uid",{schoolId:"school-a",status:"active",roles:["student"]});
 const cfg=nativePilotConfiguration(env,{db});
 assert.equal(cfg.enabled(),true);
 assert.equal(cfg.clientKindEnabled("android"),true);
 assert.equal(cfg.clientKindEnabled("desktop"),false);
 assert.equal(cfg.clientKindEnabled("ios"),false);
 assert.equal(await cfg.nativeAccountAllowed("student-uid","android"),true);
 assert.equal(await cfg.nativeAccountAllowed("other","android"),false);
 assert.equal(await cfg.nativeAccountAllowed("student-uid","desktop"),false);
 const service=createNativeClientHandoffService({db,auth,Timestamp,now:clock,enabled:cfg.enabled,clientKindEnabled:cfg.clientKindEnabled,nativeAccountAllowed:cfg.nativeAccountAllowed,limiter:async()=>true});
 const pairing=generatePairing();
 await service(request(pairing,"begin",{clientKind:"android",challenge:pairing.challenge,confirmationCode:pairing.confirmationCode}));
 await service(request(pairing,"authorize",{confirmationCode:pairing.confirmationCode,clientKind:"desktop"},true));
 const validation={auth:{uid:"student-uid",token:{...signed.auth.token,adminerva_native_handoff:1,adminerva_native_kind:"android"}},data:{action:"validate",expectedUid:"student-uid",clientKind:"android"}};
 assert.deepEqual(await service(validation),{state:"valid"});
 db.data.set("schools/school-a/memberships/student-uid",{schoolId:"school-a",status:"withdrawn",roles:["student"]});
 await assert.rejects(service(request(pairing,"redeem",{verifier:pairing.verifier})),{code:"permission-denied"});
 assert.deepEqual(await service(validation),{state:"revoked"});
 assert.equal(await cfg.nativeAccountAllowed("student-uid","android"),false);
 db.data.set("schools/school-a/memberships/student-uid",{schoolId:"school-a",status:"active",roles:["student"]});
 db.data.set("platform_schools/school-a",{state:"active",productionAuthorized:false});
 assert.equal(await cfg.nativeAccountAllowed("student-uid","android"),false);
 for(const patch of [{ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"false"},{ADMINERVA_NATIVE_ANDROID_RELEASE_SCHOOLS:""},{ADMINERVA_NATIVE_ANDROID_RELEASE_SCHOOLS:"../bad"},{ADMINERVA_NATIVE_ANDROID_RELEASE_ENABLED:"TRUE"}]){
  const disabled=nativePilotConfiguration({...env,...patch},{db});
  assert.equal(disabled.enabled(),false);
  assert.equal(await disabled.nativeAccountAllowed("student-uid","android"),false);
 }
});

test("direct Android password exchange is separate, disabled by default and exact-account bound",async()=>{
 const db=fakeDb(),uid="student-uid",time=1700000000000,authTime=time/1000;let issued=0,quotas=[];
 const person={uid,email:"student@example.edu",emailVerified:true,disabled:false,providerData:[{providerId:"password"}]};
 let current=person,allowed=true;
 const mockAuth={getUser:async()=>current,createCustomToken:async(u,claims)=>{issued++;assert.equal(u,uid);assert.equal(claims.adminerva_native_password_at,authTime);return "private-grant";}};
 const create=enabled=>createNativeClientHandoffService({db,auth:mockAuth,Timestamp,now:()=>time,enabled:()=>false,passwordEnabled:()=>enabled,passwordAccountAllowed:async u=>allowed&&u===uid,limiter:async(r,a)=>quotas.push(a)});
 const req={data:{action:"password_sign_in",clientKind:"android",expectedUid:uid},auth:{uid,token:{email_verified:true,email:person.email,auth_time:authTime,firebase:{sign_in_provider:"password"}}}};
 await assert.rejects(create(false)(req),{code:"failed-precondition"});
 const h=create(true);
 for(const patch of [{email_verified:false},{firebase:{sign_in_provider:"google.com"}},{auth_time:authTime-301}])await assert.rejects(h({...req,auth:{uid,token:{...req.auth.token,...patch}}}),{code:"unauthenticated"});
 await assert.rejects(h({...req,data:{...req.data,expectedUid:"other"}}),{code:"unauthenticated"});
 await assert.rejects(h({...req,auth:null}),{code:"unauthenticated"});
 allowed=false;await assert.rejects(h(req),{code:"permission-denied"});allowed=true;
 assert.equal(issued,0);assert.deepEqual(quotas,["password_issue"]);
 assert.equal((await h(req)).state,"authorized");assert.equal(issued,1);
 assert.deepEqual(quotas,["password_issue","password_issue"]);
 const validate={data:{action:"validate",clientKind:"android",expectedUid:uid},auth:{uid,token:{...req.auth.token,firebase:{sign_in_provider:"custom"},adminerva_native_handoff:1,adminerva_native_kind:"android",adminerva_native_password:1,adminerva_native_password_at:authTime}}};
 assert.deepEqual(await h(validate),{state:"valid"});
 current={...person,tokensValidAfterTime:new Date(time).toISOString()};assert.deepEqual(await h(validate),{state:"revoked"});
 current=person;allowed=false;assert.deepEqual(await h(validate),{state:"revoked"});
 await assert.rejects(h({data:{action:"begin"}}),{code:"failed-precondition"});
 assert.equal(db.data.size,0);
});


test("owner Android password pilot uses only existing verified platform authority and never opens browser pairing",async()=>{
 const {nativePilotConfiguration}=require("../functions/native-pilot-configuration.js");
 const db=fakeDb(),uid="owner-uid",env={ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"s".repeat(32),ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED:"true",ADMINERVA_NATIVE_ANDROID_OWNER_PASSWORD_PILOT_ENABLED:"true"};
 const request={auth:{uid,token:{email:"owner@example.test",email_verified:true}}};
 db.data.set("platform_admins/"+uid,{role:"platform_admin",status:"active"});
 const cfg=nativePilotConfiguration(env,{db});
 assert.equal(cfg.passwordEnabled(),true);
 assert.equal(cfg.enabled(),false);
 assert.equal(cfg.clientKindEnabled("android"),false);
 assert.equal(await cfg.nativeAccountAllowed(uid,"android"),false);
 assert.equal(await cfg.passwordAccountAllowed(uid,request),true);
 assert.equal(await cfg.passwordAccountAllowed("other",request),false);
 assert.equal(await cfg.passwordAccountAllowed(uid,{auth:{uid,token:{email_verified:false}}}),false);
 assert.equal(await cfg.passwordAccountAllowed("student",{auth:{uid:"student",token:{email:"student@example.test",email_verified:true}}}),false);
 db.data.set("platform_admins/"+uid,{role:"platform_admin",status:"suspended"});
 assert.equal(await cfg.passwordAccountAllowed(uid,request),false);
 assert.equal(nativePilotConfiguration({...env,ADMINERVA_NATIVE_ANDROID_OWNER_PASSWORD_PILOT_ENABLED:"false"},{db}).passwordEnabled(),false);
 assert.equal(nativePilotConfiguration({...env,ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:""},{db}).passwordEnabled(),false);
});


test("school-wide Android password rollout admits only canonical authorized memberships and never opens browser pairing",async()=>{
 const {nativePilotConfiguration}=require("../functions/native-pilot-configuration.js");
 const db=fakeDb(),uid="member-a",env={ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"s".repeat(32),ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED:"true",ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED:"true"};
 const req={auth:{uid,token:{email:"member@example.test",email_verified:true}}};
 const cfg=nativePilotConfiguration(env,{db});
 assert.equal(cfg.passwordEnabled(),true);assert.equal(cfg.enabled(),false);
 for(const kind of ["android","desktop","ios"]){assert.equal(cfg.clientKindEnabled(kind),false);assert.equal(await cfg.nativeAccountAllowed(uid,kind),false);}
 assert.equal(await cfg.passwordAccountAllowed(uid,req),false);
 db.data.set("platform_users/"+uid+"/memberships/school-a",{});
 db.data.set("platform_schools/school-a",{state:"active",productionAuthorized:true});
 const path="schools/school-a/memberships/"+uid;
 for(const role of ["student","teacher","registrar","school_admin"]){
  db.data.set(path,{schoolId:"school-a",status:"active",roles:[role]});
  assert.equal(await cfg.passwordAccountAllowed(uid,req),true);
 }
 for(const membership of [{schoolId:"school-b",status:"active",roles:["teacher"]},{schoolId:"school-a",status:"withdrawn",roles:["student"]},{schoolId:"school-a",status:"active",roles:["unknown"]}]){
  db.data.set(path,membership);assert.equal(await cfg.passwordAccountAllowed(uid,req),false);
 }
 db.data.set(path,{schoolId:"school-a",status:"active",roles:["teacher"]});
 for(const school of [{state:"suspended",productionAuthorized:true},{state:"active",productionAuthorized:false},{state:"draft",productionAuthorized:true}]){
  db.data.set("platform_schools/school-a",school);assert.equal(await cfg.passwordAccountAllowed(uid,req),false);
 }
 db.data.set("platform_schools/school-a",{state:"pilot",productionAuthorized:false});
 for(const role of ["student","teacher","registrar","school_admin"]){
  db.data.set(path,{schoolId:"school-a",status:"active",roles:[role]});
  assert.equal(await cfg.passwordAccountAllowed(uid,req),true);
 }
 db.data.set(path,{schoolId:"school-a",status:"withdrawn",roles:["student"]});
 assert.equal(await cfg.passwordAccountAllowed(uid,req),false);
 db.data.set(path,{schoolId:"school-a",status:"active",roles:["student"]});
 assert.equal(await cfg.passwordAccountAllowed(uid,req),true);
 assert.equal(await cfg.nativeAccountAllowed(uid,"android"),false);
 assert.equal(cfg.enabled(),false);
 assert.equal(await cfg.passwordAccountAllowed("other",req),false);
 assert.equal(await cfg.passwordAccountAllowed(uid,{auth:{uid,token:{email_verified:false}}}),false);
 db.data.delete("platform_users/"+uid+"/memberships/school-a");
 assert.equal(await cfg.passwordAccountAllowed(uid,req),false);
 assert.equal(nativePilotConfiguration({...env,ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED:"false"},{db}).passwordEnabled(),false);
 assert.equal(nativePilotConfiguration({...env,ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"short"},{db}).passwordEnabled(),false);
});


test("Android password grant signing failure returns unavailable without a workspace token",async()=>{
 const db=fakeDb(),uid="student-uid",time=1700000000000;
 const req={data:{action:"password_sign_in",clientKind:"android",expectedUid:uid},auth:{uid,token:{email_verified:true,email:"student@example.edu",auth_time:time/1000,firebase:{sign_in_provider:"password"}}}};
 const h=createNativeClientHandoffService({db,auth:{getUser:async()=>({uid,email:"student@example.edu",emailVerified:true,disabled:false,providerData:[{providerId:"password"}]}),createCustomToken:async()=>{throw Object.assign(Error("synthetic signer failure"),{code:"auth/insufficient-permission"});}},Timestamp,now:()=>time,passwordEnabled:()=>true,passwordAccountAllowed:()=>true,limiter:async()=>true});
 await assert.rejects(h(req),{code:"unavailable",message:"Native workspace grant could not be issued."});
});

test("Android dependency diagnostics preserve failed admission and expose only fixed categories",async t=>{
 const db=fakeDb(),uid="student-uid",time=1700000000000;
 const req={data:{action:"password_sign_in",clientKind:"android",expectedUid:uid},auth:{uid,token:{email_verified:true,email:"student@example.edu",auth_time:time/1000,firebase:{sign_in_provider:"password"}}}};
 const events=[];t.mock.method(console,"error",(...args)=>events.push(args));
 let issued=0;
 const base={db,Timestamp,now:()=>time,passwordEnabled:()=>true,passwordAccountAllowed:async()=>true,limiter:async()=>true,auth:{getUser:async()=>({uid,email:"student@example.edu",emailVerified:true,disabled:false,providerData:[{providerId:"password"}]}),createCustomToken:async()=>{issued++;return "private-grant";}}};
 const rate=Object.assign(Error("private quota document path"),{code:7});
 const member=Object.assign(Error("private membership record"),{code:"PRIVATE_UID"});
 const account=Object.assign(Error("private account email"),{code:"auth/internal-error"});
 for(const [patch,error,stage,code] of [
  [{limiter:async()=>{throw rate;}},rate,"rate-control","permission-denied"],
  [{passwordAccountAllowed:async()=>{throw member;}},member,"membership-lookup","unknown"],
  [{auth:{...base.auth,getUser:async()=>{throw account;}}},account,"account-lookup","auth/internal-error"]
 ]){
  await assert.rejects(createNativeClientHandoffService({...base,...patch})(req),e=>e===error);
  assert.deepEqual(events.pop(),["Native password dependency failed",{stage,code}]);
 }
 const quota=Object.assign(Error("expected quota refusal"),{name:"HandoffLimitError",code:"resource-exhausted"});
 await assert.rejects(createNativeClientHandoffService({...base,limiter:async()=>{throw quota;}})(req),e=>e===quota);
 await assert.rejects(createNativeClientHandoffService({...base,passwordAccountAllowed:async()=>false})(req),{code:"permission-denied"});
 assert.deepEqual(events,[]);assert.equal(issued,0);
 assert.equal((await createNativeClientHandoffService(base)(req)).state,"authorized");
 assert.equal(issued,1);
});

test("native pilot and password admission refuse reserved and retired demo identities",async()=>{
 const {nativePilotConfiguration}=require("../functions/native-pilot-configuration.js");
 const db=fakeDb(),uid="student-uid",env={ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED:"true",ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true",ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"s".repeat(32),ADMINERVA_NATIVE_PILOT_UIDS:uid,ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED:"true",ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED:"true"};
 const cfg=nativePilotConfiguration(env,{db}),request={auth:{uid,token:{email:"demo@example.test",email_verified:true}}};
 assert.equal(await cfg.nativeAccountAllowed(uid,"android"),true);
 assert.equal(await cfg.passwordAccountAllowed(uid,request),true);
 for(const status of ["reserved","retired"]){
  db.data.set("platform_test_accounts/"+uid,{kind:"demo",status,uid,schoolId:"demo-one"});
  assert.equal(await cfg.nativeAccountAllowed(uid,"android"),false);
  assert.equal(await cfg.passwordAccountAllowed(uid,request),false);
 }
});


test("persistent Android device key resumes only with a current single-use signature and live account authorization",async()=>{
 const {generateKeyPairSync,sign,randomBytes}=require("node:crypto");
 const {createNativeDeviceResume,challengeText,LIFE,CHALLENGE_LIFE}=require("../functions/native-device-resume.js");
 const rows=new Map(),issued=[],quotas=[];
 const db={
  doc:path=>({path,get:async()=>({exists:rows.has(path),data:()=>structuredClone(rows.get(path))})}),
  runTransaction:async fn=>{
   const pending=[];
   const result=await fn({get:ref=>ref.get(),set:(ref,row)=>pending.push(["set",ref.path,structuredClone(row)]),delete:ref=>pending.push(["delete",ref.path])});
   for(const [op,path,value] of pending){if(op==="set")rows.set(path,value);else rows.delete(path);}
   return result;
  }
 };
 let clock=1700000000000,enabled=false,allowed=true,live=true;
 const epoch=clock/1000,id=randomBytes(32).toString("base64url"),path="native_device_credentials/"+id;
 const pair=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
 const publicKey=pair.publicKey.export({format:"der",type:"spki"}).toString("base64url");
 const auth={uid:"alice",token:{firebase:{sign_in_provider:"password"},email_verified:true,email:"alice@example.edu",auth_time:epoch}};
 const service=createNativeDeviceResume({db,Timestamp:{fromMillis:ms=>ms},auth:{createCustomToken:async(uid,claims)=>{issued.push({uid,claims});return "synthetic-grant";}},
  enabled:()=>enabled,accountAllowed:uid=>allowed&&uid==="alice",now:()=>clock,
  validatePassword:async()=>live?"valid":"revoked",validateStored:async row=>live&&row.uid==="alice"?"valid":"revoked",limit:async(request,action)=>quotas.push(action)});
 const call=(action,fields={},identity)=>service.handle({data:{action,clientKind:"android",credentialId:id,...fields},...(identity?{auth:identity}:{})});
 const enroll=()=>call("enroll_native_resume",{publicKey,expectedUid:"alice"},auth);
 assert.deepEqual(await service.handle({data:{action:"native_resume_status",clientKind:"android"}}),{available:false});
 await assert.rejects(enroll(),{code:"failed-precondition"});
 assert.equal(rows.size,0);
 enabled=true;allowed=false;
 await assert.rejects(enroll(),{code:"permission-denied"});
 allowed=true;
 await assert.rejects(call("enroll_native_resume",{publicKey,expectedUid:"bob"},auth),{code:"unauthenticated"});
 await assert.rejects(call("enroll_native_resume",{publicKey,expectedUid:"alice"},{...auth,token:{...auth.token,auth_time:epoch-301}}),{code:"unauthenticated"});
 assert.deepEqual(await enroll(),{state:"enrolled",credentialId:id,expiresAtMs:clock+LIFE});
 assert.equal(rows.get(path).publicKey,publicKey);
 assert.equal(Object.hasOwn(rows.get(path),"privateKey"),false);
 await assert.rejects(enroll(),{code:"already-exists"});
 const challenge=await call("begin_native_resume");
 assert.equal(challenge.state,"challenge");
 assert.equal(JSON.stringify(rows.get(path)).includes(challenge.nonce),false);
 assert.deepEqual(await call("begin_native_resume"),{state:"unavailable"});
 const signature=sign("sha256",Buffer.from(challengeText(id,challenge.nonce)),pair.privateKey).toString("base64url");
 const wrong=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
 const bad=sign("sha256",Buffer.from(challengeText(id,challenge.nonce)),wrong.privateKey).toString("base64url");
 assert.deepEqual(await call("redeem_native_resume",{nonce:challenge.nonce,signature:bad}),{state:"unavailable"});
 assert.equal(issued.length,0);
 const admitted=await call("redeem_native_resume",{nonce:challenge.nonce,signature});
 assert.equal(admitted.state,"authorized");assert.equal(admitted.uid,"alice");assert.equal(issued.length,1);
 assert.equal(issued[0].claims.adminerva_native_password_at,epoch);
 assert.equal(issued[0].claims.adminerva_native_resume_id,id);
 assert.deepEqual(await call("redeem_native_resume",{nonce:challenge.nonce,signature}),{state:"unavailable"});
 const claim={auth:{uid:"alice",token:{...issued[0].claims,firebase:{sign_in_provider:"custom"}}}};
 assert.deepEqual(await service.validateClaim(claim),{state:"valid"});
 assert.deepEqual(await service.validateClaim({...claim,auth:{...claim.auth,uid:"bob"}}),{state:"revoked"});
 const next=await call("begin_native_resume");
 const nextSignature=sign("sha256",Buffer.from(challengeText(id,next.nonce)),pair.privateKey).toString("base64url");
 clock+=CHALLENGE_LIFE;
 assert.deepEqual(await call("redeem_native_resume",{nonce:next.nonce,signature:nextSignature}),{state:"unavailable"});
 const last=await call("begin_native_resume");
 live=false;
 const lastSignature=sign("sha256",Buffer.from(challengeText(id,last.nonce)),pair.privateKey).toString("base64url");
 assert.deepEqual(await call("redeem_native_resume",{nonce:last.nonce,signature:lastSignature}),{state:"unavailable"});
 assert.equal(issued.length,1);
 enabled=false;
 assert.deepEqual(await service.validateClaim(claim),{state:"revoked"});
 await assert.rejects(call("revoke_native_resume",{expectedUid:"bob"},{auth:undefined,uid:"bob",token:claim.auth.token}),{code:"permission-denied"});
 assert.deepEqual(await call("revoke_native_resume",{expectedUid:"alice"},claim.auth),{state:"revoked"});
 assert.equal(rows.size,0);assert.ok(quotas.includes("resume_begin")&&quotas.includes("resume_redeem"));
});

test("mobile device pilots are independently disabled without verified edge controls and exact accounts",()=>{
 const {nativePilotConfiguration}=require("../functions/native-pilot-configuration.js");
 const defaults=nativePilotConfiguration({});
 assert.equal(defaults.nativePushEnabled(),false);assert.equal(defaults.nativePushDeliveryEnabled(),false);assert.equal(defaults.persistentResumeEnabled(),false);
 const env={ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"s".repeat(40),ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED:"true",ADMINERVA_NATIVE_PILOT_UIDS:"alice",ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED:"true",ADMINERVA_NATIVE_PUSH_UIDS:"alice",ADMINERVA_NATIVE_RESUME_UIDS:"alice",ADMINERVA_NATIVE_PUSH_REGISTRATION_ENABLED:"true",ADMINERVA_NATIVE_PUSH_DELIVERY_ENABLED:"true",ADMINERVA_NATIVE_DEVICE_RESUME_ENABLED:"true"};
 const closed=nativePilotConfiguration(env);
 assert.equal(closed.nativePushEnabled(),false);assert.equal(closed.persistentResumeEnabled(),false);
 const open=nativePilotConfiguration({...env,ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true"});
 assert.equal(open.nativePushEnabled(),true);assert.equal(open.nativePushDeliveryEnabled(),true);assert.equal(open.persistentResumeEnabled(),true);
 assert.equal(open.nativePushAccountAllowed("alice","android"),true);
 assert.equal(open.nativePushAccountAllowed("alice","ios"),false);
 assert.equal(open.nativePushAccountAllowed("bob","android"),false);
 assert.equal(open.persistentResumeAccountAllowed("bob"),false);
 const registrationOnly=nativePilotConfiguration({...env,ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED:"true",ADMINERVA_NATIVE_PUSH_DELIVERY_ENABLED:"false"});
 assert.equal(registrationOnly.nativePushEnabled(),true);assert.equal(registrationOnly.nativePushDeliveryEnabled(),false);
});
