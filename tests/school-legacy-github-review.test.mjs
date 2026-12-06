import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const source=readFileSync(new URL("../functions/school-legacy-github-review.js",import.meta.url),"utf8");
const digest=(...items)=>createHash("sha256").update(JSON.stringify(items)).digest("hex");
const ctx={schoolId:"school-one",uid:"teacher-one",roles:["teacher"],platformOverride:false};
const taskId="oop-assessment",studentId="student@school.ph";
const evidenceId=studentId+"_"+taskId,checkpoint="c".repeat(40),commit="a".repeat(40);
const blueprintId="legacy_"+digest(ctx.schoolId,ctx.uid,taskId).slice(0,48);
function install({delegated=false}={}){
 const module={exports:{}};
 class TenantAccessError extends Error{constructor(code,message){super(message);this.code=code;}}
 vm.runInNewContext(source,{module,console,Buffer,Date,URL,URLSearchParams,AbortSignal,require:name=>{
   if(name==="node:crypto")return {createHash};
   if(name==="firebase-admin/firestore")return {
     FieldValue:{serverTimestamp:()=>({serverTimestamp:true})},
     FieldPath:{documentId:()=>"__name__"}
   };
   if(name==="./tenant-access.js")return {TenantAccessError};
   if(name==="./school-academics.js")return {rowKey:(...items)=>digest(...items)};
   if(name==="./school-grade-revision-history.js")return require("../functions/school-grade-revision-history.js");
   if(name==="./school-class-record-historical.js")return {...require("../functions/school-class-record-historical.js"),validOrigin:(task,schoolId)=>schoolId===ctx.schoolId&&task&&(!task.schoolId||task.schoolId===schoolId),resolveHistoricalRoster:async ({roster})=>new Map(roster.flatMap(person=>person.legacyStudentIds.map(id=>[id,person.personId])))};
   if(name==="./school-legacy-recovery-sources.js")return require("../functions/school-legacy-recovery-sources.js");
   if(name==="./school-legacy-custody.js")return {
     authorizedTeacherCustody:async ({db,schoolId,teacherUid,assessmentId,offeringId})=>{
       if(!delegated||teacherUid!==ctx.uid||schoolId!==ctx.schoolId||
          assessmentId!==taskId||offeringId!=="official-class")return null;
       const ref=db.doc("schools/"+schoolId+"/legacy_assessment_custody/verified");
       const doc=await ref.get();
       return doc.exists?{ref,grant:doc.data()}:null;
     },
     validCustody:grant=>delegated&&grant?.status==="active"&&
       grant.teacherUid===ctx.uid&&Array.isArray(grant.verifiedLegacyStudentIds)&&
       grant.verifiedLegacyStudentIds.includes(studentId),
     historicalTeacherLead:async({db,schoolId,offeringId,offering,tx})=>{
       const query=db.collection("schools/"+schoolId+"/staff_assignments")
         .where("offeringId","==",offeringId).limit(21);
       const page=tx?await tx.get(query):await query.get();
       const active=page.docs.filter(row=>row.data().schoolId===schoolId&&
         row.data().status==="active"&&row.data().offeringId===offeringId);
       const teachers=[...new Set(active.map(row=>row.data().teacherUid))];
       return {primaryTeacherUid:offering.primaryTeacherUid||
         (teachers.length===1?teachers[0]:"")};
     },
     originalOwnerUid:task=>String(task?.ownerUid||task?.ownerUID||""),
     custodySectionMatches:(grant,section)=>!section||section===grant.originalSection,
     custodyMaximum:()=>40,verifiedOriginalMaximum:()=>null,
     normalized:value=>String(value||"").trim().toLowerCase()
   };
   throw Error("Unrecognized dependency "+name);
 }},{filename:"school-legacy-github-review.js"});
 return module.exports;
}
function fixture({published=false,grade=null,approval=true,discovery=false,
  studentResubmitted=false,zeroCommits=false,revision=7,omitRevision=false,scalarOnly=false,
  delegated=false,fetchImpl=undefined}={}){
 const map=new Map(),writes=[];
 const put=(path,value)=>map.set(path,value);
 put("assessments/"+taskId,{ownerUid:delegated?"previous-teacher":ctx.uid,title:"Java OOP",
   schemaVersion:2,submissionSource:"github",maxScore:40,
   evalCriteria:"Code quality | 20\nProgram behavior | 20",
   taskContext:"Build a Java OOP program",deployments:[{section:"Grade 12 ICT"}]});
 put("schools/"+ctx.schoolId+"/assessment_blueprints/"+blueprintId,{
   schoolId:ctx.schoolId,ownerUid:ctx.uid,legacyImport:{
     assessmentId:taskId,origin:"repository_management"
   }
 });
 put("assessment_evidence/"+evidenceId,{
   studentId,assessmentId:taskId,section:"Grade 12 ICT",
   repository:"https://github.com/learner/java-classes",
   status:approval?"approved":studentResubmitted?"submitted":discovery?"needs_review":"submitted",
   ...(!omitRevision?{revision}:{}),
   source:discovery?"teacher_discovered":"student_submitted",
   checkpointSha:checkpoint,approvedCheckpointSha:approval?checkpoint:null,
   selectedCommits:zeroCommits?[]:[commit],
   verifiedContributionCommits:zeroCommits?[]:approval?[commit]:[],
   contributionScope:"Instructor verified this learner's implementation",
   ...(!discovery||studentResubmitted?{submittedAt:{toMillis:()=>1234}}:{})
 });
 put("students/"+studentId,{name:"Original Student Name"});
 if(delegated){
   put("schools/"+ctx.schoolId+"/legacy_assessment_custody/verified",{
     status:"active",teacherUid:ctx.uid,originalSection:"Grade 12 ICT",
     verifiedLegacyStudentIds:[studentId]
   });
   put("schools/"+ctx.schoolId+"/course_offerings/official-class",{
     schoolId:ctx.schoolId,offeringId:"official-class",status:"active"
     // Older offerings can lack the explicit Primary Teacher field.
   });
   const rowKey=digest(ctx.uid,"official-class");
   put("schools/"+ctx.schoolId+"/staff_assignments/"+rowKey,{
     schoolId:ctx.schoolId,offeringId:"official-class",teacherUid:ctx.uid,status:"active"
   });
   put("schools/"+ctx.schoolId+"/memberships/"+ctx.uid,{
     schoolId:ctx.schoolId,status:"active",roles:["teacher","school_admin"]
   });
 }
 if(grade)put("student_grades/"+evidenceId,{...grade,published});
 const doc=path=>({
   id:path.split("/").at(-1),path,
   get:async()=>({id:path.split("/").at(-1),ref:doc(path),
     exists:map.has(path),data:()=>map.get(path)})
 });
 let count=0;
 const db={doc,
   collection(path){return {
     doc:id=>doc(path+"/"+(id||"audit-"+(++count))),
     limit(n){return {get:async()=>{const docs=[...map].filter(([key])=>key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1).slice(0,n).map(([key,data])=>({id:key.split("/").at(-1),data:()=>data}));return {docs,size:docs.length};}};},
     where(field,op,value){assert.equal(op,"==");
       const page=(limit,last="")=>{
         const records=[...map].filter(([key,data])=>
           key.startsWith(path+"/")&&key.split("/").length===path.split("/").length+1&&
           data[field]===value&&key.slice(path.length+1)>last)
           .slice(0,limit).map(([key,data])=>({
             id:key.split("/").at(-1),data:()=>data
           }));
         return {docs:records,size:records.length};
       };
       return {
         limit(n){return {get:async()=>page(n)};},
         orderBy(){let last="";return {
           startAfter(v){last=v;return this;},
           limit(n){return {get:async()=>page(n,last)};}
         };}
       };
     }
   };},
   async runTransaction(fn){const tx={
     get:ref=>ref.get(),
     create(ref,value){assert.ok(!map.has(ref.path));put(ref.path,value);writes.push(["create",ref.path]);},
     set(ref,value){put(ref.path,value);writes.push(["set",ref.path]);},
     update(ref,value){assert.ok(map.has(ref.path));put(ref.path,{...map.get(ref.path),...value});writes.push(["update",ref.path]);}
   };return fn(tx);}
 };
 const service=install({delegated}).createSchoolLegacyGithubReview({db,fetchImpl,
   parseLegacyRubric:()=>[{name:"Code quality",points:20},{name:"Program behavior",points:20}],
   ...(scalarOnly?{parseVerifiedLegacyRubric:()=>null}:{})});
 const request=(action,extra={})=>({ctx,input:{action,legacyAssessmentId:taskId,
   ...(delegated?{legacyOfferingId:"official-class"}:{}),...extra}});
 const gradeArgs={legacyEvidenceId:evidenceId,expectedEvidenceRevision:revision,
   expectedCheckpointSha:checkpoint,expectedGradeRevision:0,
   criteria:[{awardedPoints:18,pendingPoints:0,comment:"Relevant code"},
     {awardedPoints:17,pendingPoints:0,comment:"Output checked"}],
   feedback:"Verified OOP source against the submitted rubric.",
   reviewNote:"Teacher inspected exact approved commits and checked the student's work."};
 return {service,db,map,writes,request,gradeArgs};
}
test("historical GitHub V4 inbox and inspect read through original school-owned records",async()=>{
 const f=fixture();
 const inbox=await f.service(f.request("legacy_github_inbox"));
 assert.equal(inbox.evidence.length,1);
 assert.equal(inbox.evidence[0].studentName,"Original Student Name");
 assert.equal(inbox.evidence[0].verifiedCount,1);
 const result=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId:evidenceId}));
 assert.equal(result.snapshot.checkpointSha,checkpoint);
 assert.deepEqual([...result.snapshot.selectedCommitShas],[commit]);
 assert.deepEqual([...result.snapshot.verifiedContributionCommits],[commit]);
 assert.equal(result.task.rubric.length,2);
 assert.equal(f.writes.length,0);
});
test("legacy Review & Grade discovers grade-only original rows without inventing submission evidence",async()=>{
 const f=fixture();
 const extraStudent="historical.grade.only@example.edu.ph";
 f.map.set("student_grades/"+extraStudent+"_"+taskId,{
   taskId,studentId:extraStudent,section:"Grade 12 ICT",
   score:18,maxScore:40,published:true,gradeSource:"teacher_manual"
 });
 const response=await f.service(f.request("legacy_github_inbox"));
 assert.equal(response.coverage.evidenceCount,1);
 assert.equal(response.coverage.gradeCount,1);
 assert.equal(response.coverage.publishedCount,1);
 assert.equal(response.coverage.gradeOnly,1);
 assert.equal(response.coverage.evidenceWithoutGrade,1);
 const row=response.evidence.find(item=>item.studentId===extraStudent);
 assert.equal(row.gradeOnly,true);
 assert.equal(row.hasSubmission,false);
 assert.equal(row.gradeHistoryOnly,true);
 assert.equal(row.evidenceId,"grade:"+extraStudent+"_"+taskId);
 const viewed=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId:row.evidenceId}));
 assert.equal(viewed.snapshot.gradeHistoryOnly,true);assert.equal(viewed.grade.awarded,18);
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...f.gradeArgs,legacyEvidenceId:row.evidenceId})),error=>error.code==="failed-precondition");
 assert.equal(row.awarded,18);
 assert.equal(row.gradeStatus,"published");
 assert.equal(f.writes.length,0,"reconciliation must never copy or mutate a grade");
});
test("V4 grade save and publish update ONLY original grade and audit records",async()=>{
 const f=fixture();
 const saved=await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 assert.equal(saved.awarded,35);
 assert.equal(f.map.get("student_grades/"+evidenceId).gradeVersion,1);
 assert.equal(f.map.get("student_grades/"+evidenceId).gradedSha,checkpoint);
 const published=await f.service(f.request("legacy_github_publish",{
   legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,
   expectedCheckpointSha:checkpoint,expectedGradeRevision:1
 }));
 assert.equal(published.published,true);
 assert.equal(f.map.get("student_grades/"+evidenceId).published,true);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("schools/")).length,0);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("grade_revisions/")).length,2);
});
test("historical numerical drafts and published corrections accept optional feedback",async()=>{
 for(const feedback of ["","   ",undefined]){
   const f=fixture();
   const saved=await f.service(f.request("legacy_github_save_draft",{...f.gradeArgs,feedback}));
   assert.equal(saved.awarded,35);
   assert.equal(f.map.get("student_grades/"+evidenceId).feedback,"");
   await f.service(f.request("legacy_github_publish",{
     legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,
     expectedCheckpointSha:checkpoint,expectedGradeRevision:1
   }));
   const corrected=await f.service(f.request("legacy_github_correct_published",{
     ...f.gradeArgs,feedback,expectedGradeRevision:f.map.get("student_grades/"+evidenceId).gradeVersion,
     criteria:[{awardedPoints:19,pendingPoints:0},{awardedPoints:17,pendingPoints:0}]
   }));
   assert.equal(corrected.awarded,36);
   assert.equal(f.map.get("student_grades/"+evidenceId).feedback,"");
 }
});
test("historical feedback remains type and length validated without writing grades",async()=>{
 for(const feedback of ["x".repeat(5001),123,{comment:"invalid"}]){
   const f=fixture();
   await assert.rejects(f.service(f.request("legacy_github_save_draft",{...f.gradeArgs,feedback})),error=>error.code==="invalid-argument");
   assert.equal(f.writes.length,0);
 }
});
test("student-submitted historical commits can be graded without a teacher contribution approval",async()=>{
 const f=fixture({approval:false});
 const result=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId:evidenceId}));
 assert.equal(result.snapshot.status,"submitted");
 assert.equal(result.snapshot.hasSubmission,true);
 const saved=await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 assert.equal(saved.awarded,35);
 assert.equal(f.map.get("student_grades/"+evidenceId).gradeVersion,1);
});
test("teacher-forced discovery, even if approved or zero-commit, never generates a new grade",async()=>{
 for(const zeroCommits of [false,true]){
  const f=fixture({discovery:true,approval:true,zeroCommits});
  const inbox=await f.service(f.request("legacy_github_inbox"));
  assert.equal(inbox.evidence[0].hasSubmission,false);
  assert.equal(inbox.evidence[0].discoveryOnly,true);
  const inspect=await f.service(f.request("legacy_github_inspect",{
    legacyEvidenceId:evidenceId
  }));
  assert.equal(inspect.snapshot.hasSubmission,false);
  await assert.rejects(f.service(f.request("legacy_github_save_draft",f.gradeArgs)),
    error=>error.code==="failed-precondition"&&/No student-submitted/.test(error.message));
  assert.equal(f.writes.length,0);
 }
});
test("a student's genuine resubmission after force discovery is eligible, even when legacy source remained stale",async()=>{
 const f=fixture({discovery:true,studentResubmitted:true,approval:false});
 const inbox=await f.service(f.request("legacy_github_inbox"));
 assert.equal(inbox.evidence[0].hasSubmission,true);
 const saved=await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 assert.equal(saved.status,"draft");
});
test("historical blueprint imports predating origin metadata remain compatible",async()=>{
 const f=fixture();
 delete f.map.get("schools/"+ctx.schoolId+"/assessment_blueprints/"+blueprintId).legacyImport.origin;
 const res=await f.service(f.request("legacy_github_inbox"));
 assert.equal(res.evidence.length,1);
});
test("wrong school and assessment owner cannot expose original evidence",async()=>{
 const f=fixture();
 f.map.delete("schools/"+ctx.schoolId+"/assessment_blueprints/"+blueprintId);
 await assert.rejects(f.service(f.request("legacy_github_inbox")),error=>error.code==="failed-precondition");
 const other=fixture();other.map.get("assessments/"+taskId).ownerUid="another-teacher";
 await assert.rejects(other.service(other.request("legacy_github_inbox")),error=>error.code==="permission-denied");
});
test("stale evidence, duplicate source identity and existing published grade block writes",async()=>{
 const f=fixture();
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{
   ...f.gradeArgs,expectedEvidenceRevision:6})),error=>error.code==="failed-precondition");
 f.map.get("assessment_evidence/"+evidenceId).studentId="different-student";
 await assert.rejects(f.service(f.request("legacy_github_inspect",{
   legacyEvidenceId:evidenceId})),error=>error.code==="failed-precondition");
 const g=fixture({grade:{studentId,taskId,score:33,maxScore:40,gradeVersion:2},published:true});
 await assert.rejects(g.service(g.request("legacy_github_save_draft",{
   ...g.gradeArgs,expectedGradeRevision:2})),error=>error.code==="failed-precondition");
 assert.equal(f.writes.length,0);assert.equal(g.writes.length,0);
});
test("revisionless historical bulk saves recover safely without weakening real revision 1",async()=>{
 const old=fixture({omitRevision:true,revision:0});
 const inspect=await old.service(old.request("legacy_github_inspect",{legacyEvidenceId:evidenceId}));
 assert.equal(inspect.snapshot.version,1);
 assert.equal(inspect.snapshot.evidenceRevision,0);
 const saved=await old.service(old.request("legacy_github_save_draft",{
   ...old.gradeArgs,expectedEvidenceRevision:1,onlyIfUngraded:true
 }));
 assert.equal(saved.status,"draft");
 assert.equal(old.map.get("student_grades/"+evidenceId).evidenceRevision,0);

 const current=fixture({revision:1});
 await assert.rejects(current.service(current.request("legacy_github_save_draft",{
   ...current.gradeArgs,expectedEvidenceRevision:1,onlyIfUngraded:true
 })),error=>error.code==="failed-precondition"&&/evidence changed/i.test(error.message));
 const canonical=await current.service(current.request("legacy_github_save_draft",{
   ...current.gradeArgs,expectedEvidenceRevision:1,expectedEvidenceRevisionMode:"canonical",
   onlyIfUngraded:true
 }));
 assert.equal(canonical.status,"draft");
 assert.equal(current.map.get("student_grades/"+evidenceId).evidenceRevision,1);
});
test("bulk GitHub save cannot overwrite an existing original grade draft",async()=>{
 const f=fixture({grade:{studentId,taskId,score:33,maxScore:40,gradeVersion:2},published:false});
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{
   ...f.gradeArgs,expectedGradeRevision:2,onlyIfUngraded:true
 })),error=>error.code==="failed-precondition");
 assert.equal(f.map.get("student_grades/"+evidenceId).score,33);
 assert.equal(f.writes.length,0);
});
test("legitimate zero scores can be published; stale grade revisions cannot",async()=>{
 const f=fixture();
 await f.service(f.request("legacy_github_save_draft",{
   ...f.gradeArgs,criteria:[
     {awardedPoints:0,pendingPoints:0,comment:"Missing"},
     {awardedPoints:0,pendingPoints:0,comment:"Missing"}
   ]
 }));
 await assert.rejects(f.service(f.request("legacy_github_publish",{
   legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,
   expectedCheckpointSha:checkpoint,expectedGradeRevision:0
 })),error=>error.code==="failed-precondition");
 const result=await f.service(f.request("legacy_github_publish",{
   legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,
   expectedCheckpointSha:checkpoint,expectedGradeRevision:1
 }));
 assert.equal(result.published,true);
 assert.equal(f.map.get("student_grades/"+evidenceId).score,0);
});

