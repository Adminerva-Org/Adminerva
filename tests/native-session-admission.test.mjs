import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {eligibleNativeWorkspace,admitAccountBoundWorkspace,installDesktopAccountGuard,switchDesktopAccount} from "../js/core/native-session-admission.mjs";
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
