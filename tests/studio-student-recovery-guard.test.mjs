import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import vm from "node:vm";

const source=readFileSync(new URL("../functions/school-studio-submissions.js",import.meta.url),"utf8");
const fenceSource=readFileSync(new URL("../functions/school-grade-write-fence.js",import.meta.url),"utf8");
const SCHOOL="school-one",TASK="assessment-one",OFFERING="course-one",STUDENT="student-one",PERSON="person-one";
const submissionId=uid=>createHash("sha256").update(JSON.stringify([SCHOOL,TASK,uid])).digest("hex");
const VARIANT="a".repeat(24),POOL="b".repeat(64);
const files=[{path:"Main.java",content:"class Main { static void main(String[] args) {} }"}];

function harness({locked=false,missing=false,invalidDigest=false,uid=STUDENT,exam=true,personalized=false,gradeStatus=null,headStatus="submitted",previousGrade=false,teacher=false}={}){
  const records=new Map();
  const put=(path,value)=>records.set(path,value);
  const subPath="schools/"+SCHOOL+"/studio_submissions/"+submissionId(STUDENT);
  put("platform_schools/"+SCHOOL,{state:"active"});
  put("schools/"+SCHOOL+"/assessments/"+TASK,{
    schoolId:SCHOOL,offeringId:OFFERING,submissionSource:"studio",status:"deployed",ownerUid:"teacher-one",
    published:true,manualOpenRequired:exam,manualAccessState:locked?"closed":"open",lifecycle:"active",
    opensAt:{toMillis:()=>0},dueAt:{toMillis:()=>Date.now()+86400000},personalizedTask:{enabled:personalized,variantIds:[VARIANT],poolFingerprint:POOL}
  });
  for(const [student,person] of [[STUDENT,PERSON],["student-two","person-two"]]){
    put("schools/"+SCHOOL+"/memberships/"+student,{schoolId:SCHOOL,status:"active",roles:["student"],personId:person});
    put("schools/"+SCHOOL+"/people/"+person,{schoolId:SCHOOL,status:"active",kind:"student",authUid:student});
    put("schools/"+SCHOOL+"/enrollments/"+person+"_"+OFFERING,{schoolId:SCHOOL,status:"active",personId:person,offeringId:OFFERING});
  }
  if(teacher){
    uid="teacher-one";
    put("schools/"+SCHOOL+"/memberships/"+uid,{schoolId:SCHOOL,status:"active",roles:["teacher"]});
    put("schools/"+SCHOOL+"/staff_assignments/"+uid+"_"+OFFERING,{schoolId:SCHOOL,status:"active",teacherUid:uid,offeringId:OFFERING});
  }
  if(!missing){
    put(subPath,{schoolId:SCHOOL,taskId:TASK,offeringId:OFFERING,studentUid:STUDENT,
      personId:PERSON,currentVersion:1,projectId:"assessment-project",projectRevision:1,status:headStatus,variantId:personalized?VARIANT:"",contentDigest:"valid-digest"});
    if(personalized)put("schools/"+SCHOOL+"/studio_variant_assignments/"+submissionId(STUDENT)+"/attempts/1",{schoolId:SCHOOL,taskId:TASK,offeringId:OFFERING,studentUid:STUDENT,personId:PERSON,attempt:1,variantId:VARIANT,poolFingerprint:POOL,prompt:"Implement this unique assigned Java task.",evaluationNotes:"private criteria"});
    put(subPath+"/versions/1",{schoolId:SCHOOL,taskId:TASK,offeringId:OFFERING,studentUid:STUDENT,
      personId:PERSON,version:1,projectId:"assessment-project",projectRevision:1,sourceLanguage:"java",
      files,artifacts:{assessment:{taskId:TASK,provisionedBy:"assessment-launch"}},
      contentDigest:invalidDigest?"tampered":"valid-digest",variantEvaluationNotes:"PRIVATE CHECKER NOTES",
      submittedAt:{toMillis:()=>1000}});
  }
  if(gradeStatus){
    const gradeUid=previousGrade?"old-student-one":STUDENT;
    if(previousGrade)records.get("schools/"+SCHOOL+"/people/"+PERSON).previousAuthUids=[gradeUid];
    put("schools/"+SCHOOL+"/student_grades/"+createHash("sha256").update(JSON.stringify([TASK,gradeUid])).digest("hex"),{status:gradeStatus,awarded:0});
  }
  put("schools/"+SCHOOL+"/student_code_projects/"+STUDENT+"/projects/assessment-project",{
    schoolId:SCHOOL,ownerUid:STUDENT,revision:2,language:"java",files,artifacts:{},contentDigest:"valid-digest"
  });
  const ref=path=>({
    path,
    async get(){const data=records.get(path);return {exists:!!data,data:()=>data};},
    collection:segment=>({doc:id=>ref(path+"/"+segment+"/"+id)})
  });
  const db={
    doc:ref,
    collection:path=>({doc:(id="generated-audit")=>ref(path+"/"+id)}),
    async runTransaction(fn){
      const writes=[];
      await fn({get:r=>r.get(),create:(r,data)=>writes.push(()=>{assert.equal(records.has(r.path),false);put(r.path,data);}),
        update:(r,data)=>writes.push(()=>put(r.path,{...records.get(r.path),...data}))});
      writes.forEach(write=>write());
    }
  };
  class AccessError extends Error{
    constructor(code,message){super(message);this.code=code;}
  }
  const mockedRequire=name=>{
    if(name==="node:crypto")return {createHash};
    if(name==="firebase-admin/firestore")return {FieldValue:{serverTimestamp:()=>({toMillis:()=>2000})},Timestamp:{}};
    if(name==="./tenant-access.js")return {
      TenantAccessError:AccessError,
      getSchoolContext:async()=>({schoolId:SCHOOL,uid,roles:[teacher?"teacher":"student"],platformOverride:false})
    };
    if(name==="./school-academics.js")return {rowKey:(person,offering)=>person+"_"+offering,
      checkId:value=>{if(typeof value!=="string"||!value)throw Error("Invalid ID");return value;}};
    if(name==="./school-studio-projects.js")return {digestProject:()=> "valid-digest",digestSource:()=> "source-digest"};
    if(name==="./school-notifications.js")return {writeSchoolNotification:async()=>{}};
    if(name==="./student-account-history.js")return {
      studentAccountUids:(person,currentUid)=>[...new Set([
        currentUid,...(Array.isArray(person?.previousAuthUids)?person.previousAuthUids:[])
      ].filter(Boolean))],
      studentRecordUidAllowed:(person,currentUid,recordUid)=>[
        currentUid,...(Array.isArray(person?.previousAuthUids)?person.previousAuthUids:[])
      ].includes(recordUid)
    };
    if(name==="./school-grade-governance.js"){
      // Exercise the actual canonical grade fence against the same transaction fixture.
      const fence={exports:{}};
      vm.runInNewContext(fenceSource,{module:fence,require:mockedRequire},{filename:"school-grade-write-fence.js"});
      return fence.exports;
    }
    throw Error("Unexpected dependency "+name);
  };
  const module={exports:{}};
  vm.runInNewContext(source,{module,require:mockedRequire,console,Date,Buffer},{filename:"school-studio-submissions.js"});
  const service=module.exports.createSchoolStudioSubmissionService({db});
  service.records=records;
  return service;
}
const request={data:{action:"my_snapshot",schoolId:SCHOOL,taskId:TASK}};