test("historical GitHub bulk publishing uses the same frozen evidence checks and is idempotent",async()=>{
 const f=fixture();
 await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 const result=await f.service(f.request("legacy_github_bulk_publish"));
 assert.equal(result.published,1);
 assert.equal(result.failed,0);
 assert.equal(result.zeroSkipped,0);
 assert.equal(f.map.get("student_grades/"+evidenceId).published,true);
 const repeated=await f.service(f.request("legacy_github_bulk_publish"));
 assert.equal(repeated.published,0);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("grade_revisions/")).length,2,
   "retry cannot duplicate a completed publication or audit event");
});
test("historical GitHub bulk publication includes legitimate zeros but excludes teacher-only discoveries",async()=>{
 const zero=fixture();
 await zero.service(zero.request("legacy_github_save_draft",{
   ...zero.gradeArgs,
   criteria:[{awardedPoints:0,pendingPoints:0,comment:"No qualifying source"},
     {awardedPoints:0,pendingPoints:0,comment:"No qualifying behavior"}]
 }));
 const zeroResult=await zero.service(zero.request("legacy_github_bulk_publish"));
 assert.equal(zeroResult.published,1);
 assert.equal(zeroResult.zeroSkipped,0);
 assert.equal(zero.map.get("student_grades/"+evidenceId).published,true);
 const discovered=fixture({discovery:true,approval:true,
   grade:{studentId,taskId,score:35,maxScore:40,gradeVersion:1,pending:0}});
 const noReceipt=await discovered.service(discovered.request("legacy_github_bulk_publish"));
 assert.equal(noReceipt.published,0);
 assert.equal(noReceipt.unverifiedSkipped,1);
 assert.equal(discovered.map.get("student_grades/"+evidenceId).published,false);
 assert.equal(discovered.writes.length,0);
});
test("historical GitHub bulk publication cannot publish a stale checkpoint or altered source",async()=>{
 const f=fixture();
 await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 f.map.get("assessment_evidence/"+evidenceId).checkpointSha="f".repeat(40);
 const result=await f.service(f.request("legacy_github_bulk_publish"));
 assert.equal(result.published,0);
 assert.equal(result.failed,1);
 assert.equal(f.map.get("student_grades/"+evidenceId).published,false);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("grade_revisions/")).length,1,
   "only the original private draft may be audited, never a stale publication");
});


