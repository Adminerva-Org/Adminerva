import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {draftPayload,sameDraftPayload,assessmentDraftKey} from "../js/student/assessment-draft-recovery.mjs";
const require=createRequire(import.meta.url);
const {normalizeChoiceContent,hasChoiceContent,normalizeChoiceSettings,choicePresentation,normalizeQuestions,freezeQuestions,normalizeAnswers,scoreAnswers,choiceReleaseAllowed,assertChoiceRelease,assertChoiceAuthoringCapacity,assertChoiceGradeCapacity}=require("../functions/multiple-choice-assessment.js");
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


test("formatted content freezes, shuffles and scores without changing key or legacy plain text",()=>{
 const formatted=[{...input[0],prompt:"[[b:Evaluate]] [[math:x^{2}]]",contentFormat:"formatted_v1",
  options:input[0].options.map((o,i)=>i?o:{...o,text:"[[math:\u0031]]",contentFormat:"formatted_v1"})}];
 const frozen=freezeQuestions(formatted),shown=choicePresentation(frozen.questions,{shuffleChoices:true},{schoolId:"s",taskId:"t",personId:"p"});
 assert.equal(shown.questions[0].contentFormat,"formatted_v1");
 assert.equal(shown.questions[0].options.find(o=>o.id==="a").contentFormat,"formatted_v1");
 assert.equal(scoreAnswers(frozen.questions,frozen.key,[{questionId:"q1",optionId:"a"}],frozen.rubric)[0].awardedPoints,2);
 assert.equal(JSON.stringify(shown).includes("correctOptionId"),false);
 assert.equal(hasChoiceContent(formatted),true);assert.equal(hasChoiceContent(input),false);
 assert.throws(()=>normalizeChoiceContent({contentFormat:"html"},"Question"));
 assert.throws(()=>normalizeChoiceContent({image:{mime:"image/svg+xml",base64:"AAAA",alt:"x"}},"Question"));
 assert.throws(()=>normalizeChoiceContent({image:{mime:"image/jpeg",base64:"AAAA",alt:"x"}},"Question"));
 assert.throws(()=>normalizeQuestions([{...input[0],correctOptionId:""}]),/Question 1/);
});
test("safe formatted text and bounded equation grammar",async()=>{
 const {formattedTokens,parseEquation}=await import("../js/assessment/question-content.mjs");
 assert.deepEqual(formattedTokens("[[b:literal]]","plain"),[{kind:"text",text:"[[b:literal]]"}]);
 assert.deepEqual(formattedTokens("[[b:<script>]]","formatted_v1"),[{kind:"b",text:"<script>"}]);
 assert.equal(parseEquation("\\frac{x^{2}}{\\sqrt{y}}").children[0].kind,"mfrac");
 assert.equal(parseEquation("x_{1}^{2}").children[0].kind,"msubsup");
 assert.equal(parseEquation("\\href{evil}{x}"),null);
 assert.equal(parseEquation("\\frac{a}"),null);
});

test("small reference images stay private in the frozen question content and follow shuffled option IDs",()=>{
 const image={mime:"image/jpeg",base64:"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z",alt:"A small test reference"};
 const authored=[{...input[0],image,options:input[0].options.map((o,i)=>i?o:{...o,image})}];
 const frozen=freezeQuestions(authored);
 assert.deepEqual(frozen.questions[0].image,image);
 const display=choicePresentation(frozen.questions,{shuffleQuestions:true,shuffleChoices:true},{schoolId:"s",taskId:"t",personId:"p"});
 assert.deepEqual(display.questions[0].options.find(o=>o.id==="a").image,image);
 assert.equal(JSON.stringify(display).includes("correctOptionId"),false);
 assert.equal(scoreAnswers(frozen.questions,frozen.key,[{questionId:"q1",optionId:"a"}],frozen.rubric)[0].awardedPoints,2);
 assert.throws(()=>normalizeChoiceContent({image:{...image,alt:""}},"Question"),/description/);
 assert.throws(()=>normalizeChoiceContent({image:{...image,base64:image.base64+"AAAA"}},"Question"));
 const bytes=Buffer.from(image.base64,"base64");const frame=bytes.indexOf(Buffer.from([255,192]));bytes.writeUInt16BE(1300,frame+7);
 assert.throws(()=>normalizeChoiceContent({image:{...image,base64:bytes.toString("base64")}},"Question"),/dimensions/);
});

test("purpose policy separates final quizzes from future exam integrity and repeatable coursework",()=>{
 const {deriveSubmissionPolicy,singleSubmission,courseworkResubmission}=require("../functions/assessment-submission-policy.js");
 for(const type of ["Quiz","Long Quiz","Exam","Practical Exam","Examination","Quarterly Examination"]){
  const policy=deriveSubmissionPolicy(type);
  assert.equal(policy.mode,"single");
  assert.equal(policy.integrity,type.toLowerCase().includes("quiz")?"none":"exam");
 }
 for(const type of ["Assignment","Formative","Performance Task","Written Work","Mini PETA","Assessment"]){
  assert.deepEqual(deriveSubmissionPolicy(type),{version:1,mode:"coursework",integrity:"none"});
 }
 const task={submissionPolicy:deriveSubmissionPolicy("Formative"),published:true,lifecycle:"active",opensAt:{toMillis:()=>100},dueAt:{toMillis:()=>200}},head={status:"submitted",currentVersion:1};
 assert.equal(courseworkResubmission(task,head,false,150),true);
 assert.equal(courseworkResubmission(task,head,true,150),false);
 assert.equal(courseworkResubmission(task,head,false,201),false);
 assert.equal(courseworkResubmission({...task,allowLateSubmissions:true},head,false,201),true);
 assert.equal(courseworkResubmission({...task,lifecycle:"closed"},head,false,150),false);
 assert.equal(courseworkResubmission({...task,choiceResultsReleasedAt:200},head,false,150),false);
 assert.equal(courseworkResubmission({...task,submissionPolicy:undefined},head,false,150),false);
 assert.equal(courseworkResubmission(task,{...head,currentVersion:30},false,150),false);
 assert.equal(courseworkResubmission({...task,manualOpenRequired:true},head,false,150),false);
 assert.equal(singleSubmission({submissionPolicy:deriveSubmissionPolicy("Quiz")}),true);
 assert.equal(singleSubmission({assessmentType:"Quiz"}),false);
});

test("checked objective scores and response analysis use one frozen answer key",()=>{
 const {freezeQuestions,checkedChoiceScores,summarizeChoiceResponses}=require("../functions/multiple-choice-assessment.js");
 const f=freezeQuestions([{id:"q",prompt:"What does HTML stand for?",points:2,options:[{id:"a",text:"HyperText Markup Language"},{id:"b",text:"High Text Machine Language"}],correctOptionId:"a"}]);
 const yes=[{questionId:"q",optionId:"a"}],no=[{questionId:"q",optionId:"b"}];
 const scores=checkedChoiceScores(f.questions,f.key,yes,f.rubric);
 assert.equal(scores.awarded,2);assert.equal(scores.pending,0);assert.equal(scores.total,2);
 const summary=summarizeChoiceResponses(f.questions,f.key,f.rubric,[yes,no,[]]);
 assert.equal(summary.responses,3);assert.equal(summary.min,0);assert.equal(summary.max,2);assert.equal(summary.mean,2/3);
 assert.equal(summary.items[0].correct,1);assert.equal(summary.items[0].unanswered,1);assert.equal(summary.items[0].options[1].count,1);
 assert.deepEqual(summary.distribution,[{score:0,count:2},{score:2,count:1}]);
 assert.throws(()=>summarizeChoiceResponses(f.questions,[],f.rubric,[]));
});