test("owner can recover only verified source, not private evaluator notes",async()=>{
  const result=await harness()(request);
  assert.equal(result.found,true);
  assert.equal(result.version,1);
  assert.equal(result.projectId,"assessment-project");
  assert.deepEqual(JSON.parse(JSON.stringify(result.files)),files);
  assert.equal(result.variantEvaluationNotes,undefined);
  assert.equal(JSON.stringify(result).includes("PRIVATE CHECKER NOTES"),false);
});
test("another enrolled student cannot read the owner's submitted source",async()=>{
  const result=await harness({uid:"student-two"})(request);
  assert.equal(result.found,false);
  assert.equal(result.files,undefined);
});
test("teacher-close access state denies project recovery",async()=>{
  await assert.rejects(harness({locked:true})(request),/teacher must open/i);
});
test("tampered frozen source is not returned",async()=>{
  await assert.rejects(harness({invalidDigest:true})(request),/could not be verified/i);
});
test("missing submission does not fabricate a recovery source",async()=>{
  const result=await harness({missing:true})(request);
  assert.equal(result.found,false);
});

const statusRequest={data:{...request.data,action:"my_status"}};
const submitRequest={data:{...request.data,action:"submit",projectId:"assessment-project",projectRevision:2}};
test("ordinary ungraded Studio resubmission appends a frozen version without changing version one",async()=>{
  const service=harness({exam:false});
  const before=await service(statusRequest);
  assert.equal(before.canResubmit,true);
  const head="schools/"+SCHOOL+"/studio_submissions/"+submissionId(STUDENT);
  const original=service.records.get(head+"/versions/1");
  const result=await service(submitRequest);
  assert.equal(result.version,2);
  assert.equal(service.records.get(head+"/versions/1"),original);
  assert.equal(service.records.get(head+"/versions/2").version,2);
  assert.equal(service.records.get(head).currentVersion,2);
});
for(const options of [{gradeStatus:"draft"},{gradeStatus:"published"},{gradeStatus:"draft",previousGrade:true},{headStatus:"reviewed"},{personalized:true,gradeStatus:"draft"},{personalized:true,gradeStatus:"published"}]){
  test("submitted Studio evidence is locked: "+JSON.stringify(options),async()=>{
    const service=harness({exam:false,...options});
    assert.equal((await service(statusRequest)).canResubmit,false);
    await assert.rejects(service(submitRequest),/teacher must reopen/i);
  });
}
test("an explicit teacher reopen allows a draft-graded ordinary submission",async()=>{
  const service=harness({exam:false,gradeStatus:"draft",headStatus:"reopened"});
  assert.equal((await service(submitRequest)).version,2);
});
test("manual practical examination retains the original submission policy",async()=>{
  assert.equal((await harness()(statusRequest)).canResubmit,false);
});