test("incompatible historical evidence does not interrupt another learner's grading",async()=>{
 const f=fixture();
 const old="older-student",oldId=old+"_"+taskId;
 f.map.set("assessment_evidence/"+oldId,{studentId:old,assessmentId:taskId,section:"Grade 12 ICT",repository:"https://github.com/learner/older"});
 f.map.set("student_grades/"+oldId,{studentId:old,taskId,section:"Grade 12 ICT",score:31,maxScore:40,published:true});
 const result=await f.service(f.request("legacy_github_inbox"));
 const row=result.evidence.find(row=>row.studentId===old);
 assert.equal(row.evidenceException,true);assert.equal(row.hasSubmission,false);
 assert.equal(row.gradeStatus,"published");assert.equal(row.awarded,31);
 assert.equal(result.coverage.evidenceExceptions,1);
 assert.equal((await f.service(f.request("legacy_github_save_draft",f.gradeArgs))).awarded,35);
 assert.equal(f.map.get("student_grades/"+oldId).score,31);
});
test("alternate original grade IDs cannot silently produce duplicate grades",async()=>{
 const f=fixture();
 f.map.set("student_grades/old-grade-key",{studentId,taskId,section:"Grade 12 ICT",score:32,maxScore:40,published:false});
 const result=await f.service(f.request("legacy_github_inbox"));
 assert.equal(result.evidence[0].gradeException,true);
 assert.equal(result.evidence[0].hasSubmission,false);
 await assert.rejects(f.service(f.request("legacy_github_save_draft",f.gradeArgs)),error=>error.code==="failed-precondition");
 assert.equal(f.writes.length,0);
});