test("optional question learning support stays private and hints are purpose-scoped",()=>{
 const {freezeQuestions,projectChoiceHints,scoreAnswers,hasLearningSupport,normalizeLearningSupport}=require("../functions/multiple-choice-assessment.js");
 const q={id:"q",prompt:"Meaning of HTML?",points:2,options:[{id:"a",text:"HyperText Markup Language"},{id:"b",text:"Other"}],correctOptionId:"a",learningSupport:{hint:"Think of page structure.",hintEnabled:true,correctFeedback:"HTML structures content.",incorrectFeedback:"Review markup languages."}};
 const q2={...q,id:"q2",learningSupport:{hint:"Private hint",correctFeedback:"Other explanation"}};
 const f=freezeQuestions([q,q2]);
 assert.equal(f.questions.some(x=>x.learningSupport||x.correctOptionId||x.hint),false);
 assert.deepEqual(f.key[0].learningSupport,q.learningSupport);assert.equal(hasLearningSupport([q]),true);
 for(const type of ["Quiz","Exam","Practical Exam","Examination","Assessment"])assert.deepEqual(projectChoiceHints(f.questions,f.key,{assessmentType:type}),f.questions);
 const projected=projectChoiceHints([...f.questions].reverse(),f.key,{assessmentType:"Formative"});
 assert.equal(projected[0].hint,undefined);assert.equal(projected[1].hint,q.learningSupport.hint);
 assert.equal(projected.some(x=>x.learningSupport||x.correctOptionId),false);
 assert.deepEqual(projectChoiceHints(f.questions,f.key,{assessmentType:"Assignment",manualOpenRequired:true}),f.questions);
 assert.equal(scoreAnswers(f.questions,f.key,[{questionId:"q",optionId:"a"}],f.rubric)[0].comment,"Correct · HTML structures content.");
 assert.equal(scoreAnswers(f.questions,f.key,[{questionId:"q",optionId:"b"}],f.rubric)[0].comment,"Incorrect · Review markup languages.");
 assert.equal(scoreAnswers(f.questions,f.key,[],f.rubric)[0].comment,"Unanswered · Review markup languages.");
 assert.throws(()=>normalizeLearningSupport({hint:"a".repeat(501)}));assert.throws(()=>normalizeLearningSupport({hintEnabled:"true"}));
 assert.deepEqual(normalizeLearningSupport({hint:" ",hintEnabled:true}),{});
});

test("identification matching preserves raw evidence and requires explicit acceptance of other answers",()=>{
 const {freezeObjectiveQuestions,normalizeObjectiveAnswers,checkedObjectiveScores,identificationResponseSummary,previewIdentificationAcceptance,identificationMatchValue,choiceReleaseAllowed}=require("../functions/multiple-choice-assessment.js");
 const q={id:"q1",prompt:"Meaning of HTML?",points:2,acceptedAnswers:["HyperText Markup Language"]},q2={id:"q2",prompt:"Pressure symbol",points:1,acceptedAnswers:["Pa"],matching:{ignoreCase:false,normalizeWhitespace:false}};
 const f=freezeObjectiveQuestions("identification",[q,q2]);
 assert.equal(f.questions.some(q=>q.acceptedAnswers||q.matching),false);
 const raw=[{questionId:"q1",text:"  hypertext  markup language "},{questionId:"q2",text:"Pa"}];
 assert.deepEqual(normalizeObjectiveAnswers("identification",f.questions,[...raw].reverse()),raw);
 assert.equal(checkedObjectiveScores("identification",f.questions,f.key,raw,f.rubric).awarded,3);
 assert.equal(identificationMatchValue("C++",{}),"c++");assert.equal(identificationMatchValue("café",{}),"café");
 const responses=[raw,[{questionId:"q1",text:"Hyper Text Markup Language"},{questionId:"q2",text:"pa"}],[{questionId:"q1",text:"  hyper text markup language  "}],[{questionId:"q1",text:"Hyperlink Markup Language"}],[]];
 const summary=identificationResponseSummary(f.questions,f.key,f.rubric,responses);
 assert.equal(summary.items[0].correct,1);assert.equal(summary.items[0].unanswered,1);assert.deepEqual(summary.items[0].unmatched.map(g=>g.count),[2,1]);
 const original=JSON.stringify(f.key),selection={questionId:"q1",value:"hyper text markup language"};
 const preview=previewIdentificationAcceptance(f.questions,f.key,f.rubric,responses,[selection]);
 assert.equal(preview.affectedResponses,2);assert.equal(preview.pointsAdded,4);assert.equal(JSON.stringify(f.key),original);
 assert.deepEqual(preview.key[1],f.key[1]);
 assert.throws(()=>previewIdentificationAcceptance(f.questions,f.key,f.rubric,responses,[selection,selection]));
 assert.throws(()=>previewIdentificationAcceptance(f.questions,f.key,f.rubric,responses,[{questionId:"q2",value:"random"}]));
 assert.throws(()=>freezeObjectiveQuestions("identification",[{...q,acceptedAnswers:["HTML"," html "]}]));
 assert.throws(()=>normalizeObjectiveAnswers("identification",f.questions,[{questionId:"q1",text:"HTML",awardedPoints:2}]));
 assert.throws(()=>normalizeObjectiveAnswers("identification",f.questions,[raw[0],raw[0]]));
 assert.equal(choiceReleaseAllowed({submissionSource:"identification",lifecycle:"active",dueAt:{toMillis:()=>100}},99),false);
 assert.equal(choiceReleaseAllowed({submissionSource:"identification",lifecycle:"closed"}),true);
});

test("identification alternative acceptance updates only untouched automatic private grade drafts",()=>{
 const {freezeIdentificationQuestions,checkedIdentificationScores,previewIdentificationAcceptance}=require("../functions/multiple-choice-assessment.js");
 const {planIdentificationGradeUpdates}=require("../functions/identification-review.js");
 const context={schoolId:"school",taskId:"task",offeringId:"offering"};
 const frozen=freezeIdentificationQuestions([{id:"q1",prompt:"Meaning of HTML?",points:2,acceptedAnswers:["HyperText Markup Language"]},{id:"q2",prompt:"Meaning of CSS?",points:1,acceptedAnswers:["Cascading Style Sheets"]}]);
 const answers=Array.from({length:5},()=>[{questionId:"q1",text:"Hyper Text Markup Language"},{questionId:"q2",text:"Cascading Style Sheets"}]);
 const bindings=answers.map((_,i)=>({submissionId:"submission"+i,head:{personId:"person"+i,currentVersion:1,submissionDigest:"digest"+i,studentUid:"student"+i},identity:{authUid:"student"+i}}));
 const scores=checkedIdentificationScores(frozen.questions,frozen.key,answers[0],frozen.rubric);
 const records=bindings.slice(0,4).map((binding,i)=>({id:"grade"+i,data:{...context,personId:binding.head.personId,studentUid:binding.head.studentUid,submissionId:binding.submissionId,submissionVersion:1,submissionDigest:binding.head.submissionDigest,gradeSchema:"rubric_v1",evidenceType:"identification",status:"draft",draftSource:"auto_checker",revision:1,feedback:"",...scores}}));
 records[1].data.draftSource="teacher";records[2].data.feedback="Teacher note";records[3].data.status="published";
 const preview=previewIdentificationAcceptance(frozen.questions,frozen.key,frozen.rubric,answers,[{questionId:"q1",value:"hyper text markup language"}]);
 const args={context,...frozen,answers,bindings,records,preview},before=JSON.stringify(args);
 const plan=planIdentificationGradeUpdates(args);
 assert.equal(plan.updates.length,1);assert.equal(plan.updates[0].id,"grade0");
 assert.equal(plan.updates[0].scores.awarded,3);assert.equal(plan.updates[0].previous.awarded,1);
 assert.equal(plan.manualPreserved,3);assert.equal(plan.missingGrades,1);assert.equal(plan.pointsAdded,2);
 assert.ok(plan.writeBytes>0);assert.equal(JSON.stringify(args),before);
 for(const changes of [{schoolId:"foreign"},{submissionVersion:2},{studentUid:"foreign"}]){
  assert.throws(()=>planIdentificationGradeUpdates({...args,records:[{...records[0],data:{...records[0].data,...changes}}]}),{code:"failed-precondition"});
 }
 assert.throws(()=>planIdentificationGradeUpdates({...args,records:[...records,records[0]]}),{code:"failed-precondition"});
 const adjusted={...records[0].data,criteria:scores.criteria.map((item,i)=>i===0?{...item,comment:"Teacher adjustment"}:item)};
 const preserved=planIdentificationGradeUpdates({...args,records:[{...records[0],data:adjusted}]});
 assert.equal(preserved.updates.length,0);assert.equal(preserved.manualPreserved,1);assert.equal(preserved.missingGrades,4);
});

