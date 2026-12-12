import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import blueprints from "../functions/teacher-blueprints.js";
import assessments from "../functions/school-assessments.js";
import submissions from "../functions/school-assessment-submissions.js";
import gradebook from "../functions/school-gradebook.js";
import academics from "../functions/school-academics.js";
import {readFileSync} from "node:fs";
import {initializeTestEnvironment,assertFails} from "@firebase/rules-unit-testing";
import {doc,getDoc,setDoc,deleteDoc} from "firebase/firestore";

let env;
before(async()=>{
  env=await initializeTestEnvironment({
    projectId:"demo-adminerva-security",
    firestore:{rules:readFileSync("firestore.rules","utf8")}
  });
});
after(async()=>{await env?.cleanup();});
test("school assessment drafts cannot be read or modified directly by other students, the owner, or teachers",async()=>{
  const alice=env.authenticatedContext("student-alice",{email:"alice@example.edu"}).firestore();
  const bob=env.authenticatedContext("student-bob",{email:"bob@example.edu"}).firestore();
  const teacher=env.authenticatedContext("teacher-uid",{email:"teacher@example.edu"}).firestore();
  const path=["schools","school-one","assessment_response_drafts","draft-one"];
  for(const client of [alice,bob,teacher]){
    const ref=doc(client,...path);
    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref,{schoolId:"school-one",studentUid:"student-alice",payload:{response:"Private"}}));
    await assertFails(deleteDoc(ref));
  }
});

test("objective answer keys, blueprints, answers and grade drafts are callable-only across school roles",async()=>{
 const paths=[
  ["schools","school-one","assessment_private","choice-task"],
  ["schools","school-one","assessment_blueprints","choice-blueprint"],
  ["schools","school-one","assessments","choice-task"],
  ["schools","school-one","assessment_submissions","choice-submission"],
  ["schools","school-one","student_grades","choice-grade"]
 ];
 await env.withSecurityRulesDisabled(async context=>{
  const db=context.firestore();
  for(const path of paths)await setDoc(doc(db,...path),{schoolId:"school-one",studentUid:"student-alice",correctOptionId:"a"});
 });
 for(const uid of ["student-alice","student-bob","teacher-uid","school-admin"]){
  const db=env.authenticatedContext(uid,{email:uid+"@example.edu"}).firestore();
  for(const path of paths){
   const ref=doc(db,...path);
   await assertFails(getDoc(ref));
   await assertFails(setDoc(ref,{schoolId:"school-two",correctOptionId:"b"}));
  }
 }
});