test("historical assessment without verified rubric supports manual total-score grading only",async()=>{
 const f=fixture({scalarOnly:true});
 const inbox=await f.service(f.request("legacy_github_inbox"));
 assert.equal(inbox.task.historicalRubricMode,"scalar_manual");
 assert.equal(inbox.task.rubric.length,1);assert.equal(inbox.task.rubric[0].points,40);
 const input={...f.gradeArgs,criteria:[{awardedPoints:33,pendingPoints:0,comment:"Original total manually reviewed"}]};
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...input,draftSource:"external_ai"})),error=>error.code==="failed-precondition");
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...input,onlyIfUngraded:true})),error=>error.code==="failed-precondition");
 const result=await f.service(f.request("legacy_github_save_draft",input));
 assert.equal(result.awarded,33);assert.equal(result.total,40);
 assert.equal(f.map.get("student_grades/"+evidenceId).score,33);
});


test("historical GitHub draft and publication do not require routine teacher approval notes or advisory review clearance",async()=>{
 const f=fixture({approval:false});
 const input={...f.gradeArgs};delete input.reviewNote;
 const saved=await f.service(f.request("legacy_github_save_draft",input));
 assert.equal(saved.awarded,35);
 const grade=f.map.get("student_grades/"+evidenceId);
 assert.equal(grade.reviewSuggested,true);
 grade.reviewRequired=true;
 const result=await f.service(f.request("legacy_github_publish",{
   legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,expectedCheckpointSha:checkpoint,expectedGradeRevision:1
 }));
 assert.equal(result.published,true);
 assert.equal(f.map.get("student_grades/"+evidenceId).published,true);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("grade_revisions/")).length,2);
});


test("pending historical scores save as drafts but cannot be published",async()=>{
 const f=fixture();
 const criteria=[{awardedPoints:15,pendingPoints:5,comment:"Incomplete"},{awardedPoints:17,pendingPoints:0,comment:"Checked"}];
 await f.service(f.request("legacy_github_save_draft",{...f.gradeArgs,criteria}));
 assert.equal(f.map.get("student_grades/"+evidenceId).pending,5);
 await assert.rejects(f.service(f.request("legacy_github_publish",{legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,expectedCheckpointSha:checkpoint,expectedGradeRevision:1})),error=>error.code==="failed-precondition");
 assert.equal(f.map.get("student_grades/"+evidenceId).published,false);
});
test("explicit published historical correction records before and after and preserves visibility",async()=>{
 const f=fixture();
 await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 await f.service(f.request("legacy_github_publish",{legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,expectedCheckpointSha:checkpoint,expectedGradeRevision:1}));
 const corrected=await f.service(f.request("legacy_github_correct_published",{...f.gradeArgs,expectedGradeRevision:1,
   criteria:[{awardedPoints:19,pendingPoints:0,comment:"Corrected"},{awardedPoints:19,pendingPoints:0,comment:"Checked"}]}));
 assert.equal(corrected.awarded,38);assert.equal(corrected.revision,2);
 assert.equal(f.map.get("student_grades/"+evidenceId).published,true);
 await assert.rejects(f.service(f.request("legacy_github_correct_published",{...f.gradeArgs,expectedGradeRevision:1})),error=>error.code==="failed-precondition");
 assert.equal(f.writes.filter(([,path])=>path.startsWith("grade_revisions/")).length,3);
});


test("earlier checkpoint receipts and exact activity grades are visible without fabricating selected commits",async()=>{
 const f=fixture(),earlier="earlier-student",sha="b".repeat(40);
 const receipt={studentId:earlier,assessmentId:taskId,submittedByUid:"original-uid",repoUrl:"https://github.com/learner/project",revisionSha:sha,section:"Grade 12 ICT",sourcePath:"app/Main.java",submittedAt:{toMillis:()=>1000}};
 f.map.set("student_submissions/"+earlier+"_"+taskId+"_"+sha,receipt);
 f.map.set("student_submissions/invalid-key",{...receipt,studentId:"wrong"});
 f.map.set("activity_grades/old-activity",{taskId,studentId:earlier,section:"Grade 12 ICT",score:0,maxScore:40,published:false});
 f.map.set("activity_grades/title-only",{activity:"Java OOP",studentId:"title-only",section:"Grade 12 ICT",score:20,maxScore:40});
 const result=await f.service(f.request("legacy_github_inbox"));
 const row=result.evidence.find(row=>row.studentId===earlier);
 assert.equal(row.receiptOnly,true);assert.equal(row.activityOnly,true);
 assert.equal(row.hasSubmission,false);assert.equal(row.awarded,0);
 assert.equal(row.originalReceipts[0].checkpointSha,sha);
 assert.equal(row.originalReceipts[0].sourcePath,"app/Main.java");
 assert.equal(result.coverage.originalReceiptCount,1);assert.equal(result.coverage.activityGradeCount,1);
 assert.equal(result.evidence.some(row=>row.studentId==="title-only"||row.studentId==="wrong"),false);
 assert.equal(f.writes.length,0);
});
test("activity ledger protects against duplicate grade writes",async()=>{
 const f=fixture();
 f.map.set("activity_grades/older-score",{taskId,studentId,section:"Grade 12 ICT",score:0,maxScore:40});
 const list=await f.service(f.request("legacy_github_inbox"));
 assert.equal(list.evidence[0].activityOnly,true);assert.equal(list.evidence[0].awarded,0);
 await assert.rejects(f.service(f.request("legacy_github_save_draft",f.gradeArgs)),error=>error.code==="failed-precondition"&&/activity grade/i.test(error.message));
 assert.equal(f.writes.length,0);
});


