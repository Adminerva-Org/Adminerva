import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../js/core/platform-account-diagnostics.mjs",import.meta.url),"utf8");
const section=source.slice(source.indexOf("function queueDelayed(event){"),source.indexOf("function route(){"));
function fixture(record){
 let time=1000000,seq=0;const timers=new Map(),auth={currentUser:{uid:"student"}},navigator={onLine:true};
 const run=new Function("record","auth","navigator","Date","setTimeout",`
 let pending=[],flushing=false,flushTimer=null,blockedUntil=0,consecutiveThrottle=0,enabled=true,epoch=1,activeUid="student";
 const MAX_DELAYED_EVENTS=20;
 function pauseCollection(){enabled=false;pending=[];}
 ${section}
 return {queueDelayed,flushPending,scheduleFlush,throttleDelay,state:()=>({pending:[...pending],blockedUntil,flushing}),switchAccount:()=>{epoch++;enabled=false;pending=[];}};
 `)(record,auth,navigator,{now:()=>time},(fn,ms)=>{timers.set(++seq,{fn,ms});return seq;});
 return {...run,advance:ms=>time+=ms,timers,online:value=>navigator.onLine=value};
}
test("one in-flight diagnostic and a bounded cooldown after quota rejection",async()=>{
 let resolve,requests=0;const f=fixture(()=>{requests++;return new Promise((r,j)=>{resolve=j;});});
 f.queueDelayed({eventId:"one"});f.queueDelayed({eventId:"two"});
 const first=f.flushPending();await f.flushPending();assert.equal(requests,1);
 resolve({code:"functions/resource-exhausted"});await first;
 assert.equal(requests,1);assert.equal(f.state().blockedUntil,1060000);
 await f.flushPending();assert.equal(requests,1);
 assert.equal(f.throttleDelay(5),900000);
 assert.equal(f.state().pending.length,1);
});
test("bounded pending queue prioritizes errors and retains event IDs during transient failures",async()=>{
 const f=fixture(async()=>{throw {code:"functions/unavailable"};});
 for(let i=0;i<20;i++)f.queueDelayed({eventId:String(i),kind:"action"});
 f.queueDelayed({eventId:"failure",kind:"error"});
 assert.equal(f.state().pending.length,20);
 assert.ok(f.state().pending.some(x=>x.eventId==="failure"));
 await f.flushPending();
 assert.equal(f.state().pending.length,20);
 assert.equal(f.state().blockedUntil,1030000);
 assert.ok(f.state().pending.some(x=>x.eventId==="1"));
});
test("account switch discards pending state and ignores late response",async()=>{
 let resolve;const f=fixture(()=>new Promise(r=>resolve=r));f.queueDelayed({eventId:"one"});
 const pending=f.flushPending();f.switchAccount();resolve({data:{recorded:true}});await pending;
 assert.equal(f.state().pending.length,0);
});

test("offline collection does not send until connectivity returns",async()=>{
 let calls=0;const f=fixture(async()=>{calls++;return {data:{recorded:true}};});
 f.online(false);f.queueDelayed({eventId:"offline"});f.scheduleFlush();await f.flushPending();
 assert.equal(calls,0);assert.equal(f.timers.size,0);assert.equal(f.state().pending.length,1);
 f.online(true);await f.flushPending();assert.equal(calls,1);assert.equal(f.state().pending.length,0);
});


test("privacy bootstrap fails closed and retries transient failures",async()=>{
 const section=source.slice(source.indexOf("async function initializePrivacy("),source.indexOf("onAuthStateChanged(auth,user=>{"));
 let attempts=0;const events=[],timers=[];const user={uid:"student"};
 const fixture=new Function("record","auth","navigator","setTimeout","events",`let epoch=1,privacyGeneration=0,activeUid="student",enabled=false,privacyPending=false,privacyTimer=null,privacyAttempt=0,pageInstanceId="";const ID=()=>"page";function initializeSession(){};function emit(action){events.push(action)}; ${section}; return {run:()=>initializePrivacy(auth.currentUser,epoch,privacyGeneration),stop:()=>{privacyGeneration++;enabled=false},enabled:()=>enabled};`)(async()=>{attempts++;if(attempts===1)throw {code:"functions/unavailable"};return {data:{browserEnabled:true}};},{currentUser:user},{onLine:true},(fn,ms)=>{timers.push({fn,ms});return timers.length},events);
 await fixture.run();assert.equal(fixture.enabled(),false);assert.deepEqual(events,[]);assert.equal(timers[0].ms,60000);
 timers[0].fn();await Promise.resolve();assert.equal(fixture.enabled(),true);assert.deepEqual(events,["auth_session_observed","page_open"]);
 fixture.stop();assert.equal(fixture.enabled(),false);
});
