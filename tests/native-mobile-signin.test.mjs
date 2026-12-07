import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createMobileSignInController,attachMobilePairingLifecycle} from "../apps/mobile/mobile-signin-controller.mjs";
import {mobileSignInPresentation} from "../apps/mobile/mobile-signin-view.mjs";
const pair={kind:"android",flowId:"A".repeat(43),verifier:"V".repeat(43),challenge:"C".repeat(43),confirmationCode:"12345678",browserUrl:"https://adminerva-org.github.io/Adminerva/native-connect.html?flow="+"A".repeat(43)};
const authorized={state:"authorized",uid:"verified-uid",customToken:"secret-token-".repeat(4)};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(overrides={}){
 let time=1000,reply={state:"waiting"},rollbacks=0;const calls=[],snapshots=[],opened=[];
 const controller=createMobileSignInController({kind:"android",now:()=>time,makePairing:async()=>pair,
  exchange:async action=>{calls.push(action);return action==="begin"?{state:"waiting",expiresAtMs:301000}:action==="redeem"?reply:{state:"canceled"};},
  openBrowser:async url=>opened.push(url),admitSession:async({uid})=>({uid,admitted:true}),
  rollbackSession:async()=>{rollbacks++;},onChange:s=>snapshots.push(s),...overrides});
 return {controller,calls,snapshots,opened,setTime:x=>time=x,setReply:x=>reply=x,rollbacks:()=>rollbacks};
}
test("normal mobile flow opens only official browser URL, resumes once, admits same UID and hides code",async()=>{
 const f=fixture(),c=f.controller;
 await Promise.all([c.start(),c.start()]);
 assert.deepEqual(f.calls,["begin"]);
 assert.equal(c.getStatus().code,pair.confirmationCode);
 await c.openAuthorization();
 assert.deepEqual(f.opened,[pair.browserUrl]);
 await c.check();
 f.setReply(authorized);
 let listener,removed=false;
 const detach=await attachMobilePairingLifecycle(c,{async addListener(event,fn){assert.equal(event,"appStateChange");listener=fn;return {remove:async()=>{removed=true;}};}});
 listener({isActive:false});
 assert.equal(f.calls.length,2);
 listener({isActive:true});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(c.getStatus(),{state:"connected"});
 assert.ok(!JSON.stringify(f.snapshots).includes(authorized.customToken));
 assert.ok(!JSON.stringify(f.snapshots).includes(pair.verifier));
 await detach();assert.equal(removed,true);
});
test("expiry and browser errors retain a clear retry path without exposing credentials",async()=>{
 const f=fixture({openBrowser:async()=>{throw Error("offline");}}),c=f.controller;
 await c.start();await c.openAuthorization();
 assert.equal(c.getStatus().reason,"browser-unavailable");
 f.setTime(301000);await c.check();
 assert.equal(c.getStatus().state,"expired");
 assert.deepEqual(f.calls,["begin","cancel"]);
 assert.equal(mobileSignInPresentation(c.getStatus()).canStart,true);
});
test("cancellation wins over late redeem; a second sign-in waits for cleanup",async()=>{
 const late=deferred();let admitted=0,redeemed=false;
 const f=fixture({exchange:async action=>action==="begin"?{state:"waiting",expiresAtMs:301000}:action==="redeem"?(redeemed=true,late.promise):{state:"canceled"},
  admitSession:async()=>{admitted++;return {admitted:true,uid:authorized.uid};}});
 const c=f.controller;await c.start();const checking=c.check();await Promise.resolve();assert.equal(redeemed,true);
 const canceled=c.cancel();await c.start();assert.equal(c.getStatus().state,"canceling");
 late.resolve(authorized);await Promise.all([checking,canceled]);
 assert.equal(admitted,0);assert.equal(c.getStatus().state,"canceled");
 await c.start();assert.equal(c.getStatus().state,"waiting");
});
test("cancel during partial admission rolls back and mismatched UID cannot connect",async()=>{
 const pending=deferred();let entered=false;
 const f=fixture({admitSession:async()=>{entered=true;return pending.promise;}}),c=f.controller;
 await c.start();f.setReply(authorized);const checking=c.check();
 await new Promise(resolve=>setImmediate(resolve));assert.equal(entered,true);
 const canceled=c.cancel();pending.resolve({uid:authorized.uid,admitted:true});
 await Promise.all([checking,canceled]);
 assert.equal(f.rollbacks(),1);assert.equal(c.getStatus().state,"canceled");
 const g=fixture({admitSession:async()=>({uid:"wrong",admitted:true})});await g.controller.start();g.setReply(authorized);await g.controller.check();
 assert.equal(g.rollbacks(),1);assert.equal(g.controller.getStatus().state,"error");
});
test("failed rollback locks new account admission and does not delete recovery data",async()=>{
 const f=fixture({admitSession:async()=>({admitted:false}),rollbackSession:async()=>{throw Error("cleanup unavailable");}});
 await f.controller.start();f.setReply(authorized);await f.controller.check();await f.controller.start();
 assert.equal(f.controller.getStatus().state,"locked");
 assert.equal(mobileSignInPresentation(f.controller.getStatus()).canStart,false);
});
test("public preview does not stage the mobile authentication UI or controller",()=>{
 for(const path of ["../apps/mobile/prepare-preview.mjs","../apps/mobile/preview-index.html"]){
  const source=readFileSync(new URL(path,import.meta.url),"utf8");
  assert.doesNotMatch(source,/mobile-signin-(controller|view)\.mjs/);
 }
});

