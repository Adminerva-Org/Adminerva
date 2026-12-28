import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {admitMobileWorkspace,mobilePrivateBridge} from "../js/core/mobile-session-admission.mjs";
const uid="verified-student-uid";
const token="test-custom-token-".repeat(4);
function fixture({grant={uid,customToken:token},actualUid=uid,access={schoolStudent:true},confirmed=true,prior=null,verified=true}={}){
 const calls=[],auth={currentUser:prior,async authStateReady(){calls.push("ready");}};
 const native={kind:"android",channel:"restricted-pilot",protocol:1,accountUid:uid,
  async consumeSignInGrant(){calls.push("consume");return grant;},
  async confirmSignIn(id){calls.push("confirm:"+id);return confirmed;},
  async reportSignedOut(){calls.push("close");}};
 return {calls,auth,native,args:{native,auth,
  signInWithCustomToken:async(a,t)=>{assert.equal(t,token);calls.push("firebase");const user={uid:actualUid,email:"student@example.edu",emailVerified:verified};a.currentUser=user;return {user};},
  signOut:async a=>{calls.push("signout");a.currentUser=null;},
  validateSession:async()=>{calls.push("validate");return "valid";},
  resolveAccountAccess:async()=>{calls.push("school");return access;},
  sessionDestination:()=> "student-home.html"}};
}
test("mobile session requires exact native UID, fresh Firebase identity and canonical school access",async()=>{
 const f=fixture({prior:{uid:"old-uid"}});
 assert.deepEqual(await admitMobileWorkspace(f.args),{uid,destination:"student-home.html"});
 assert.deepEqual(f.calls,["ready","signout","consume","firebase","validate","school","confirm:"+uid]);
});
test("wrong grant cannot reach Firebase; wrong Firebase identity is removed",async()=>{
 const a=fixture({grant:{uid:"other",customToken:token}});
 await assert.rejects(admitMobileWorkspace(a.args),/could not finish/);
 assert.deepEqual(a.calls,["ready","consume","signout","close"]);
 const b=fixture({actualUid:"other"});
 await assert.rejects(admitMobileWorkspace(b.args));
 assert.equal(b.auth.currentUser,null);
 assert.ok(!b.calls.includes("school"));
 assert.equal(b.calls.at(-1),"close");
});
test("no school access, unverified email or refused native confirmation rolls back",async()=>{
 for(const options of [{access:{}},{verified:false},{confirmed:false}]){
  const f=fixture(options);await assert.rejects(admitMobileWorkspace(f.args));
  assert.equal(f.auth.currentUser,null);
  assert.equal(f.calls.at(-1),"close");
 }
});
test("ordinary browsers, previews and invalid mobile bridge cannot consume grants",async()=>{
 for(const override of [{kind:"web"},{channel:"public-preview"},{protocol:2},{accountUid:""},{reportSignedOut:null}]){
  const f=fixture();Object.assign(f.native,override);
  assert.equal(mobilePrivateBridge(f.native),null);
  await assert.rejects(admitMobileWorkspace(f.args),/bridge unavailable/);
  assert.deepEqual(f.calls,[]);
 }
});
test("private mobile bootstrap and persistence are separate from public preview",()=>{
 const root=new URL("../",import.meta.url);
 const bootstrap=readFileSync(new URL("js/core/mobile-session-bootstrap.mjs",root),"utf8");
 const fb=readFileSync(new URL("js/core/firebase-core.js",root),"utf8");
 const preview=readFileSync(new URL("apps/mobile/prepare-preview.mjs",root),"utf8");
 assert.match(bootstrap,/admitMobileWorkspace/);
 assert.match(fb,/mobileSession\?\[browserSessionPersistence\]/);
 assert.match(fb,/user\?\.uid===mobileBridge.accountUid/);
 assert.doesNotMatch(bootstrap,/localStorage|sessionStorage|URLSearchParams/);
 assert.doesNotMatch(preview,/"mobile-session\.html"/);
});
