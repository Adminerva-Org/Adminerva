import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createMobileSignInController,attachMobilePairingLifecycle} from "../apps/mobile/mobile-signin-controller.mjs";
import {mobileSignInPresentation} from "../apps/mobile/mobile-signin-view.mjs";
import {MobilePairingError} from "../apps/mobile/mobile-pairing.mjs";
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
 c.nativeSessionEnded({reason:"unknown"});assert.equal(c.getStatus().state,"connected");
 c.nativeSessionEnded({reason:"session-ended"});assert.equal(c.getStatus().state,"idle");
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


test("offline start, browser opening and foreground check avoid transport and retain the original authorization",async()=>{
 let online=false,generated=0,redeemed=0;
 const f=fixture({isOnline:()=>online,makePairing:async()=>{generated++;return pair;},redeemInHost:async()=>{redeemed++;return {state:"authorized",admitted:true};}}),c=f.controller;
 await c.start();assert.equal(c.getStatus().reason,"connection-unavailable");assert.equal(generated,0);assert.deepEqual(f.calls,[]);
 assert.match(mobileSignInPresentation(c.getStatus()).message,/offline/);
 online=true;await c.start();assert.equal(generated,1);const original=c.getStatus().code;
 online=false;await c.openAuthorization();await c.resume();await c.check();
 assert.equal(c.getStatus().code,original);assert.equal(c.getStatus().reason,"connection-unavailable");assert.equal(redeemed,0);assert.deepEqual(f.opened,[]);
 online=true;await c.openAuthorization();await c.resume();assert.equal(redeemed,1);assert.equal(c.getStatus().state,"connected");
});

test("offline expiry and cancellation do not attempt server exchange or reuse stale pairing",async()=>{
 for(const end of ["expired","canceled"]){
  let online=true,generated=0;
  const f=fixture({isOnline:()=>online,makePairing:async()=>{generated++;return pair;}}),c=f.controller;
  await c.start();online=false;
  if(end==="expired"){f.setTime(301000);await c.resume();}else await c.cancel();
  assert.equal(c.getStatus().state,end);assert.deepEqual(f.calls,["begin"]);assert.equal(c.getStatus().code,undefined);
  online=true;f.setTime(1000);await c.start();assert.equal(generated,2);
 }
});

test("cold start has recovery guidance but no persisted account or pairing",()=>{
 const f=fixture(),c=f.controller;assert.deepEqual(c.getStatus(),{state:"idle"});
 const ui=mobileSignInPresentation(c.getStatus());assert.match(ui.message,/same account and school/);assert.match(ui.message,/saved device drafts/);assert.equal(ui.code,null);
});


test("a late pending authorization or network failure cannot redisplay an expired mobile code",async()=>{
 for(const mode of ["waiting","network-error","browser"]){
  const pending=deferred();let time=1000;
  const f=fixture({now:()=>time,openBrowser:()=>pending.promise,redeemInHost:async()=>{await pending.promise;if(mode==="network-error")throw Error("offline");return {state:"waiting"};}}),c=f.controller;
  await c.start();const work=mode==="browser"?c.openAuthorization():c.check();await Promise.resolve();
  time=301000;pending.resolve();await work;
  assert.deepEqual(c.getStatus(),{state:"expired"});
  assert.equal(mobileSignInPresentation(c.getStatus()).code,null);
  assert.deepEqual(f.calls,["begin","cancel"]);
 }
});

test("blocked or throttled sign-in explains failure without redundant cancellation",async()=>{
 for(const [reason,word] of [["service-not-ready",/not enabled or configured/],["rate-limited",/Too many/]]){
  const calls=[];const f=fixture({exchange:async action=>{calls.push(action);throw new MobilePairingError(reason);}});
  await f.controller.start();assert.deepEqual(calls,["begin"]);
  assert.deepEqual(f.controller.getStatus(),{state:"error",reason});
  assert.match(mobileSignInPresentation(f.controller.getStatus()).message,word);
  assert.equal(mobileSignInPresentation(f.controller.getStatus()).canStart,true);
 }
});
test("uncertain transport failures retain cleanup and specific guidance",async()=>{
 const calls=[];const f=fixture({exchange:async action=>{calls.push(action);if(action==="begin")throw new MobilePairingError("request-timeout");return {state:"canceled"};}});
 await f.controller.start();assert.deepEqual(calls,["begin","cancel"]);
 assert.equal(f.controller.getStatus().reason,"request-timeout");
 assert.match(mobileSignInPresentation(f.controller.getStatus()).message,/did not respond in time/);
});