const personalizedSubmit={data:{...submitRequest.data,variantId:VARIANT,variantAttempt:1}};
test("ungraded personalized resubmission freezes new evidence with the same assigned variant",async()=>{const service=harness({exam:false,personalized:true});const head="schools/"+SCHOOL+"/studio_submissions/"+submissionId(STUDENT),assignment="schools/"+SCHOOL+"/studio_variant_assignments/"+submissionId(STUDENT)+"/attempts/";const original=service.records.get(head+"/versions/1"),assigned=service.records.get(assignment+"1");assert.equal((await service(statusRequest)).canResubmit,true);await assert.rejects(service({data:{...personalizedSubmit.data,variantId:"c".repeat(24)}}),/personalized task/i);assert.equal((await service(personalizedSubmit)).version,2);assert.equal(service.records.get(head+"/versions/1"),original);assert.equal(service.records.get(assignment+"1"),assigned);assert.equal(service.records.get(assignment+"2").variantId,VARIANT);assert.equal(service.records.get(assignment+"2").attempt,2);assert.equal(service.records.get(head+"/versions/2").variantPrompt,assigned.prompt);assert.equal((await service(statusRequest)).canResubmit,true);});
test("personalized same-variant resubmission cannot bypass draft or exam locks",async()=>{for(const options of [{exam:false,gradeStatus:"draft"},{exam:false,gradeStatus:"published"},{exam:false,gradeStatus:"draft",previousGrade:true},{exam:true}]){const service=harness({personalized:true,...options});assert.equal((await service(statusRequest)).canResubmit,false);await assert.rejects(service(personalizedSubmit),/teacher must reopen|examination/i);}});


test("canonical Studio submission rejects wrong assessment binding, archived project and empty source",async()=>{
 for(const patch of [{artifacts:{assessment:{provisionedBy:"assessment-launch",taskId:"different-task",offeringId:OFFERING}}},{artifacts:{assessment:{provisionedBy:"assessment-launch",taskId:TASK,offeringId:"different-class"}}},{status:"archived"},{files:[]}]){
  const service=harness({exam:false});
  const path="schools/"+SCHOOL+"/student_code_projects/"+STUDENT+"/projects/assessment-project";
  service.records.set(path,{...service.records.get(path),...patch});
  await assert.rejects(service(submitRequest),/different assessment|archived|no source content/i);
  assert.equal(service.records.get("schools/"+SCHOOL+"/studio_submissions/"+submissionId(STUDENT)).currentVersion,1);
 }
});