test("checkpoint-only submissions are manually gradeable without creating selected commits or parallel grades",async()=>{
 const f=fixture(),sha="b".repeat(40),receiptId=studentId+"_"+taskId+"_"+sha;
 const record={studentId,assessmentId:taskId,submittedByUid:"original-uid",repoUrl:"https://github.com/learner/project",revisionSha:sha,section:"Grade 12 ICT",sourcePath:"src/Main.java",submittedAt:{toMillis:()=>1000}};
 f.map.delete("assessment_evidence/"+evidenceId);
 f.map.set("student_submissions/"+receiptId,record);
 const list=await f.service(f.request("legacy_github_inbox"));
 const row=list.evidence.find(row=>row.studentId===studentId);
 assert.equal(row.checkpointGradeable,true);assert.equal(row.hasSubmission,false);
 const legacyEvidenceId="receipt:"+receiptId;
 const view=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId}));
 assert.equal(view.snapshot.checkpointOnly,true);
 assert.equal(view.snapshot.selectedCommitShas.length,0);
 assert.equal(view.snapshot.checkpointSha,sha);
 assert.equal(view.snapshot.sourcePath,"src/Main.java");
 const args={...f.gradeArgs,legacyEvidenceId,expectedEvidenceRevision:0,expectedCheckpointSha:sha,expectedReceiptDigest:view.snapshot.receiptDigest};
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...args,expectedReceiptDigest:"stale"})),error=>error.code==="failed-precondition");
 const saved=await f.service(f.request("legacy_github_save_draft",{...args,draftSource:"external_ai",onlyIfUngraded:true,expectedEvidenceRevisionMode:"canonical"}));
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...args,draftSource:"external_ai",onlyIfUngraded:true})),error=>error.code==="failed-precondition");
 assert.equal(saved.awarded,35);
 assert.equal(f.map.get("student_grades/"+evidenceId).evaluationSource,"external_ai");
 const grade=f.map.get("student_grades/"+evidenceId);
 assert.equal(grade.checkpointReceiptId,receiptId);
 assert.equal(grade.gradedSha,sha);
 assert.equal(grade.contributionEvidence.selectedCommits.length,0);
 assert.equal(f.map.has("assessment_evidence/"+evidenceId),false);
 assert.equal(f.map.has("student_grades/"+legacyEvidenceId),false);
 assert.equal((await f.service(f.request("legacy_github_inbox"))).evidence[0].checkpointGradeable,true);
 const pub=await f.service(f.request("legacy_github_bulk_publish",{checkpointOnly:true}));
 assert.equal(pub.published,1);
 assert.equal((await f.service(f.request("legacy_github_bulk_publish",{checkpointOnly:true}))).published,0);
 const corrected=await f.service(f.request("legacy_github_correct_published",{...args,expectedGradeRevision:1,criteria:[{awardedPoints:19,pendingPoints:0},{awardedPoints:20,pendingPoints:0}]}));
 assert.equal(corrected.awarded,39);assert.equal(corrected.revision,2);
 assert.equal(f.map.get("student_grades/"+evidenceId).published,true);
 assert.equal(f.map.get("student_submissions/"+receiptId),record);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("grade_revisions/")).length,3);
});
test("checkpoint grading rejects newer submissions and preserves unrelated original grades",async()=>{
 const f=fixture(),sha="b".repeat(40),receiptId=studentId+"_"+taskId+"_"+sha;
 const record={studentId,assessmentId:taskId,submittedByUid:"original-uid",repoUrl:"https://github.com/learner/project",revisionSha:sha,section:"Grade 12 ICT",sourcePath:"src/Main.java",submittedAt:{toMillis:()=>1000}};
 const modern=f.map.get("assessment_evidence/"+evidenceId);
 f.map.delete("assessment_evidence/"+evidenceId);
 f.map.set("student_submissions/"+receiptId,record);
 const legacyEvidenceId="receipt:"+receiptId;
 const view=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId}));
 const args={...f.gradeArgs,legacyEvidenceId,expectedEvidenceRevision:0,expectedCheckpointSha:sha,expectedReceiptDigest:view.snapshot.receiptDigest};
 const next="d".repeat(40),nextId=studentId+"_"+taskId+"_"+next;
 f.map.set("student_submissions/"+nextId,{...record,revisionSha:next,submittedAt:{toMillis:()=>2000}});
 await assert.rejects(f.service(f.request("legacy_github_save_draft",args)),error=>error.code==="failed-precondition");
 f.map.delete("student_submissions/"+nextId);
 f.map.set("assessment_evidence/"+evidenceId,modern);
 await assert.rejects(f.service(f.request("legacy_github_save_draft",args)),error=>error.code==="failed-precondition");
 f.map.delete("assessment_evidence/"+evidenceId);
 f.map.set("student_grades/"+evidenceId,{studentId,taskId,section:"Grade 12 ICT",score:22,maxScore:40,published:true});
 await assert.rejects(f.service(f.request("legacy_github_save_draft",args)),error=>error.code==="failed-precondition");
 assert.equal(f.map.get("student_grades/"+evidenceId).score,22);
 assert.equal(f.writes.length,0);
});

test("historical history reads exact identity and preserves zero, missing totals and old feedback",async()=>{
 const f=fixture();
 await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 const count=f.writes.length;
 const audit={gradeId:evidenceId,studentId,taskId,editorUid:"prior-teacher",before:{score:0,published:false,feedback:"Prior feedback"},after:{score:18,published:true,feedback:"Updated feedback"},createdAt:{toMillis:()=>1000},reason:"Original audit",privatePrompt:"Do not expose"};
 f.map.set("grade_revisions/older",audit);
 for(const field of ["studentId","taskId","schoolId"])f.map.set("grade_revisions/wrong-"+field,{...audit,[field]:"another"});
 const result=await f.service(f.request("legacy_github_history",{legacyEvidenceId:evidenceId}));
 assert.equal(result.entries.length,2);
 const entry=result.entries.find(row=>row.id==="older");
 assert.equal(entry.before.awarded,0);assert.equal(entry.before.total,null);
 assert.equal(entry.after.status,"published");assert.equal(entry.after.feedback,"Updated feedback");
 assert.equal("privatePrompt" in entry,false);assert.equal(f.writes.length,count);
});
test("native history projection requires exact school, class, student and person identities",()=>{
 const {nativeRevisionRows}=require("../functions/school-grade-revision-history.js");
 const scope={schoolId:"school",taskId:"task",studentUid:"student",personId:"person",offeringId:"offering"};
 const row={...scope,revision:2,awarded:0,total:20,status:"published",submissionVersion:3,feedback:"Recorded",action:"grade_corrected"};
 const docs=[{id:"2",data:()=>row},{id:"1",data:()=>({...row,revision:1,awarded:12,status:"draft"})},
 ...["schoolId","taskId","studentUid","personId","offeringId"].map((field,i)=>({id:String(i+3),data:()=>({...row,revision:i+3,[field]:"foreign"})})),{id:"invalid",data:()=>({...row,revision:9})}];
 const result=nativeRevisionRows(docs,scope);
 assert.equal(result.length,2);assert.equal(result[0].after.awarded,0);assert.equal(result[0].before.awarded,12);
 assert.equal(result[0].evidenceVersion,3);assert.equal(result[1].before,null);
});
test("grade history explicitly reports long ledger limit",async()=>{
 const {readLegacyGradeHistory}=require("../functions/school-grade-revision-history.js");
 const db={collection:()=>({where:()=>({limit:()=>({get:async()=>({size:201,docs:[]})})})})};
 const result=await readLegacyGradeHistory({db,schoolId:"school",taskId:"task",studentId:"student",gradeId:"grade"});
 assert.equal(result.limitReached,true);assert.equal(result.entries.length,0);
});

test("exact original activity scores can be corrected in place with their canonical version ledger",async()=>{
 const f=fixture(),path="activity_grades/original-activity",recordId="activity:original-activity";
 f.map.set(path,{taskId,studentId,section:"Grade 12 ICT",score:20,maxScore:40,published:true,gradeVersion:3,feedback:"Original",privateExtra:"preserved"});
 const list=await f.service(f.request("legacy_github_inbox"));
 assert.equal(list.evidence[0].activityEditable,true);assert.equal(list.evidence[0].evidenceId,recordId);
 const view=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId:recordId}));
 assert.equal(view.snapshot.activityOnly,true);assert.equal(view.grade.awarded,20);
 const args={legacyEvidenceId:recordId,expectedActivityDigest:view.snapshot.activityDigest,expectedGradeRevision:3,score:0,feedback:""};
 const edited=await f.service(f.request("legacy_github_activity_edit",args));
 assert.equal(edited.revision,4);assert.equal(edited.status,"published");assert.equal(f.map.get(path).score,0);
 assert.equal(f.map.get(path).published,true);assert.equal(f.map.get(path).feedback,"");assert.equal(f.map.get(path).privateExtra,"preserved");
 assert.equal(f.map.has("student_grades/"+evidenceId),false);
 const revision=f.map.get(path+"/versions/4");assert.equal(revision.before.score,20);assert.equal(revision.after.score,0);
 const history=await f.service(f.request("legacy_github_history",{legacyEvidenceId:recordId}));
 assert.equal(history.entries[0].before.awarded,20);assert.equal(history.entries[0].after.awarded,0);
 const count=f.writes.length;
 await assert.rejects(f.service(f.request("legacy_github_activity_edit",args)),error=>error.code==="failed-precondition");
 f.map.set("activity_grades/duplicate",{...f.map.get(path)});
 await assert.rejects(f.service(f.request("legacy_github_inspect",{legacyEvidenceId:recordId})),error=>error.code==="failed-precondition");
 f.map.delete("activity_grades/duplicate");
 f.map.set("student_grades/"+evidenceId,{studentId,taskId,score:10,maxScore:40});
 await assert.rejects(f.service(f.request("legacy_github_inspect",{legacyEvidenceId:recordId})),error=>error.code==="failed-precondition");
 assert.equal(f.writes.length,count);
});
test("activity correction rejects a mismatched assessment maximum, blank score and foreign school",async()=>{
 const f=fixture(),path="activity_grades/old",legacyEvidenceId="activity:old";
 const base={taskId,studentId,section:"Grade 12 ICT",score:15,maxScore:40,published:false};
 f.map.set(path,{...base,maxScore:30});
 await assert.rejects(f.service(f.request("legacy_github_inspect",{legacyEvidenceId})),error=>error.code==="failed-precondition");
 f.map.set(path,{...base,score:" "});
 await assert.rejects(f.service(f.request("legacy_github_inspect",{legacyEvidenceId})),error=>error.code==="permission-denied");
 f.map.set(path,{...base,schoolId:"other"});
 await assert.rejects(f.service(f.request("legacy_github_inspect",{legacyEvidenceId})),error=>error.code==="permission-denied");
 assert.equal(f.writes.length,0);
});

