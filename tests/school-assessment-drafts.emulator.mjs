import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {initializeApp,deleteApp} from "firebase-admin/app";
import {getFirestore} from "firebase-admin/firestore";
import blueprints from "../functions/teacher-blueprints.js";
import assessments from "../functions/school-assessments.js";
import submissions from "../functions/school-assessment-submissions.js";
import gradebook from "../functions/school-gradebook.js";
import academics from "../functions/school-academics.js";
import objectiveEngine from "../functions/multiple-choice-assessment.js";
import publishedScores from "../functions/published-assessment-score.js";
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
  const image={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z",alt:"Test reference"};
  const question={id:"q1",prompt:"Which number is [[b:even]]?",contentFormat:"formatted_v1",image,points:3,
   options:[{id:"a",text:"2"},{id:"b",text:"3"}],correctOptionId:"a"};
  const second={id:"q2",prompt:"Which number is odd?",points:2,
   options:[{id:"a",text:"2"},{id:"b",text:"3"}],correctOptionId:"b"};
  const extra=Array.from({length:98},(_,i)=>({id:"extra"+i,prompt:"Extra question "+(i+1),points:1,options:question.options,correctOptionId:"a"}));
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
  const matchingDraft={title:"Private matching",assessmentType:"Quiz",defaultSubmissionSource:"matching",matchingDraftVersion:1,matchingSettings:{version:1,shuffleQuestions:true,shuffleChoices:true},matchingGroups:[{id:"group",prompt:"Match",allowReuse:false,options:[{id:"a",text:"A"},{id:"b",text:"B"}],pairs:[{id:"p1",prompt:"First",points:2,correctOptionId:"a"},{id:"p2",prompt:"Second",points:1,correctOptionId:"b"}]}]};
  await assert.rejects(create(req(teacher,"create",{blueprint:{...matchingDraft,matchingDraftVersion:0}})),{code:"failed-precondition"});
  const matching=await create(req(teacher,"create",{blueprint:matchingDraft,requestKey:"matching-private"}));
  assert.equal(matching.visibility,"private");
  assert.equal((await create(req(teacher,"create",{blueprint:matchingDraft,requestKey:"matching-private"}))).alreadyExisted,true);
  const matchingList=await create(req(teacher,"list"));
  assert.equal(matchingList.matchingDraftVersion,1);
  assert.deepEqual(matchingList.items.find(x=>x.id===matching.id).matchingGroups,matchingDraft.matchingGroups);
  const anotherTeacher="matching-other-teacher";
  await db.doc(p+"memberships/"+anotherTeacher).set({schoolId,status:"active",roles:["teacher"]});
  assert.equal((await create(req(anotherTeacher,"list"))).items.some(x=>x.id===matching.id),false);
  await assert.rejects(create(req(student,"list")),{code:"permission-denied"});
  await assert.rejects(create(req(anotherTeacher,"copy",{resourceId:matching.id})),{code:"permission-denied"});
  await assert.rejects(create(req(teacher,"update",{resourceId:matching.id,expectedRevision:1,blueprint:{...matchingDraft,matchingDraftVersion:0}})),{code:"failed-precondition"});
  await assert.rejects(create(req(teacher,"update",{resourceId:matching.id,expectedRevision:1,blueprint:{title:"Convert",defaultSubmissionSource:"text",rubric:[{name:"Work",points:1}]}})),{code:"failed-precondition"});
  const editMatching=await create(req(teacher,"update",{resourceId:matching.id,expectedRevision:1,blueprint:{...matchingDraft,title:"Edited matching"}}));
  assert.equal(editMatching.contentRevision,2);
  const multipleDraft={title:"Private multiple answer",defaultSubmissionSource:"multiple_answer",multipleAnswerDraftVersion:1,choiceSettings:{version:1,shuffleQuestions:false,shuffleChoices:true},multipleAnswerQuestions:[{id:"mq",selectionMode:"multiple",prompt:"Select two",points:3,options:[{id:"a",text:"A"},{id:"b",text:"B"},{id:"c",text:"C"}],correctOptionIds:["b","a"]}]};
  await assert.rejects(create(req(teacher,"create",{blueprint:{...multipleDraft,multipleAnswerDraftVersion:0}})),{code:"failed-precondition"});
  const multiple=await create(req(teacher,"create",{blueprint:multipleDraft,requestKey:"multiple-private"}));
  assert.equal(multiple.visibility,"private");
  const multipleList=await create(req(teacher,"list"));
  assert.equal(multipleList.multipleAnswerDraftVersion,1);
  assert.deepEqual(multipleList.items.find(x=>x.id===multiple.id).multipleAnswerQuestions[0].correctOptionIds,["a","b"]);
  assert.equal((await create(req(anotherTeacher,"list"))).items.some(x=>x.id===multiple.id),false);
  await assert.rejects(create(req(anotherTeacher,"copy",{resourceId:multiple.id})),{code:"permission-denied"});
  await assert.rejects(create(req(teacher,"update",{resourceId:multiple.id,expectedRevision:1,blueprint:{...multipleDraft,multipleAnswerDraftVersion:0}})),{code:"failed-precondition"});
  await assert.rejects(create(req(teacher,"update",{resourceId:multiple.id,expectedRevision:1,blueprint:{title:"Convert",defaultSubmissionSource:"text",rubric:[{name:"Work",points:1}]}})),{code:"failed-precondition"});
  assert.equal((await create(req(teacher,"update",{resourceId:multiple.id,expectedRevision:1,blueprint:{...multipleDraft,title:"Edited multiple answer"}}))).contentRevision,2);
  const copiedMultiple=await create(req(teacher,"copy",{resourceId:multiple.id}));
  assert.deepEqual((await db.doc(p+"assessment_blueprints/"+copiedMultiple.id).get()).data().multipleAnswerQuestions[0].correctOptionIds,["a","b"]);
  for(const submissionSource of ["multiple_answer","text","studio","github","link","multiple_choice","identification","matching"])
   await assert.rejects(assign(req(teacher,"deploy",{blueprintId:multiple.id,offeringId,requestKey:"multiple-"+submissionSource,submissionSource,opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()})));
  assert.equal((await db.collection(p+"assessments").where("blueprintId","==",multiple.id).get()).size,0);
  // Internal capabilities exercise canonical submission and Gradebook transactions.
  // The production factories still deny this format.
  const prepareMultiple=assessments.createSchoolAssessmentService({db,multipleAnswerPreparationEnabled:id=>id===schoolId});
  const prepareMultipleWrong=assessments.createSchoolAssessmentService({db,multipleAnswerPreparationEnabled:id=>id===other});
  const multipleDeploy={blueprintId:multiple.id,offeringId,requestKey:"multiple-prepared",submissionSource:"multiple_answer",expectedBlueprintRevision:2,opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()};
  await assert.rejects(prepareMultipleWrong(req(teacher,"deploy",multipleDeploy)),{code:"invalid-argument"});
  await assert.rejects(prepareMultiple(req(teacher,"deploy",{...multipleDeploy,expectedBlueprintRevision:undefined})),{code:"invalid-argument"});
  await assert.rejects(prepareMultiple(req(teacher,"deploy",{...multipleDeploy,expectedBlueprintRevision:1})),{code:"failed-precondition"});
  await assert.rejects(prepareMultiple(req(anotherTeacher,"deploy",multipleDeploy)),{code:"permission-denied"});
  const preparedMultiple=await prepareMultiple(req(teacher,"deploy",multipleDeploy));
  const preparedRef=db.doc(p+"assessments/"+preparedMultiple.taskId),preparedKey=db.doc(p+"assessment_private/"+preparedMultiple.taskId);
  try{
   assert.equal(preparedMultiple.published,false);
   const preparedCatalog=await prepareMultiple(req(teacher,"list_teacher"));
   assert.equal(preparedCatalog.multipleAnswerPreparationVersion,1);
   assert.equal(preparedCatalog.multipleAnswerPublicationVersion,0);
   const preparedTask=preparedCatalog.assessments.find(row=>row.taskId===preparedMultiple.taskId);
   assert.equal(preparedTask.published,false);
   assert.equal(preparedTask.multipleAnswerQuestions[0].correctOptionIds,undefined);
   const defaultCatalog=await assign(req(teacher,"list_teacher"));
   assert.equal(defaultCatalog.multipleAnswerPreparationVersion,0);
   assert.equal(defaultCatalog.multipleAnswerPublicationVersion,0);
   assert.equal(defaultCatalog.assessments.some(row=>row.taskId===preparedMultiple.taskId),false);
   assert.equal((await prepareMultipleWrong(req(teacher,"list_teacher"))).multipleAnswerPreparationVersion,0);
   assert.equal((await prepareMultiple(req(teacher,"deploy",multipleDeploy))).alreadyExisted,true);
   const frozen=(await preparedRef.get()).data(),key=(await preparedKey.get()).data();
   assert.equal(frozen.multipleAnswerLifecycleVersion,1);
   assert.equal(frozen.blueprintRevision,2);
   assert.equal(frozen.multipleAnswerQuestions[0].correctOptionIds,undefined);
   assert.equal(frozen.multipleAnswerKey,undefined);
   assert.deepEqual(key.multipleAnswerKey[0].correctOptionIds,["a","b"]);
   await assert.rejects(prepareMultiple(req(teacher,"publish",{taskId:preparedMultiple.taskId,expectedRevision:1})),{code:"failed-precondition"});
   assert.equal((await prepareMultiple(req(student,"student_task",{taskId:preparedMultiple.taskId}))).assignment,null);
  }finally{await preparedRef.delete();await preparedKey.delete();}
  const stagedTaskId="unregistered-multiple-answer",stagedRef=db.doc(p+"assessments/"+stagedTaskId),
   stagedKeyRef=db.doc(p+"assessment_private/"+stagedTaskId),
   stagedFreeze=objectiveEngine.multipleAnswerDeploymentContent(multipleDraft.multipleAnswerQuestions,multipleDraft.choiceSettings),
   enabledDiscovery=assessments.createSchoolAssessmentService({db,multipleAnswerTransactionEnabled:id=>id===schoolId}),
   wrongSchoolDiscovery=assessments.createSchoolAssessmentService({db,multipleAnswerTransactionEnabled:id=>id===other}),
   enabledRespond=submissions.createSchoolAssessmentSubmissionService({db,multipleAnswerTransactionEnabled:id=>id===schoolId}),
   wrongSchoolRespond=submissions.createSchoolAssessmentSubmissionService({db,multipleAnswerTransactionEnabled:id=>id===other}),
   enabledGrade=gradebook.createSchoolGradebookService({db,multipleAnswerTransactionEnabled:id=>id===schoolId}),
   wrongSchoolGrade=gradebook.createSchoolGradebookService({db,multipleAnswerTransactionEnabled:id=>id===other}),
   multiAnswers=[{questionId:"mq",optionIds:["b","a"]}],partialAnswers=[{questionId:"mq",optionIds:["a"]}],
   stagedInput={taskId:stagedTaskId,answers:multiAnswers,expectedRevision:0,submissionVersion:0,expectedDraftRevision:0,expectedSubmissionVersion:0};
  await stagedRef.set({schoolId,offeringId,ownerUid:teacher,reviewerUid:teacher,status:"deployed",published:true,title:"Synthetic multiple-answer quiz",
   lifecycle:"active",submissionSource:"multiple_answer",blueprintId:multiple.id,blueprintRevision:2,
   assessmentType:"Quiz",submissionPolicy:{version:1,mode:"single",integrity:"none"},
   opensAt:new Date(Date.now()-60000),dueAt:new Date(Date.now()+600000),allowLateSubmissions:false,
   ...stagedFreeze.publicContent});
  await stagedKeyRef.set({schoolId,taskId:stagedTaskId,blueprintId:multiple.id,blueprintRevision:2,...stagedFreeze.privateContent});
  const multiLockRef=db.doc(p+"class_record_finalizations/"+offeringId),courseId=stagedTaskId+"-coursework",courseRef=db.doc(p+"assessments/"+courseId),courseKeyRef=db.doc(p+"assessment_private/"+courseId);
  try{
   for(const action of ["get_draft","save_draft","submit"])
    await assert.rejects(respond(req(student,action,{...stagedInput,multipleAnswerTransactionEnabled:true})),{code:"not-found"});
   await assert.rejects(enabledRespond(req(student,"get_draft",stagedInput)),{code:"not-found"});
   const discover=(service,uid=student)=>service(req(uid,"student_task",{taskId:stagedTaskId}));
   assert.equal((await discover(enabledDiscovery)).assignment,null);
   await stagedRef.update({multipleAnswerLifecycleVersion:1});
   assert.equal((await discover(assign)).assignment,null);
   assert.equal((await assign(req(student,"student_task",{taskId:stagedTaskId,multipleAnswerTransactionEnabled:true}))).assignment,null);
   assert.equal((await discover(prepareMultiple)).assignment,null);
   assert.equal((await discover(wrongSchoolDiscovery)).assignment,null);
   assert.equal((await discover(enabledDiscovery,outsider)).assignment,null);
   const listed=(await enabledDiscovery(req(student,"list_student"))).assignments.find(row=>row.taskId===stagedTaskId);
   assert.equal(listed.multipleAnswerQuestionCount,1);
   assert.deepEqual(listed.multipleAnswerQuestions,[]);
   assert.equal(listed.choiceDisplayOrder,undefined);
   const openAssignment=(await discover(enabledDiscovery)).assignment;
   assert.equal(openAssignment.windowStatus,"open");
   assert.equal(openAssignment.multipleAnswerQuestions[0].selectionMode,"multiple");
   assert.equal(openAssignment.multipleAnswerQuestions[0].id,"mq");
   assert.equal(JSON.stringify(openAssignment).includes("correctOptionIds"),false);
   assert.equal(JSON.stringify(openAssignment).includes("multipleAnswerKey"),false);
   assert.deepEqual((await discover(enabledDiscovery)).assignment.multipleAnswerQuestions,openAssignment.multipleAnswerQuestions);
   const stagedWindow=(await stagedRef.get()).data();
   const activeOfferingRef=db.doc(p+"course_offerings/"+offeringId);
   try{
    await activeOfferingRef.update({status:"archived"});
    assert.equal((await discover(enabledDiscovery)).assignment,null);
   }finally{await activeOfferingRef.update({status:"active"});}
   try{
    await stagedRef.update({opensAt:new Date(Date.now()+60000),dueAt:new Date(Date.now()+600000)});
    const upcoming=(await discover(enabledDiscovery)).assignment;
    assert.equal(upcoming.windowStatus,"upcoming");
    assert.deepEqual(upcoming.multipleAnswerQuestions,[]);
    await stagedRef.update({opensAt:stagedWindow.opensAt,dueAt:stagedWindow.dueAt,lifecycle:"closed"});
    assert.deepEqual((await discover(enabledDiscovery)).assignment.multipleAnswerQuestions,[]);
    await stagedRef.update({lifecycle:"active",choiceResultsReleasedAt:new Date()});
    await stagedRef.update({"choiceSettings.shuffleQuestions":true});
    const released=(await discover(enabledDiscovery)).assignment;
    assert.equal(released.windowStatus,"closed");
    assert.deepEqual(released.multipleAnswerQuestions,[]);
    assert.deepEqual(released.choiceDisplayOrder,[0]);
    const releasedList=(await enabledDiscovery(req(student,"list_student"))).assignments.find(row=>row.taskId===stagedTaskId);
    assert.deepEqual(releasedList.multipleAnswerQuestions,[]);
    assert.deepEqual(releasedList.choiceDisplayOrder,[0]);
    await stagedRef.update({choiceResultsReleasedAt:null,opensAt:new Date(Date.now()-120000),dueAt:new Date(Date.now()-60000)});
    assert.deepEqual((await discover(enabledDiscovery)).assignment.multipleAnswerQuestions,[]);
   }finally{await stagedRef.update({opensAt:stagedWindow.opensAt,dueAt:stagedWindow.dueAt,lifecycle:"active",choiceResultsReleasedAt:null,choiceSettings:stagedWindow.choiceSettings});}
   await assert.rejects(wrongSchoolRespond(req(student,"get_draft",stagedInput)),{code:"not-found"});
   await assert.rejects(enabledRespond(req(outsider,"save_draft",stagedInput)),{code:"permission-denied"});
   await assert.rejects(enabledRespond(req(student,"save_draft",{...stagedInput,answers:[{questionId:"mq",optionIds:["x"]}]})),{code:"invalid-argument"});
   assert.equal((await enabledRespond(req(student,"get_draft",stagedInput))).revision,0);
   const firstDraft=await enabledRespond(req(student,"save_draft",{...stagedInput,answers:partialAnswers}));
   assert.equal(firstDraft.revision,1);
   await assert.rejects(enabledRespond(req(student,"save_draft",stagedInput)),{code:"failed-precondition"});
   const secondDraft=await enabledRespond(req(student,"save_draft",{...stagedInput,expectedRevision:1}));
   assert.equal(secondDraft.revision,2);
   const sameDraft=await enabledRespond(req(student,"save_draft",{...stagedInput,answers:[{questionId:"mq",optionIds:["a","b"]}],expectedRevision:2}));
   assert.equal(sameDraft.unchanged,true);
   assert.deepEqual((await enabledRespond(req(student,"get_draft",stagedInput))).payload,{answers:[{questionId:"mq",optionIds:["a","b"]}]});
   await assert.rejects(enabledRespond(req(student,"submit",{...stagedInput,expectedDraftRevision:1})),{code:"failed-precondition"});
   await multiLockRef.set({schoolId,offeringId,revision:1,sourceDigest:"multiple-test",submissionFreeze:{schoolId,offeringId,submissionId:"c".repeat(64),finalizationRevision:1,sourceDigest:"multiple-test",subjectAssignmentRevision:1,state:"locked"}});
   await assert.rejects(enabledRespond(req(student,"save_draft",{...stagedInput,answers:partialAnswers,expectedRevision:2})),{code:"failed-precondition"});
   await assert.rejects(enabledRespond(req(student,"submit",{...stagedInput,expectedDraftRevision:2})),{code:"failed-precondition"});
   assert.equal((await db.collection(p+"assessment_submissions").where("taskId","==",stagedTaskId).get()).size,0);
   assert.equal((await db.collection(p+"student_grades").where("taskId","==",stagedTaskId).get()).size,0);
   await multiLockRef.delete();
   const receipt=await enabledRespond(req(student,"submit",{...stagedInput,expectedDraftRevision:2}));
   assert.equal(receipt.version,1);
   const head=db.doc(p+"assessment_submissions/"+receipt.submissionId),version=await head.collection("versions").doc("1").get();
   assert.deepEqual(version.data().payload,{answers:[{questionId:"mq",optionIds:["a","b"]}]});
   assert.equal(version.data().submissionDigest,submissions.digestSubmission("multiple_answer",version.data().payload));
   assert.equal((await db.collection(p+"assessment_response_drafts").where("taskId","==",stagedTaskId).get()).size,0);
   const grades=await db.collection(p+"student_grades").where("taskId","==",stagedTaskId).get();
   assert.equal(grades.size,1);const checked=grades.docs[0].data();
   assert.equal(checked.awarded,3);assert.equal(checked.total,3);assert.equal(checked.status,"draft");
   assert.equal(checked.evidenceType,"multiple_answer");assert.equal(checked.submissionDigest,version.data().submissionDigest);
   const review={taskId:stagedTaskId,studentUid:student,submissionVersion:1,expectedGradeRevision:1};
   const selection=[{gradeId:grades.docs[0].id,revision:1}];
   await assert.rejects(grade(req(teacher,"get_draft",review)),{code:"permission-denied"});
   await assert.rejects(wrongSchoolGrade(req(teacher,"get_draft",review)),{code:"permission-denied"});
   await assert.rejects(enabledGrade(req(anotherTeacher,"get_draft",review)),{code:"permission-denied"});
   assert.equal((await enabledGrade(req(teacher,"get_draft",review))).grade.awarded,3);
   assert.equal((await enabledGrade(req(teacher,"list_task_results",{taskId:stagedTaskId}))).results[0].status,"draft");
   const teacherCatalog=await enabledDiscovery(req(teacher,"list_teacher"));
   const teacherTask=teacherCatalog.assessments.find(row=>row.taskId===stagedTaskId);
   assert.equal(teacherTask.multipleAnswerQuestions[0].selectionMode,"multiple");
   assert.equal(teacherTask.multipleAnswerQuestions[0].correctOptionIds,undefined);
   assert.equal((await assign(req(teacher,"list_teacher"))).assessments.some(row=>row.taskId===stagedTaskId),false);
   for(const [service,uid] of [[grade,teacher],[wrongSchoolGrade,teacher],[enabledGrade,anotherTeacher],[enabledGrade,student]])
    await assert.rejects(service(req(uid,"multiple_answer_summary",{taskId:stagedTaskId})));
   const analysis=await enabledGrade(req(teacher,"multiple_answer_summary",{taskId:stagedTaskId}));
   assert.equal(analysis.responses,1);
   assert.equal(analysis.mean,3);
   assert.equal(analysis.items[0].correct,1);
   assert.deepEqual(analysis.items[0].options.map(o=>o.count),[1,1,0]);
   assert.equal((await grades.docs[0].ref.get()).data().status,"draft");
   await assert.rejects(enabledGrade(req(teacher,"auto_check",review)),{code:"failed-precondition"});
   await assert.rejects(enabledGrade(req(teacher,"publish",review)),{code:"failed-precondition"});
   await assert.rejects(enabledGrade(req(teacher,"publish_task_drafts",{taskId:stagedTaskId,expectedGradeRevisions:selection})),{code:"failed-precondition"});
   assert.equal((await grade(req(student,"my_published"))).grades.some(row=>row.taskId===stagedTaskId),false);
   await stagedRef.update({lifecycle:"closed"});
   await assert.rejects(enabledGrade(req(teacher,"publish_task_drafts",{taskId:stagedTaskId})),{code:"invalid-argument"});
   await assert.rejects(enabledGrade(req(teacher,"publish",{...review,expectedGradeRevision:undefined})),{code:"invalid-argument"});
   const stale=await enabledGrade(req(teacher,"publish_task_drafts",{taskId:stagedTaskId,expectedGradeRevisions:[{gradeId:grades.docs[0].id,revision:2}]}));
   assert.equal(stale.published,0);assert.equal(stale.failed,1);
   await multiLockRef.set({schoolId,offeringId,revision:1,sourceDigest:"multiple-test",submissionFreeze:{schoolId,offeringId,submissionId:"c".repeat(64),finalizationRevision:1,sourceDigest:"multiple-test",subjectAssignmentRevision:1,state:"locked"}});
   await assert.rejects(enabledGrade(req(teacher,"publish",review)),{code:"failed-precondition"});
   const locked=await enabledGrade(req(teacher,"publish_task_drafts",{taskId:stagedTaskId,expectedGradeRevisions:selection}));
   assert.equal(locked.published,0);
   await multiLockRef.delete();
   await head.collection("versions").doc("1").update({payload:{answers:partialAnswers}});
   const tampered=await enabledGrade(req(teacher,"publish_task_drafts",{taskId:stagedTaskId,expectedGradeRevisions:selection}));
   assert.equal(tampered.published,0);
   await head.collection("versions").doc("1").update({payload:version.data().payload});
   const released=await enabledGrade(req(teacher,"publish_task_drafts",{taskId:stagedTaskId,expectedGradeRevisions:selection}));
   assert.equal(released.published,1);
   assert.ok((await stagedRef.get()).data().choiceResultsReleasedAt);
   assert.equal((await grade(req(student,"my_published"))).grades.find(row=>row.taskId===stagedTaskId).awarded,3);
   assert.equal((await enabledGrade(req(teacher,"publish_task_drafts",{taskId:stagedTaskId,expectedGradeRevisions:selection}))).alreadyPublished,1);
   assert.equal((await enabledRespond(req(student,"submit",{...stagedInput,expectedDraftRevision:2}))).alreadyExisted,true);
   await assert.rejects(enabledRespond(req(student,"submit",{...stagedInput,answers:partialAnswers,expectedDraftRevision:2})),{code:"failed-precondition"});
   assert.equal((await head.collection("versions").get()).size,1);
   assert.equal((await enabledRespond(req(teacher,"inspect",{taskId:stagedTaskId,submissionId:receipt.submissionId}))).submissionDigest,checked.submissionDigest);
   await assert.rejects(enabledRespond(req(teacher,"request_revision",{taskId:stagedTaskId,submissionId:receipt.submissionId})),{code:"failed-precondition"});
   await assert.rejects(grade(req(teacher,"get",{taskId:stagedTaskId})),{code:"permission-denied"});
   assert.equal((await grade(req(student,"my_published"))).grades.some(row=>row.taskId===stagedTaskId),true);
   // Coursework must not acquire a grade simply by submitting.
   await courseRef.set({...((await stagedRef.get()).data()),lifecycle:"active",assessmentType:"Activity",submissionPolicy:{version:1,mode:"coursework",integrity:"none"},choiceResultsReleasedAt:null,choiceResultsReleasedByUid:null});
   await courseKeyRef.set({schoolId,taskId:courseId,blueprintId:multiple.id,blueprintRevision:2,...stagedFreeze.privateContent});
   const courseInput={...stagedInput,taskId:courseId,answers:partialAnswers};
   const courseReceipt=await enabledRespond(req(student,"submit",courseInput));
   assert.equal(courseReceipt.version,1);
   const courseReview={taskId:courseId,studentUid:student,submissionVersion:1,expectedGradeRevision:0};
   assert.equal((await enabledGrade(req(teacher,"get_draft",courseReview))).grade,null);
   await assert.rejects(enabledGrade(req(teacher,"auto_check",{...courseReview,expectedGradeRevision:undefined})),{code:"invalid-argument"});
   await enabledGrade(req(teacher,"auto_check",courseReview));
   const zero=(await enabledGrade(req(teacher,"get_draft",courseReview))).grade;
   assert.equal(zero.awarded,0);assert.equal(zero.total,3);assert.equal(zero.status,"draft");
   await assert.rejects(enabledGrade(req(teacher,"publish",{...courseReview,expectedGradeRevision:1})),{code:"failed-precondition"});
   await courseRef.update({lifecycle:"closed"});
   const finalZero=await enabledGrade(req(teacher,"publish",{...courseReview,expectedGradeRevision:1}));
   assert.equal(finalZero.awarded,0);assert.equal(finalZero.status,"published");
   assert.equal((await grade(req(student,"my_published"))).grades.find(row=>row.taskId===courseId).awarded,0);
  }finally{
   // Isolate the synthetic fixture from the remainder of the lifecycle suite.
   for(const name of ["assessment_response_drafts","assessment_submissions","student_grades","submission_audit","grade_audit"]){
    for(const id of [stagedTaskId,courseId]){
     const rows=await db.collection(p+name).where("taskId","==",id).get();
     for(const row of rows.docs)await db.recursiveDelete(row.ref);
    }
   }
   await multiLockRef.delete();await stagedRef.delete();await stagedKeyRef.delete();await courseRef.delete();await courseKeyRef.delete();
  }
  const copyMatching=await create(req(teacher,"copy",{resourceId:matching.id}));
  const matchingCopy=(await db.doc(p+"assessment_blueprints/"+copyMatching.id).get()).data();
  assert.deepEqual(matchingCopy.matchingGroups,matchingDraft.matchingGroups);
  assert.equal(matchingCopy.visibility,"private");
  for(const submissionSource of ["matching","text","studio","github","link","multiple_choice","identification"]){
   await assert.rejects(assign(req(teacher,"deploy",{blueprintId:matching.id,offeringId,requestKey:"matching-"+submissionSource,submissionSource,opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()})));
  }
  assert.equal((await db.collection(p+"assessments").where("blueprintId","==",matching.id).get()).size,0);
  // Test-only preparation uses the actual offering, private key and deployment transaction.
  const prepareMatching=assessments.createSchoolAssessmentService({db,matchingPreparationEnabled:scope=>scope===schoolId});
  const prepareWrongSchool=assessments.createSchoolAssessmentService({db,matchingPreparationEnabled:scope=>scope===other});
  const matchingSettings={blueprintId:matching.id,expectedBlueprintRevision:2,offeringId,requestKey:"matching-canonical",submissionSource:"matching",opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()};
  await assert.rejects(assign(req(teacher,"deploy",{...matchingSettings,matchingPreparationEnabled:true})),{code:"invalid-argument"});
  await assert.rejects(prepareWrongSchool(req(teacher,"deploy",matchingSettings)),{code:"invalid-argument"});
  await assert.rejects(prepareMatching(req(student,"deploy",matchingSettings)),{code:"permission-denied"});
  await assert.rejects(prepareMatching(req(anotherTeacher,"deploy",matchingSettings)),{code:"permission-denied"});
  await assert.rejects(prepareMatching(req(teacher,"deploy",{...matchingSettings,expectedBlueprintRevision:undefined})),{code:"invalid-argument"});
  await assert.rejects(prepareMatching(req(teacher,"deploy",{...matchingSettings,expectedBlueprintRevision:1})),{code:"failed-precondition"});
  await assert.rejects(prepareMatching(req(teacher,"deploy",{...matchingSettings,submissionSource:"text"})),{code:"failed-precondition"});
  const matchingDeployment=await prepareMatching(req(teacher,"deploy",matchingSettings));
  const matchingTask=matchingDeployment.taskId;
  const matchingFrozen=(await db.doc(p+"assessments/"+matchingTask).get()).data();
  const matchingPrivate=(await db.doc(p+"assessment_private/"+matchingTask).get()).data();
  assert.equal(matchingFrozen.published,false);
  assert.equal(matchingFrozen.rubricMax,3);
  assert.equal(matchingFrozen.offeringId,offeringId);
  assert.equal(matchingFrozen.blueprintRevision,2);
  assert.equal(JSON.stringify(matchingFrozen).includes("correctOptionId"),false);
  assert.equal(JSON.stringify(matchingFrozen).includes("matchingKey"),false);
  assert.deepEqual(matchingPrivate.matchingKey,[{questionId:"p1",correctOptionId:"a"},{questionId:"p2",correctOptionId:"b"}]);
  assert.equal(matchingPrivate.schoolId,schoolId);
  assert.equal(matchingPrivate.blueprintRevision,2);
  assert.equal((await prepareMatching(req(teacher,"deploy",matchingSettings))).alreadyExisted,true);
  await assert.rejects(prepareMatching(req(teacher,"deploy",{...matchingSettings,expectedBlueprintRevision:1})),{code:"already-exists"});
  await assert.rejects(prepareMatching(req(teacher,"publish",{taskId:matchingTask,expectedRevision:1})),{code:"failed-precondition"});
  assert.equal((await prepareMatching(req(student,"student_task",{taskId:matchingTask}))).assignment,null);
  assert.equal((await db.doc(p+"assessments/"+matchingTask).get()).data().published,false);


  // School governance protects a fresh Studio exam opening without preventing
  // safe closure or a read-only retry of an already applied transition.
  const examId="governance-exam",examRef=db.doc(p+"assessments/"+examId),governanceRef=db.doc(p+"class_record_finalizations/"+offeringId);
  const lockedHead={schoolId,offeringId,revision:1,sourceDigest:"exam-evidence",submissionFreeze:{schoolId,offeringId,submissionId:"b".repeat(64),finalizationRevision:1,sourceDigest:"exam-evidence",subjectAssignmentRevision:1,state:"locked"}};
  await examRef.set({schoolId,offeringId,ownerUid:teacher,reviewerUid:teacher,title:"Studio governance fixture",submissionSource:"studio",manualOpenRequired:true,manualAccessState:"waiting",manualSessionEpoch:0,published:true,lifecycle:"active",revision:1,dueAt:new Date(Date.now()+600000)});
  await governanceRef.set(lockedHead);
  await assert.rejects(assign(req(teacher,"open_exam",{taskId:examId,expectedRevision:1})),{code:"failed-precondition"});
  assert.equal((await examRef.get()).data().revision,1);
  assert.equal((await db.doc(p+"studio_exam_session_events/opened_"+examId+"_1").get()).exists,false);
  await governanceRef.set({...lockedHead,submissionFreeze:{...lockedHead.submissionFreeze,state:"returned",returnDecisionRevision:2,returnedByPersonId:"reviewer"}});
  // Exact-table returns must carry the matching SIS computation and grade-set evidence.
  const returned=(await governanceRef.get()).data();
  const exactHead={...returned,gradeComputation:"exact_table_v1",computationEvidence:{digest:"computation",assignmentRevision:1,schemeId:"scheme",schemeRevision:2},exactAssignmentDigest:"assignment",exactGradeSetDigest:"grades"};
  const exactLock={...returned.submissionFreeze,computationEvidenceVersion:2,computationEvidenceDigest:"computation",exactAssignmentDigest:"assignment",exactGradeSetDigest:"grades",schemeId:"scheme",schemeRevision:2};
  for(const bad of [{...exactLock,computationEvidenceDigest:"stale"},{...exactLock,exactGradeSetDigest:"stale"},{...exactLock,schemeRevision:1}]){
    await governanceRef.set({...exactHead,submissionFreeze:bad});
    await assert.rejects(assign(req(teacher,"open_exam",{taskId:examId,expectedRevision:1})),{code:"data-loss"});
    assert.equal((await examRef.get()).data().revision,1);
    assert.equal((await db.doc(p+"studio_exam_session_events/opened_"+examId+"_1").get()).exists,false);
  }
  await governanceRef.set({...exactHead,submissionFreeze:exactLock});
  const opened=await assign(req(teacher,"open_exam",{taskId:examId,expectedRevision:1}));
  assert.equal(opened.manualAccessState,"open");
  await governanceRef.set({...lockedHead,officialRecording:{}});
  const replayOpen=await assign(req(teacher,"open_exam",{taskId:examId,expectedRevision:opened.revision}));
  assert.equal(replayOpen.alreadyCurrent,true);
  const examClosed=await assign(req(teacher,"close_exam",{taskId:examId,expectedRevision:opened.revision}));
  assert.equal(examClosed.manualAccessState,"closed");
  await governanceRef.delete();
  await examRef.delete();

  const resource=await create(req(teacher,"create",{blueprint:{title:"Objective quiz",assessmentType:"Quiz",defaultSubmissionSource:"multiple_choice",choiceSettings:{shuffleQuestions:true,shuffleChoices:true},multipleChoiceQuestions:[question,second,...extra]}}));
  const task=await assign(req(teacher,"deploy",{blueprintId:resource.id,offeringId,requestKey:"objective-request",submissionSource:"multiple_choice",opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()}));
  const taskId=task.taskId,taskRef=db.doc(p+"assessments/"+taskId);
  assert.equal((await assign(req(student,"student_task",{taskId}))).assignment,null);
  const published=await assign(req(teacher,"publish",{taskId,expectedRevision:1}));
  const visible=(await assign(req(student,"student_task",{taskId}))).assignment;
  assert.equal(visible.multipleChoiceQuestions.length,100);
  assert.deepEqual(visible.submissionPolicy,{version:1,mode:"single",integrity:"none"});
  assert.deepEqual(visible.multipleChoiceQuestions.find(q=>q.id==="q1").image,image);
  assert.equal(visible.multipleChoiceQuestions.find(q=>q.id==="q1").contentFormat,"formatted_v1");
  const frozenTask=(await taskRef.get()).data();
  assert.deepEqual(frozenTask.choiceSettings,{version:1,shuffleQuestions:true,shuffleChoices:true});
  assert.deepEqual(visible,(await assign(req(student,"student_task",{taskId}))).assignment);
  assert.notDeepEqual(visible.multipleChoiceQuestions.map(q=>q.id),frozenTask.multipleChoiceQuestions.map(q=>q.id));
  assert.deepEqual(visible.choiceDisplayOrder.map(i=>frozenTask.multipleChoiceQuestions[i].id),visible.multipleChoiceQuestions.map(q=>q.id));
  const summary=await assign(req(student,"list_student",{includeChoiceQuestions:false}));
  const card=summary.assignments.find(item=>item.taskId===taskId);
  assert.equal(card.choiceQuestionCount,100);assert.deepEqual(card.multipleChoiceQuestions,[]);
  assert.equal(JSON.stringify(visible).includes("correctOptionId"),false);
  assert.equal(JSON.stringify((await taskRef.get()).data()).includes("correctOptionId"),false);
  assert.equal((await assign(req(outsider,"student_task",{taskId}))).assignment,null);
  await assert.rejects(assign(req(student,"get_private",{taskId})),{code:"permission-denied"});
  await assert.rejects(respond(req(student,"my_status",{taskId},other)),{code:"permission-denied"});
  await assert.rejects(respond(req(outsider,"submit",{taskId,answers:[],expectedDraftRevision:0})),{code:"permission-denied"});
  // Editing the original blueprint cannot silently change an issued answer key.
  await assert.rejects(create(req(teacher,"update",{resourceId:resource.id,expectedRevision:1,blueprint:{title:"Old editor",defaultSubmissionSource:"multiple_choice",multipleChoiceQuestions:[second]}})),{code:"failed-precondition"});
  await create(req(teacher,"update",{resourceId:resource.id,expectedRevision:1,blueprint:{choiceContentVersion:1,title:"Objective quiz edited",defaultSubmissionSource:"multiple_choice",choiceSettings:{shuffleQuestions:false,shuffleChoices:false},multipleChoiceQuestions:[{...question,correctOptionId:"b"},second,...extra]}}));
  assert.deepEqual((await assign(req(student,"student_task",{taskId}))).assignment.multipleChoiceQuestions,visible.multipleChoiceQuestions);
  assert.deepEqual(card.choiceDisplayOrder,visible.choiceDisplayOrder);
  assert.equal(JSON.stringify(card).includes(image.base64),false);
  const answers=visible.multipleChoiceQuestions.filter(q=>q.id!=="q2").map(q=>({questionId:q.id,optionId:"a"}));
  // A stale editor omitting the new setting must not silently reset it.
  await create(req(teacher,"update",{resourceId:resource.id,expectedRevision:2,blueprint:{choiceContentVersion:1,title:"Enable choice shuffle",defaultSubmissionSource:"multiple_choice",choiceSettings:{shuffleChoices:true},multipleChoiceQuestions:[question,second,...extra]}}));
  await create(req(teacher,"update",{resourceId:resource.id,expectedRevision:3,blueprint:{choiceContentVersion:1,title:"Preserve shuffle settings on edit",defaultSubmissionSource:"multiple_choice",multipleChoiceQuestions:[question,second,...extra]}}));
  assert.deepEqual((await db.doc(p+"assessment_blueprints/"+resource.id).get()).data().choiceSettings,{version:1,shuffleQuestions:false,shuffleChoices:true});
  const draft=await respond(req(student,"save_draft",{taskId,answers,expectedRevision:0,submissionVersion:0}));
  assert.equal(draft.revision,1);
  await assert.rejects(respond(req(student,"submit",{taskId,answers:[],expectedDraftRevision:0})),{code:"failed-precondition"});
  await assert.rejects(respond(req(student,"submit",{taskId,answers:[{questionId:"q1",optionId:"invalid"}],expectedDraftRevision:1})),{code:"invalid-argument"});
  const receipt=await respond(req(student,"submit",{taskId,answers,expectedDraftRevision:1}));
  assert.equal(receipt.version,1);
  assert.equal((await respond(req(student,"my_status",{taskId}))).submitted,true);
  await assert.rejects(respond(req(student,"submit",{taskId,answers:[],expectedDraftRevision:0,expectedSubmissionVersion:1})),{code:"failed-precondition"});
  await assert.rejects(grade(req(student,"auto_check",{taskId,studentUid:student,submissionVersion:1})),{code:"permission-denied"});
  // Single-attempt objective responses create their private grade atomically.
  const checked=(await grade(req(teacher,"get_draft",{taskId,studentUid:student}))).grade;
  assert.equal(checked.awarded,101);assert.equal(checked.total,103);assert.equal(checked.status,"draft");assert.equal(checked.draftSource,"auto_checker");
  assert.equal((await grade(req(student,"my_published"))).grades.length,0);
  await assert.rejects(grade(req(teacher,"auto_check",{taskId,studentUid:student,submissionVersion:1})),{code:"failed-precondition"});
  await assert.rejects(grade(req(teacher,"publish",{taskId,studentUid:student,expectedGradeRevision:1})),{code:"failed-precondition"});
  await assert.rejects(grade(req(teacher,"publish_task_drafts",{taskId})),{code:"failed-precondition"});
  const closed=await assign(req(teacher,"close",{taskId,expectedRevision:published.revision,reason:"Completed class submission window"}));
  const release=await grade(req(teacher,"publish_task_drafts",{taskId}));
  assert.equal(release.published,1);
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
  // Identification is private preparation only until coordinated release.
  const idDraft={title:"Identification preparation",assessmentType:"Quiz",defaultSubmissionSource:"identification",identificationDraftVersion:1,identificationQuestions:[{id:"id1",prompt:"What does HTML stand for?",points:2,acceptedAnswers:["HyperText Markup Language"]},{id:"id2",prompt:"What does CSS stand for?",points:1,acceptedAnswers:["Cascading Style Sheets"]}]};
  const prepared=await create(req(teacher,"create",{blueprint:idDraft,requestKey:"id-private-retry"}));
  const recovered=await create(req(teacher,"create",{blueprint:idDraft,requestKey:"id-private-retry"}));
  assert.equal(recovered.id,prepared.id);assert.equal(recovered.alreadyExisted,true);
  await assert.rejects(create(req(teacher,"create",{blueprint:{...idDraft,title:"Changed after lost receipt"},requestKey:"id-private-retry"})),{code:"failed-precondition"});
  const record=(await db.doc(p+"assessment_blueprints/"+prepared.id).get()).data();
  assert.equal(record.defaultSubmissionSource,"identification");
  assert.deepEqual(record.rubric,[{name:"Question 1",points:2},{name:"Question 2",points:1}]);
  await assert.rejects(create(req(teacher,"update",{resourceId:prepared.id,expectedRevision:1,blueprint:{...idDraft,identificationDraftVersion:0}})),{code:"failed-precondition"});
  await assert.rejects(create(req(teacher,"update",{resourceId:prepared.id,expectedRevision:1,blueprint:{title:"Wrong format",defaultSubmissionSource:"text",rubric:[{name:"Work",points:2}]}})),{code:"failed-precondition"});
  for(const source of ["identification","text"]){
    await assert.rejects(assign(req(teacher,"deploy",{blueprintId:prepared.id,offeringId,requestKey:"id-draft-"+source,submissionSource:source,opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()})),{code:source==="identification"?"invalid-argument":"failed-precondition"});
  }
  // Exercise real deployment, not a hand-written task fixture. Only this local
  // emulator service instance has the server-side gate enabled.
  const assignIdentification=assessments.createSchoolAssessmentService({db,identificationDeploymentEnabled:scope=>scope===schoolId});
  const assignOtherSchoolOnly=assessments.createSchoolAssessmentService({db,identificationDeploymentEnabled:scope=>scope===other});
  assert.equal((await assign(req(teacher,"list_teacher"))).identificationDeploymentVersion,0);
  assert.equal((await assignOtherSchoolOnly(req(teacher,"list_teacher"))).identificationDeploymentVersion,0);
  assert.equal((await assignIdentification(req(teacher,"list_teacher"))).identificationDeploymentVersion,1);
  await assert.rejects(assignIdentification(req(student,"list_teacher")),{code:"permission-denied"});
  const idSettings={blueprintId:prepared.id,expectedBlueprintRevision:1,offeringId,requestKey:"id-real-deployment",submissionSource:"identification",opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()};
  await assert.rejects(assign(req(teacher,"deploy",{...idSettings,identificationDeploymentEnabled:true})),{code:"invalid-argument"});
  await assert.rejects(assignIdentification(req(student,"deploy",idSettings)),{code:"permission-denied"});
  await assert.rejects(assignIdentification(req(teacher,"deploy",{...idSettings,submissionSource:"text"})),{code:"failed-precondition"});
  await assert.rejects(assignIdentification(req(teacher,"deploy",{...idSettings,blueprintId:resource.id})),{code:"failed-precondition"});
  await assert.rejects(assignIdentification(req(teacher,"deploy",{...idSettings,expectedBlueprintRevision:2})),{code:"failed-precondition"});
  const idDeployment=await assignIdentification(req(teacher,"deploy",idSettings));
  const idTask=idDeployment.taskId,idTaskRef=db.doc(p+"assessments/"+idTask);
  const idDeploymentRetry=await assignIdentification(req(teacher,"deploy",idSettings));
  assert.equal(idDeploymentRetry.taskId,idTask);assert.equal(idDeploymentRetry.alreadyExisted,true);
  await assert.rejects(assignIdentification(req(teacher,"deploy",{...idSettings,expectedBlueprintRevision:2})),{code:"already-exists"});
  const idFrozen=(await idTaskRef.get()).data();
  assert.equal(idFrozen.published,false);assert.equal(idFrozen.rubricMax,3);
  assert.deepEqual(idFrozen.rubric,record.rubric);
  assert.equal(JSON.stringify(idFrozen).includes("acceptedAnswers"),false);
  assert.equal(JSON.stringify(idFrozen).includes("HyperText Markup Language"),false);
  const initialIdKey=(await db.doc(p+"assessment_private/"+idTask).get()).data();
  assert.deepEqual(initialIdKey.identificationKey[0].acceptedAnswers,["HyperText Markup Language"]);
  assert.equal(initialIdKey.blueprintRevision,1);
  assert.equal((await assign(req(student,"student_task",{taskId:idTask}))).assignment,null);
  await assert.rejects(assign(req(teacher,"publish",{taskId:idTask,expectedRevision:1})),{code:"failed-precondition"});
  const idPublished=await assignIdentification(req(teacher,"publish",{taskId:idTask,expectedRevision:1}));
  const idVisible=(await assign(req(student,"student_task",{taskId:idTask}))).assignment;
  assert.equal(idVisible.identificationQuestions.length,2);
  assert.equal(JSON.stringify(idVisible).includes("acceptedAnswers"),false);
  assert.deepEqual((await assign(req(student,"list_student",{includeChoiceQuestions:false}))).assignments.find(row=>row.taskId===idTask).identificationQuestions,[]);
  assert.equal((await assign(req(outsider,"student_task",{taskId:idTask}))).assignment,null);
  const otherAnswer=[{questionId:"id1",text:"  Hyper Text Markup Language  "},{questionId:"id2",text:"Cascading Stylesheets"}];
  const idSaved=await respond(req(student,"save_draft",{taskId:idTask,answers:otherAnswer,expectedRevision:0,submissionVersion:0}));
  assert.deepEqual((await respond(req(student,"get_draft",{taskId:idTask}))).payload.answers,otherAnswer);
  await assert.rejects(respond(req(student,"submit",{taskId:idTask,answers:otherAnswer,expectedDraftRevision:0})),{code:"failed-precondition"});
  const idReceipt=await respond(req(student,"submit",{taskId:idTask,answers:otherAnswer,expectedDraftRevision:idSaved.revision,expectedSubmissionVersion:0}));
  assert.equal(idReceipt.version,1);
  const idGrade=(await grade(req(teacher,"get_draft",{taskId:idTask,studentUid:student}))).grade;
  assert.equal(idGrade.awarded,0);assert.equal(idGrade.draftSource,"auto_checker");
  await assert.rejects(grade(req(student,"identification_review",{taskId:idTask})),{code:"permission-denied"});
  await assert.rejects(grade(req(teacher,"publish_task_drafts",{taskId:idTask})),{code:"failed-precondition"});
  const grouped=await grade(req(teacher,"identification_review",{taskId:idTask}));
  assert.equal(grouped.responses,1);
  assert.deepEqual(grouped.items[0].unmatched[0].variants,[{text:otherAnswer[0].text,count:1}]);
  const impact=await grade(req(teacher,"identification_preview",{taskId:idTask,selections:[{questionId:"id1",value:grouped.items[0].unmatched[0].value}]}));
  assert.equal(impact.affectedResponses,1);assert.equal(impact.pointsAdded,2);assert.equal(impact.previewOnly,true);
  assert.equal((await grade(req(teacher,"get_draft",{taskId:idTask,studentUid:student}))).grade.awarded,0);
  assert.deepEqual((await db.doc(p+"assessment_private/"+idTask).get()).data().identificationKey[0].acceptedAnswers,["HyperText Markup Language"]);
  const selections=[{questionId:"id1",value:grouped.items[0].unmatched[0].value}];
  assert.equal(impact.approvalAllowed,false);
  await assert.rejects(grade(req(teacher,"identification_accept",{taskId:idTask,selections,previewToken:impact.previewToken})),{code:"failed-precondition"});
  await assign(req(teacher,"close",{taskId:idTask,expectedRevision:idPublished.revision,reason:"End identification review window"}));
  await assert.rejects(grade(req(teacher,"identification_accept",{taskId:idTask,selections,previewToken:impact.previewToken})),{code:"failed-precondition"});
  const ready=await grade(req(teacher,"identification_preview",{taskId:idTask,selections}));
  assert.equal(ready.approvalAllowed,true);assert.equal(ready.eligibleDrafts,1);assert.equal(ready.eligiblePointsAdded,2);
  await assert.rejects(grade(req(student,"identification_accept",{taskId:idTask,selections,previewToken:ready.previewToken})),{code:"permission-denied"});
  const freezeRef=db.doc(p+"class_record_finalizations/"+offeringId);
  // Emulate the exact authoritative head created by the governance workflow.
  const freezeId="a".repeat(64),freeze={schoolId,offeringId,revision:1,sourceDigest:"source-digest",
    submissionFreeze:{schoolId,offeringId,submissionId:freezeId,finalizationRevision:1,sourceDigest:"source-digest",subjectAssignmentRevision:1,state:"locked"}};
  await freezeRef.set(freeze);
  const lockedPreview=await grade(req(teacher,"identification_preview",{taskId:idTask,selections}));
  assert.equal(lockedPreview.approvalAllowed,false);assert.equal(lockedPreview.governanceBlocked,true);
  await assert.rejects(grade(req(teacher,"identification_accept",{taskId:idTask,selections,previewToken:ready.previewToken})),{code:"failed-precondition"});
  assert.equal((await grade(req(teacher,"get_draft",{taskId:idTask,studentUid:student}))).grade.awarded,0);
  assert.deepEqual((await db.doc(p+"assessment_private/"+idTask).get()).data().identificationKey[0].acceptedAnswers,["HyperText Markup Language"]);
  const blockedPublish=await grade(req(teacher,"publish_task_drafts",{taskId:idTask}));
  assert.equal(blockedPublish.published,0);assert.equal(blockedPublish.failed,1);
  const lockedRetry=await respond(req(student,"submit",{taskId:idTask,answers:otherAnswer,expectedDraftRevision:idSaved.revision}));
  assert.equal(lockedRetry.alreadyExisted,true);
  await freezeRef.delete();
  const accepted=await grade(req(teacher,"identification_accept",{taskId:idTask,selections,previewToken:ready.previewToken}));
  assert.equal(accepted.keyRevision,2);assert.equal(accepted.recalculatedDrafts,1);assert.equal(accepted.pointsAdded,2);
  const privateRef=db.doc(p+"assessment_private/"+idTask);
  assert.deepEqual((await privateRef.collection("identification_key_revisions").doc("1").get()).data().identificationKey[0].acceptedAnswers,["HyperText Markup Language"]);
  assert.equal((await privateRef.collection("identification_key_revisions").doc("2").get()).data().identificationKey[0].acceptedAnswers.length,2);
  const recalculated=(await grade(req(teacher,"get_draft",{taskId:idTask,studentUid:student}))).grade;
  assert.equal(recalculated.awarded,2);assert.equal(recalculated.revision,2);assert.equal(recalculated.status,"draft");
  const ledgerRows=await db.collection(p+"student_grades").where("taskId","==",idTask).get();
  assert.equal(ledgerRows.size,1);
  assert.equal((await ledgerRows.docs[0].ref.collection("revisions").doc("1").get()).data().awarded,0);
  assert.equal((await ledgerRows.docs[0].ref.collection("revisions").doc("2").get()).data().action,"identification_grade_recalculated");
  assert.equal((await grade(req(teacher,"identification_review",{taskId:idTask}))).items[0].unmatched.length,0);
  await freezeRef.set({...freeze,officialRecording:{}});
  const replay=await grade(req(teacher,"identification_accept",{taskId:idTask,selections,previewToken:ready.previewToken}));
  await freezeRef.delete();
  assert.equal(replay.alreadyAccepted,true);assert.equal(replay.keyRevision,2);
  assert.equal((await privateRef.collection("identification_key_revisions").get()).size,2);
  assert.equal((await ledgerRows.docs[0].ref.collection("revisions").get()).size,2);
  // Corrupt or missing accepted-key history must not create another revision.
  const secondSelection=[{questionId:"id2",value:grouped.items[1].unmatched[0].value}];
  const secondPreview=await grade(req(teacher,"identification_preview",{taskId:idTask,selections:secondSelection}));
  assert.equal(secondPreview.approvalAllowed,true);
  const historyRef=privateRef.collection("identification_key_revisions").doc("2");
  const correctHistory=(await historyRef.get()).data();
  for(const invalid of [{...correctHistory,schoolId:"foreign-school"},{...correctHistory,revision:3},null]){
   if(invalid)await historyRef.set(invalid);else await historyRef.delete();
   await assert.rejects(grade(req(teacher,"identification_accept",{taskId:idTask,selections:secondSelection,previewToken:secondPreview.previewToken})),{code:"failed-precondition"});
   assert.equal((await privateRef.get()).data().identificationKeyRevision,2);
   assert.equal((await privateRef.collection("identification_key_revisions").doc("3").get()).exists,false);
   assert.equal((await ledgerRows.docs[0].ref.get()).data().awarded,2);
   assert.equal((await ledgerRows.docs[0].ref.collection("revisions").get()).size,2);
  }
  await historyRef.set(correctHistory);
  const selectedGradeId=ledgerRows.docs[0].id;
  const stalePublish=await grade(req(teacher,"publish_task_drafts",{taskId:idTask,expectedGradeRevisions:[{gradeId:selectedGradeId,revision:1}]}));
  assert.equal(stalePublish.published,0);assert.equal(stalePublish.failed,1);
  assert.equal((await grade(req(teacher,"get_draft",{taskId:idTask,studentUid:student}))).grade.status,"draft");
  const display=await grade(req(teacher,"list_task_results",{taskId:idTask}));
  assert.equal(display.bulkPublicationRevisionVersion,1);
  const selection=[{gradeId:selectedGradeId,revision:2}];
  await assert.rejects(grade(req(teacher,"publish_task_drafts",{taskId:idTask,expectedGradeRevisions:[...selection,...selection]})),{code:"invalid-argument"});
  const selectedPublish=await grade(req(teacher,"publish_task_drafts",{taskId:idTask,expectedGradeRevisions:selection}));
  assert.equal(selectedPublish.published,1);assert.equal(selectedPublish.failed,0);
  const retryPublication=await grade(req(teacher,"publish_task_drafts",{taskId:idTask,expectedGradeRevisions:selection}));
  assert.equal(retryPublication.published,0);assert.equal(retryPublication.alreadyPublished,1);
  assert.equal((await ledgerRows.docs[0].ref.collection("revisions").get()).size,3);
  const finalSelection=[{questionId:"id2",value:grouped.items[1].unmatched[0].value}];
  const releasedPreview=await grade(req(teacher,"identification_preview",{taskId:idTask,selections:finalSelection}));
  assert.equal(releasedPreview.approvalAllowed,false);
  await assert.rejects(grade(req(teacher,"identification_accept",{taskId:idTask,selections:finalSelection,previewToken:releasedPreview.previewToken})),{code:"failed-precondition"});
  assert.equal((await grade(req(teacher,"get_draft",{taskId:idTask,studentUid:student}))).grade.awarded,2);
  const idRetry=await respond(req(student,"submit",{taskId:idTask,answers:otherAnswer,expectedDraftRevision:idSaved.revision}));
  assert.equal(idRetry.alreadyExisted,true);
  assert.equal((await db.collection(p+"assessment_submissions/"+idReceipt.submissionId+"/versions").get()).size,1);
  const idVersionRef=db.doc(p+"assessment_submissions/"+idReceipt.submissionId+"/versions/1");
  const idSavedVersion=(await idVersionRef.get()).data();
  await idVersionRef.set({...idSavedVersion,payload:{answers:[]}});
  await assert.rejects(respond(req(student,"submit",{taskId:idTask,answers:otherAnswer,expectedDraftRevision:idSaved.revision})),{code:"data-loss"});
  await idVersionRef.delete();
  await assert.rejects(respond(req(student,"submit",{taskId:idTask,answers:otherAnswer,expectedDraftRevision:idSaved.revision})),{code:"data-loss"});
  await idVersionRef.set(idSavedVersion);
  await freezeRef.set({...freeze,officialRecording:{}});
  assert.equal((await respond(req(student,"submit",{taskId:idTask,answers:otherAnswer,expectedDraftRevision:idSaved.revision}))).alreadyExisted,true);
  await freezeRef.delete();
  // New coursework uses the same canonical response head and immutable versions.
  const coursework=await create(req(teacher,"create",{blueprint:{title:"Practice quiz format",assessmentType:"Formative",defaultSubmissionSource:"multiple_choice",multipleChoiceQuestions:[second]}}));
  const practice=await assign(req(teacher,"deploy",{blueprintId:coursework.id,offeringId,requestKey:"practice-request",submissionSource:"multiple_choice",opensAt:new Date(Date.now()-60000).toISOString(),dueAt:new Date(Date.now()+600000).toISOString()}));
  const practiceId=practice.taskId;
  await assign(req(teacher,"publish",{taskId:practiceId,expectedRevision:1}));
  const submitPractice=(answers,expectedSubmissionVersion,expectedDraftRevision=0)=>respond(req(student,"submit",{taskId:practiceId,answers,expectedSubmissionVersion,expectedDraftRevision}));
  const first=await submitPractice([{questionId:"q2",optionId:"a"}],0);
  assert.equal(first.version,1);
  assert.equal((await respond(req(student,"my_status",{taskId:practiceId}))).canResubmit,true);
  const nextDraft=await respond(req(student,"get_draft",{taskId:practiceId}));
  assert.equal(nextDraft.submissionVersion,1);
  assert.equal(nextDraft.submitted,false);
  await assert.rejects(submitPractice([{questionId:"q2",optionId:"b"}],0),{code:"failed-precondition"});
  const improved=await submitPractice([{questionId:"q2",optionId:"b"}],1);
  assert.equal(improved.submissionId,first.submissionId);
  assert.equal(improved.version,2);
  assert.equal((await submitPractice([{questionId:"q2",optionId:"b"}],1)).alreadyExisted,true);
  assert.equal((await db.collection(p+"assessment_submissions/"+first.submissionId+"/versions").get()).size,2);
  await assert.rejects(grade(req(teacher,"auto_check",{taskId:practiceId,studentUid:student,submissionVersion:1,expectedGradeRevision:0})),{code:"failed-precondition"});
  await grade(req(teacher,"auto_check",{taskId:practiceId,studentUid:student,submissionVersion:2,expectedGradeRevision:0}));
  assert.equal((await grade(req(teacher,"get_draft",{taskId:practiceId,studentUid:student}))).grade.awarded,2);
  assert.equal((await respond(req(student,"my_status",{taskId:practiceId}))).canResubmit,false);
  await assert.rejects(submitPractice([{questionId:"q2",optionId:"a"}],2),{code:"failed-precondition"});
  // Matching lifecycle is available only in the explicitly injected emulator instance.
  const matchingLifecycle=assessments.createSchoolAssessmentService({db,matchingPreparationEnabled:scope=>scope===schoolId,matchingLifecycleEnabled:scope=>scope===schoolId});
  await assert.rejects(assign(req(teacher,"publish",{taskId:matchingTask,expectedRevision:1,matchingLifecycleEnabled:true})),{code:"failed-precondition"});
  assert.equal((await assign(req(teacher,"list_teacher"))).matchingDeploymentVersion,0);
  assert.equal((await prepareMatching(req(teacher,"list_teacher"))).matchingDeploymentVersion,0);
  assert.equal((await matchingLifecycle(req(teacher,"list_teacher"))).matchingDeploymentVersion,1);
  await assert.rejects(matchingLifecycle(req(student,"list_teacher")),{code:"permission-denied"});
  const matchingTeacherTask=(await matchingLifecycle(req(teacher,"list_teacher"))).assessments.find(x=>x.taskId===matchingTask);
  assert.equal(matchingTeacherTask.matchingGroups[0].pairs.length,2);
  assert.equal(JSON.stringify(matchingTeacherTask).includes("correctOptionId"),false);
  const matchingPublished=await matchingLifecycle(req(teacher,"publish",{taskId:matchingTask,expectedRevision:1}));
  const matchingVisible=(await assign(req(student,"student_task",{taskId:matchingTask}))).assignment;
  assert.equal(matchingVisible.matchingQuestionCount,2);
  assert.equal(matchingVisible.matchingGroups.length,1);
  assert.equal(JSON.stringify(matchingVisible).includes("correctOptionId"),false);
  assert.deepEqual(matchingVisible,(await assign(req(student,"student_task",{taskId:matchingTask}))).assignment);
  assert.deepEqual((await assign(req(student,"list_student"))).assignments.find(x=>x.taskId===matchingTask).matchingGroups,[]);
  assert.equal((await assign(req(outsider,"student_task",{taskId:matchingTask}))).assignment,null);
  const matchingAnswers=[{questionId:"p1",optionId:"a"},{questionId:"p2",optionId:"b"}];
  const matchingDraftReceipt=await respond(req(student,"save_draft",{taskId:matchingTask,answers:matchingAnswers,expectedRevision:0,submissionVersion:0}));
  assert.equal(matchingDraftReceipt.revision,1);
  assert.deepEqual((await respond(req(student,"get_draft",{taskId:matchingTask}))).payload.answers,matchingAnswers);
  await assert.rejects(respond(req(outsider,"get_draft",{taskId:matchingTask})),{code:"permission-denied"});
  await assert.rejects(respond(req(student,"save_draft",{taskId:matchingTask,answers:[matchingAnswers[0]],expectedRevision:0,submissionVersion:0})),{code:"failed-precondition"});
  await assert.rejects(respond(req(student,"submit",{taskId:matchingTask,answers:[{questionId:"p1",optionId:"a"},{questionId:"p2",optionId:"a"}],expectedDraftRevision:1})),{code:"invalid-argument"});
  await assert.rejects(respond(req(student,"submit",{taskId:matchingTask,answers:matchingAnswers,expectedDraftRevision:0})),{code:"failed-precondition"});
  await freezeRef.set(freeze);
  await assert.rejects(respond(req(student,"submit",{taskId:matchingTask,answers:matchingAnswers,expectedDraftRevision:1})),{code:"failed-precondition"});
  assert.equal((await respond(req(student,"get_draft",{taskId:matchingTask}))).revision,1);
  await freezeRef.delete();
  const matchingReceipt=await respond(req(student,"submit",{taskId:matchingTask,answers:matchingAnswers,expectedDraftRevision:1}));
  assert.equal(matchingReceipt.version,1);
  assert.equal((await respond(req(student,"my_status",{taskId:matchingTask}))).submitted,true);
  const matchingGrade=(await grade(req(teacher,"get_draft",{taskId:matchingTask,studentUid:student}))).grade;
  assert.equal(matchingGrade.awarded,3);assert.equal(matchingGrade.total,3);assert.equal(matchingGrade.status,"draft");
  assert.equal(matchingGrade.draftSource,"auto_checker");
  assert.equal((await grade(req(student,"my_published"))).grades.some(x=>x.taskId===matchingTask),false);
  await assert.rejects(grade(req(student,"matching_summary",{taskId:matchingTask})),{code:"permission-denied"});
  await assert.rejects(grade(req(anotherTeacher,"matching_summary",{taskId:matchingTask})),{code:"permission-denied"});
  const matchingSummary=await grade(req(teacher,"matching_summary",{taskId:matchingTask}));
  assert.equal(matchingSummary.responses,1);assert.equal(matchingSummary.mean,3);
  assert.equal(matchingSummary.items[0].groupId,"group");
  await assert.rejects(grade(req(teacher,"publish_task_drafts",{taskId:matchingTask})),{code:"failed-precondition"});
  await matchingLifecycle(req(teacher,"close",{taskId:matchingTask,expectedRevision:matchingPublished.revision,reason:"Matching window completed"}));
  assert.equal((await grade(req(teacher,"publish_task_drafts",{taskId:matchingTask}))).published,1);
  assert.equal((await grade(req(student,"my_published"))).grades.find(x=>x.taskId===matchingTask).awarded,3);
  assert.equal((await respond(req(student,"submit",{taskId:matchingTask,answers:[...matchingAnswers].reverse(),expectedDraftRevision:1}))).alreadyExisted,true);
  assert.equal((await db.collection(p+"assessment_submissions/"+matchingReceipt.submissionId+"/versions").get()).size,1);
  // A receipt is proof of the immutable version, even after results release.
  const matchingVersionRef=db.doc(p+"assessment_submissions/"+matchingReceipt.submissionId+"/versions/1");
  const matchingSavedVersion=(await matchingVersionRef.get()).data();
  await matchingVersionRef.set({...matchingSavedVersion,payload:{answers:[]}});
  await assert.rejects(respond(req(student,"submit",{taskId:matchingTask,answers:matchingAnswers,expectedDraftRevision:1})),{code:"data-loss"});
  await matchingVersionRef.delete();
  await assert.rejects(respond(req(student,"submit",{taskId:matchingTask,answers:matchingAnswers,expectedDraftRevision:1})),{code:"data-loss"});
  await matchingVersionRef.set(matchingSavedVersion);
  await freezeRef.set({...freeze,officialRecording:{}});
  const matchingLockedReplay=await respond(req(student,"submit",{taskId:matchingTask,answers:matchingAnswers,expectedDraftRevision:1}));
  assert.equal(matchingLockedReplay.alreadyExisted,true);assert.equal(matchingLockedReplay.version,1);
  await freezeRef.delete();
  assert.equal((await db.collection(p+"assessment_submissions/"+matchingReceipt.submissionId+"/versions").get()).size,1);
  const matchingLedger=await db.collection(p+"student_grades").where("taskId","==",matchingTask).get();
  assert.equal(matchingLedger.size,1);
  const matchingRecord=matchingLedger.docs[0].data();
  assert.equal(matchingRecord.personId,personId);assert.equal(matchingRecord.offeringId,offeringId);
  const {projectPublishedSchoolGrades,linkedAssessmentScore}=publishedScores;
  const matchingScope={schoolId,offeringId,taskIds:new Set([matchingTask]),personIds:new Set([personId])};
  const matchingProjection=projectPublishedSchoolGrades([matchingRecord],matchingScope);
  assert.equal(matchingProjection.length,1);assert.equal(linkedAssessmentScore(matchingProjection[0],3),3);
  assert.equal(projectPublishedSchoolGrades([{...matchingRecord,status:"draft"}],matchingScope).length,0);
  assert.equal(projectPublishedSchoolGrades([matchingRecord,{...matchingRecord,revision:matchingRecord.revision+1}],matchingScope).length,0);

 }finally{await deleteApp(app);}
});