test("teacher revision requests verify inspected version and historical published grades",async()=>{
 const request={data:{action:"request_revision",schoolId:SCHOOL,taskId:TASK,submissionId:submissionId(STUDENT),expectedVersion:1}};
 const path="schools/"+SCHOOL+"/studio_submissions/"+submissionId(STUDENT);
 const stale=harness({teacher:true,exam:false});
 stale.records.set(path,{...stale.records.get(path),currentVersion:2});
 await assert.rejects(stale(request),/newer version/i);
 assert.equal(stale.records.get(path).status,"submitted");
 for(const previousGrade of [false,true]){
  const graded=harness({teacher:true,exam:false,gradeStatus:"published",previousGrade});
  await assert.rejects(graded(request),/published grades/i);
  assert.equal(graded.records.get(path).status,"submitted");
 }
 const allowed=harness({teacher:true,exam:false,gradeStatus:"draft",previousGrade:true});
 assert.equal((await allowed(request)).status,"reopened");
 assert.equal(allowed.records.get(path).currentVersion,1);
 assert.equal(allowed.records.get(path+"/versions/1").version,1);
});


test("exact receipt recovery is read-only, including after exam closure or grading",async()=>{
 const receipt={data:{action:"my_receipt",schoolId:SCHOOL,taskId:TASK,projectId:"assessment-project",projectRevision:1,version:1}};
 for(const opts of [{locked:true},{headStatus:"reviewed",gradeStatus:"published"},{headStatus:"reopened"}]){
  const service=harness(opts),before=[...service.records];
  const found=await service(receipt);
  assert.equal(found.found,true);assert.equal(found.version,1);assert.equal(found.projectRevision,1);
  assert.equal(found.files,undefined);assert.equal(found.artifacts,undefined);assert.equal(found.variantEvaluationNotes,undefined);
  assert.deepEqual([...service.records],before);
 }
 assert.equal((await harness({missing:true})(receipt)).found,false);
 assert.equal((await harness({uid:"student-two"})(receipt)).found,false);
 assert.equal((await harness()( {data:{...receipt.data,projectRevision:2}} )).found,false);
 assert.equal((await harness()( {data:{...receipt.data,version:2}} )).found,false);
 await assert.rejects(harness({teacher:true})(receipt),/Student permission/);
 await assert.rejects(harness()({data:{...receipt.data,version:31}}),/exact attempted/);
 const inactive=harness();inactive.records.get("schools/"+SCHOOL+"/enrollments/"+PERSON+"_"+OFFERING).status="inactive";
 await assert.rejects(inactive(receipt),/membership or enrollment/);
 const corrupt=harness();corrupt.records.get("schools/"+SCHOOL+"/studio_submissions/"+submissionId(STUDENT)+"/versions/1").schoolId="other-school";
 await assert.rejects(corrupt(receipt),/receipt could not be verified/);
});


test("stale inspected version cannot create another Studio revision",async()=>{
 const service=harness({exam:false}),path="schools/"+SCHOOL+"/studio_submissions/"+submissionId(STUDENT);
 await assert.rejects(service({data:{...submitRequest.data,expectedVersion:0}}),/Another submission version/);
 assert.equal(service.records.get(path).currentVersion,1);
 assert.equal((await service({data:{...submitRequest.data,expectedVersion:1}})).version,2);
 assert.equal((await service({data:{...submitRequest.data,expectedVersion:1}})).alreadyExisted,true);
 const empty=harness({exam:false,missing:true});
 await assert.rejects(empty({data:{...submitRequest.data,expectedVersion:1}}),/history changed/);
 assert.equal(empty.records.has(path),false);
});

const closedPrefix="schools/"+SCHOOL+"/",closedTask=closedPrefix+"assessments/"+TASK,
  closedReceipt=closedPrefix+"studio_exam_close_receipts/"+TASK+"/sessions/2/studio_exam_final_checkpoints/"+STUDENT,
  closedHead=closedPrefix+"studio_submissions/"+submissionId(STUDENT);