test("grade-only history uses exact original grade ID and refuses duplicates or cross-school rows",async()=>{
 const f=fixture(),student="grade-only-learner",gradeId=student+"_"+taskId;
 f.map.set("student_grades/"+gradeId,{studentId:student,taskId,section:"Grade 12 ICT",score:0,maxScore:40,published:true});
 f.map.set("grade_revisions/one",{gradeId,studentId:student,taskId,schoolId:ctx.schoolId,before:{score:10,published:true},after:{score:0,published:true},createdAt:{toMillis:()=>1000}});
 const result=await f.service(f.request("legacy_github_history",{legacyEvidenceId:"grade:"+gradeId}));
 assert.equal(result.entries.length,1);assert.equal(result.entries[0].after.awarded,0);
 f.map.set("student_grades/alternate",{...f.map.get("student_grades/"+gradeId)});
 await assert.rejects(f.service(f.request("legacy_github_history",{legacyEvidenceId:"grade:"+gradeId})),error=>error.code==="failed-precondition");
 f.map.delete("student_grades/alternate");f.map.set("student_grades/"+gradeId,{...f.map.get("student_grades/"+gradeId),schoolId:"foreign"});
 await assert.rejects(f.service(f.request("legacy_github_history",{legacyEvidenceId:"grade:"+gradeId})),error=>error.code==="permission-denied");
 assert.equal(f.writes.length,0);
});

test("verified historical custody can save, publish and correct in an official sole-teacher class without an explicit primaryTeacherUid",async()=>{
 const f=fixture({delegated:true});
 const original=f.map.get("assessments/"+taskId);
 const opening=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId:evidenceId}));
 assert.equal(opening.task.custodyApproved,true);
 assert.equal(opening.grade,null);
 const saved=await f.service(f.request("legacy_github_save_draft",f.gradeArgs));
 assert.equal(saved.status,"draft");
 assert.equal(f.map.get("student_grades/"+evidenceId).score,35);
 const publication=await f.service(f.request("legacy_github_publish",{
   legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,
   expectedCheckpointSha:checkpoint,expectedGradeRevision:1
 }));
 assert.equal(publication.status,"published");
 const correction=await f.service(f.request("legacy_github_correct_published",{
   ...f.gradeArgs,expectedGradeRevision:1,
   criteria:[{awardedPoints:16,pendingPoints:0,comment:"Rechecked"},
     {awardedPoints:18,pendingPoints:0,comment:"Verified output"}]
 }));
 assert.equal(correction.status,"published");
 assert.equal(f.map.get("student_grades/"+evidenceId).score,34);
 assert.deepEqual(f.map.get("assessments/"+taskId),original,
   "historical ownership and source metadata remain unchanged");
 assert.equal(f.writes.filter(([,path])=>path.startsWith("schools/")).length,0);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("grade_revisions/")).length,3);
});
test("historical custody grade write rejects a changed or ambiguous class lead",async()=>{
 const changed=fixture({delegated:true});
 changed.map.get("schools/"+ctx.schoolId+"/course_offerings/official-class").primaryTeacherUid="other-teacher";
 await assert.rejects(changed.service(changed.request("legacy_github_save_draft",changed.gradeArgs)),
   error=>error.code==="permission-denied"&&/custody changed/.test(error.message));
 assert.equal(changed.writes.length,0);
 const ambiguous=fixture({delegated:true});
 ambiguous.map.set("schools/"+ctx.schoolId+"/staff_assignments/another",{
   schoolId:ctx.schoolId,offeringId:"official-class",teacherUid:"other-teacher",status:"active"
 });
 await assert.rejects(ambiguous.service(ambiguous.request("legacy_github_save_draft",ambiguous.gradeArgs)),
   error=>error.code==="permission-denied"&&/custody changed/.test(error.message));
 assert.equal(ambiguous.writes.length,0);
 const revoked=fixture({delegated:true});
 revoked.map.get("schools/"+ctx.schoolId+"/legacy_assessment_custody/verified").status="revoked";
 await assert.rejects(revoked.service(revoked.request("legacy_github_save_draft",revoked.gradeArgs)),
   error=>error.code==="permission-denied");
 assert.equal(revoked.writes.length,0);
});

test("approved teacher-reviewed historical checkpoint supports explicit individual manual grade, not a fabricated submission",async()=>{
 const f=fixture({discovery:true,approval:true,delegated:true});
 const evidence={...f.map.get("assessment_evidence/"+evidenceId)};
 const opened=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId:evidenceId}));
 assert.equal(opened.snapshot.hasSubmission,false);
 assert.equal(opened.snapshot.manualCheckpointGradeable,true);
 const args={...f.gradeArgs,manualCheckpointReview:true};
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...args,onlyIfUngraded:true})));
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...args,draftSource:"internal_ai"})));
 const saved=await f.service(f.request("legacy_github_save_draft",args));
 assert.equal(saved.status,"draft");
 const grade=f.map.get("student_grades/"+evidenceId);
 assert.equal(grade.historicalEvidenceBasis,"teacher_reviewed_checkpoint");
 assert.equal(grade.contributionEvidence.submittedCheckpointSha,null);
 assert.equal(grade.contributionEvidence.teacherReviewedCheckpointSha,checkpoint);
 const publish={legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,expectedCheckpointSha:checkpoint,expectedGradeRevision:1};
 await assert.rejects(f.service(f.request("legacy_github_publish",publish)));
 assert.equal((await f.service(f.request("legacy_github_publish",{...publish,manualCheckpointReview:true}))).published,true);
 assert.deepEqual(f.map.get("assessment_evidence/"+evidenceId),evidence);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("assessment_evidence/")||path.startsWith("student_submissions/")).length,0);
 for(const options of [{zeroCommits:true},{approval:false}]){
  const blocked=fixture({discovery:true,...options});
  await assert.rejects(blocked.service(blocked.request("legacy_github_save_draft",{...blocked.gradeArgs,manualCheckpointReview:true})));
  assert.equal(blocked.writes.length,0);
 }
});

