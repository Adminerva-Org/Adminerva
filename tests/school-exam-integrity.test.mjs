import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {rowKey}=require("../functions/school-academics.js");
const {createExamIntegrityStatusService}=require("../functions/school-exam-integrity.js");
const schoolId="school-a",offeringId="offering-a",taskId="task-a",uid="learner-a",personId="person-a",teacher="teacher-a";
const prefix="schools/"+schoolId+"/";
function fixture(){
 const rows=new Map([
  ["platform_schools/"+schoolId,{state:"active"}],
  [prefix+"memberships/"+uid,{schoolId,status:"active",roles:["student"],personId}],
  [prefix+"memberships/"+teacher,{schoolId,status:"active",roles:["teacher"]}],
  [prefix+"people/"+personId,{schoolId,status:"active",kind:"student",authUid:uid}],
  [prefix+"enrollments/"+rowKey(personId,offeringId),{schoolId,status:"active",personId,offeringId}],
  [prefix+"staff_assignments/"+rowKey(teacher,offeringId),{schoolId,status:"active",teacherUid:teacher,offeringId}],
  [prefix+"course_offerings/"+offeringId,{schoolId,status:"active"}],
  [prefix+"assessments/"+taskId,{schoolId,offeringId,ownerUid:teacher,published:true,lifecycle:"active",submissionSource:"studio",manualOpenRequired:true,manualSessionEpoch:3,manualAccessState:"open"}]
 ]);
 const db={doc:path=>path,collection:path=>({doc:()=>path+"/audit-"+rows.size}),runTransaction:async fn=>fn({get:async path=>({exists:rows.has(path),data:()=>rows.get(path)}),set:(path,row)=>rows.set(path,row),create:(path,row)=>{if(rows.has(path))throw Error("Already exists");rows.set(path,row);}})};
 const service=createExamIntegrityStatusService({db,serverTimestamp:()=>123});
 return {rows,call:(examRole="student",actor=uid,extra={})=>service({ctx:{schoolId,uid:actor,platformOverride:true},input:{taskId,offeringId,examRole,...extra}})};
}
test("enrolled student and responsible assigned teacher receive only disabled status",async()=>{
 const {call}=fixture();
 for(const [role,actor] of [["student",uid],["teacher",teacher]]){
  const result=await call(role,actor,{monitoringActive:true,sessionEpoch:99,policy:{enabled:true}});
  const {preparation,releaseReadiness,...status}=result;
  assert.deepEqual(status,{session:{schoolId,offeringId,taskId,sessionEpoch:3,open:true},policy:{schoolId,offeringId,taskId,sessionEpoch:3,enabled:false},monitoringActive:false,companionAvailable:false,studioBlocked:false,reason:"policy-not-enabled"});
  if(role==="student"){assert.equal(preparation,undefined);assert.equal(releaseReadiness,undefined);}
  else {assert.equal(preparation.canPrepare,false);assert.equal(releaseReadiness.studentConnectionCountsAvailable,false);assert.equal(releaseReadiness.monitoringActive,false);}
 }
});
test("close immediately removes open readiness even during final save grace",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.manualCloseGraceUntil={toMillis:()=>Date.now()+60000};
 const result=await call();
 assert.equal(result.session.open,false);assert.equal(result.reason,"no-open-exam");
 task.manualAccessState="open";task.manualSessionEpoch=4;
 assert.equal((await call("student",uid,{sessionEpoch:3})).session.sessionEpoch,4);
});
test("identity, school, enrollment and responsible teacher grants fail closed",async()=>{
 const cases=[
  [prefix+"memberships/"+uid,{status:"suspended"},"student",uid],
  [prefix+"people/"+personId,{authUid:"other"},"student",uid],
  [prefix+"enrollments/"+rowKey(personId,offeringId),{schoolId:"school-b"},"student",uid],
  [prefix+"enrollments/"+rowKey(personId,offeringId),{status:"withdrawn"},"student",uid],
  [prefix+"course_offerings/"+offeringId,{status:"archived"},"student",uid],
  [prefix+"assessments/"+taskId,{offeringId:"offering-b"},"student",uid],
  [prefix+"assessments/"+taskId,{published:false},"student",uid],
  [prefix+"assessments/"+taskId,{reviewerUid:"other"},"teacher",teacher],
  [prefix+"staff_assignments/"+rowKey(teacher,offeringId),{status:"ended"},"teacher",teacher]
 ];
 for(const [path,change,role,actor] of cases){
  const {rows,call}=fixture();Object.assign(rows.get(path),change);
  await assert.rejects(call(role,actor),{code:"permission-denied"});
 }
 const {call}=fixture();
 await assert.rejects(call("teacher",uid),{code:"permission-denied"});
 await assert.rejects(call("teacher","platform-only"),{code:"permission-denied"});
 await assert.rejects(call("student",uid,{offeringId:"../escape"}),{code:"invalid-argument"});
});

