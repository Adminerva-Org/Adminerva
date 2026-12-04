import test from "node:test";
import assert from "node:assert/strict";
import {createExamNoticeView} from "../js/student/exam-notice-view.mjs";
const scope={schoolId:"school-a",offeringId:"offering-a",taskId:"task-a",sessionEpoch:2,uid:"learner",projectId:"project"};
const response={session:{...scope,open:true},monitoringActive:false,notice:{text:"School instructions",draftRevision:1,sessionEpoch:2,informationalOnly:true}};
test("approved informational notice loads only on demand",async()=>{
 const texts=[],calls=[];
 const view=createExamNoticeView({scope:()=>scope,read:async s=>{calls.push(s);return response;},render:t=>texts.push(t)});
 assert.equal(calls.length,0);
 await view.open();assert.equal(calls.length,1);assert.match(texts.at(-1),/informational only.*\nSchool instructions/);
 view.clear();assert.equal(texts.at(-1),"");
});
test("stale account, closed session, invalid notice and request failure are non-blocking",async()=>{
 let current=scope,resolve;const texts=[];
 const view=createExamNoticeView({scope:()=>current,read:()=>new Promise(r=>{resolve=r;}),render:t=>texts.push(t)});
 const pending=view.open();current={...scope,uid:"other"};view.refreshScope();resolve(response);await pending;
 assert.equal(texts.at(-1),"");
 const check=async result=>{const view=createExamNoticeView({scope:()=>scope,read:async()=>result,render:t=>texts.push(t)});await view.open();return texts.at(-1);};
 assert.match(await check({...response,session:{...response.session,open:false}}),/could not be verified/);
 assert.match(await check({...response,notice:{...response.notice,informationalOnly:false}}),/No approved/);
 const failure=createExamNoticeView({scope:()=>scope,read:async()=>{throw Error("offline");},render:t=>texts.push(t)});
 await failure.open();assert.match(texts.at(-1),/Exam controls are unchanged/);
});

test("native status is optional, on demand, and never delays approved notice rendering",async()=>{
 const texts=[],statuses=[];let resolve,calls=0;
 const view=createExamNoticeView({scope:()=>scope,read:async()=>response,render:t=>texts.push(t),
  client:()=>({kind:"desktop",protocol:1,channel:"restricted-pilot"}),
  readHost:()=>{calls++;return new Promise(r=>{resolve=r;});},renderCompanion:t=>statuses.push(t)});
 assert.equal(calls,0);
 const pending=view.open();await Promise.resolve();
 assert.match(texts.at(-1),/School instructions/);assert.match(statuses.at(-1),/unavailable/);
 assert.equal(calls,1);
 view.clear();resolve({protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false});
 await pending;assert.equal(statuses.at(-1),"");
});
test("browser and public preview views never invoke native status IPC",async()=>{
 for(const client of [undefined,{kind:"android",protocol:1,channel:"public-preview"},{kind:"desktop",protocol:1,channel:"public-preview"}]){
  const statuses=[];let calls=0;
  const view=createExamNoticeView({scope:()=>scope,read:async()=>response,render:()=>{},client:()=>client,readHost:()=>{calls++;},renderCompanion:t=>statuses.push(t)});
  await view.open();assert.equal(calls,0);assert.match(statuses.at(-1),/unavailable/);
 }
});

test("integrated Android and iOS Companion uses the same on-demand status contract without granting monitoring",async()=>{
 for(const kind of ["android","ios"]){
  let calls=0;const statuses=[];
  const view=createExamNoticeView({scope:()=>scope,read:async()=>response,render:()=>{},
   client:()=>({kind,protocol:1,channel:"restricted-pilot"}),
   readHost:async()=>{calls++;return {protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};},
   renderCompanion:t=>statuses.push(t)});
  await view.open();assert.equal(calls,1);assert.match(statuses.at(-1),/inactive.*no capture.*limited/);
  view.clear();assert.equal(statuses.at(-1),"");
 }
});

test("a stale native readiness display expires without polling or changing exam access",async()=>{
 let clock=100,expire,calls=0;
 const statuses=[];
 const view=createExamNoticeView({scope:()=>scope,read:async()=>response,render:()=>{},
  client:()=>({kind:"ios",protocol:1,channel:"restricted-pilot"}),
  readHost:async()=>{calls++;return {protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};},
  renderCompanion:t=>statuses.push(t),leaseOptions:{now:()=>clock,schedule:fn=>{expire=fn;return 1;},cancel:()=>{}}});
 await view.open();assert.match(statuses.at(-1),/Native app status checked/);
 clock+=30000;expire();assert.match(statuses.at(-1),/expired.*Monitoring is off/);
 assert.equal(calls,1);view.clear();assert.equal(statuses.at(-1),"");
});