test("delegated historical inbox includes official roster members without evidence and does not invent grades",async()=>{
 const f=fixture({delegated:true});
 const prefix="schools/"+ctx.schoolId+"/";
 const add=(id,name,ids,school=ctx.schoolId,status="active")=>{
   f.map.set(prefix+"enrollments/"+id,{schoolId:school,offeringId:"official-class",personId:id,status});
   f.map.set(prefix+"people/"+id,{schoolId:school,displayName:name,kind:"student",status:"active",authUid:id,legacyStudentIds:ids});
 };
 add("person1","Canonical learner",[studentId]);
 add("person2","No original record",["missing"]);
 add("person3","Unresolved learner",[]);
 add("person4","Unverified custody",["ungranted"]);
 add("foreign","Foreign learner",["foreign"],"another-school");
 add("withdrawn","Withdrawn learner",[] ,ctx.schoolId,"withdrawn");
 f.map.get(prefix+"legacy_assessment_custody/verified").verifiedLegacyStudentIds.push("missing");
 const result=await f.service(f.request("legacy_github_inbox"));
 assert.equal(result.evidence.length,4);
 assert.equal(result.coverage.roster.officialCount,4);
 assert.equal(result.coverage.roster.matchedCount,1);
 assert.equal(result.coverage.roster.missingCount,3);
 assert.equal(result.coverage.roster.unresolvedCount,1);
 assert.equal(result.coverage.roster.outsideCustodyCount,1);
 assert.equal(result.evidence.find(row=>row.studentUid===studentId).studentName,"Canonical learner");
 for(const row of result.evidence.filter(row=>row.rosterOnly)){
   assert.equal(row.evidenceId,null);assert.equal(row.gradeStatus,null);assert.equal(row.awarded,null);
 }
 assert.equal(f.writes.length,0);
});


test("teacher-recovered approved contributions allow exact AI drafts and audited publication without a student receipt",async()=>{
 const f=fixture({discovery:true,approval:true,delegated:true});
 const original=f.map.get("assessment_evidence/"+evidenceId);
 Object.assign(original,{reviewedBy:"previous-teacher",reviewedAt:{toMillis:()=>12345}});
 const opened=await f.service(f.request("legacy_github_inspect",{legacyEvidenceId:evidenceId}));
 assert.equal(opened.snapshot.hasSubmission,false);
 const token=opened.snapshot.recoveredContributionDigest;
 assert.match(token,/^[a-f0-9]{64}$/);
 const inbox=await f.service(f.request("legacy_github_inbox"));
 assert.equal(inbox.evidence[0].recoveredContributionGradeable,true);
 const args={...f.gradeArgs,draftSource:"internal_ai",onlyIfUngraded:true,expectedEvidenceRevisionMode:"canonical",expectedRecoveredContributionDigest:token};
 await assert.rejects(f.service(f.request("legacy_github_save_draft",{...args,expectedRecoveredContributionDigest:"bad"})));
 f.map.set("commit_reclaims/pending",{sha:commit,status:"pending",repository:original.repository});
 await assert.rejects(f.service(f.request("legacy_github_save_draft",args)),/attribution dispute/);
 f.map.delete("commit_reclaims/pending");
 f.map.set("student_submissions/original",{assessmentId:taskId,studentId});
 await assert.rejects(f.service(f.request("legacy_github_save_draft",args)),/receipt requires reconciliation/);
 f.map.delete("student_submissions/original");
 assert.equal(f.writes.length,0);
 const saved=await f.service(f.request("legacy_github_save_draft",args));
 assert.equal(saved.status,"draft");
 const grade=f.map.get("student_grades/"+evidenceId);
 assert.equal(grade.recoveredContributionDigest,token);assert.equal(grade.contributionEvidence.submittedCheckpointSha,null);
 await assert.rejects(f.service(f.request("legacy_github_save_draft",args)));
 const publish={legacyEvidenceId:evidenceId,expectedEvidenceRevision:7,expectedCheckpointSha:checkpoint,expectedGradeRevision:1};
 await assert.rejects(f.service(f.request("legacy_github_publish",{...publish,manualCheckpointReview:true})));
 assert.equal((await f.service(f.request("legacy_github_bulk_publish"))).published,1);
 assert.equal(grade.published,false);
 assert.equal(f.map.get("student_grades/"+evidenceId).published,true);
 assert.equal(f.map.get("assessment_evidence/"+evidenceId).submittedAt,undefined);
 assert.equal(f.writes.filter(([,path])=>path.startsWith("assessment_evidence/")||path.startsWith("student_submissions/")).length,0);
});

test("historical recovery checks the original cutoff, exact linked account and non-merge commit ancestry",async()=>{
 const {recoveryWindow,recoverGithubHistory}=install();
 const window=recoveryWindow({deployments:[{section:"Grade 12 ICT",postDate:"2020-01-01",deadline:"2020-02-01"}]},"Grade 12 ICT");
 assert.equal(window.cutoff,"2020-02-01T00:00:00.000Z");
 assert.throws(()=>recoveryWindow({deployments:[{section:"Grade 12 ICT",deadlineEnabled:false,deadline:"2020-02-01"}]},"Grade 12 ICT"));
 const merge="b".repeat(40);
 const entry=(sha,login,parents=[])=>({sha,author:{login},parents,commit:{committer:{date:"2020-01-15T00:00:00Z"}}});
 const history=[entry(checkpoint,"other"),entry(commit,"learner"),entry(merge,"learner",[{},{}])];
 const requests=[];
 const fetchImpl=async url=>{requests.push(new URL(url));return {ok:true,json:async()=>history};};
 const result=await recoverGithubHistory({repository:{fullName:"learner/java-classes"},window,login:"learner",fetchImpl});
 assert.equal(result.checkpoint,checkpoint);assert.deepEqual([...result.selected],[commit,merge]);assert.deepEqual([...result.verified],[commit]);
 assert.equal(requests[0].searchParams.get("until"),window.cutoff);
 assert.equal(requests[1].searchParams.get("sha"),checkpoint);
 await assert.rejects(recoverGithubHistory({repository:{fullName:"learner/java-classes"},window,login:"unrelated",fetchImpl}),/No qualifying/);
});
test("historical class recovery previews without writes and accepts only exact current teacher-authorized evidence",async()=>{
 const entry=(sha,login)=>({sha,author:{login},parents:[],commit:{committer:{date:"2020-01-15T00:00:00Z"}}});
 const fetchImpl=async()=>({ok:true,json:async()=>[entry(checkpoint,"other"),entry(commit,"learner")]});
 for(const existing of [true,false]){
   const f=fixture({delegated:true,discovery:true,approval:false,fetchImpl});
   const prefix="schools/"+ctx.schoolId+"/",path="assessment_evidence/"+evidenceId;
   f.map.set(prefix+"people/person1",{schoolId:ctx.schoolId,kind:"student",status:"active",displayName:"Student",legacyStudentIds:[studentId]});
   f.map.set(prefix+"enrollments/enrollment1",{schoolId:ctx.schoolId,offeringId:"official-class",personId:"person1",status:"active"});
   Object.assign(f.map.get("students/"+studentId),{repoUrl:"https://github.com/learner/java-classes",githubUsername:"learner"});
   f.map.get("assessments/"+taskId).deployments=[{section:"Grade 12 ICT",postDate:"2020-01-01",deadline:"2020-02-01"}];
   if(!existing)f.map.delete(path);
   const queue=await f.service(f.request("legacy_github_recovery_candidates"));
   assert.equal(queue.items.length,1);assert.equal(queue.items[0].mode,existing?"verify":"gather");
   const preview=await f.service(f.request("legacy_github_recovery_preview",{studentIds:[studentId]}));
   assert.equal(preview.items[0].status,"ready");assert.equal(f.writes.length,0);
   const args={items:[{studentId,digest:preview.items[0].digest}]};
   const stale=await f.service(f.request("legacy_github_recovery_accept",{items:[{studentId,digest:"wrong"}]}));
   assert.equal(stale.items[0].status,"exception");assert.equal(f.writes.length,0);
   f.map.set("commit_reclaims/pending",{sha:commit,repository:"https://github.com/learner/java-classes",status:"pending"});
   const blocked=await f.service(f.request("legacy_github_recovery_accept",args));
   assert.match(blocked.items[0].message,/attribution dispute/);assert.equal(f.writes.length,0);
   f.map.delete("commit_reclaims/pending");
   const accepted=await f.service(f.request("legacy_github_recovery_accept",args));
   assert.equal(accepted.items[0].status,"accepted");
   const record=f.map.get(path);
   assert.equal(record.status,"approved");assert.equal(record.source,"teacher_discovered");assert.equal(record.submittedAt,undefined);
   assert.equal(record.revision,existing?8:1);assert.equal(record.reviewedBy,ctx.uid);assert.deepEqual([...record.verifiedContributionCommits],[commit]);
   assert.equal(f.map.has("student_grades/"+evidenceId),false);
   assert.equal(f.writes.filter(([,key])=>key.startsWith(path+"/revisions/")).length,1);
   const repeated=await f.service(f.request("legacy_github_recovery_accept",args));
   assert.equal(repeated.items[0].status,"exception");assert.equal(f.writes.length,2);
 }
 const owner=fixture({discovery:true,approval:false,fetchImpl});
 await assert.rejects(owner.service(owner.request("legacy_github_recovery_candidates")),/verified historical class/);
});