test("native-owned redemption completes without exposing a Firebase grant to the guest",async()=>{
 let admissions=0;const f=fixture({redeemInHost:async()=>({state:"authorized",admitted:true}),
  admitSession:async()=>{admissions++;throw Error("Guest cannot admit a native grant");}});
 const c=f.controller;await c.start();await c.check();
 assert.equal(c.getStatus().state,"connected");assert.equal(admissions,0);
 assert.deepEqual(f.calls,["begin"]);
 c.nativeSessionEnded();assert.equal(c.getStatus().state,"idle");
});
test("native admission rejects unexpected credential material and cleans up",async()=>{
 const f=fixture({redeemInHost:async()=>({state:"authorized",admitted:true,customToken:"unexpected"})});
 await f.controller.start();await f.controller.check();
 assert.equal(f.controller.getStatus().state,"error");assert.equal(f.rollbacks(),1);
});
test("cancel immediately invalidates a native admission before awaiting its result",async()=>{
 const pending=deferred();let entered=false;
 const f=fixture({redeemInHost:async()=>{entered=true;return pending.promise;},
  rollbackSession:async()=>{pending.resolve({state:"authorized",admitted:true});}});
 const c=f.controller;await c.start();const checking=c.check();await Promise.resolve();assert.equal(entered,true);
 await Promise.all([checking,c.cancel()]);
 assert.equal(c.getStatus().state,"canceled");
});

test("native renderer termination provides recovery guidance without retaining credentials",async()=>{
 for(const kind of ["android","ios"]){
  const f=fixture({kind,redeemInHost:async()=>({state:"authorized",admitted:true})}),c=f.controller;
  await c.start();await c.check();
  c.nativeSessionEnded({reason:"recovery-required",uid:"not for display"});
  assert.deepEqual(c.getStatus(),{state:"error",reason:"workspace-recovery"});
  const ui=mobileSignInPresentation(c.getStatus());
  assert.equal(ui.canStart,true);assert.match(ui.message,/same account/);assert.match(ui.message,/Confirm cloud saving/);
  assert.doesNotMatch(JSON.stringify(c.getStatus()),/not for display/);
 }
});
test("native cleanup failure blocks another sign-in even during late admission",async()=>{
 const pending=deferred();
 const f=fixture({redeemInHost:()=>pending.promise}),c=f.controller;
 await c.start();const checking=c.check();await Promise.resolve();
 c.nativeSessionEnded({reason:"cleanup-failed"});pending.resolve({state:"authorized",admitted:true});await checking;
 await c.start();assert.deepEqual(c.getStatus(),{state:"locked",reason:"cleanup-failed"});
 assert.equal(mobileSignInPresentation(c.getStatus()).canStart,false);
});
test("native crash during admission cannot revive a late connection",async()=>{
 const pending=deferred(),f=fixture({redeemInHost:()=>pending.promise}),c=f.controller;
 await c.start();const checking=c.check();await Promise.resolve();
 c.nativeSessionEnded({reason:"recovery-required"});pending.resolve({state:"authorized",admitted:true});await checking;
 assert.deepEqual(c.getStatus(),{state:"error",reason:"workspace-recovery"});
});
