import test from "node:test";
import assert from "node:assert/strict";
import {describeExamClientReadiness as readiness,describeCompanionConnection as connection,createCompanionReadinessLease,COMPANION_READINESS_MS} from "../js/core/exam-client-readiness.mjs";
const scope={schoolId:"school-a",offeringId:"class-a",taskId:"task-a",sessionEpoch:2};
const session={...scope,open:true};
const policy={...scope,enabled:true,noticeRevision:"rev-a"};
const notice={...scope,acknowledged:true,noticeRevision:"rev-a"};
const ready={session,policy,notice};
const desktop={kind:"desktop",protocol:1,channel:"release",shellVersion:"1.0.0",capabilities:["screen-capture","foreground-applications"]};
test("default and closed or stale sessions cannot activate monitoring",()=>{
 assert.equal(readiness().reason,"no-open-exam");
 assert.equal(readiness({...ready,session:{...session,open:false}}).reason,"no-open-exam");
 assert.equal(readiness({...ready,policy:{...policy,sessionEpoch:1}}).reason,"policy-unavailable");
 assert.equal(readiness({...ready,policy:{...policy,schoolId:"school-b"}}).reason,"policy-unavailable");
 assert.equal(readiness({...ready,policy:{...policy,offeringId:"class-b"}}).reason,"policy-unavailable");
 assert.equal(readiness({...ready,notice:{...notice,noticeRevision:"old"}}).reason,"notice-required");
 assert.equal(readiness({...ready,notice:{...notice,acknowledged:"true"}}).reason,"notice-required");
});
test("web, preview, mobile and native capability claims never authorize Companion",()=>{
 const cases=[
  [undefined,"browser-foundation-only"],
  [{...desktop,channel:"public-preview"},"preview-or-unreleased-client"],
  [{...desktop,protocol:99},"incompatible-client"],
  [{...desktop,kind:"android"},"mobile-companion-unsupported"],
  [{...desktop,kind:"ios"},"mobile-companion-unsupported"],
  [desktop,"companion-not-paired"]
 ];
 for(const [client,reason] of cases){
  const status=readiness({...ready,client});
  assert.equal(status.reason,reason);
  assert.equal(status.monitoringActive,false);
  assert.equal(status.companionAvailable,false);
  assert.equal(status.studioBlocked,false);
 }
});

test("canonical offering IDs may exceed 128 characters",()=>{
 const long={...scope,offeringId:"offering-"+ "a".repeat(250)};
 assert.equal(readiness({session:{...long,open:true},policy:{...long,enabled:true,noticeRevision:"rev-a"},notice:{...long,acknowledged:true,noticeRevision:"rev-a"}}).reason,"browser-foundation-only");
});

test("restricted pilot capability claims are not released Companion authority",()=>{
 const client={...desktop,channel:"restricted-pilot"};
 assert.equal(readiness({...ready,client}).reason,"preview-or-unreleased-client");
 assert.equal(readiness({...ready,client}).monitoringActive,false);
});

test("client compatibility and forged host claims never create a connection",()=>{
 const hostStatus={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 assert.equal(connection().state,"browser");
 assert.equal(connection({client:{...desktop,kind:"android",channel:"restricted-pilot"}}).state,"mobile");
 assert.equal(connection({client:{...desktop,channel:"public-preview"},hostStatus}).state,"preview");
 assert.equal(connection({client:{...desktop,protocol:99},hostStatus}).state,"incompatible");
 assert.equal(connection({client:desktop,hostStatus}).state,"disabled");
 for(const status of [null,{...hostStatus,connection:"connected"},{...hostStatus,captureActive:true},{...hostStatus,permissionsRequested:true}]){
  const result=connection({client:desktop,hostStatus:status});
  assert.equal(result.state,"unavailable");assert.equal(result.monitoringActive,false);
  assert.equal(result.companionAvailable,false);assert.equal(result.studioBlocked,false);
 }
});

test("mobile integration is availability only, never desktop-equivalent authorization",()=>{
 const hostStatus={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 for(const kind of ["android","ios"]){
  const client={kind,protocol:1,channel:"restricted-pilot"};
  assert.equal(connection({client}).checkHost,true);
  const status=connection({client,hostStatus});
  assert.equal(status.state,"mobile");assert.equal(status.checkHost,false);
  assert.equal(status.monitoringActive,false);assert.equal(status.companionAvailable,false);assert.equal(status.studioBlocked,false);
  assert.match(status.label,/limited/);
  assert.equal(connection({client,hostStatus:{...hostStatus,captureActive:true}}).checkHost,true);
 }
});

test("local Companion readiness expires and clears on scope change without authorizing capture",()=>{
 let clock=100,timer,cleared=0;const changes=[];
 const lease=createCompanionReadinessLease({now:()=>clock,schedule:(fn,ms)=>{assert.equal(ms,COMPANION_READINESS_MS);timer=fn;return 1;},cancel:()=>cleared++,onChange:s=>changes.push(s)});
 const host={protocol:1,connection:"unavailable",reason:"monitoring-not-released",monitoringActive:false,captureActive:false,permissionsRequested:false};
 assert.equal(lease.establish("session",undefined,host),null);
 const mobile={kind:"android",channel:"restricted-pilot",protocol:1};
 assert.equal(lease.establish("session",mobile,{...host,captureActive:true}),null);
 const ready=lease.establish("session",mobile,host);assert.equal(ready.monitoringActive,false);assert.equal(ready.companionAvailable,false);
 assert.equal(lease.current("session"),ready);
 assert.equal(lease.current("other"),null);assert.equal(cleared,1);
 lease.establish("session",desktop,host);clock+=COMPANION_READINESS_MS;
 assert.equal(lease.current("session"),null);
 lease.establish("session",desktop,host);timer();assert.equal(lease.current("session"),null);
 assert.equal(changes.at(-1),null);
});
