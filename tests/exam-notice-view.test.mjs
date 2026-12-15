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

test("explicit connection-only control is eligible only with verified native status and server pilot readiness",async()=>{
 const states=[],calls=[];const pilot={...response,connectionPilot:{eligible:true,nativeKind:"ios",monitoringAuthorized:false}};
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 const view=createExamNoticeView({scope:()=>scope,read:async()=>pilot,render:()=>{},client:()=>({kind:"ios",protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,renderConnection:s=>states.push(s),
 connectionAction:async(s,action,details)=>{calls.push({s,action,details});return {...response,studioBlocked:false,connection:{state:"connected",connectionId:"id",nativeKind:"ios",nativeLoginVerified:true,deviceAttested:false,monitoringAuthorized:false,remainingMs:60000}};}});
 await view.open();assert.equal(states.at(-1).connected,false);assert.equal(calls.length,0);
 await view.toggleConnection();assert.equal(states.at(-1).connected,true);assert.equal(calls[0].details.confirmConnectionOnly,true);
 await view.toggleConnection();assert.equal(states.at(-1).connected,false);assert.equal(calls[1].action,"exam_companion_disconnect");
 view.clear();
 const browser=createExamNoticeView({scope:()=>scope,read:async()=>pilot,render:()=>{},renderConnection:s=>states.push(s),connectionAction:()=>{throw Error("must not call");}});
 await browser.open();await browser.toggleConnection();assert.equal(states.at(-1),null);
});
test("a late connection response after closing is released and never rendered connected",async()=>{
 let resolve;const states=[],calls=[];
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 const view=createExamNoticeView({scope:()=>scope,read:async()=>({...response,connectionPilot:{eligible:true,nativeKind:"desktop",monitoringAuthorized:false}}),render:()=>{},client:()=>({kind:"desktop",protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,renderConnection:s=>states.push(s),
 connectionAction:async(s,action,details)=>{calls.push(action);if(action==="exam_companion_connect")return new Promise(r=>{resolve=r;});}});
 await view.open();const pending=view.toggleConnection();view.clear();
 resolve({...response,studioBlocked:false,connection:{state:"connected",connectionId:"late",nativeKind:"desktop",nativeLoginVerified:true,deviceAttested:false,monitoringAuthorized:false,remainingMs:60000}});
 await pending;assert.equal(states.at(-1),null);assert.deepEqual(calls,["exam_companion_connect","exam_companion_disconnect"]);
});

test("dismissing the exam indicator preserves the current connection; reopening verifies it",async()=>{
 const states=[],calls=[];
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 const view=createExamNoticeView({scope:()=>scope,read:async()=>({...response,connectionPilot:{eligible:true,nativeKind:"desktop",monitoringAuthorized:false}}),render:()=>{},client:()=>({kind:"desktop",protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,renderConnection:s=>states.push(s),makeAttemptId:()=>"fixture",
 connectionAction:async(s,action)=>{calls.push(action);return {...response,studioBlocked:false,connection:{state:"connected",connectionId:"id",nativeKind:"desktop",nativeLoginVerified:true,deviceAttested:false,monitoringAuthorized:false,remainingMs:60000}};}});
 await view.open();await view.toggleConnection();view.dismiss();assert.equal(states.at(-1).connected,true);
 await view.open();assert.deepEqual(calls,["exam_companion_connect","exam_companion_connection_check"]);
 view.clear();await Promise.resolve();assert.equal(calls.at(-1),"exam_companion_disconnect");
});

test("expired-in-transit grant is released without displaying connected",async()=>{
 let clock=100;const states=[],calls=[];
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 const view=createExamNoticeView({scope:()=>scope,read:async()=>({...response,connectionPilot:{eligible:true,nativeKind:"desktop",monitoringAuthorized:false}}),render:()=>{},client:()=>({kind:"desktop",protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,renderConnection:s=>states.push(s),makeAttemptId:()=>"fixture",now:()=>clock,
 connectionAction:async(s,action)=>{calls.push(action);clock+=60000;return {...response,studioBlocked:false,connection:{state:"connected",connectionId:"id",nativeKind:"desktop",nativeLoginVerified:true,deviceAttested:false,monitoringAuthorized:false,remainingMs:60000}};}});
 await view.open();await view.toggleConnection();assert.ok(states.every(s=>!s?.connected));assert.deepEqual(calls,["exam_companion_connect","exam_companion_disconnect"]);view.clear();
});


test("reopened native Companion rejects mismatched platform and expired status, without extending the grant",async()=>{
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 for(const kind of ["desktop","android","ios"]){
  for(const failure of [{nativeKind:"other"},{deviceAttested:true},{nativeLoginVerified:false},{remainingMs:0}]){
   const states=[],calls=[];const good={state:"connected",connectionId:"id",nativeKind:kind,nativeLoginVerified:true,deviceAttested:false,monitoringAuthorized:false,remainingMs:60000};
   const view=createExamNoticeView({scope:()=>scope,read:async()=>({...response,connectionPilot:{eligible:true,nativeKind:kind,monitoringAuthorized:false}}),render:()=>{},client:()=>({kind,protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,renderConnection:s=>states.push(s),makeAttemptId:()=>"fixture",connectionAction:async(s,action)=>{calls.push(action);return {...response,studioBlocked:false,connection:action==="exam_companion_connection_check"?{...good,...failure}:good};}});
   await view.open();await view.toggleConnection();assert.equal(states.at(-1).connected,true);
   view.dismiss();await view.open();await Promise.resolve();assert.equal(states.at(-1),null);assert.equal(calls.at(-1),"exam_companion_disconnect");view.clear();
  }
 }
});

test("student sees fixed readiness explanations and contradictory server status cannot enable connect",async()=>{
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 for(const [state,expected] of [["pilot-disabled","not enabled"],["notice-required","informational notice"],["client-not-eligible","not eligible"],["stopped","teacher stopped"]]){
  const statuses=[],states=[];let writes=0;
  const view=createExamNoticeView({scope:()=>scope,read:async()=>({...response,connectionReadiness:{state,monitoringActive:false},connectionPilot:{eligible:true,nativeKind:"android",monitoringAuthorized:false}}),
   client:()=>({kind:"android",protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,render:()=>{},renderCompanion:t=>statuses.push(t),renderConnection:s=>states.push(s),connectionAction:async()=>{writes++;}});
  await view.open();assert.ok(statuses.at(-1).includes(expected));assert.equal(states.at(-1),null);
  await view.toggleConnection();assert.equal(writes,0);view.clear();
 }
});

test("lost connect response offers read-only recovery for the same attempt",async()=>{
 const states=[],calls=[],statuses=[];
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 let clock=100;
 const view=createExamNoticeView({scope:()=>scope,read:async()=>({...response,connectionPilot:{eligible:true,nativeKind:"android",monitoringAuthorized:false}}),render:()=>{},client:()=>({kind:"android",protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,renderConnection:s=>states.push(s),renderCompanion:s=>statuses.push(s),makeAttemptId:()=>"original-attempt",now:()=>clock,
 connectionAction:async(s,action,details)=>{
  calls.push({action,details});
  if(action==="exam_companion_connect")throw Error("lost response");
  return {...response,studioBlocked:false,connection:{state:"connected",connectionId:"id",nativeKind:"android",nativeLoginVerified:true,deviceAttested:false,monitoringAuthorized:false,remainingMs:50000}};
 }});
 await view.open();await view.toggleConnection();
 assert.equal(states.at(-1).recovering,true);assert.equal(states.at(-1).connected,false);
 assert.match(statuses.at(-1),/no new connection/);
 clock+=10000;await view.toggleConnection();
 assert.equal(states.at(-1).connected,true);assert.equal(states.at(-1).recovering,false);
 assert.deepEqual(calls.map(c=>c.action),["exam_companion_connect","exam_companion_connection_check"]);
 assert.deepEqual(calls[1].details,{attemptId:"original-attempt"});
 view.clear();await Promise.resolve();
});

test("unconfirmed recovery does not issue another connection and context change clears the attempt",async()=>{
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 for(const changeScope of [false,true]){
  let current=scope;const states=[],calls=[];
  const view=createExamNoticeView({scope:()=>current,read:async()=>({...response,connectionPilot:{eligible:true,nativeKind:"android",monitoringAuthorized:false}}),render:()=>{},client:()=>({kind:"android",protocol:1,channel:"restricted-pilot"}),readHost:async()=>host,renderConnection:s=>states.push(s),makeAttemptId:()=>"original-attempt",
   connectionAction:async(s,action)=>{calls.push(action);if(action==="exam_companion_connect")throw Error("lost response");return {...response,studioBlocked:false,connection:{state:"unavailable"}};}});
  await view.open();await view.toggleConnection();
  if(changeScope)current={...scope,uid:"another"};
  await view.toggleConnection();await view.toggleConnection();
  assert.equal(states.at(-1),null);
  assert.deepEqual(calls,changeScope?["exam_companion_connect"]:["exam_companion_connect","exam_companion_connection_check"]);
  view.clear();
 }
});

test("student integrity status distinguishes verified monitoring-off from unverified status and clears on scope changes",async()=>{
 let current=scope,result=response;const statuses=[];
 const view=createExamNoticeView({scope:()=>current,read:async()=>result,render:()=>{},renderIntegrity:s=>statuses.push(s)});
 await view.open();assert.match(statuses.at(-1),/Monitoring off.*readiness is not observation/);
 current={...scope,uid:"other"};view.refreshScope();assert.equal(statuses.at(-1),"");
 result={...response,monitoringActive:true};await view.open();
 assert.match(statuses.at(-1),/could not be verified/);
 assert.doesNotMatch(statuses.at(-1),/Monitoring off/);
 view.clear();assert.equal(statuses.at(-1),"");
});
test("unavailable or late integrity response cannot label monitoring as verified off",async()=>{
 const statuses=[];let resolve;
 const view=createExamNoticeView({scope:()=>scope,read:()=>new Promise(r=>{resolve=r;}),render:()=>{},renderIntegrity:s=>statuses.push(s)});
 const pending=view.open();assert.match(statuses.at(-1),/Checking/);
 view.clear();resolve(response);await pending;assert.equal(statuses.at(-1),"");
 const failure=createExamNoticeView({scope:()=>scope,read:async()=>{throw Error("offline");},render:()=>{},renderIntegrity:s=>statuses.push(s)});
 await failure.open();assert.match(statuses.at(-1),/status unavailable/);
 assert.doesNotMatch(statuses.at(-1),/Monitoring off/);
});