test("bounded large-class identification analysis is read-only; approval capacity unchanged",()=>{
 const {freezeIdentificationQuestions,identificationResponseSummary,previewIdentificationAcceptance}=require("../functions/multiple-choice-assessment.js");
 const {questions,key,rubric}=freezeIdentificationQuestions([{id:"q1",prompt:"Identify",points:1,acceptedAnswers:["yes"]}]);
 const responses=Array.from({length:150},()=>[{questionId:"q1",text:"other"}]);
 const summary=identificationResponseSummary(questions,key,rubric,responses,{readOnly:true});
 assert.equal(summary.responses,150);assert.equal(summary.items[0].unmatched[0].count,150);
 assert.throws(()=>identificationResponseSummary(questions,key,rubric,responses));
 assert.throws(()=>previewIdentificationAcceptance(questions,key,rubric,responses,[{questionId:"q1",value:"other"}]));
 assert.throws(()=>identificationResponseSummary(questions,key,rubric,Array(201).fill([]),{readOnly:true}));
});
test("Class Record projection preserves real zero and rejects missing, invalid and ambiguous published scores",()=>{
 const {validPublishedAssessmentScore,projectPublishedSchoolGrades,linkedAssessmentScore}=require("../functions/published-assessment-score.js");
 const row={schoolId:"s",offeringId:"o",taskId:"t",personId:"p",status:"published",awarded:0,total:10,pending:0,revision:1};
 const scope={schoolId:"s",offeringId:"o",taskIds:new Set(["t"]),personIds:new Set(["p"])};
 assert.equal(validPublishedAssessmentScore(row),true);
 assert.equal(linkedAssessmentScore(row,10),0);assert.equal(linkedAssessmentScore(row,11),null);
 for(const awarded of [null,undefined,"0",NaN,-1,11])assert.equal(validPublishedAssessmentScore({...row,awarded}),false);
 assert.equal(validPublishedAssessmentScore({...row,pending:1}),false);
 assert.deepEqual(projectPublishedSchoolGrades([row,{...row,schoolId:"other"},{...row,offeringId:"other"}],scope),[row]);
 assert.deepEqual(projectPublishedSchoolGrades([row,{...row,revision:2}],scope),[]);
 assert.deepEqual(projectPublishedSchoolGrades([{...row,awarded:null}],scope),[]);
});

test("shared grade write fence preserves locked and officially recorded class grades",async()=>{
 const {assertOfferingGradeWritable}=require("../functions/school-grade-write-fence.js");
 const schoolId="school",offeringId="offering",submissionId="a".repeat(64),sourceDigest="digest";
 const locked={schoolId,offeringId,revision:1,sourceDigest,submissionFreeze:{schoolId,offeringId,submissionId,sourceDigest,finalizationRevision:1,subjectAssignmentRevision:1,state:"locked"}};
 const check=data=>assertOfferingGradeWritable({schoolId,offeringId,db:{doc:path=>{assert.equal(path,"schools/school/class_record_finalizations/offering");return path;}},tx:{get:async()=>({data:()=>data})}});
 await check(undefined);await check({schoolId,offeringId});
 await assert.rejects(check(locked),{code:"failed-precondition"});
 await assert.rejects(check({...locked,submissionFreeze:null}),{code:"data-loss"});
 await assert.rejects(check({...locked,schoolId:"other"}),{code:"data-loss"});
 await assert.rejects(check({...locked,officialRecording:null}),{code:"failed-precondition"});
 await check({...locked,submissionFreeze:{...locked.submissionFreeze,state:"returned",returnDecisionRevision:2,returnedByPersonId:"sac"}});
});


test("True/False uses canonical private key and scoring",()=>{
 const draft=[{id:"tf1",prompt:"A square has four sides.",points:2,options:[{id:"t",text:"True"},{id:"f",text:"False"}],correctOptionId:"t"}];
 const frozen=freezeQuestions(draft);
 assert.equal(JSON.stringify(frozen.questions).includes("correctOptionId"),false);
 assert.equal(scoreAnswers(frozen.questions,frozen.key,[{questionId:"tf1",optionId:"t"}],frozen.rubric)[0].awardedPoints,2);
 assert.equal(scoreAnswers(frozen.questions,frozen.key,[{questionId:"tf1",optionId:"f"}],frozen.rubric)[0].awardedPoints,0);
 assert.throws(()=>freezeQuestions([{...draft[0],correctOptionId:null}]));
});
test("matching freezes private mappings and scores each prompt independently",()=>{
 const {freezeMatchingQuestions,normalizeMatchingAnswers,checkedMatchingScores}=require("../functions/matching-assessment.js");
 const draft=[{id:"g1",prompt:"Match each item",options:[{id:"a",text:"Input"},{id:"b",text:"Output"},{id:"c",text:"Storage"}],pairs:[{id:"p1",prompt:"Keyboard",points:2,correctOptionId:"a"},{id:"p2",prompt:"Monitor",points:3,correctOptionId:"b"},{id:"p3",prompt:"Mouse",points:1,correctOptionId:"a"}]}];
 const before=JSON.stringify(draft),frozen=freezeMatchingQuestions(draft);
 assert.equal(JSON.stringify(draft),before);
 assert.equal(JSON.stringify(frozen.questions).includes("correctOptionId"),false);
 assert.equal(frozen.questions[0].options.length,3);
 assert.equal(frozen.questions[0].pairs.length,3);
 const answers=[{questionId:"p3",optionId:"a"},{questionId:"p1",optionId:"a"},{questionId:"p2",optionId:"c"}];
 assert.deepEqual(normalizeMatchingAnswers(frozen.questions,answers).map(x=>x.questionId),["p1","p2","p3"]);
 const score=checkedMatchingScores(frozen.questions,frozen.key,answers,frozen.rubric);
 assert.equal(score.awarded,3);assert.equal(score.total,6);assert.equal(score.pending,0);
 assert.equal(checkedMatchingScores(frozen.questions,frozen.key,[],frozen.rubric).awarded,0);
 assert.throws(()=>normalizeMatchingAnswers(frozen.questions,[answers[0],answers[0]]));
 assert.throws(()=>normalizeMatchingAnswers(frozen.questions,[{questionId:"p1",optionId:"foreign"}]));
 assert.throws(()=>checkedMatchingScores(frozen.questions,[...frozen.key].reverse(),answers,frozen.rubric));
 assert.throws(()=>checkedMatchingScores(frozen.questions,frozen.key,answers,frozen.rubric.map(x=>({...x,points:99}))));
 assert.throws(()=>freezeMatchingQuestions([...draft,...draft]));
 assert.throws(()=>freezeMatchingQuestions([...draft,{...draft[0],id:"g2"}]));
 assert.throws(()=>freezeMatchingQuestions([{...draft[0],pairs:[{...draft[0].pairs[0],correctOptionId:"foreign"},draft[0].pairs[1]]}]));
});


test("matching bank reuse is explicit and frozen; presentation is stable and key-free",()=>{
 const {freezeMatchingQuestions,normalizeMatchingAnswers,checkedMatchingScores,matchingPresentation}=require("../functions/matching-assessment.js");
 const group={id:"group",prompt:"Match the terms",allowReuse:false,options:[{id:"a",text:"Alpha"},{id:"b",text:"Beta"},{id:"c",text:"Gamma"}],pairs:[{id:"p1",prompt:"First",points:2,correctOptionId:"a"},{id:"p2",prompt:"Second",points:1,correctOptionId:"b"}]};
 const frozen=freezeMatchingQuestions([group]),identity={schoolId:"school",taskId:"task",personId:"person"};
 assert.equal(frozen.questions[0].allowReuse,false);
 const repeated=[{questionId:"p1",optionId:"a"},{questionId:"p2",optionId:"a"}];
 assert.throws(()=>normalizeMatchingAnswers(frozen.questions,repeated),{code:"invalid-argument"});
 assert.throws(()=>checkedMatchingScores(frozen.questions,frozen.key,repeated,frozen.rubric),{code:"invalid-argument"});
 assert.throws(()=>freezeMatchingQuestions([{...group,pairs:group.pairs.map(p=>({...p,correctOptionId:"a"}))}]),{code:"invalid-argument"});
 assert.throws(()=>freezeMatchingQuestions([{...group,allowReuse:"false"}]),{code:"invalid-argument"});
 const settings={shuffleQuestions:true,shuffleChoices:true},before=JSON.stringify(frozen);
 const display=matchingPresentation(frozen.questions,settings,identity);
 assert.deepEqual(display,matchingPresentation(frozen.questions,settings,identity));
 assert.equal(JSON.stringify(frozen),before);
 assert.equal(JSON.stringify(display).includes("correctOptionId"),false);
 assert.deepEqual(display[0].options.map(o=>o.id).sort(),["a","b","c"]);
 assert.deepEqual(display[0].pairs.map(p=>p.id).sort(),["p1","p2"]);
 assert.throws(()=>matchingPresentation(frozen.questions,settings,{...identity,schoolId:""}),{code:"invalid-argument"});
 assert.throws(()=>normalizeMatchingAnswers([{...frozen.questions[0],options:[null,{id:"b",text:"Beta"}]}],[]),{code:"invalid-argument"});
 assert.throws(()=>normalizeMatchingAnswers([{...frozen.questions[0],options:[{id:"a",text:"Alpha"},{id:"a",text:"Duplicate"}]}],[]),{code:"invalid-argument"});
 const responses=display[0].pairs.map(p=>({questionId:p.id,optionId:p.id==="p1"?"a":"b"}));
 assert.equal(checkedMatchingScores(frozen.questions,frozen.key,responses,frozen.rubric).awarded,3);
 const reusable=freezeMatchingQuestions([{...group,allowReuse:true}]);
 assert.equal(normalizeMatchingAnswers(reusable.questions,repeated).length,2);
});

