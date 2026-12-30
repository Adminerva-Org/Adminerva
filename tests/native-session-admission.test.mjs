import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {eligibleNativeWorkspace,admitAccountBoundWorkspace,installDesktopAccountGuard,switchDesktopAccount,createNativeSessionValidator,createNativeSessionMonitor} from "../js/core/native-session-admission.mjs";
const verified={uid:"student-uid",email:"student@school.example",emailVerified:true};
test("native workspace admission reuses verified school and accepted legacy identity",()=>{
 for(const access of [
  {schoolAdmin:true},{schoolRegistrar:true},{schoolTeacher:true},{schoolStudent:true},
  {platformAdmin:true},{role:"teacher"},{legacyRole:"admin"},{students:[{id:"legacy"}]}
 ])assert.equal(eligibleNativeWorkspace(verified,access),true,JSON.stringify(access));
 for(const access of [
  {},{role:"guest"},{students:[]},{schoolStudent:false},{roles:["school_admin"]},
  {platformAdmin:"true"}
 ])assert.equal(eligibleNativeWorkspace(verified,access),false,JSON.stringify(access));
 for(const user of [
  null,{...verified,emailVerified:false},{...verified,uid:""},{...verified,email:""}
 ])assert.equal(eligibleNativeWorkspace(user,{schoolAdmin:true}),false);
});
test("desktop bootstrap uses the shared account-bound admission and obtains identity from native owner",()=>{
 const code=readFileSync(new URL("../js/core/desktop-session.mjs",import.meta.url),"utf8");
 assert.match(code,/await native.getSessionAccount\(\)/);
 assert.match(code,/admitAccountBoundWorkspace\(\{/);
 assert.match(code,/native.consumeSignInToken\(\)/);
 assert.match(code,/native.confirmSignIn\(uid\)/);
 assert.doesNotMatch(code,/localStorage\.setItem|sessionStorage\.setItem|createUserWithEmailAndPassword/);
});
test("shared admission never resolves school access for a mismatched Firebase UID",async()=>{
 const calls=[],auth={currentUser:{uid:"prior"},authStateReady:async()=>{}};
 await assert.rejects(admitAccountBoundWorkspace({expectedUid:"expected",auth,
  consumeGrant:async()=>({uid:"expected",customToken:"x".repeat(40)}),
  signInWithCustomToken:async a=>{a.currentUser={uid:"wrong"};return {user:a.currentUser};},
  signOut:async a=>{calls.push("clear");a.currentUser=null;},
  resolveAccountAccess:async()=>{calls.push("school");return {schoolStudent:true};},
  sessionDestination:()=> "student-home.html",confirm:async()=>{calls.push("confirm");return true;},
  close:async()=>calls.push("close")}),/could not finish/);
 assert.deepEqual(calls,["clear","clear","close"]);assert.equal(auth.currentUser,null);
});
function guardFixture({initial=null,uid="expected",bootstrap=false}={}){
 const calls=[],intents=[],auth={currentUser:initial,authStateReady:async()=>{}};
 let before,observe;
 return {calls,intents,auth,before:user=>before(user),observe:user=>observe(user),install:()=>installDesktopAccountGuard({auth,bootstrap,
  bridge:{getSessionAccount:async()=>uid,reportSignedOut:async intent=>{intents.push(intent);calls.push("close");return true;}},
  beforeAuthStateChanged:(_a,fn)=>{before=fn;},onAuthStateChanged:(_a,fn)=>{observe=fn;},
  signOut:async a=>{calls.push("clear");a.currentUser=null;}})};
}
test("desktop guard clears stale hydrated identity before exposing auth",async()=>{
 const f=guardFixture({initial:{uid:"old"}});
 await f.install();assert.equal(f.auth.currentUser,null);assert.deepEqual(f.calls,["close","clear"]);
 assert.throws(()=>f.before({uid:"expected"}),/identity changed/);
});
test("desktop guard allows only native-pinned identity and revokes a later change",async()=>{
 const f=guardFixture({initial:{uid:"expected"}});await f.install();
 assert.doesNotThrow(()=>f.before({uid:"expected"}));assert.deepEqual(f.calls,[]);
 assert.throws(()=>f.before({uid:"another"}),/identity changed/);
 f.observe(null);assert.deepEqual(f.calls,["close"]);
});
test("desktop guest cannot acquire school identity and bootstrap may start signed out",async()=>{
 const g=guardFixture({uid:null});await g.install();assert.throws(()=>g.before({uid:"expected"}));assert.deepEqual(g.calls,["close"]);
 const b=guardFixture({bootstrap:true});await b.install();b.observe(null);assert.doesNotThrow(()=>b.before({uid:"expected"}));assert.deepEqual(b.calls,[]);
 const p=guardFixture();await p.install();assert.deepEqual(p.calls,["close"]);
});
test("native logout avoids external login and clears rendered account state",()=>{
 const code=readFileSync(new URL("../js/core/adminerva-nav.js",import.meta.url),"utf8");
 assert.match(code,/desktopBridge\.reportSignedOut\(\)/);
 assert.match(code,/window\.location\.replace\("guest-home\.html"\)/);
 assert.match(code,/adminerva:before-signout/);
});


test("explicit desktop switch waits for Firebase sign-out and deduplicates observer cleanup",async()=>{
 const f=guardFixture({initial:{uid:"expected"}});await f.install();
 await switchDesktopAccount(f.auth,async auth=>{
  assert.deepEqual(f.calls,[]);auth.currentUser=null;f.observe(null);
 });
 assert.deepEqual(f.calls,["close"]);assert.deepEqual(f.intents,["switch-account"]);
 await assert.rejects(switchDesktopAccount(f.auth,async()=>{}),/unavailable/);
});
test("failed switch clears its intent; later revocation does not initiate another account",async()=>{
 const f=guardFixture({initial:{uid:"expected"}});await f.install();
 await assert.rejects(switchDesktopAccount(f.auth,async()=>{throw Error("offline");}),/offline/);
 assert.deepEqual(f.calls,[]);f.auth.currentUser=null;f.observe(null);
 assert.deepEqual(f.intents,[undefined]);
});
test("foreign account is blocked even if an explicit switch is in progress",async()=>{
 const f=guardFixture({initial:{uid:"expected"}});await f.install();
 await assert.rejects(switchDesktopAccount(f.auth,async()=>f.before({uid:"wrong"})),/identity changed/);
 assert.deepEqual(f.intents,[undefined]);
});


test("native validator distinguishes definitive denial, transient failure and stale responses",async()=>{
 const user={uid:"expected"},auth={currentUser:user};
 let reply={data:{state:"valid"}};
 const validate=createNativeSessionValidator({auth,expectedUid:"expected",clientKind:"desktop",call:async data=>{
  assert.deepEqual(data,{action:"validate",expectedUid:"expected",clientKind:"desktop"});
  if(reply instanceof Error)throw reply;return reply;
 }});
 assert.equal(await validate(user),"valid");
 reply={data:{state:"revoked"}};assert.equal(await validate(user),"revoked");
 reply=Error("offline");assert.equal(await validate(user),"unavailable");
 reply=Object.assign(Error("expired"),{code:"functions/unauthenticated"});assert.equal(await validate(user),"revoked");
 auth.currentUser={uid:"other"};assert.equal(await validate(user),"revoked");
});
test("session monitor throttles checks, preserves offline work and ignores late results after switching",async()=>{
 const user={uid:"expected"},auth={currentUser:user};
 let time=0,online=true,visible=true,calls=0,closed=0,reply="unavailable",release;
 const monitor=createNativeSessionMonitor({auth,now:()=>time,isOnline:()=>online,isVisible:()=>visible,
  intervalMs:300000,validate:async()=>{calls++;return reply;},revoke:async()=>{closed++;}});
 assert.equal(await monitor.check(),"skipped");
 time=300000;online=false;assert.equal(await monitor.check(),"skipped");online=true;
 visible=false;assert.equal(await monitor.check(),"skipped");visible=true;
 assert.equal(await monitor.check(),"unavailable");assert.equal(closed,0);assert.equal(calls,1);
 assert.equal(await monitor.check(),"skipped");
 time=600000;reply=new Promise(r=>{release=r;});const pending=monitor.check();
 assert.equal(monitor.check(),pending);auth.currentUser={uid:"new"};release("revoked");
 assert.equal(await pending,"stale");assert.equal(closed,0);
 time=900000;reply="revoked";assert.equal(await monitor.check(),"revoked");assert.equal(closed,1);
 time=1200000;assert.equal(await monitor.check(),"skipped");
});
test("successful native grant requires live validation before school lookup and native confirmation",async()=>{
 const user={uid:"expected",email:"e@example.edu",emailVerified:true},auth={currentUser:null,authStateReady:async()=>{}},calls=[];
 const args={expectedUid:user.uid,auth,consumeGrant:async()=>({uid:user.uid,customToken:"x".repeat(40)}),
  signInWithCustomToken:async a=>{a.currentUser=user;return {user};},
  signOut:async a=>{a.currentUser=null;calls.push("clear");},close:async()=>calls.push("close"),
  resolveAccountAccess:async()=>{calls.push("school");return {schoolStudent:true};},
  sessionDestination:()=>"student-home.html",confirm:async()=>{calls.push("confirm");return true;}};
 for(const state of ["unavailable","revoked"]){
  calls.length=0;
  await assert.rejects(admitAccountBoundWorkspace({...args,validateSession:async()=>state}),/could not finish/);
  assert.deepEqual(calls,["clear","close"]);
 }
 calls.length=0;
 assert.deepEqual(await admitAccountBoundWorkspace({...args,validateSession:async()=>{calls.push("validate");return "valid";}}),{uid:user.uid,destination:"student-home.html"});
 assert.deepEqual(calls,["validate","school","confirm"]);
});


test("failed native validation after stop or account change cannot report current-session status",async()=>{
 const original={uid:"expected"},auth={currentUser:original};
 let time=0,fail,closed=0;
 const monitor=createNativeSessionMonitor({auth,now:()=>time,intervalMs:300000,
  validate:()=>new Promise((_,reject)=>{fail=reject;}),revoke:async()=>{closed++;}});
 time=300000;const old=monitor.check();
 auth.currentUser={uid:"other"};fail(Error("offline"));
 assert.equal(await old,"stale");assert.equal(closed,0);
 time=600000;const current=monitor.check();monitor.stop();fail(Error("offline"));
 assert.equal(await current,"stale");assert.equal(closed,0);
});
test("native resume and restored pages invoke the existing throttled session check",()=>{
 const core=readFileSync(new URL("../js/core/firebase-core.js",import.meta.url),"utf8");
 assert.ok(core.includes('window.addEventListener("adminerva-native-workspace-foreground",check)'));
 assert.ok(core.includes('window.addEventListener("pageshow",event=>{if(event.persisted)check();})'));
});