// Exercise the real Admin SDK services, not only the browser-side rule gate.
test("objective lifecycle freezes keys, rejects out-of-scope or stale answers, checks and publishes one authoritative grade",async()=>{
 assert.match(process.env.FIRESTORE_EMULATOR_HOST||"",/^(?:127\.0\.0\.1|localhost):\d+$/);
 const app=initializeApp({projectId:"demo-adminerva-security"},"objective-lifecycle");
 const db=getFirestore(app);
 try{
  const schoolId="objective-school",other="objective-other",p="schools/"+schoolId+"/",offeringId="offering-one";
  const teacher="objective-teacher",student="objective-student",outsider="objective-outsider",personId="person-one";
  const req=(uid,action,data={},school=schoolId)=>({auth:{uid,token:{email_verified:true,email:uid+"@example.test"}},data:{schoolId:school,action,...data}});
  const create=blueprints.createTeacherBlueprintService({db});
  const assign=assessments.createSchoolAssessmentService({db});
  const respond=submissions.createSchoolAssessmentSubmissionService({db});
  const grade=gradebook.createSchoolGradebookService({db});
  const question={id:"q1",prompt:"Which number is even?",points:3,
   options:[{id:"a",text:"2"},{id:"b",text:"3"}],correctOptionId:"a"};
  const second={id:"q2",prompt:"Which number is odd?",points:2,
   options:[{id:"a",text:"2"},{id:"b",text:"3"}],correctOptionId:"b"};
  const extra=Array.from({length:98},(_,i)=>({...question,id:"extra"+i,prompt:"Extra question "+(i+1),points:1}));
  const rows=[
   ["platform_schools/"+schoolId,{state:"active",compatibilityMode:"v4_only"}],
   ["platform_schools/"+other,{state:"active",compatibilityMode:"v4_only"}],
   [p+"memberships/"+teacher,{schoolId,status:"active",roles:["teacher"]}],
   [p+"memberships/"+student,{schoolId,status:"active",roles:["student"],personId}],
   [p+"memberships/"+outsider,{schoolId,status:"active",roles:["student"],personId:"person-two"}],
   [p+"people/"+personId,{schoolId,kind:"student",status:"active",authUid:student,displayName:"Test student"}],
   [p+"people/person-two",{schoolId,kind:"student",status:"active",authUid:outsider,displayName:"Other student"}],
   [p+"course_offerings/"+offeringId,{schoolId,status:"active",yearId:"year-one",termId:"term-one",subjectId:"math",sectionId:"section-one"}],
   [p+"staff_assignments/"+academics.rowKey(teacher,offeringId),{schoolId,offeringId,teacherUid:teacher,status:"active"}],
   [p+"enrollments/"+academics.rowKey(personId,offeringId),{schoolId,personId,offeringId,status:"active"}]
  ];
  await Promise.all(rows.map(([path,data])=>db.doc(path).set(data)));
  const resource=await create(req(teacher,"create",{blueprint:{title:"Objective quiz",defaultSubmissionSource:"multiple_choice",choiceSettings:{shuffleQuestions:true,shuffleChoices:true},multipleChoiceQuestions:[question,second,...extra]}}));
  const task=await assign(req(teacher,"deploy",{blueprintId:resource.id,offeringId,requestKey:"objective-request",submissionSource:"multiple_choice",opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()}));
  const taskId=task.taskId,taskRef=db.doc(p+"assessments/"+taskId);
  assert.equal((await assign(req(student,"student_task",{taskId}))).assignment,null);
  const published=await assign(req(teacher,"publish",{taskId,expectedRevision:1}));
  const visible=(await assign(req(student,"student_task",{taskId}))).assignment;
  assert.equal(visible.multipleChoiceQuestions.length,100);
  const frozenTask=(await taskRef.get()).data();
  assert.deepEqual(frozenTask.choiceSettings,{version:1,shuffleQuestions:true,shuffleChoices:true});
  assert.deepEqual(visible,(await assign(req(student,"student_task",{taskId}))).assignment);
  assert.notDeepEqual(visible.multipleChoiceQuestions.map(q=>q.id),frozenTask.multipleChoiceQuestions.map(q=>q.id));
  assert.deepEqual(visible.choiceDisplayOrder.map(i=>frozenTask.multipleChoiceQuestions[i].id),visible.multipleChoiceQuestions.map(q=>q.id));
  const summary=await assign(req(student,"list_student",{includeChoiceQuestions:false}));
  const card=summary.assignments.find(item=>item.taskId===taskId);
  assert.equal(card.choiceQuestionCount,100);assert.deepEqual(card.multipleChoiceQuestions,[]);
  const studentWork=()=>assign(req(student,"home_student_workload"));
  const teacherWork=()=>assign(req(teacher,"home_teacher_workload"));
  const initialWork=await studentWork();
  assert.equal(initialWork.status,"ready");assert.equal(initialWork.counts.openUnsubmitted,1);
  assert.equal(initialWork.counts.completed,0);assert.ok(initialWork.nextDeadline>Date.now());
  assert.deepEqual(Object.keys(initialWork).sort(),["asOf","counts","kind","nextDeadline","schoolId","status","taskCount"]);
  assert.equal((await assign(req(outsider,"home_student_workload"))).taskCount,0);
  await assert.rejects(assign(req(student,"home_student_workload",{},other)),{code:"permission-denied"});
  await assert.rejects(assign(req(student,"home_teacher_workload")),{code:"permission-denied"});
  await assert.rejects(assign(req(teacher,"home_student_workload")),{code:"permission-denied"});
  assert.equal(JSON.stringify(visible).includes("correctOptionId"),false);
  assert.equal(JSON.stringify((await taskRef.get()).data()).includes("correctOptionId"),false);
  assert.equal((await assign(req(outsider,"student_task",{taskId}))).assignment,null);
  await assert.rejects(assign(req(student,"get_private",{taskId})),{code:"permission-denied"});
  await assert.rejects(respond(req(student,"my_status",{taskId},other)),{code:"permission-denied"});
  await assert.rejects(respond(req(outsider,"submit",{taskId,answers:[],expectedDraftRevision:0})),{code:"permission-denied"});
  // Editing the original blueprint cannot silently change an issued answer key.
  await create(req(teacher,"update",{resourceId:resource.id,expectedRevision:1,blueprint:{title:"Objective quiz edited",defaultSubmissionSource:"multiple_choice",choiceSettings:{shuffleQuestions:false,shuffleChoices:false},multipleChoiceQuestions:[{...question,correctOptionId:"b"},second,...extra]}}));
  assert.deepEqual((await assign(req(student,"student_task",{taskId}))).assignment.multipleChoiceQuestions,visible.multipleChoiceQuestions);
  assert.deepEqual(card.choiceDisplayOrder,visible.choiceDisplayOrder);
  const answers=visible.multipleChoiceQuestions.filter(q=>q.id!=="q2").map(q=>({questionId:q.id,optionId:"a"}));
  // A stale editor omitting the new setting must not silently reset it.
  await create(req(teacher,"update",{resourceId:resource.id,expectedRevision:2,blueprint:{title:"Enable choice shuffle",defaultSubmissionSource:"multiple_choice",choiceSettings:{shuffleChoices:true},multipleChoiceQuestions:[question,second,...extra]}}));
  await create(req(teacher,"update",{resourceId:resource.id,expectedRevision:3,blueprint:{title:"Older client edit",defaultSubmissionSource:"multiple_choice",multipleChoiceQuestions:[question,second,...extra]}}));
  assert.deepEqual((await db.doc(p+"assessment_blueprints/"+resource.id).get()).data().choiceSettings,{version:1,shuffleQuestions:false,shuffleChoices:true});
  const draft=await respond(req(student,"save_draft",{taskId,answers,expectedRevision:0,submissionVersion:0}));
  assert.equal(draft.revision,1);
  assert.equal((await studentWork()).counts.openUnsubmitted,1);
  await assert.rejects(respond(req(student,"submit",{taskId,answers:[],expectedDraftRevision:0})),{code:"failed-precondition"});
  await assert.rejects(respond(req(student,"submit",{taskId,answers:[{questionId:"q1",optionId:"invalid"}],expectedDraftRevision:1})),{code:"invalid-argument"});
  const receipt=await respond(req(student,"submit",{taskId,answers,expectedDraftRevision:1}));
  assert.equal(receipt.version,1);
  assert.equal((await respond(req(student,"my_status",{taskId}))).submitted,true);
  assert.equal((await studentWork()).counts.completed,1);
  const beforeGrade=await teacherWork();assert.equal(beforeGrade.status,"ready");assert.equal(beforeGrade.counts.ungraded,1);assert.equal(beforeGrade.counts.draftGrades,0);
  await assert.rejects(grade(req(student,"auto_check",{taskId,studentUid:student,submissionVersion:1})),{code:"permission-denied"});
  await grade(req(teacher,"auto_check",{taskId,studentUid:student,submissionVersion:1,expectedGradeRevision:0}));
  const checked=(await grade(req(teacher,"get_draft",{taskId,studentUid:student}))).grade;
  assert.equal(checked.awarded,101);assert.equal(checked.total,103);assert.equal(checked.status,"draft");
  assert.equal((await grade(req(student,"my_published"))).grades.length,0);
  const pending=await teacherWork();assert.equal(pending.counts.ungraded,0);assert.equal(pending.counts.draftGrades,1);assert.equal(pending.counts.published,0);
  assert.deepEqual((await studentWork()).counts,{openUnsubmitted:0,pastDue:0,revisionRequested:0,completed:1,upcoming:0,waiting:0,unknown:0});
  assert.equal(JSON.stringify(pending).includes("studentUid"),false);assert.equal(JSON.stringify(pending).includes("awarded"),false);
  await assert.rejects(grade(req(teacher,"auto_check",{taskId,studentUid:student,submissionVersion:1})),{code:"failed-precondition"});
  await assert.rejects(grade(req(teacher,"publish",{taskId,studentUid:student,expectedGradeRevision:1})),{code:"failed-precondition"});
  await assert.rejects(grade(req(teacher,"publish_task_drafts",{taskId})),{code:"failed-precondition"});
  const closed=await assign(req(teacher,"close",{taskId,expectedRevision:published.revision,reason:"Completed class submission window"}));
  const release=await grade(req(teacher,"publish_task_drafts",{taskId}));
  assert.equal(release.published,1);
  const releasedWork=await teacherWork();assert.equal(releasedWork.counts.draftGrades,0);assert.equal(releasedWork.counts.published,1);
  const grantRef=db.doc(p+"staff_assignments/"+academics.rowKey(teacher,offeringId));
  await grantRef.update({status:"inactive"});
  const revokedWork=await teacherWork();assert.equal(revokedWork.taskCount,0);assert.equal(revokedWork.counts.published,0);
  await grantRef.update({status:"active"});
  const final=(await grade(req(student,"my_published"))).grades;
  assert.equal(final.length,1);assert.equal(final[0].awarded,101);assert.equal(final[0].total,103);
  const retry=await respond(req(student,"submit",{taskId,answers,expectedDraftRevision:1}));
  assert.equal(retry.alreadyExisted,true);assert.equal(retry.version,1);
  const versions=await db.collection(p+"assessment_submissions/"+receipt.submissionId+"/versions").get();
  assert.equal(versions.size,1);
  const ledger=await db.collection(p+"student_grades").where("taskId","==",taskId).get();
  assert.equal(ledger.size,1);
  assert.equal(ledger.docs[0].data().personId,personId);
  assert.equal(ledger.docs[0].data().offeringId,offeringId);
  await assert.rejects(assign(req(teacher,"reopen",{taskId,expectedRevision:closed.revision,reason:"Try reopening after release"})),{code:"failed-precondition"});
 }finally{await deleteApp(app);}
});