test("Matching private blueprint uses canonical rubric and no institutional defaults",()=>{
 const matchingGroups=[{id:"group",prompt:"Match",allowReuse:false,options:[{id:"a",text:"A"},{id:"b",text:"B"}],pairs:[{id:"p1",prompt:"First",points:2,correctOptionId:"a"},{id:"p2",prompt:"Second",points:1,correctOptionId:"b"}]}];
 const input={title:"Matching",defaultSubmissionSource:"matching",matchingGroups,matchingSettings:{shuffleChoices:true}};
 const draft=reusableContent(input);
 assert.equal(draft.defaultSubmissionSource,"matching");assert.deepEqual(draft.matchingGroups,matchingGroups);
 assert.deepEqual(draft.rubric,[{name:"Question 1",points:2},{name:"Question 2",points:1}]);
 assert.equal(draft.matchingSettings.shuffleChoices,true);
 assert.throws(()=>reusableContent({...input,personalization:{enabled:true}}));
});

test("Matching teacher editor validation and recovery preserve incomplete private work",async()=>{
 const {readMatchingDraft}=await import("../js/assessment/matching-editor.mjs");
 const {teacherDraftFields,readTeacherDraftRecovery,writeTeacherDraftRecovery}=await import("../js/assessment/teacher-draft-recovery.mjs");
 const group={id:"g",prompt:"Match",allowReuse:false,options:[{id:"a",text:"A"},{id:"b",text:"B"}],pairs:[{id:"p1",prompt:"First",points:"2",correctOptionId:"a"},{id:"p2",prompt:"Second",points:"1",correctOptionId:"b"}]};
 const parsed=readMatchingDraft([group]);
 assert.equal(parsed[0].pairs[0].points,2);
 assert.throws(()=>readMatchingDraft([{...group,pairs:group.pairs.map(p=>({...p,correctOptionId:"a"}))}]));
 assert.throws(()=>readMatchingDraft([{...group,pairs:group.pairs.map(p=>({...p,correctOptionId:null}))}]));
 const scope={uid:"teacher",schoolId:"school",slot:"new"},values=new Map(),storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
 const record={version:1,...scope,revision:0,createKey:null,fields:{...Object.fromEntries(Object.keys(teacherDraftFields).map(k=>[k,""])),defaultSubmissionSource:"matching"},shuffleQuestions:false,shuffleChoices:false,multipleChoiceQuestions:[],identificationQuestions:[],matchingGroups:[{...group,pairs:group.pairs.map(p=>({...p,correctOptionId:null}))}],matchingSettings:{version:1,shuffleQuestions:true,shuffleChoices:false}};
 writeTeacherDraftRecovery(storage,scope,record);
 assert.deepEqual(readTeacherDraftRecovery(storage,scope),record);
 assert.equal(readTeacherDraftRecovery(storage,{...scope,schoolId:"other"}),null);
 assert.throws(()=>writeTeacherDraftRecovery(storage,scope,{...record,matchingSettings:undefined}));
});

test("Matching public preview and aggregate analysis share exact IDs and scores",async()=>{
 const {matchingDeploymentContent,summarizeMatchingResponses}=require("../functions/matching-assessment.js");
 const {publicMatchingPreview,normalizeMatchingResponse}=await import("../js/student/matching-response.mjs");
 const draft=[{id:"g",prompt:"Match",allowReuse:false,options:[{id:"a",text:"A"},{id:"b",text:"B"}],pairs:[{id:"p1",prompt:"First",points:2,correctOptionId:"a"},{id:"p2",prompt:"Second",points:1,correctOptionId:"b"}]}];
 const {publicContent,privateContent}=matchingDeploymentContent(draft,{shuffleChoices:true});
 assert.deepEqual(publicMatchingPreview(draft),publicContent.matchingGroups);
 assert.equal(JSON.stringify(publicContent).includes("correctOptionId"),false);
 assert.equal(publicContent.rubricMax,3);
 assert.throws(()=>normalizeMatchingResponse(draft,[]));
 const partial=[{questionId:"p1",optionId:"a"}],complete=[...partial,{questionId:"p2",optionId:"b"}];
 assert.deepEqual(normalizeMatchingResponse(publicContent.matchingGroups,[...complete].reverse()),complete);
 assert.throws(()=>normalizeMatchingResponse(publicContent.matchingGroups,[...partial,{questionId:"p2",optionId:"a"}]));
 assert.throws(()=>normalizeMatchingResponse(publicContent.matchingGroups,[{questionId:"unknown",optionId:"a"}]));
 const summary=summarizeMatchingResponses(publicContent.matchingGroups,privateContent.matchingKey,publicContent.rubric,[[],partial,complete]);
 assert.equal(summary.responses,3);assert.equal(summary.maximum,3);assert.equal(summary.mean,5/3);
 assert.equal(summary.items[0].groupId,"g");assert.equal(summary.items[0].correct,2);assert.equal(summary.items[1].unanswered,2);
 assert.deepEqual(summary.distribution,[{score:0,count:1},{score:2,count:1},{score:3,count:1}]);
 assert.throws(()=>summarizeMatchingResponses(publicContent.matchingGroups,privateContent.matchingKey,publicContent.rubric,Array.from({length:201},()=>[])));
});

test("Matching uses the shared objective dispatcher and result-release fence",()=>{
 const {MATCHING_SOURCE,isObjectiveSource,freezeObjectiveQuestions,objectiveQuestions,objectiveKey,normalizeObjectiveAnswers,checkedObjectiveScores,choiceReleaseAllowed}=require("../functions/multiple-choice-assessment.js");
 const groups=[{id:"g",prompt:"Match",allowReuse:false,options:[{id:"a",text:"A"},{id:"b",text:"B"}],pairs:[{id:"p1",prompt:"First",points:2,correctOptionId:"a"},{id:"p2",prompt:"Second",points:1,correctOptionId:"b"}]}];
 const frozen=freezeObjectiveQuestions(MATCHING_SOURCE,groups);
 const task={submissionSource:MATCHING_SOURCE,matchingGroups:frozen.questions,lifecycle:"active",dueAt:{toMillis:()=>200},allowLateSubmissions:false};
 const key={matchingKey:frozen.key};
 assert.equal(isObjectiveSource(MATCHING_SOURCE),true);
 assert.equal(isObjectiveSource("text"),false);
 assert.deepEqual(objectiveQuestions(task),frozen.questions);
 assert.deepEqual(objectiveKey(MATCHING_SOURCE,key),frozen.key);
 const answers=[{questionId:"p2",optionId:"b"},{questionId:"p1",optionId:"a"}];
 assert.deepEqual(normalizeObjectiveAnswers(MATCHING_SOURCE,objectiveQuestions(task),answers),[...answers].reverse());
 assert.equal(checkedObjectiveScores(MATCHING_SOURCE,objectiveQuestions(task),objectiveKey(MATCHING_SOURCE,key),answers,frozen.rubric).awarded,3);
 assert.throws(()=>normalizeObjectiveAnswers(MATCHING_SOURCE,frozen.questions,[{questionId:"p1",optionId:"a"},{questionId:"p2",optionId:"a"}]),{code:"invalid-argument"});
 assert.equal(choiceReleaseAllowed(task,100),false);
 assert.equal(choiceReleaseAllowed(task,201),true);
 assert.equal(choiceReleaseAllowed({...task,allowLateSubmissions:true},201),false);
 assert.equal(choiceReleaseAllowed({...task,lifecycle:"closed"},100),true);
});