const closedSubmit={data:{...request.data,action:"submit_closed_exam",sessionEpoch:2,expectedVersion:0}};
function closedHarness(options={}){
  const service=harness({missing:true,locked:true,...options});
  Object.assign(service.records.get(closedTask),{manualSessionEpoch:2,manualClosedSessionEpoch:2});
  service.records.set(closedReceipt,{schoolId:SCHOOL,taskId:TASK,studentUid:STUDENT,personId:PERSON,
    closingEpoch:2,projectId:"assessment-project",projectRevision:3,language:"java",
    files,artifacts:{assessment:{taskId:TASK,offeringId:OFFERING,sessionEpoch:2,provisionedBy:"assessment-launch"}},
    contentDigest:"valid-digest",sourceDigest:"source-digest",savedAt:{toMillis:()=>1500}});
  if(options.personalized)service.records.set(closedPrefix+"studio_variant_assignments/"+submissionId(STUDENT)+"/attempts/1",
    {schoolId:SCHOOL,taskId:TASK,offeringId:OFFERING,personId:PERSON,studentUid:STUDENT,attempt:1,variantId:VARIANT,
      poolFingerprint:POOL,prompt:"Implement this unique assigned Java task.",evaluationNotes:"private criteria",
      createdAt:{toMillis:()=>1000}});
  return service;
}
test("closed practical exam submits immutable checkpoint with private existing variant, not live editor source",async()=>{
  const service=closedHarness({personalized:true});
  const status=await service(statusRequest);
  assert.equal(status.canSubmitClosedExam,true);
  assert.equal(status.closedExamCheckpoint.projectRevision,3);
  assert.equal(JSON.stringify(status).includes("Implement this unique"),false);
  const result=await service({data:{...closedSubmit.data,projectId:"forged",variantId:"forged",projectRevision:999}});
  assert.equal(result.version,1);
  const version=service.records.get(closedHead+"/versions/1");
  assert.equal(version.projectRevision,3);
  assert.equal(version.variantId,VARIANT);
  assert.equal(version.submissionBasis,"exam_final_checkpoint");
  assert.equal(version.examSessionEpoch,2);
  assert.equal(service.records.get(closedTask).manualAccessState,"closed");
  assert.equal(service.records.get(closedPrefix+"student_code_projects/"+STUDENT+"/projects/assessment-project").revision,2);
  assert.equal((await service(closedSubmit)).alreadyExisted,true);
});
test("closed exam handoff rejects absent, mismatched, stale, expired and graded checkpoints",async()=>{
  for(const alter of [
    s=>s.records.delete(closedReceipt),
    s=>s.records.get(closedReceipt).studentUid="other",
    s=>s.records.get(closedReceipt).personId="other",
    s=>s.records.get(closedReceipt).contentDigest="tampered",
    s=>s.records.get(closedReceipt).artifacts.assessment.sessionEpoch=1,
    s=>s.records.get(closedTask).manualAccessState="open",
    s=>s.records.get(closedTask).manualSessionEpoch=3,
    s=>s.records.get(closedTask).dueAt={toMillis:()=>1},
    s=>s.records.get(closedPrefix+"enrollments/"+PERSON+"_"+OFFERING).status="inactive"
  ]){
    const service=closedHarness();alter(service);
    await assert.rejects(service(closedSubmit));
    assert.equal(service.records.has(closedHead),false);
  }
  await assert.rejects(closedHarness({gradeStatus:"draft"})(closedSubmit),/grade already exists/i);
  await assert.rejects(closedHarness({uid:"student-two"})(closedSubmit));
  await assert.rejects(closedHarness()(submitRequest),/already closed/i);
});
test("closed handoff cannot reveal or invent a personalized scenario",async()=>{
  const service=closedHarness({personalized:true});
  service.records.delete(closedPrefix+"studio_variant_assignments/"+submissionId(STUDENT)+"/attempts/1");
  await assert.rejects(service(closedSubmit),/personalized task/i);
  assert.equal(service.records.has(closedHead),false);
});
test("late submissions remain governed by the separate due-date policy",async()=>{
  const service=closedHarness();
  Object.assign(service.records.get(closedTask),{dueAt:{toMillis:()=>1},allowLateSubmissions:true});
  assert.equal((await service(statusRequest)).canSubmitClosedExam,true);
  assert.equal((await service(closedSubmit)).version,1);
});

