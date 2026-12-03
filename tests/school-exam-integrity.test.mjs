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
 const db={doc:path=>path,runTransaction:async fn=>fn({get:async path=>({exists:rows.has(path),data:()=>rows.get(path)})})};
 const service=createExamIntegrityStatusService({db});
 return {rows,call:(examRole="student",actor=uid,extra={})=>service({ctx:{schoolId,uid:actor,platformOverride:true},input:{taskId,offeringId,examRole,...extra}})};
}
test("enrolled student and responsible assigned teacher receive only disabled status",async()=>{
 const {call}=fixture();
 for(const [role,actor] of [["student",uid],["teacher",teacher]]){
  const result=await call(role,actor,{monitoringActive:true,sessionEpoch:99,policy:{enabled:true}});
  assert.deepEqual(result,{session:{schoolId,offeringId,taskId,sessionEpoch:3,open:true},policy:{schoolId,offeringId,taskId,sessionEpoch:3,enabled:false},monitoringActive:false,companionAvailable:false,studioBlocked:false,reason:"policy-not-enabled"});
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