test("Matching deployment journal preserves immutable retry settings and school scope",async()=>{
 const {readDeploymentRecovery,writeDeploymentRecovery,clearDeploymentRecovery}=await import("../js/assessment/teacher-deployment-recovery.mjs");
 const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 const scope={uid:"teacher",schoolId:"school",blueprintId:"matching"};
 const row={version:1,uid:scope.uid,schoolId:scope.schoolId,settings:{blueprintId:scope.blueprintId,expectedBlueprintRevision:2,submissionSource:"matching",opensAt:"2026-12-14T00:00:00Z",dueAt:"2026-12-15T00:00:00Z",allowLateSubmissions:false,manualOpenRequired:false},entries:[{offeringId:"class",requestKey:"request",confirmed:false}]};
 writeDeploymentRecovery(storage,scope,row);
 assert.equal(readDeploymentRecovery(storage,scope).settings.submissionSource,"matching");
 assert.equal(readDeploymentRecovery(storage,{...scope,schoolId:"other"}),null);
 writeDeploymentRecovery(storage,scope,{...row,entries:[{...row.entries[0],confirmed:true}]});
 writeDeploymentRecovery(storage,scope,row);
 assert.equal(readDeploymentRecovery(storage,scope).entries[0].confirmed,true);
 assert.throws(()=>writeDeploymentRecovery(storage,scope,{...row,settings:{...row.settings,expectedBlueprintRevision:3}}));
 clearDeploymentRecovery(storage,scope,row);
 assert.equal(readDeploymentRecovery(storage,scope),null);
});


test("Identification analytics use the same frozen key and raw points as objective scoring",()=>{
 const {freezeIdentificationQuestions,identificationResponseSummary,checkedIdentificationScores}=require("../functions/multiple-choice-assessment.js");
 const {questions,key,rubric}=freezeIdentificationQuestions([
  {id:"q1",prompt:"Identify the first answer",points:2,acceptedAnswers:["Alpha"]},
  {id:"q2",prompt:"Identify the second answer",points:3,acceptedAnswers:["Beta"]}
 ]);
 const responses=[[{questionId:"q1",text:" alpha "},{questionId:"q2",text:"Beta"}],[{questionId:"q1",text:"Alpha"},{questionId:"q2",text:"other"}],[],[{questionId:"q2",text:"beta"}]];
 const s=identificationResponseSummary(questions,key,rubric,responses,{readOnly:true});
 const scores=responses.map(a=>checkedIdentificationScores(questions,key,a,rubric).awarded);
 assert.deepEqual(scores,[5,2,0,3]);assert.equal(s.maximum,5);assert.equal(s.responses,4);
 assert.equal(s.mean,2.5);assert.equal(s.min,0);assert.equal(s.max,5);
 assert.deepEqual(s.distribution,[{score:0,count:1},{score:2,count:1},{score:3,count:1},{score:5,count:1}]);
 assert.equal(s.items[0].correct,2);assert.equal(s.items[0].unanswered,2);
 assert.equal(s.items[1].unmatched[0].count,1);
 const empty=identificationResponseSummary(questions,key,rubric,[]);
 assert.equal(empty.maximum,5);assert.equal(empty.mean,null);assert.equal(empty.min,null);assert.equal(empty.max,null);assert.deepEqual(empty.distribution,[]);
});

