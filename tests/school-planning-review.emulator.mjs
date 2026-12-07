/** Isolated emulator: no production planning records are accessed. */
import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import {initializeTestEnvironment,assertFails} from "@firebase/rules-unit-testing";
import {doc,getDoc} from "firebase/firestore";
import {readFileSync} from "node:fs";
import planning from "../functions/school-planning.js";
let app,db,env,service;
const schoolId="planning-school",other="other-planning-school",prefix="schools/"+schoolId+"/";
const auth=uid=>({uid,token:{email_verified:true,email:uid+"@example.test"}});
const call=(uid,fields,school=schoolId)=>service({auth:auth(uid),data:{schoolId:school,...fields}});
const key=JSON.stringify(["2026-2027","Grade 11","Math","Quarter 1","Week 1"]);
const content={schema:"adminerva-school-lesson-v1",plan:{school_year:"2026-2027",grade_level:"Grade 11",subject_title:"Math",academic_term:"Quarter 1",course_week:"Week 1",school_id:schoolId,offering_id:"class-a",class_context:{schoolId,offeringId:"class-a",subjectId:"math",yearId:"year-a",termId:"term-a",sectionId:"section-a"},sessions:[{session_name:"Session 1",objectives:"Original"}],weekly_overview:{topic:"Math"}}};
before(async()=>{
 assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(?:127\.0\.0\.1|localhost):\d+$/);
 const projectId="demo-adminerva-security";
 env=await initializeTestEnvironment({projectId,firestore:{rules:readFileSync("firestore.rules","utf8")}});
 await env.clearFirestore();app=initializeApp({projectId},"school-planning-review-test");db=getFirestore(app);service=planning.createSchoolPlanningService({db});
 const assignmentId=createHash("sha256").update(JSON.stringify(["teacher-a","class-a"])).digest("hex");
 const rows={
  ["platform_schools/"+schoolId]:{state:"pilot"},
  ["platform_schools/"+other]:{state:"pilot"},
  ["platform_admins/platform-a"]:{status:"active",role:"platform_admin"},
  [prefix+"memberships/teacher-a"]:{schoolId,status:"active",roles:["teacher"]},
  [prefix+"memberships/teacher-b"]:{schoolId,status:"active",roles:["teacher"]},
  [prefix+"memberships/admin-a"]:{schoolId,status:"active",roles:["school_admin"]},
  [prefix+"memberships/student-a"]:{schoolId,status:"active",roles:["student"]},
  ["schools/"+other+"/memberships/teacher-a"]:{schoolId:other,status:"active",roles:["teacher"]},
  [prefix+"subjects/math"]:{schoolId,status:"active",name:"Math"},
  [prefix+"subjects/science"]:{schoolId,status:"active",name:"Science"},
  [prefix+"academic_years/year-a"]:{schoolId,status:"active",name:"Test year"},
  [prefix+"terms/term-a"]:{schoolId,status:"active",yearId:"year-a",programId:"program-a",name:"Test term",startDate:"2025-01-01",endDate:"2099-12-31"},
  [prefix+"academic_programs/program-a"]:{schoolId,status:"active",name:"Secondary"},
  [prefix+"sections/section-a"]:{schoolId,status:"active",programId:"program-a",gradeLevel:"Grade 11"},
  [prefix+"course_offerings/class-a"]:{schoolId,status:"active",programId:"program-a",subjectId:"math",yearId:"year-a",termId:"term-a",sectionId:"section-a"},
  [prefix+"staff_assignments/"+assignmentId]:{schoolId,status:"active",teacherUid:"teacher-a",offeringId:"class-a",subjectId:"math",yearId:"year-a",termId:"term-a",sectionId:"section-a"}
 };
 await Promise.all(Object.entries(rows).map(([path,data])=>db.doc(path).set(data)));
});
after(async()=>{await env?.cleanup();if(app)await deleteApp(app);});
test("school lesson saves, frozen reviews and history enforce ownership and real school membership",async()=>{
 const saved=await call("teacher-a",{action:"save",kind:"lesson",title:"Math",clientKey:key,expectedRevision:0,content});
 const id=saved.resourceId;
 assert.equal(saved.revision,1);
 const listed=await call("teacher-a",{action:"list_owned_lessons"});
 assert.deepEqual(listed.resources.map(r=>r.resourceId),[id]);
 assert.equal((await call("teacher-a",{action:"get_owned_lesson_by_key",clientKey:key})).resource.resourceId,id);
 assert.equal((await call("teacher-b",{action:"list_owned_lessons"})).resources.length,0);
 await assert.rejects(call("teacher-b",{action:"get",resourceId:id}),{code:"not-found"});
 await assert.rejects(call("teacher-a",{action:"get",resourceId:id},other),{code:"not-found"});
 await assert.rejects(call("admin-a",{action:"get",resourceId:id}),{code:"permission-denied"});
 await assert.rejects(call("platform-a",{action:"get",resourceId:id}),{code:"permission-denied"});
 await assertFails(getDoc(doc(env.authenticatedContext("teacher-a",{email:"teacher-a@example.test",email_verified:true}).firestore(),prefix+"teaching_resources/"+id)));
 await assert.rejects(call("teacher-a",{action:"submit_review",resourceId:id,offeringId:"class-b",expectedRevision:1}),{code:"failed-precondition"});
 const submitted=await call("teacher-a",{action:"submit_review",resourceId:id,offeringId:"class-a",expectedRevision:1});
 const reviewId=submitted.reviewId;
 assert.equal((await call("teacher-a",{action:"list_reviews"})).reviews[0].reviewId,reviewId);
 assert.equal((await call("teacher-b",{action:"list_reviews"})).reviews.length,0);
 assert.equal((await call("admin-a",{action:"list_reviews",scope:"school"})).reviews[0].reviewId,reviewId);
 assert.equal((await call("teacher-a",{action:"submit_review",resourceId:id,offeringId:"class-a",expectedRevision:1})).alreadySubmitted,true);
 await assert.rejects(call("teacher-b",{action:"get_review",reviewId}),{code:"not-found"});
 await assert.rejects(call("platform-a",{action:"get_review",reviewId,scope:"school"}),{code:"permission-denied"});
 await assert.rejects(call("student-a",{action:"get_review",reviewId}),{code:"permission-denied"});
 const updated=structuredClone(content);updated.plan.sessions[0].objectives="Revised";
 assert.equal((await call("teacher-a",{action:"save",kind:"lesson",title:"Math",clientKey:key,expectedRevision:1,content:updated})).revision,2);
 await assert.rejects(call("teacher-a",{action:"save",kind:"lesson",title:"Math",clientKey:key,expectedRevision:1,content}),{code:"failed-precondition"});
 assert.equal((await call("teacher-a",{action:"get_revision",resourceId:id,revision:1})).content.plan.sessions[0].objectives,"Original");
 const scope={subjectId:"math",yearId:"year-a",termId:"term-a"};
 const appoint={action:"set_coordinator_appointment",...scope,coordinatorUid:"teacher-b",expectedRevision:0};
 await assert.rejects(call("teacher-b",appoint),{code:"permission-denied"});
 await assert.rejects(call("platform-a",appoint),{code:"permission-denied"});
 await assert.rejects(call("teacher-b",{action:"get_review",scope:"coordinator",reviewId}),{code:"permission-denied"});
 const appointment=await call("admin-a",appoint);
 assert.equal(appointment.revision,1);
 await assert.rejects(call("admin-a",appoint),{code:"failed-precondition"});
 assert.equal((await call("teacher-b",{action:"my_coordinator_appointments"})).appointments[0].appointmentId,appointment.appointmentId);
 assert.equal((await call("teacher-b",{action:"list_reviews",scope:"coordinator",...scope})).reviews[0].reviewId,reviewId);
 await assert.rejects(call("teacher-b",{action:"list_reviews",scope:"coordinator",...scope,subjectId:"science"}),{code:"permission-denied"});
 await assert.rejects(call("teacher-b",{action:"decide_review",scope:"coordinator",reviewId,decision:"approved"}),{code:"invalid-argument"});
 await assert.rejects(call("teacher-b",{action:"get",resourceId:id}),{code:"not-found"});
 await call("teacher-b",{action:"decide_review",scope:"coordinator",reviewId,decision:"endorsed",feedback:"Aligned"});
 const map={offeringId:"class-a"},draft={title:"Math",source:"Approved school guide",units:[{unitId:"unit-a",week:1,title:"Algebra",competencies:[{code:"M1",description:"Solve equations"}]}]};
 const savedMap=await call("teacher-b",{action:"save_curriculum_map",scope:"coordinator",...map,expectedRevision:0,content:draft});
 assert.equal(savedMap.revision,1);
 assert.equal((await call("teacher-b",{action:"curriculum_coordinator_options",scope:"coordinator",...scope})).options[0].offeringId,"class-a");
 const unpublished=await call("teacher-a",{action:"get_curriculum_map",...map});
 assert.equal(unpublished.published,null);assert.equal("draft" in unpublished,false);
 await assert.rejects(call("teacher-b",{action:"publish_curriculum_map",scope:"coordinator",...map,expectedRevision:1}),{code:"permission-denied"});
 await assert.rejects(call("teacher-a",{action:"save_curriculum_map",...map,expectedRevision:1,content:draft}),{code:"permission-denied"});
 await assert.rejects(call("platform-a",{action:"get_curriculum_map",scope:"school",...map}),{code:"permission-denied"});
 await assert.rejects(call("teacher-b",{action:"get_curriculum_map",...map}),{code:"permission-denied"});
 assert.equal((await call("admin-a",{action:"publish_curriculum_map",scope:"school",...map,expectedRevision:1})).publishedVersion,1);
 const updatedMap=structuredClone(draft);updatedMap.units[0].competencies[0].description="Solve linear equations";
 await call("teacher-b",{action:"save_curriculum_map",scope:"coordinator",...map,expectedRevision:1,content:updatedMap});
 await assert.rejects(call("admin-a",{action:"publish_curriculum_map",scope:"school",...map,expectedRevision:1}),{code:"failed-precondition"});
 assert.equal((await call("teacher-a",{action:"get_curriculum_map",...map})).published.content.units[0].competencies[0].description,"Solve equations");
 assert.equal((await call("admin-a",{action:"publish_curriculum_map",scope:"school",...map,expectedRevision:2})).publishedVersion,2);
 assert.equal((await call("teacher-a",{action:"get_curriculum_version",...map,version:1})).published.content.units[0].competencies[0].description,"Solve equations");
 const aligned=structuredClone(updated);
 aligned.plan.curriculum_alignment={mapId:savedMap.mapId,version:1,selections:[{unitId:"unit-a",code:"M1",description:"Untrusted text"}]};
 const bad=structuredClone(aligned);bad.plan.curriculum_alignment.mapId="foreign-map";
 await assert.rejects(call("teacher-a",{action:"save",kind:"lesson",title:"Math",clientKey:key,expectedRevision:2,content:bad}),{code:"failed-precondition"});
 const badCode=structuredClone(aligned);badCode.plan.curriculum_alignment.selections[0].code="MISSING";
 await assert.rejects(call("teacher-a",{action:"save",kind:"lesson",title:"Math",clientKey:key,expectedRevision:2,content:badCode}),{code:"invalid-argument"});
 const alignedSave=await call("teacher-a",{action:"save",kind:"lesson",title:"Math",clientKey:key,expectedRevision:2,content:aligned});
 assert.equal(alignedSave.revision,3);
 const verified=(await call("teacher-a",{action:"get",resourceId:id})).content.plan.curriculum_alignment;
 assert.equal(verified.selections[0].description,"Solve equations");
 const alignedReview=await call("teacher-a",{action:"submit_review",resourceId:id,offeringId:"class-a",expectedRevision:3});
 const reviewAlignment=await call("admin-a",{action:"get_review",reviewId:alignedReview.reviewId,scope:"school"});
 assert.equal(reviewAlignment.content.plan.curriculum_alignment.version,1);
 assert.equal(reviewAlignment.content.plan.curriculum_alignment.selections[0].description,"Solve equations");
 const coverage=await call("teacher-a",{action:"get_curriculum_planning_coverage",...map});
 assert.equal(coverage.planned.olderVersionSubmissions,1);
 assert.equal(coverage.planned.approvedOccurrences,0);
 const latest=structuredClone(aligned);latest.plan.curriculum_alignment.version=2;
 const latestSave=await call("teacher-a",{action:"save",kind:"lesson",title:"Math",clientKey:key,expectedRevision:3,content:latest});
 assert.equal(latestSave.revision,4);
 const latestReview=await call("teacher-a",{action:"submit_review",resourceId:id,offeringId:"class-a",expectedRevision:4});
 assert.equal((await call("teacher-a",{action:"get_curriculum_planning_coverage",...map})).planned.pendingOccurrences,1);
 await call("admin-a",{action:"decide_review",reviewId:latestReview.reviewId,decision:"approved"});
 assert.equal((await call("teacher-b",{action:"get_curriculum_planning_coverage",scope:"coordinator",...map})).planned.approvedOccurrences,1);
 const date="2025-01-06";
 await db.doc(prefix+"class_schedules/class-a").set({schoolId,offeringId:"class-a",programId:"program-a",yearId:"year-a",termId:"term-a",sectionId:"section-a",subjectId:"math",status:"active",revision:1,meetings:[{day:"mon",startTime:"08:00",endTime:"08:50",room:"Lab"}]});
 const day=await call("teacher-a",{action:"delivery_day",offeringId:"class-a",date});
 assert.equal(day.meetings[0].startTime,"08:00");
 const delivery={action:"record_delivery",offeringId:"class-a",date,startTime:"08:00",expectedScheduleRevision:1,expectedRevision:0,resourceId:id,lessonRevision:4,sessionIndex:0,status:"conducted",mode:"in_person",delivered:[{unitId:"unit-a",code:"M1"}]};
 await assert.rejects(call("teacher-b",delivery),{code:"permission-denied"});
 await assert.rejects(call("admin-a",{...delivery,scope:"school"}),{code:"permission-denied"});
 await assert.rejects(call("teacher-a",{...delivery,date:"2099-01-01"}),{code:"failed-precondition"});
 await assert.rejects(call("teacher-a",{...delivery,expectedScheduleRevision:0}),{code:"failed-precondition"});
 await assert.rejects(call("teacher-a",{...delivery,delivered:[{unitId:"unit-a",code:"forged"}]}),{code:"invalid-argument"});
 const recorded=await call("teacher-a",delivery);
 assert.equal(recorded.revision,1);
 assert.equal((await call("admin-a",{action:"list_delivery",scope:"school",offeringId:"class-a"})).records[0].lessonRevision,4);
 assert.equal((await call("teacher-b",{action:"list_delivery",scope:"coordinator",offeringId:"class-a"})).records.length,1);
 assert.equal((await call("teacher-a",{action:"get_curriculum_delivery_coverage",...map})).reported.reportedOccurrences,1);
 await assert.rejects(call("teacher-a",delivery),{code:"failed-precondition"});
 await assert.rejects(call("teacher-a",{...delivery,expectedRevision:1,lessonRevision:3}),{code:"failed-precondition"});
 await call("teacher-a",{...delivery,expectedRevision:1,status:"rescheduled",delivered:[],followUpDate:"2025-01-07"});
 assert.equal((await call("teacher-a",{action:"get_curriculum_delivery_coverage",...map})).reported.reportedOccurrences,0);
 const pacing=await call("teacher-a",{action:"get_curriculum_pacing",...map});
 assert.equal(pacing.pacing.totals.pastDueMissing,1);
 assert.equal(pacing.pacing.counts.pastProposedDate,1);
 assert.deepEqual(pacing.pacing.followUps[0].outstandingCodes,["M1"]);
 await db.doc(prefix+"sections/section-b").set({schoolId,status:"active",name:"Section B",programId:"program-a",gradeLevel:"Grade 11"});
 await db.doc(prefix+"course_offerings/class-b").set({schoolId,status:"active",programId:"program-a",subjectId:"math",yearId:"year-a",termId:"term-a",sectionId:"section-b"});
 await db.doc(prefix+"sections/section-c").set({schoolId,status:"active",name:"Different grade",programId:"program-a",gradeLevel:"Grade 12"});
 await db.doc(prefix+"course_offerings/class-c").set({schoolId,status:"active",programId:"program-a",subjectId:"math",yearId:"year-a",termId:"term-a",sectionId:"section-c"});
 await assert.rejects(call("teacher-a",{action:"compare_curriculum_pacing",...map}),{code:"permission-denied"});
 await assert.rejects(call("teacher-a",{action:"get_curriculum_pacing",offeringId:"class-b"}),{code:"permission-denied"});
 const comparison=await call("teacher-b",{action:"compare_curriculum_pacing",scope:"coordinator",...map});
 assert.deepEqual(comparison.comparison.map(c=>c.offeringId).sort(),["class-a","class-b"]);
 assert.equal(comparison.comparison.find(c=>c.offeringId==="class-b").recordCount,0);
 assert.equal((await call("admin-a",{action:"compare_curriculum_pacing",scope:"school",...map})).comparison.length,2);
 const followUp=await call("teacher-a",{...delivery,date:"2025-01-07",startTime:"08:00",unscheduled:true});
 assert.equal(followUp.revision,1);
 assert.equal((await call("teacher-a",{action:"get_curriculum_pacing",...map})).pacing.counts.subsequentlyReported,1);
 assert.equal((await call("admin-a",{action:"delivery_history",scope:"school",offeringId:"class-a",deliveryId:recorded.deliveryId})).records[0].status,"conducted");
 await call("teacher-a",{...delivery,expectedRevision:2,status:"voided",delivered:[],note:"Wrong session"});
 await assertFails(getDoc(doc(env.authenticatedContext("teacher-a",{email:"teacher-a@example.test",email_verified:true}).firestore(),prefix+"instructional_delivery/"+recorded.deliveryId)));
 await assertFails(getDoc(doc(env.authenticatedContext("teacher-a",{email:"teacher-a@example.test",email_verified:true}).firestore(),prefix+"curriculum_maps/"+savedMap.mapId)));
 const taskId="task-mapped",taskRef=db.doc(prefix+"assessments/"+taskId),gradeRef=db.doc(prefix+"student_grades/grade-mapped");
 const task={schoolId,offeringId:"class-a",subjectId:"math",yearId:"year-a",termId:"term-a",sectionId:"section-a",ownerUid:"teacher-a",reviewerUid:"teacher-a",status:"deployed",lifecycle:"active",published:false,submissionSource:"studio",blueprintId:"blueprint-a",blueprintRevision:1,title:"Criterion assessment",rubric:[{name:"Criterion A",points:10}]};
 await taskRef.set(task);
 const mapping=await call("teacher-a",{action:"get_assessment_alignment",taskId});
 const saveMapping={action:"save_assessment_alignment",taskId,version:2,expectedRevision:0,rubricFingerprint:mapping.rubricFingerprint,mappings:[{criterionIndex:0,unitId:"unit-a",code:"M1"}]};
 await assert.rejects(call("teacher-b",saveMapping),{code:"permission-denied"});
 await assert.rejects(call("admin-a",{...saveMapping,scope:"school"}),{code:"permission-denied"});
 await assert.rejects(call("teacher-a",{...saveMapping,mappings:[{criterionIndex:0,unitId:"unit-a",code:"forged"}]}),{code:"invalid-argument"});
 assert.equal((await call("teacher-a",saveMapping)).revision,1);
 assert.equal((await call("teacher-a",{action:"get_assessment_alignment",taskId})).alignment.retrospective,false);
 assert.equal((await call("teacher-b",{action:"list_class_assessment_alignment",scope:"coordinator",offeringId:"class-a"})).assessments[0].mappedCriteria,1);
 const grade={schoolId,taskId,offeringId:"class-a",status:"published",personId:"student-person",studentUid:"student-a",gradeSchema:"rubric_v1",evidenceType:"studio",submissionId:"submission",submissionVersion:1,submissionDigest:"digest",revision:2,pending:0,criteria:[{name:"Criterion A",maximum:10,awardedPoints:7,pendingPoints:0}],awarded:7,total:10};
 await gradeRef.set(grade);
 const evidence=await call("teacher-b",{action:"get_assessment_competency_evidence",scope:"coordinator",taskId});
 assert.equal(evidence.evidence.competencies[0].awarded,7);assert.equal(evidence.evidence.competencies[0].possible,10);
 await assert.rejects(call("teacher-a",{...saveMapping,expectedRevision:1,version:1}),{code:"failed-precondition"});
 assert.equal((await call("teacher-a",{...saveMapping,expectedRevision:1,version:1,confirmRetrospective:true,reason:"Historical curriculum correction"})).revision,2);
 assert.equal((await call("teacher-a",{action:"assessment_alignment_history",taskId})).entries[0].version,2);
 assert.deepEqual((await gradeRef.get()).data(),grade);
 await taskRef.update({rubric:[{name:"Changed criterion",points:10}]});
 assert.equal((await call("teacher-a",{action:"get_assessment_competency_evidence",taskId})).stale,true);
 await assertFails(getDoc(doc(env.authenticatedContext("teacher-a",{email:"teacher-a@example.test",email_verified:true}).firestore(),prefix+"assessment_curriculum_links/"+taskId)));
 await call("admin-a",{action:"end_coordinator_appointment",...scope,expectedRevision:1});
 await assert.rejects(call("teacher-b",{action:"get_assessment_competency_evidence",scope:"coordinator",taskId}),{code:"permission-denied"});
 await assert.rejects(call("teacher-b",{action:"get_curriculum_map",scope:"coordinator",...map}),{code:"permission-denied"});
 await assert.rejects(call("teacher-b",{action:"list_delivery",scope:"coordinator",offeringId:"class-a"}),{code:"permission-denied"});
 await assert.rejects(call("teacher-b",{action:"compare_curriculum_pacing",scope:"coordinator",...map}),{code:"permission-denied"});
 await assert.rejects(call("teacher-b",{action:"get_review",scope:"coordinator",reviewId}),{code:"permission-denied"});
 const frozen=await call("admin-a",{action:"get_review",reviewId,scope:"school"});
 assert.equal(frozen.coordinatorDecision.feedback,"Aligned");
 assert.equal(frozen.content.plan.sessions[0].objectives,"Original");
 assert.equal((await call("admin-a",{action:"decide_review",reviewId,decision:"approved"})).status,"approved");
 await assert.rejects(call("admin-a",{action:"decide_review",reviewId,decision:"approved"}),{code:"failed-precondition"});
 await call("teacher-a",{action:"archive",resourceId:id,expectedRevision:4});
 assert.equal((await call("teacher-a",{action:"get_review",reviewId})).status,"approved");
 assert.equal((await call("teacher-a",{action:"get_review",reviewId})).coordinatorDecision.feedback,"Aligned");
 assert.equal((await call("teacher-a",{action:"list_owned_lessons"})).resources[0].status,"archived");
 await call("teacher-a",{action:"restore",resourceId:id,expectedRevision:5});
 assert.equal((await call("teacher-a",{action:"get",resourceId:id})).revision,6);
});
