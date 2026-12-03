import test from "node:test";
import assert from "node:assert/strict";
import {describeExamClientReadiness as readiness} from "../js/core/exam-client-readiness.mjs";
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
