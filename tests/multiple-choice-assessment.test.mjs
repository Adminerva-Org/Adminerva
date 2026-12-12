import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {draftPayload,sameDraftPayload,assessmentDraftKey} from "../js/student/assessment-draft-recovery.mjs";
const require=createRequire(import.meta.url);
const {normalizeChoiceSettings,choicePresentation,normalizeQuestions,freezeQuestions,normalizeAnswers,scoreAnswers,choiceReleaseAllowed,assertChoiceRelease,assertChoiceAuthoringCapacity,assertChoiceGradeCapacity}=require("../functions/multiple-choice-assessment.js");
const {normalizePayload,digestSubmission}=require("../functions/school-assessment-submissions.js");
const {reusableContent}=require("../functions/teacher-blueprints.js");
const input=[
 {id:"q1",prompt:"First question?",points:2,options:[{id:"a",text:"First"},{id:"b",text:"Second"}],correctOptionId:"a"},
 {id:"q2",prompt:"Second question?",points:3,options:[{id:"a",text:"First"},{id:"b",text:"Second"}],correctOptionId:"b"}
];
test("freezes public questions separately from answer keys and derives exact rubric",()=>{
 const {questions,key,rubric}=freezeQuestions(input);
 assert.equal(JSON.stringify(questions).includes("correctOptionId"),false);
 assert.deepEqual(key,[{questionId:"q1",correctOptionId:"a"},{questionId:"q2",correctOptionId:"b"}]);
 assert.deepEqual(rubric,[{name:"Question 1",points:2},{name:"Question 2",points:3}]);
 const blueprint=reusableContent({title:"Quiz",defaultSubmissionSource:"multiple_choice",multipleChoiceQuestions:input});
 assert.deepEqual(blueprint.rubric,rubric);
 assert.throws(()=>reusableContent({title:"Quiz",defaultSubmissionSource:"multiple_choice",multipleChoiceQuestions:input,personalization:{enabled:true}}));
});
test("canonical answer order and digest are stable; rejects duplicate or unknown responses",()=>{
 const {questions}=freezeQuestions(input);
 const answers=[{questionId:"q2",optionId:"a"},{questionId:"q1",optionId:"a"}];
 const normalized=normalizeAnswers(questions,answers);
 assert.deepEqual(normalized,answers.slice().reverse());
 assert.equal(digestSubmission("multiple_choice",normalizePayload("multiple_choice",{answers},questions)),
   digestSubmission("multiple_choice",normalizePayload("multiple_choice",{answers:normalized},questions)));
 assert.throws(()=>normalizeAnswers(questions,[answers[0],answers[0]]));
 assert.throws(()=>normalizeAnswers(questions,[{questionId:"q1",optionId:"other"}]));
 assert.throws(()=>normalizeAnswers(questions,[{questionId:"other",optionId:"a"}]));
});
test("scores correct, wrong and unanswered responses without returning the key",()=>{
 const {questions,key,rubric}=freezeQuestions(input);
 assert.deepEqual(scoreAnswers(questions,key,[{questionId:"q1",optionId:"a"}],rubric),[
 {awardedPoints:2,pendingPoints:0,comment:"Correct"},{awardedPoints:0,pendingPoints:0,comment:"Unanswered"}]);
 assert.equal(scoreAnswers(questions,key,[{questionId:"q1",optionId:"b"}],rubric)[0].awardedPoints,0);
 assert.equal(scoreAnswers(questions,key,[],rubric).reduce((sum,row)=>sum+row.awardedPoints,0),0);
 assert.throws(()=>scoreAnswers(questions,key.slice().reverse(),[],rubric));
 assert.throws(()=>scoreAnswers(questions,key,[],[{name:"Question 1",points:9},rubric[1]]));
});
test("rejects malformed and ambiguous authored questions",()=>{
 assert.throws(()=>normalizeQuestions([]));
 assert.throws(()=>normalizeQuestions([input[0],input[0]]));
 assert.throws(()=>normalizeQuestions([{...input[0],correctOptionId:"missing"}]));
 assert.throws(()=>normalizeQuestions([{...input[0],points:1.5}]));
 assert.throws(()=>normalizeQuestions([{...input[0],options:[{id:"a",text:"same"},{id:"b",text:"Same"}]}]));
});
test("device choice drafts normalize selection order and remain isolated by school and user",()=>{
 const answers=[{questionId:"q2",optionId:"a"},{questionId:"q1",optionId:"b"}];
 assert.equal(sameDraftPayload("multiple_choice",{answers},{answers:answers.slice().reverse()}),true);
 assert.deepEqual(draftPayload("multiple_choice",{}),{answers:[]});
 assert.throws(()=>draftPayload("multiple_choice",{answers:[answers[0],answers[0]]}));
 const context={uid:"u1",schoolId:"s1",taskId:"t1",source:"multiple_choice"};
 assert.notEqual(assessmentDraftKey(context),assessmentDraftKey({...context,schoolId:"s2"}));
 assert.notEqual(assessmentDraftKey(context),assessmentDraftKey({...context,uid:"u2"}));
});