test("objective release and coursework revisions fail closed on malformed persisted policy",()=>{
 const {deriveSubmissionPolicy,courseworkResubmission}=require("../functions/assessment-submission-policy.js");
 const task={submissionSource:"multiple_choice",submissionPolicy:deriveSubmissionPolicy("Assignment"),published:true,lifecycle:"active",opensAt:{toMillis:()=>100},dueAt:{toMillis:()=>200},allowLateSubmissions:false};
 const head={status:"submitted",currentVersion:1};
 assert.equal(courseworkResubmission(task,head,false,100),true);
 assert.equal(courseworkResubmission(task,head,false,200),true);
 assert.equal(courseworkResubmission({...task,allowLateSubmissions:true},head,false,201),true);
 for(const currentVersion of [0,-1,1.5,NaN,30])assert.equal(courseworkResubmission(task,{...head,currentVersion},false,150),false);
 for(const dueAt of [undefined,{toMillis:()=>NaN},{toMillis:()=>100},{toMillis:()=>99},{toMillis:()=>"200"}])
  assert.equal(courseworkResubmission({...task,dueAt,allowLateSubmissions:true},head,false,150),false);
 for(const opensAt of [undefined,{toMillis:()=>NaN},{toMillis:()=>"100"}])
  assert.equal(courseworkResubmission({...task,opensAt},head,false,150),false);
 for(const allowLateSubmissions of ["false",null,1]){
  assert.equal(courseworkResubmission({...task,allowLateSubmissions},head,false,150),false);
  assert.equal(choiceReleaseAllowed({...task,allowLateSubmissions},201),false);
 }
 assert.equal(courseworkResubmission(task,head,false,Infinity),false);
 for(const submissionSource of ["multiple_choice","identification","matching"]){
  assert.equal(choiceReleaseAllowed({...task,submissionSource,lifecycle:"unknown"},201),false);
  assert.equal(choiceReleaseAllowed({...task,submissionSource,lifecycle:"active"},Infinity),false);
  assert.equal(choiceReleaseAllowed({...task,submissionSource,lifecycle:"active"},201),true);
  assert.equal(choiceReleaseAllowed({...task,submissionSource,lifecycle:"closed",allowLateSubmissions:true},150),true);
  assert.equal(choiceReleaseAllowed({...task,submissionSource,lifecycle:undefined,allowLateSubmissions:undefined},201),true);
 }
});

 test("Matching prompt navigation reflects local answers and respects response locks",()=>{
 const source=readFileSync(new URL("../js/student/matching-response.mjs",import.meta.url),"utf8");

 class Element{
  constructor(tag){this.tag=tag;this.children=[];this.options=[];this.value="";this.textContent="";this.events={};this.disabled=false;this.hidden=false;}
  append(...nodes){this.children.push(...nodes);if(this.tag==="select")this.options.push(...nodes);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  setAttribute(name,value){this[name]=value;}
  addEventListener(name,fn){this.events[name]=fn;}
  focus(){this.focused=true;}scrollIntoView(){this.scrolled=true;}
 }
 class Option{constructor(text,value){this.textContent=text;this.value=value;this.disabled=false;}}
 const document={createElement:tag=>new Element(tag)};
 const create=new Function("document","Option",source.replaceAll("export function","function")+";return createMatchingResponse;")(document,Option);
 const groups=[{id:"g1",prompt:"Match items",allowReuse:false,options:[{id:"a",text:"A"},{id:"b",text:"B"}],pairs:[{id:"p1",prompt:"First",points:1},{id:"p2",prompt:"Second",points:2}]}];
 const host=new Element("div");let changes=0;
 const response=create(host,groups,{onChange:()=>changes++});
 const [progress,navigator,next]=host.children[0].children;
 const selects=host.children[1].children.filter(el=>el.tag==="label").map(el=>el.children[0]);
 assert.equal(progress.textContent,"0 of 2 answered");assert.equal(navigator.options[1].textContent,"Group 1 · Prompt 1 · Unanswered");assert.equal(next.hidden,false);
 navigator.value="p2";navigator.events.change();assert.equal(selects[1].focused,true);assert.equal(navigator.value,"");assert.equal(changes,0);
 response.apply([{questionId:"p1",optionId:"a"},{questionId:"p2",optionId:"b"}]);
 assert.equal(progress.textContent,"2 of 2 answered");assert.equal(next.hidden,true);assert.equal(next.disabled,true);assert.equal(navigator.options[2].textContent,"Group 1 · Prompt 2 · Answered");assert.equal(changes,0);
 assert.equal(selects[0].options.find(o=>o.value==="b").disabled,true);
 selects[1].value="";selects[1].events.change();assert.equal(next.hidden,false);assert.equal(next.disabled,false);assert.equal(changes,1);assert.equal(selects[0].options.find(o=>o.value==="b").disabled,false);
 response.setEnabled(false);assert.equal(next.disabled,true);assert.equal(navigator.disabled,true);assert.equal(selects[0].disabled,true);
 selects[0].focused=false;navigator.value="p1";navigator.events.change();assert.equal(selects[0].focused,false);
 response.setEnabled(true);assert.equal(navigator.disabled,false);assert.equal(next.disabled,false);
 assert.deepEqual(response.read(),[{questionId:"p1",optionId:"a"}]);
});

 test("Matching production rollout requires explicit well-formed school-scoped preparation and lifecycle gates",()=>{
 const {matchingRolloutConfiguration}=require("../functions/school-assessments.js");
 const indexSource=readFileSync(new URL("../functions/index.js",import.meta.url),"utf8");

 const enabled={ADMINERVA_MATCHING_PREPARATION_ENABLED:"true",ADMINERVA_MATCHING_LIFECYCLE_ENABLED:"true",ADMINERVA_MATCHING_SCHOOLS:" school-a , school-b "};
 const check=(env,school,prepare,publish)=>{
  const gates=matchingRolloutConfiguration(env);
  assert.equal(gates.matchingPreparationEnabled(school),prepare);
  assert.equal(gates.matchingLifecycleEnabled(school),publish);
 };
 check({},"school-a",false,false);
 check(enabled,"school-a",true,true);
 check(enabled,"school-b",true,true);
 check(enabled,"school-c",false,false);
 check(enabled,"School-a",false,false);
 check({...enabled,ADMINERVA_MATCHING_LIFECYCLE_ENABLED:"false"},"school-a",true,false);
 check({...enabled,ADMINERVA_MATCHING_LIFECYCLE_ENABLED:undefined},"school-a",true,false);
 check({...enabled,ADMINERVA_MATCHING_PREPARATION_ENABLED:"false"},"school-a",false,false);
 check({...enabled,ADMINERVA_MATCHING_PREPARATION_ENABLED:undefined},"school-a",false,false);
 for(const value of ["TRUE","1",true,null,""]){
  check({...enabled,ADMINERVA_MATCHING_PREPARATION_ENABLED:value},"school-a",false,false);
  check({...enabled,ADMINERVA_MATCHING_LIFECYCLE_ENABLED:value},"school-a",false,false);
 }
 for(const value of ["","*","school-a,*","school-a,","school-a,,school-b","school-a,other/school","school-a, bad id","school-a,"+"x".repeat(129),undefined,["school-a"]])
  check({...enabled,ADMINERVA_MATCHING_SCHOOLS:value},"school-a",false,false);
 for(const school of [undefined,null,{}, " school-a ","*"])check(enabled,school,false,false);
 const snapshot=matchingRolloutConfiguration(enabled);enabled.ADMINERVA_MATCHING_SCHOOLS="school-c";
 assert.equal(snapshot.matchingLifecycleEnabled("school-a"),true);
 assert.equal(snapshot.matchingLifecycleEnabled("school-c"),false);
 assert.match(indexSource,/matchingRolloutConfiguration\(process\.env\)/);
 assert.match(indexSource,/createSchoolAssessmentService\(\{db,identificationDeploymentEnabled,\.\.\.matchingRollout\}\)/);
});

 test("multiple-answer foundation uses exact canonical selection and remains unregistered",()=>{
 const {freezeMultipleAnswerQuestions,normalizeMultipleAnswerResponses,checkedMultipleAnswerScores,isObjectiveSource}=require("../functions/multiple-choice-assessment.js");

 const options=[{id:"a",text:"Alpha"},{id:"b",text:"Beta"},{id:"c",text:"Gamma"}];
 const draft=[{id:"m1",prompt:"Select two.",points:3,selectionMode:"multiple",options,correctOptionIds:["c","a"],learningSupport:{correctFeedback:"Well done"}},{id:"m2",prompt:"Select all.",points:2,selectionMode:"multiple",options,correctOptionIds:["a","b","c"]}];
 const frozen=freezeMultipleAnswerQuestions(draft);
 assert.deepEqual(frozen.key[0].correctOptionIds,["a","c"]);
 assert.equal(frozen.questions[0].selectionMode,"multiple");
 assert.equal(JSON.stringify(frozen.questions).includes("correctOption"),false);
 assert.equal(JSON.stringify(frozen.questions).includes("learningSupport"),false);
 assert.deepEqual(frozen.rubric,[{name:"Question 1",points:3},{name:"Question 2",points:2}]);
 const correct=[{questionId:"m2",optionIds:["c","b","a"]},{questionId:"m1",optionIds:["c","a"]}];
 assert.deepEqual(normalizeMultipleAnswerResponses(frozen.questions,correct),[{questionId:"m1",optionIds:["a","c"]},{questionId:"m2",optionIds:["a","b","c"]}]);
 const score=answers=>checkedMultipleAnswerScores(frozen.questions,frozen.key,answers,frozen.rubric);
 assert.equal(score(correct).awarded,5);
 assert.equal(score(correct).total,5);
 assert.equal(score(correct).criteria[0].comment,"Correct · Well done");
 for(const ids of [["a"],["a","b"],["a","b","c"]])assert.equal(score([{questionId:"m1",optionIds:ids}]).awarded,0);
 assert.equal(score([]).criteria[0].comment,"Unanswered");
 assert.deepEqual(normalizeMultipleAnswerResponses(frozen.questions,[{questionId:"m1",optionIds:[]}]),[]);
 for(const ids of [["a","a"],["a","x"],["a"],[]])assert.throws(()=>freezeMultipleAnswerQuestions([{...draft[0],correctOptionIds:ids}]));
 assert.throws(()=>freezeMultipleAnswerQuestions([{...draft[0],correctOptionId:"a"}]));
 assert.throws(()=>freezeMultipleAnswerQuestions([draft[0],draft[0]]));
 assert.throws(()=>freezeMultipleAnswerQuestions([{...draft[0],selectionMode:"single"}]));
 for(const answers of [[{questionId:"m1",optionIds:["a","a"]}],[{questionId:"m1",optionIds:["x"]}],[{questionId:"x",optionIds:[]}],[{questionId:"m1",optionIds:[]},{questionId:"m1",optionIds:["a"]}],[{questionId:"m1",optionIds:["a"],correct:true}],[{questionId:"m1",optionId:"a"}]])assert.throws(()=>score(answers));
 assert.throws(()=>checkedMultipleAnswerScores(frozen.questions,frozen.key.slice().reverse(),correct,frozen.rubric));
 assert.throws(()=>checkedMultipleAnswerScores(frozen.questions,frozen.key,correct,[{name:"Question 1",points:4},frozen.rubric[1]]));
 assert.throws(()=>normalizeMultipleAnswerResponses([{...frozen.questions[0],correctOptionIds:["a","c"]}],[]));
 assert.equal(isObjectiveSource("multiple_answer"),false);
 assert.throws(()=>freezeQuestions(draft));
});

 test("multiple-answer private blueprints use canonical frozen content without registering submission",()=>{
 const {isObjectiveSource}=require("../functions/multiple-choice-assessment.js");
 const draft={title:"Multiple answers",defaultSubmissionSource:"multiple_answer",multipleAnswerQuestions:[{id:"q",prompt:"Select two",selectionMode:"multiple",points:4,options:[{id:"a",text:"A"},{id:"b",text:"B"},{id:"c",text:"C"}],correctOptionIds:["b","a"]}],choiceSettings:{version:1,shuffleQuestions:true,shuffleChoices:false}};
 const content=reusableContent(draft);
 assert.equal(content.defaultSubmissionSource,"multiple_answer");
 assert.deepEqual(content.multipleAnswerQuestions[0].correctOptionIds,["a","b"]);
 assert.deepEqual(content.rubric,[{name:"Question 1",points:4}]);
 assert.equal(content.choiceSettings.shuffleQuestions,true);
 assert.deepEqual(reusableContent(content),content);
 assert.throws(()=>reusableContent({...draft,personalization:{enabled:true}}));
 assert.throws(()=>reusableContent({...draft,multipleAnswerQuestions:[{...draft.multipleAnswerQuestions[0],correctOptionIds:["a"]}]}));
 assert.equal(isObjectiveSource("multiple_answer"),false);
});

 test("multiple-answer frozen deployment projection and deterministic public presentation stay unregistered",()=>{
 const {multipleAnswerDeploymentContent,multipleAnswerPresentation,isObjectiveSource}=require("../functions/multiple-choice-assessment.js");

 const opts=[{id:"a",text:"Alpha"},{id:"b",text:"Beta"},{id:"c",text:"Gamma"}];
 const draft=[{id:"q1",selectionMode:"multiple",prompt:"First",points:3,options:opts,correctOptionIds:["c","a"],learningSupport:{hint:"Private hint",hintEnabled:true,correctFeedback:"Private feedback"}},{id:"q2",selectionMode:"multiple",prompt:"Second",points:2,options:opts,correctOptionIds:["b","c"]}];
 const settings={version:1,shuffleQuestions:true,shuffleChoices:true};
 const frozen=multipleAnswerDeploymentContent(draft,settings),pub=frozen.publicContent;
 assert.equal(pub.rubricMax,5);assert.deepEqual(pub.choiceSettings,settings);
 assert.deepEqual(frozen.privateContent.multipleAnswerKey[0].correctOptionIds,["a","c"]);
 assert.equal(frozen.privateContent.multipleAnswerKey[0].learningSupport.hint,"Private hint");
 for(const secret of ["correctOption","learningSupport","Private hint","Private feedback","multipleAnswerKey"])assert.equal(JSON.stringify(pub).includes(secret),false);
 draft[0].prompt="Changed later";draft[0].correctOptionIds[0]="b";opts[0].text="Changed";
 assert.equal(pub.multipleAnswerQuestions[0].prompt,"First");assert.equal(pub.multipleAnswerQuestions[0].options[0].text,"Alpha");
 assert.deepEqual(frozen.privateContent.multipleAnswerKey[0].correctOptionIds,["a","c"]);
 const identity={schoolId:"school",taskId:"task",personId:"person"};
 const shown=multipleAnswerPresentation(pub.multipleAnswerQuestions,settings,identity);
 assert.deepEqual(shown,multipleAnswerPresentation(pub.multipleAnswerQuestions,settings,{...identity,uid:"replacement"}));
 assert.deepEqual(shown.questions.map(q=>q.id),shown.order.map(i=>pub.multipleAnswerQuestions[i].id));
 assert.ok(shown.questions.every(q=>q.selectionMode==="multiple"));
 assert.ok(shown.questions.every(q=>q.options.map(o=>o.id).sort().join("")==="abc"));
 assert.deepEqual(multipleAnswerPresentation(pub.multipleAnswerQuestions,settings,identity,{includeQuestions:false}),{questions:[],order:shown.order});
 for(const secret of ["correctOption","learningSupport","Private hint","Private feedback"])assert.equal(JSON.stringify(shown).includes(secret),false);
 assert.deepEqual(multipleAnswerPresentation(pub.multipleAnswerQuestions,undefined,identity).questions,pub.multipleAnswerQuestions);
 for(const id of [{}, {...identity,schoolId:""},{...identity,personId:" "},null])assert.throws(()=>multipleAnswerPresentation(pub.multipleAnswerQuestions,settings,id));
 assert.throws(()=>multipleAnswerPresentation([{...pub.multipleAnswerQuestions[0],correctOptionIds:["a","c"]}],settings,identity));
 assert.throws(()=>multipleAnswerPresentation(pub.multipleAnswerQuestions,settings,identity,{includeQuestions:"false"}));
 assert.throws(()=>multipleAnswerDeploymentContent(draft,{version:2}));
 assert.equal(isObjectiveSource("multiple_answer"),false);
});

 test("multiple-answer cloud draft and immutable evidence codecs preserve canonical selection sets without registering the source",()=>{
 const {freezeMultipleAnswerQuestions,isObjectiveSource}=require("../functions/multiple-choice-assessment.js");
 const {normalizeDraftPayload}=require("../functions/school-assessment-submissions.js");
 const {createHash}=require("node:crypto");

 const source="multiple_answer";
 const draft=[{id:"q2",prompt:"Select two",selectionMode:"multiple",points:3,options:[{id:"b",text:"B"},{id:"a",text:"A"},{id:"c",text:"C"}],correctOptionIds:["b","c"]},{id:"q1",prompt:"Select all",selectionMode:"multiple",points:2,options:[{id:"a",text:"A"},{id:"b",text:"B"}],correctOptionIds:["a","b"]}];
 const frozen=freezeMultipleAnswerQuestions(draft),questions=frozen.questions;
 const raw={answers:[{questionId:"q1",optionIds:["b","a"]},{questionId:"q2",optionIds:["c","b"]}]};
 const canonical={answers:[{questionId:"q2",optionIds:["b","c"]},{questionId:"q1",optionIds:["a","b"]}]};
 const payload=normalizePayload(source,{...raw,schoolId:"untrusted",expectedRevision:2},questions);
 assert.deepEqual(payload,canonical);
 assert.deepEqual(normalizeDraftPayload(source,raw,questions),canonical);
 assert.equal(digestSubmission(source,payload),digestSubmission(source,normalizePayload(source,canonical,questions)));
 assert.equal(digestSubmission(source,payload).length,64);
 assert.notEqual(digestSubmission(source,payload),digestSubmission(source,raw));
 assert.notEqual(digestSubmission(source,payload),digestSubmission("multiple_choice",payload));
 assert.notEqual(digestSubmission(source,payload),digestSubmission(source,{...payload,extra:true}));
 assert.notEqual(digestSubmission(source,payload),digestSubmission(source,{answers:[{questionId:"q2",optionIds:["b"]},payload.answers[1]]}));
 assert.deepEqual(normalizeDraftPayload(source,{answers:[]},questions),{answers:[]});
 assert.deepEqual(normalizePayload(source,{answers:[{questionId:"q2",optionIds:[]}]},questions),{answers:[]});
 assert.deepEqual(normalizeDraftPayload(source,{answers:[{questionId:"q2",optionIds:["b"]}]},questions),{answers:[{questionId:"q2",optionIds:["b"]}]});
 for(const input of [null,[],{}, {answers:null},{answers:[{questionId:"q2",optionIds:["b","b"]}]},{answers:[{questionId:"q2",optionIds:["x"]}]},{answers:[{questionId:"x",optionIds:[]}]},{answers:[{questionId:"q1",optionIds:[],correct:true}]},{answers:[{questionId:"q2",optionIds:[]},{questionId:"q2",optionIds:["b"]}]}]){
  assert.throws(()=>normalizePayload(source,input,questions));
  assert.throws(()=>normalizeDraftPayload(source,input,questions));
 }
 assert.throws(()=>digestSubmission("unregistered",{answers:[]}));
 assert.equal(isObjectiveSource(source),false);
 const single=freezeQuestions([{id:"s",prompt:"Single",points:1,options:[{id:"a",text:"A"},{id:"b",text:"B"}],correctOptionId:"a"}]);
 assert.deepEqual(normalizePayload("multiple_choice",{answers:[{questionId:"s",optionId:"a"}]},single.questions),{answers:[{questionId:"s",optionId:"a"}]});
 assert.equal(digestSubmission("text",{response:"legacy"}),createHash("sha256").update(JSON.stringify({source:"text",payload:{response:"legacy"}})).digest("hex"));
});

 test("multiple-answer transaction capability is server-injected and defaults to unavailable",()=>{
 const {multipleAnswerTransactionAllowed}=require("../functions/school-assessment-submissions.js");
 const {isObjectiveSource}=require("../functions/multiple-choice-assessment.js");
 const indexSource=readFileSync(new URL("../functions/index.js",import.meta.url),"utf8");

 const task={schoolId:"school-a",submissionSource:"multiple_answer",multipleAnswerLifecycleVersion:1,
  submissionPolicy:{version:1,mode:"single"},lifecycle:"active",opensAt:{toMillis:()=>1},dueAt:{toMillis:()=>2}};
 const allowed=id=>id==="school-a";
 assert.equal(multipleAnswerTransactionAllowed(task,"school-a",allowed),true);
 assert.equal(multipleAnswerTransactionAllowed({...task,submissionPolicy:{version:1,mode:"coursework"}},"school-a",allowed),true);
 for(const capability of [undefined,null,true,()=>1,()=>false,()=> "true"])assert.equal(multipleAnswerTransactionAllowed(task,"school-a",capability),false);
 for(const bad of [{schoolId:"school-b"},{submissionSource:"text"},{multipleAnswerLifecycleVersion:undefined},{multipleAnswerLifecycleVersion:2},{submissionPolicy:{version:1,mode:"other"}},{submissionPolicy:{version:2,mode:"single"}},{lifecycle:"unknown"},{lifecycle:undefined},{manualOpenRequired:true},{opensAt:null},{dueAt:{toMillis:()=>0}},{dueAt:{toMillis:()=>NaN}},{allowLateSubmissions:"true"}])
  assert.equal(multipleAnswerTransactionAllowed({...task,...bad},"school-a",allowed),false);
 assert.equal(multipleAnswerTransactionAllowed(task,"school-b",()=>true),false);
 assert.equal(multipleAnswerTransactionAllowed(task,"school-a",id=>id==="school-b"),false);
 assert.match(indexSource,/createSchoolAssessmentSubmissionService\(\{db\}\)/);
 assert.equal(isObjectiveSource("multiple_answer"),false);
});

 test("multiple-answer Gradebook capability, release window and frozen score binding",()=>{
 const {multipleAnswerGradebookAllowed,assertMultipleAnswerGradeReady}=require("../functions/school-gradebook.js");
 const {choiceReleaseAllowed,isObjectiveSource}=require("../functions/multiple-choice-assessment.js");
 const {digestSubmission}=require("../functions/school-assessment-submissions.js");
 const indexSource=readFileSync(new URL("../functions/index.js",import.meta.url),"utf8");

 const task={schoolId:"school-a",submissionSource:"multiple_answer",status:"deployed",published:true,multipleAnswerLifecycleVersion:1,submissionPolicy:{version:1,mode:"single"},lifecycle:"active",opensAt:{toMillis:()=>1},dueAt:{toMillis:()=>10},rubric:[{name:"Question 1",points:3}]};
 const enabled=id=>id==="school-a";
 assert.equal(multipleAnswerGradebookAllowed(task,"school-a",enabled),true);
 for(const invalid of [{published:false},{status:"draft"},{multipleAnswerLifecycleVersion:undefined},{schoolId:"school-b"},{manualOpenRequired:true}])assert.equal(multipleAnswerGradebookAllowed({...task,...invalid},"school-a",enabled),false);
 assert.equal(multipleAnswerGradebookAllowed(task,"school-a"),false);
 assert.equal(multipleAnswerGradebookAllowed(task,"school-a",()=>false),false);
 assert.equal(choiceReleaseAllowed(task,10),false);
 assert.equal(choiceReleaseAllowed(task,11),true);
 assert.equal(choiceReleaseAllowed({...task,allowLateSubmissions:true},11),false);
 assert.equal(choiceReleaseAllowed({...task,lifecycle:"closed",allowLateSubmissions:true},5),true);
 assert.equal(choiceReleaseAllowed({...task,lifecycle:"archived"},11),false);
 assert.equal(isObjectiveSource("multiple_answer"),false);
 const payload={answers:[{questionId:"q",optionIds:["a","b"]}]};
 const submission={personId:"person",studentUid:"student",submissionSource:"multiple_answer",currentVersion:1,payload,submissionDigest:digestSubmission("multiple_answer",payload)};
 const grade={gradeSchema:"rubric_v1",evidenceType:"multiple_answer",personId:"person",studentUid:"student",submissionVersion:1,submissionDigest:submission.submissionDigest,awarded:3,total:3,pending:0,criteria:[{name:"Question 1",maximum:3,awardedPoints:3,pendingPoints:0,comment:"Correct"}]};
 assert.doesNotThrow(()=>assertMultipleAnswerGradeReady(grade,task,submission));
 for(const invalid of [{gradeSchema:"legacy_scalar_v1"},{evidenceType:"multiple_choice"},{personId:"other"},{studentUid:"other"},{submissionVersion:2},{submissionDigest:"stale"},{awarded:2},{total:4},{pending:1},{criteria:[{awardedPoints:1,pendingPoints:0}]}])assert.throws(()=>assertMultipleAnswerGradeReady({...grade,...invalid},task,submission));
 assert.throws(()=>assertMultipleAnswerGradeReady(grade,task,{...submission,submissionSource:"multiple_choice"}));
 assert.throws(()=>assertMultipleAnswerGradeReady(grade,task,{...submission,payload:{answers:[]}}));
 assert.match(indexSource,/createSchoolGradebookService\(\{db\}\)/);
});

test("multiple-answer analysis counts exact sets and independent option frequencies",()=>{
 const {freezeMultipleAnswerQuestions,summarizeMultipleAnswerResponses}=require("../functions/multiple-choice-assessment.js");
 const frozen=freezeMultipleAnswerQuestions([{id:"q",prompt:"Select all",selectionMode:"multiple",points:3,options:[{id:"a",text:"A"},{id:"b",text:"B"},{id:"c",text:"C"}],correctOptionIds:["a","b"]}]);
 const summary=answers=>summarizeMultipleAnswerResponses(frozen.questions,frozen.key,frozen.rubric,answers);
 const row=optionIds=>[{questionId:"q",optionIds}];
 const data=summary([row(["b","a"]),row(["a"]),row(["a","b","c"]),[]]);
 assert.equal(data.responses,4);assert.equal(data.mean,0.75);assert.equal(data.min,0);assert.equal(data.max,3);
 assert.deepEqual(data.distribution,[{score:0,count:3},{score:3,count:1}]);
 assert.equal(data.items[0].correct,1);assert.equal(data.items[0].unanswered,1);
 assert.deepEqual(data.items[0].options.map(o=>o.count),[3,2,1]);
 assert.deepEqual(data.items[0].options.map(o=>o.correct),[true,true,false]);
 assert.equal(summary([]).mean,null);
 assert.throws(()=>summary([row(["a","a"])]));
 assert.throws(()=>summary([row(["unknown"])]));
 assert.throws(()=>summary(Array(201).fill([])));
 assert.throws(()=>summarizeMultipleAnswerResponses(frozen.questions,[],frozen.rubric,[]));
});

test("teacher Multiple Answer review renders all selections and gates release",()=>{
 const source=readFileSync(new URL("../js/repo-review/v4-gradebook.mjs",import.meta.url),"utf8");
 const start=source.indexOf("  function renderGeneralEvidence("),end=source.indexOf("  async function verifyGithubEvidence(",start);
 assert.ok(start>=0&&end>start);
 const nodes=new Map();
 function make(tag,cls,text){return {tag,cls,textContent:text||"",children:[],append(...rows){this.children.push(...rows)},replaceChildren(...rows){this.children=rows;this.textContent=""},classList:{toggle(){}}};}
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,make("div",""));return nodes.get(id);}};
 const task={submissionSource:"multiple_answer",multipleAnswerQuestions:[{id:"q",prompt:"Prompt",points:3,options:[{id:"a",text:"Alpha"},{id:"b",text:"Beta"},{id:"c",text:"Gamma"}]},{id:"q2",prompt:"Another",points:1,options:[{id:"a",text:"A"},{id:"b",text:"B"}]}]};
 const render=new Function("document","make","currentTask","objectiveSource","renderAssessmentContent",source.slice(start,end)+";return renderGeneralEvidence;")(document,make,task,x=>x==="multiple_answer",(el,txt)=>{el.textContent=txt});
 render({payload:{answers:[{questionId:"q",optionIds:["b","a"]}]},version:1});
 const body=nodes.get("gbV4GeneralBody");
 assert.equal(body.children.length,2);
 assert.equal(body.children[0].children[2].textContent,"2 selected");
 assert.equal(body.children[0].children[3].textContent,"Alpha");
 assert.equal(body.children[0].children[4].textContent,"Beta");
 assert.equal(body.children[1].children[2].textContent,"Unanswered");
 for(const answers of [[{questionId:"q",optionIds:["x"]}],[{questionId:"q",optionIds:["a","a"]}],[{questionId:"x",optionIds:[]}]])assert.throws(()=>render({payload:{answers}}));
 const a=source.indexOf("const objectiveSource="),b=source.indexOf("function sourceApi(",a);
 const api=new Function(source.slice(a,b)+";return {objectiveSource,choiceReleaseReady};")();
 assert.equal(api.objectiveSource("multiple_answer"),true);
 assert.equal(api.choiceReleaseReady({submissionSource:"multiple_answer",lifecycle:"active",dueAt:Date.now()+60000}),false);
 assert.equal(api.choiceReleaseReady({submissionSource:"multiple_answer",lifecycle:"closed"}),true);
});

