import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const source=readFileSync(new URL("../apps/mobile/pilot/mobile-bridge-runtime.js",import.meta.url),"utf8");
const root="https://adminerva-org.github.io/Adminerva/";
const uid="verified-uid",token="synthetic-grant-".repeat(4);
function load({kind="android",page="mobile-session.html",frame=true,origin="https://adminerva-org.github.io",channel="restricted-pilot",badge="false",respond}={}){
 const calls=[],window={};
 const reply=request=>{calls.push(request);return respond?respond(request):request.action==="consume"?{uid,customToken:token}:{accepted:true};};
 const transport={postMessage(raw){const request=JSON.parse(raw);queueMicrotask(()=>transport.onmessage?.({data:JSON.stringify({id:"stale",accepted:false})}));queueMicrotask(()=>transport.onmessage?.({data:JSON.stringify({...reply(request),id:request.id})}));}};
 window.top=frame?window:{};
 if(kind==="android")window.AdminervaGrantTransport=transport;
 else window.webkit={messageHandlers:{AdminervaGrantTransport:{postMessage:async request=>reply(request)}}};
 const location=new URL(root+page);
 const context=vm.createContext({window,location,setTimeout,clearTimeout});
 vm.runInContext(source.replace("/*__NATIVE_CONFIG__*/",JSON.stringify({kind,channel,uid,origin,badge,prefix:"/Adminerva/",bootstrap:root+"mobile-session.html",version:"0.2.0"})),context);
 return {api:window.adminervaClient,calls};
}
test("both native document adapters expose a transient one-use grant only on the bootstrap",async()=>{
 for(const kind of ["android","ios"]){
  const {api,calls}=load({kind});
  assert.equal(api.accountUid,uid);
  assert.equal(await api.confirmSignIn(uid),false);
  assert.equal((await api.consumeSignInGrant()).customToken,token);
  assert.equal(await api.consumeSignInGrant(),null);
  assert.equal(await api.confirmSignIn("wrong"),false);
  assert.equal(await api.confirmSignIn(uid),true);
  assert.equal(await api.confirmSignIn(uid),false);
  assert.deepEqual(calls.map(x=>x.action),["consume","confirm"]);
 }
});
test("post-bootstrap pages receive a revoke-only bridge and concurrent revocation is idempotent",async()=>{
 for(const kind of ["android","ios"]){
  const {api,calls}=load({kind,page:"student-home.html"});
  assert.equal(api.consumeSignInGrant,undefined);
  assert.equal(api.confirmSignIn,undefined);
  await Promise.all([api.reportSignedOut(),api.reportSignedOut()]);
  assert.deepEqual(calls.map(x=>x.action),["revoke"]);
 }
});
test("wrong origin, subframe, excluded route and malformed profile do not receive a bridge",()=>{
 for(const options of [{frame:false},{origin:"https://evil.example"},{page:"login.html"},{page:"native-connect.html"},{page:"mobile-session.html?unexpected=1"},{page:"not-a-page.js"},{channel:"public-preview"}]){
  assert.equal(load(options).api,undefined);
 }
});
test("failed revocation can be retried without reopening credential consumption",async()=>{
 let count=0;
 const {api}=load({kind:"ios",respond:request=>request.action==="revoke"?{accepted:++count===2}:{uid,customToken:token}});
 await assert.rejects(api.reportSignedOut());
 assert.equal(await api.consumeSignInGrant(),null);
 assert.equal(await api.reportSignedOut(),true);
 assert.equal(count,2);
});

test("count-only badge messages are available only in a configured private workspace",async()=>{
 for(const kind of ["android","ios"]){
  assert.equal(load({kind,badge:"true"}).api.setNotificationBadge,undefined);
  assert.equal(load({kind,page:"student-home.html",channel:"engineering-test",badge:"true"}).api.setNotificationBadge,undefined);
  const {api,calls}=load({kind,page:"student-home.html",badge:"true"});
  assert.equal(await api.setNotificationBadge("other",7),false);
  for(const value of [-1,100,1.5,"2",true])assert.equal(await api.setNotificationBadge(uid,value),false);
  assert.equal(await api.setNotificationBadge(uid,7),true);
  assert.deepEqual(calls.map(({action,uid,count})=>({action,uid,count})),[{action:"badge",uid,count:7}]);
  await api.reportSignedOut();
  assert.equal(await api.setNotificationBadge(uid,4),false);
 }
});

test("integrated mobile Companion is Studio-only, status-only, and unavailable after sign-out",async()=>{
 const disabled={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 for(const kind of ["android","ios"]){
  for(const options of [{},{page:"student-home.html"},{page:"student-playground.html",channel:"engineering-test"}])
   assert.equal(load({kind,...options}).api.getCompanionStatus,undefined);
  const {api,calls}=load({kind,page:"student-playground.html?assessment=task",respond:request=>request.action==="companion-status"?{...disabled,unexpected:"ignored"}:{accepted:true}});
  const result=await api.getCompanionStatus();
  assert.deepEqual(JSON.parse(JSON.stringify(result)),disabled);
  assert.equal(calls[0].uid,"");assert.deepEqual(Object.keys(calls[0]).sort(),["action","id","uid"]);
  await api.reportSignedOut();assert.equal(await api.getCompanionStatus(),null);
  const forged=load({kind,page:"student-playground.html",respond:()=>({...disabled,captureActive:true})});
  assert.equal(await forged.api.getCompanionStatus(),null);
 }
});
test("late mobile status response is discarded after sign-out begins",async()=>{
 for(const kind of ["android","ios"]){
  const disabled={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
  const {api}=load({kind,page:"student-playground.html",respond:request=>request.action==="companion-status"?disabled:{accepted:true}});
  const pending=api.getCompanionStatus(),closing=api.reportSignedOut();
  assert.equal(await pending,null);await closing;
 }
});