test("recovered student submits historical final checkpoint and original private variant",async()=>{
  const service=closedHarness({personalized:true}),old="old-student-one";
  service.records.get(closedPrefix+"people/"+PERSON).previousAuthUids=[old];
  const receipt=service.records.get(closedReceipt);
  service.records.delete(closedReceipt);
  service.records.set(closedReceipt.replace(/student-one$/,old),{...receipt,studentUid:old});
  const currentVariant=closedPrefix+"studio_variant_assignments/"+submissionId(STUDENT)+"/attempts/1";
  const oldVariant=closedPrefix+"studio_variant_assignments/"+submissionId(old)+"/attempts/1";
  service.records.set(oldVariant,{...service.records.get(currentVariant),studentUid:old});
  service.records.delete(currentVariant);
  assert.equal((await service(statusRequest)).canSubmitClosedExam,true);
  assert.equal((await service(closedSubmit)).version,1);
  assert.equal(service.records.get(closedHead+"/versions/1").variantId,VARIANT);
  assert.equal(service.records.get(currentVariant).studentUid,old);
  assert.equal(service.records.has(oldVariant),true);
});
test("ambiguous account-history checkpoints are not selected automatically",async()=>{
  const service=closedHarness(),old="old-student-one";
  service.records.get(closedPrefix+"people/"+PERSON).previousAuthUids=[old];
  service.records.set(closedReceipt.replace(/student-one$/,old),{...service.records.get(closedReceipt),studentUid:old});
  assert.equal((await service(statusRequest)).canSubmitClosedExam,false);
  await assert.rejects(service(closedSubmit),/no verified final cloud checkpoint/i);
  assert.equal(service.records.has(closedHead),false);
});
test("conflicting historical personalized assignments cannot be submitted",async()=>{
  const service=closedHarness({personalized:true}),old="old-student-one";
  service.records.get(closedPrefix+"people/"+PERSON).previousAuthUids=[old];
  const currentVariant=closedPrefix+"studio_variant_assignments/"+submissionId(STUDENT)+"/attempts/1";
  service.records.set(closedPrefix+"studio_variant_assignments/"+submissionId(old)+"/attempts/1",
    {...service.records.get(currentVariant),studentUid:old,prompt:"Conflicting assigned personalized task."});
  assert.equal((await service(statusRequest)).canSubmitClosedExam,false);
  await assert.rejects(service(closedSubmit),/personalized task/i);
  assert.equal(service.records.has(closedHead),false);
});


test("official class grade lock denies new Studio evidence and teacher reopening but preserves read-only receipts",async()=>{
 const root="schools/"+SCHOOL+"/",head=root+"class_record_finalizations/"+OFFERING;
 const submission=root+"studio_submissions/"+submissionId(STUDENT);
 const lock={schoolId:SCHOOL,offeringId:OFFERING,revision:2,officialRecording:{finalizationRevision:2}};
 const service=harness({exam:false});
 service.records.set(head,lock);
 const before=[...service.records];
 await assert.rejects(service(submitRequest),/official grades are locked/i);
 assert.deepEqual([...service.records],before);
 const receipt=await service({data:{...request.data,action:"my_receipt",projectId:"assessment-project",projectRevision:1,version:1}});
 assert.equal(receipt.found,true);
 assert.equal(receipt.version,1);
 assert.deepEqual([...service.records],before);
 const teacherService=harness({teacher:true,exam:false});
 teacherService.records.set(head,lock);
 const original=[...teacherService.records];
 await assert.rejects(teacherService({data:{action:"request_revision",schoolId:SCHOOL,taskId:TASK,submissionId:submissionId(STUDENT),expectedVersion:1}}),/official grades are locked/i);
 assert.deepEqual([...teacherService.records],original);
 assert.equal(teacherService.records.get(submission).status,"submitted");
});