test("objective grades cannot be released while new submissions are permitted",()=>{
 const base={submissionSource:"multiple_choice",lifecycle:"active",dueAt:{toMillis:()=>100}};
 assert.equal(choiceReleaseAllowed(base,99),false);
 assert.equal(choiceReleaseAllowed(base,100),false);
 assert.equal(choiceReleaseAllowed(base,101),true);
 assert.equal(choiceReleaseAllowed({...base,allowLateSubmissions:true},101),false);
 assert.equal(choiceReleaseAllowed({...base,lifecycle:"closed",allowLateSubmissions:true},99),true);
 assert.equal(choiceReleaseAllowed({...base,lifecycle:"archived"},101),false);
 assert.throws(()=>assertChoiceRelease(base,99),{code:"failed-precondition"});
 assert.equal(choiceReleaseAllowed({submissionSource:"studio"},99),true);
});

test("long exams use the same frozen rubric, answer normalization, scoring and device drafts",()=>{
 const questions=Array.from({length:150},(_,i)=>({...input[0],id:"q"+i,prompt:"Item "+(i+1),points:1}));
 assert.doesNotThrow(()=>assertChoiceAuthoringCapacity(questions));
 const frozen=freezeQuestions(questions);
 const answers=questions.map(q=>({questionId:q.id,optionId:"a"}));
 assert.equal(normalizeAnswers(frozen.questions,answers.slice().reverse()).length,150);
 assert.equal(draftPayload("multiple_choice",{answers}).answers.length,150);
 assert.equal(sameDraftPayload("multiple_choice",{answers},{answers:answers.slice().reverse()}),true);
 assert.equal(scoreAnswers(frozen.questions,frozen.key,answers,frozen.rubric).reduce((sum,row)=>sum+row.awardedPoints,0),150);
 assert.throws(()=>normalizeAnswers(frozen.questions,[...answers.slice(0,149),answers[0]]));
 assert.throws(()=>assertChoiceAuthoringCapacity(questions.map(q=>({...q,points:100}))),/2,000-point/);
 const long=questions.map(q=>({...q,prompt:"漢".repeat(1000)}));
 assert.throws(()=>assertChoiceAuthoringCapacity(long),/storage budget/);
 assert.throws(()=>assertChoiceGradeCapacity(questions.map(q=>({name:q.id,comment:"x".repeat(1000)}))),/combined item feedback/);
 // Already issued snapshots are still readable even if new authoring would exceed the budget.
 assert.equal(freezeQuestions(long).questions.length,150);
});


