import test from "node:test";
import assert from "node:assert/strict";
import {createExamActivityObserver} from "../js/student/exam-activity-monitor.mjs";
function target(){
 const events=new Map();
 return {addEventListener(k,f){if(!events.has(k))events.set(k,new Set());events.get(k).add(f);},
 removeEventListener(k,f){events.get(k)?.delete(f);},
 fire(k){for(const f of events.get(k)||[])f();}};
}
test("activity observation is gated and stops cleanly",()=>{
 const doc=Object.assign(target(),{hidden:true}),win=target(),received=[];
 const observer=createExamActivityObserver({documentTarget:doc,windowTarget:win,
  emit:item=>received.push(item),now:()=>1234,scopeCurrent:()=>true});
 doc.fire("visibilitychange");
 assert.equal(received.length,0);
 assert.throws(()=>observer.start({taskId:"task_1",sessionEpoch:1,monitoringEnabled:true}));
 observer.start({taskId:"task_1",sessionEpoch:1,monitoringEnabled:true,noticeAcknowledged:true});
 doc.fire("visibilitychange");win.fire("blur");
 observer.stop();win.fire("focus");
 assert.equal(observer.active,false);
 assert.deepEqual(received.map(x=>x.kind),["exam_started","page_hidden","window_blurred","exam_stopped"]);
});
test("telemetry transport failures never interrupt the editor",()=>{
 const observer=createExamActivityObserver({documentTarget:target(),windowTarget:target(),
  scopeCurrent:()=>true,emit:()=>{throw Error("Network interrupted");}});
 assert.doesNotThrow(()=>observer.start({taskId:"t",sessionEpoch:1,monitoringEnabled:true,noticeAcknowledged:true}));
 assert.doesNotThrow(()=>observer.stop());
});

test("dormant observer requires a current scope and terminates without an event after revocation",()=>{
 const doc=target(),win=target(),received=[];
 const args={taskId:"task",sessionEpoch:1,monitoringEnabled:true,noticeAcknowledged:true};
 const closed=createExamActivityObserver({documentTarget:doc,windowTarget:win,emit:e=>received.push(e)});
 assert.throws(()=>closed.start(args),/session could not be verified/);
 let verified=true;
 const observer=createExamActivityObserver({documentTarget:doc,windowTarget:win,emit:e=>received.push(e),scopeCurrent:()=>verified});
 observer.start(args);verified=false;win.fire("blur");win.fire("online");
 assert.equal(observer.active,false);
 assert.deepEqual(received.map(e=>e.kind),["exam_started"]);
});
test("page termination and stale cleanup cannot keep observation running or stop a newer scope",()=>{
 const doc=target(),win=target(),received=[];
 const observer=createExamActivityObserver({documentTarget:doc,windowTarget:win,emit:e=>received.push(e),scopeCurrent:()=>true});
 const args={taskId:"task",sessionEpoch:1,monitoringEnabled:true,noticeAcknowledged:true};
 const earlier=observer.start(args);win.fire("pagehide");assert.equal(observer.active,false);
 observer.start({...args,sessionEpoch:2});earlier();assert.equal(observer.active,true);
 observer.stop();win.fire("focus");
 assert.deepEqual(received.map(e=>[e.sessionEpoch,e.kind]),[[1,"exam_started"],[1,"exam_stopped"],[2,"exam_started"],[2,"exam_stopped"]]);
});
test("partial listener registration rolls back without emitting",()=>{
 const doc=target(),win=target(),received=[];
 win.addEventListener=()=>{throw Error("Registration failed");};
 const observer=createExamActivityObserver({documentTarget:doc,windowTarget:win,emit:e=>received.push(e),scopeCurrent:()=>true});
 assert.throws(()=>observer.start({taskId:"task",sessionEpoch:1,monitoringEnabled:true,noticeAcknowledged:true}),/Registration failed/);
 doc.fire("visibilitychange");assert.equal(observer.active,false);assert.deepEqual(received,[]);
});