test("teacher prepares a frozen inactive draft for the next session, not a student notice",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.revision=5;
 const draft={schoolId,status:"draft",enabled:false,revision:2,notice:"Teacher preview only",retentionDays:7};
 rows.set(prefix+"exam_integrity_config/policy_draft",draft);
 const status=await call("teacher",teacher);
 assert.equal(status.preparation.targetEpoch,4);
 assert.equal(status.preparation.canPrepare,true);
 const input={action:"exam_integrity_prepare_notice",expectedSessionEpoch:4,expectedAssessmentRevision:5,expectedDraftRevision:2};
 await assert.rejects(call("student",uid,input),{code:"permission-denied"});
 await assert.rejects(call("teacher",teacher,{...input,expectedDraftRevision:1}),{code:"failed-precondition"});
 const saved=await call("teacher",teacher,input);
 assert.equal(saved.monitoringActive,false);assert.equal(saved.preparation.prepared.notice,"Teacher preview only");
 const path=prefix+"exam_integrity_preparations/"+taskId+"/sessions/4";
 assert.equal(rows.get(path).enabled,false);
 assert.equal([...rows.keys()].filter(p=>p.startsWith(prefix+"assessment_audit/")).length,1);
 draft.notice="Changed";draft.revision=3;
 assert.equal((await call("teacher",teacher)).preparation.prepared.notice,"Teacher preview only");
 await assert.rejects(call("teacher",teacher,input),{code:"failed-precondition"});
 task.manualSessionEpoch=4;task.manualAccessState="open";
 const learner=await call();
 assert.equal(learner.preparation,undefined);
 assert.equal(learner.monitoringActive,false);
 assert.equal((await call("teacher",teacher)).preparation.targetEpoch,4);
 await assert.rejects(call("teacher",teacher,input),{code:"failed-precondition"});
 task.manualAccessState="closed";
 assert.equal((await call("teacher",teacher)).preparation.targetEpoch,5);
 assert.equal(rows.get(path).notice,"Teacher preview only");
});
test("stale epoch and deployment revision prevent preparation",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.revision=5;
 rows.set(prefix+"exam_integrity_config/policy_draft",{schoolId,status:"draft",enabled:false,revision:1,notice:"Draft",retentionDays:7});
 const input={action:"exam_integrity_prepare_notice",expectedSessionEpoch:4,expectedAssessmentRevision:5,expectedDraftRevision:1};
 for(const change of [{expectedSessionEpoch:3},{expectedAssessmentRevision:4},{enabled:true}])await assert.rejects(call("teacher",teacher,{...input,...change}),{code:"failed-precondition"});
 assert.equal([...rows.keys()].some(p=>p.includes("exam_integrity_preparations/")),false);
});

test("approved notice correction preserves history and displays only during its exact open session",async()=>{
 const {rows,call}=fixture();
 const task=rows.get(prefix+"assessments/"+taskId);
 task.manualAccessState="closed";task.revision=5;
 const draft={schoolId,status:"draft",enabled:false,revision:1,notice:"First draft",retentionDays:7};
 rows.set(prefix+"exam_integrity_config/policy_draft",draft);
 const input={action:"exam_integrity_prepare_notice",expectedSessionEpoch:4,expectedAssessmentRevision:5,expectedDraftRevision:1,expectedPreparationRevision:0};
 await call("teacher",teacher,input);
 const approved={schoolId,status:"approved_notice",enabled:false,informationalOnly:true,draftRevision:2,notice:"Approved instructions",retentionDays:7};
 rows.set(prefix+"exam_integrity_config/approved_notice",approved);
 Object.assign(draft,{revision:2,notice:approved.notice});
 const check=await call("teacher",teacher);
 assert.equal(check.preparation.canPrepare,true);
 assert.equal(check.preparation.candidate.approvedNotice,true);
 await assert.rejects(call("teacher",teacher,{...input,expectedDraftRevision:2}),{code:"failed-precondition"});
 const corrected=await call("teacher",teacher,{...input,expectedDraftRevision:2,expectedPreparationRevision:1});
 assert.equal(corrected.preparation.prepared.approvedNotice,true);
 assert.equal(corrected.releaseReadiness.informationalNoticePrepared,true);
 assert.equal(corrected.releaseReadiness.companionConnection,"not-authorized");
 const path=prefix+"exam_integrity_preparations/"+taskId+"/sessions/4";
 assert.equal(rows.get(path+"/revisions/1").notice,"First draft");
 assert.equal((await call()).notice,undefined);
 task.manualAccessState="open";task.manualSessionEpoch=4;
 const status=await call();
 assert.deepEqual(status.notice,{text:"Approved instructions",draftRevision:2,sessionEpoch:4,informationalOnly:true});
 assert.equal(status.monitoringActive,false);
 await assert.rejects(call("teacher",teacher,{...input,expectedDraftRevision:2,expectedPreparationRevision:2}),{code:"failed-precondition"});
 approved.status="withdrawn_notice";
 assert.equal((await call()).notice,undefined);
});