test("independent deterministic shuffle uses stable school person identity and never mutates frozen data",()=>{
 const authored=Array.from({length:24},(_,index)=>({...input[0],id:"q"+index,options:Array.from({length:6},(_,j)=>({id:"a"+j,text:"Option "+j})),correctOptionId:"a2"}));
 const {questions,key,rubric}=freezeQuestions(authored);
 const original=JSON.stringify(questions),identity={schoolId:"school",taskId:"task",personId:"student"};
 const plain=choicePresentation(questions,undefined,identity);
 assert.deepEqual(plain.questions,questions);assert.deepEqual(plain.order,questions.map((_,i)=>i));
 const qOnly=choicePresentation(questions,{shuffleQuestions:true},identity);
 assert.notDeepEqual(qOnly.order,plain.order);
 assert.deepEqual(qOnly.questions.map(q=>q.options),qOnly.order.map(i=>questions[i].options));
 const cOnly=choicePresentation(questions,{shuffleChoices:true},identity);
 assert.deepEqual(cOnly.order,plain.order);assert.notDeepEqual(cOnly.questions,questions);
 const both=choicePresentation(questions,{shuffleQuestions:true,shuffleChoices:true},identity);
 assert.deepEqual(both,choicePresentation(questions,{shuffleQuestions:true,shuffleChoices:true},{...identity,uid:"replacement-login"}));
 assert.notDeepEqual(both.order,choicePresentation(questions,{shuffleQuestions:true},{...identity,personId:"another-student"}).order);
 assert.equal(JSON.stringify(both).includes("correctOptionId"),false);
 assert.deepEqual(choicePresentation(questions,{shuffleQuestions:true,shuffleChoices:true},identity,{includeQuestions:false}),{questions:[],order:both.order});
 assert.equal(JSON.stringify(questions),original);
 const answers=both.questions.map(q=>({questionId:q.id,optionId:"a2"}));
 assert.equal(scoreAnswers(questions,key,answers,rubric).reduce((s,x)=>s+x.awardedPoints,0),48);
 assert.deepEqual(normalizeChoiceSettings(undefined),{version:1,shuffleQuestions:false,shuffleChoices:false});
 assert.throws(()=>normalizeChoiceSettings({shuffleQuestions:"true"}));
 assert.throws(()=>normalizeChoiceSettings({version:2}));
 assert.deepEqual(reusableContent({title:"Shuffle",defaultSubmissionSource:"multiple_choice",multipleChoiceQuestions:authored,choiceSettings:{shuffleChoices:true}}).choiceSettings,{version:1,shuffleQuestions:false,shuffleChoices:true});
});


test("Home workload classifications distinguish submitted work, private drafts, revisions and conflicts",()=>{
 const {classifyStudentTask,classifyTeacherSubmission}=require("../functions/school-assessment-workload.js");
 const {createHash}=require("node:crypto");
 const now=1000,task={taskId:"task",offeringId:"offering",submissionSource:"multiple_choice",dueAt:2000,windowStatus:"open"};
 const head={schoolId:"school",studentUid:"student",status:"submitted",currentVersion:1,submissionDigest:"digest"};
 const grade={studentUid:"student",status:"draft",submissionVersion:1,evidenceType:"multiple_choice",submissionDigest:"digest",
  submissionId:createHash("sha256").update(JSON.stringify(["school","task","student"])).digest("hex")};
 assert.equal(classifyStudentTask(task,[],[],now),"openUnsubmitted");
 assert.equal(classifyStudentTask(task,[],[grade],now),"openUnsubmitted");
 assert.equal(classifyStudentTask({...task,dueAt:900,windowStatus:"closed"},[],[],now),"pastDue");
 assert.equal(classifyStudentTask({...task,windowStatus:"waiting_for_teacher"},[],[],now),"waiting");
 assert.equal(classifyStudentTask(task,[head],[],now),"completed");
 assert.equal(classifyStudentTask(task,[{...head,status:"reopened"}],[],now),"revisionRequested");
 assert.equal(classifyStudentTask(task,[head,head],[],now),"unknown");
 assert.equal(classifyTeacherSubmission(task,head,[]),"ungraded");
 assert.equal(classifyTeacherSubmission(task,head,[grade]),"draftGrades");
 assert.equal(classifyTeacherSubmission(task,head,[{...grade,status:"published"}]),"published");
 assert.equal(classifyTeacherSubmission(task,head,[{...grade,submissionVersion:2}]),"unknown");
 assert.equal(classifyTeacherSubmission(task,head,[{...grade,submissionDigest:"changed"}]),"unknown");
});