test("original RepoFetch numbered rubric descriptions are recovered only with exact verified totals",()=>{
 const migrationSource=readFileSync(new URL("../functions/school-assessment-migration.js",import.meta.url),"utf8");
 const module={exports:{}};
 vm.runInNewContext(migrationSource,{module,require:()=>({})});
 const parse=module.exports.parseVerifiedLegacyRubric;
 const original="1. Interface design – 10 points: meaningful layout.\n2. Event handling – 30 points: validation and actions.";
 assert.deepEqual(JSON.parse(JSON.stringify(parse(original,40))),[{name:"Interface design",points:10},{name:"Event handling",points:30}]);
 assert.equal(parse(original,50),null);
 assert.equal(parse("1. A – 10 points: layout\n3. B – 30 points: logic",40),null);
 assert.equal(parse("1. A – 10 points: layout\n2. A – 30 points: logic",40),null);
 assert.deepEqual(JSON.parse(JSON.stringify(parse("Code | 20\nBehavior | 20",40))),[{name:"Code",points:20},{name:"Behavior",points:20}]);
});
test("opt-in GitHub credentials only authorize fixed-host read requests and are never returned",async()=>{
 const {recoverGithubHistory}=install(),token="ghp_"+"x".repeat(36);
 const entry=(sha,login)=>({sha,author:{login},parents:[],commit:{committer:{date:"2020-01-15T00:00:00Z"}}});
 const requests=[];
 const result=await recoverGithubHistory({repository:{fullName:"learner/java-classes"},window:{cutoff:"2020-02-01T00:00:00.000Z",post:null},login:"learner",githubToken:token,
   fetchImpl:async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>[entry(checkpoint,"other"),entry(commit,"learner")]};}});
 assert.ok(requests.every(({url,options})=>url.startsWith("https://api.github.com/repos/learner/java-classes/commits?")&&options.method==="GET"&&options.redirect==="error"&&options.headers.Authorization==="Bearer "+token));
 assert.equal(JSON.stringify(result).includes(token),false);
 await assert.rejects(recoverGithubHistory({repository:{fullName:"learner/java-classes"},window:{cutoff:"2020-02-01T00:00:00.000Z",post:null},login:"learner",githubToken:"bad",fetchImpl:async()=>{throw Error("must not call");}}),/credential is invalid/);
});
test("original owner can recover through an existing verified Class Record link without a custody grant",async()=>{
 const entry=(sha,login)=>({sha,author:{login},parents:[],commit:{committer:{date:"2020-01-15T00:00:00Z"}}});
 const f=fixture({discovery:true,approval:false,fetchImpl:async()=>({ok:true,json:async()=>[entry(checkpoint,"other"),entry(commit,"learner")]})});
 const prefix="schools/"+ctx.schoolId+"/",offeringId="official-class",personId="person1",columnId="column1",section="Grade 12 ICT";
 const mapping={schoolId:ctx.schoolId,offeringId,yearId:"year",termId:"term",sectionId:"section",subjectId:"subject",sectionName:section,subjectName:"Computer Programming",ownerUid:ctx.uid};
 const linkPath=prefix+"class_record_historical_links/"+digest(taskId,section.toLowerCase());
 f.map.set(linkPath,{...mapping,taskId,confirmedByUid:ctx.uid});
 f.map.set(prefix+"class_records/"+offeringId,{schoolId:ctx.schoolId,offeringId,columns:[{columnId,kind:"assessment",assessmentSource:"legacy_historical",taskId,maxPoints:40,historicalMapping:mapping}]});
 f.map.set(prefix+"course_offerings/"+offeringId,{...mapping,status:"active",primaryTeacherUid:ctx.uid});
 f.map.set(prefix+"staff_assignments/"+digest(ctx.uid,offeringId),{schoolId:ctx.schoolId,offeringId,teacherUid:ctx.uid,status:"active"});
 f.map.set(prefix+"memberships/"+ctx.uid,{schoolId:ctx.schoolId,status:"active",roles:["teacher"]});
 f.map.set(prefix+"people/"+personId,{schoolId:ctx.schoolId,kind:"student",status:"active",displayName:"Student",legacyStudentIds:[studentId,"club-profile"]});
 f.map.set(prefix+"enrollments/enrollment1",{schoolId:ctx.schoolId,offeringId,personId,status:"active"});
 Object.assign(f.map.get("students/"+studentId),{section,repoUrl:"https://github.com/learner/java-classes",githubUsername:"learner"});
 f.map.set("students/club-profile",{section:"Coding Club",repoUrl:"https://github.com/learner/club",githubUsername:"learner"});
 f.map.get("assessments/"+taskId).deployments=[{section,postDate:"2020-01-01",deadline:"2020-02-01"}];
 const classes=await f.service(f.request("legacy_github_recovery_classes"));
 assert.equal(classes.items.length,1);assert.equal(classes.items[0].offeringId,offeringId);
 const details={recoveryOfferingId:offeringId};
 const queue=await f.service(f.request("legacy_github_recovery_candidates",details));
 assert.equal(queue.items.length,1);assert.equal(queue.items[0].studentId,studentId);
 const preview=await f.service(f.request("legacy_github_recovery_preview",{...details,studentIds:[studentId]}));
 assert.equal(preview.items[0].status,"ready");
 const args={...details,items:[{studentId,digest:preview.items[0].digest}]};
 const manualPath=prefix+"class_record_scores/"+digest(offeringId,columnId,personId);
 f.map.set(manualPath,{score:20});
 const blocked=await f.service(f.request("legacy_github_recovery_accept",args));
 assert.equal(blocked.items[0].status,"exception");assert.equal(f.writes.length,0);
 f.map.delete(manualPath);
 const originalLink=f.map.get(linkPath);f.map.delete(linkPath);
 await assert.rejects(f.service(f.request("legacy_github_recovery_accept",args)),/verified historical class/);
 f.map.set(linkPath,originalLink);
 const accepted=await f.service(f.request("legacy_github_recovery_accept",args));
 assert.equal(accepted.items[0].status,"accepted");
 const evidence=f.map.get("assessment_evidence/"+evidenceId);
 assert.equal(evidence.recoveryClassRecordColumnId,columnId);assert.equal(evidence.recoveryOfficialPersonId,personId);assert.equal(evidence.submittedAt,undefined);
 assert.equal(f.map.has("student_grades/"+evidenceId),false);
});