test("multiple-answer preparation reuses the revision-bound classroom retry journal",async()=>{
 const {readDeploymentRecovery,writeDeploymentRecovery,clearDeploymentRecovery}=await import("../js/assessment/teacher-deployment-recovery.mjs");
 const mem=new Map(),db={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
 const scope={uid:"t",schoolId:"s",blueprintId:"b"},row={version:1,...scope,settings:{blueprintId:"b",expectedBlueprintRevision:2,submissionSource:"multiple_answer",opensAt:"2026-12-29T00:00:00Z",dueAt:"2026-12-30T00:00:00Z",allowLateSubmissions:false,manualOpenRequired:false},entries:[{offeringId:"c",requestKey:"k",confirmed:false}]};
 assert.equal(readDeploymentRecovery(db,scope),null);
 assert.equal(writeDeploymentRecovery(db,scope,row).settings.submissionSource,"multiple_answer");
 assert.equal(readDeploymentRecovery(db,scope).settings.expectedBlueprintRevision,2);
 assert.equal(readDeploymentRecovery(db,{...scope,schoolId:"other"}),null);
 assert.throws(()=>writeDeploymentRecovery(db,scope,{...row,settings:{...row.settings,manualOpenRequired:true}}));
 assert.throws(()=>writeDeploymentRecovery(db,scope,{...row,settings:{...row.settings,expectedBlueprintRevision:3}}));
 assert.equal(writeDeploymentRecovery(db,scope,{...row,entries:[{...row.entries[0],confirmed:true}]}).entries[0].confirmed,true);
 assert.equal(writeDeploymentRecovery(db,scope,row).entries[0].confirmed,true);
 clearDeploymentRecovery(db,scope,row);
 assert.equal(readDeploymentRecovery(db,scope),null);
});
