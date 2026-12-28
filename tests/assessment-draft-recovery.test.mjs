import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {validateQuestionEnhancement,constrainQuestionProposal,inspectQuestionDrafts,shouldPreselectLearningSupport,resolveReviewedLearningSupport,normalizeQuestionSetRequest,questionSetPayload,validateQuestionSet,summarizeQuestionSet,normalizeRubricGenerationRequest,rubricGenerationPayload,validateRubricGeneration} from "../js/assessment/question-ai-enhancement.mjs";
import {
  assessmentDraftKey,draftPayload,sameDraftPayload,readDeviceAssessmentDraft,
  writeDeviceAssessmentDraft,preserveRecoveryAssessmentDraft,readRecoveryAssessmentDraft,
  clearDeviceAssessmentDraft
} from "../js/student/assessment-draft-recovery.mjs";

function storage({limit=false}={}){
  const items=new Map();
  return {
    getItem:key=>items.get(key)??null,
    setItem:(key,value)=>{if(limit)throw Error("quota exceeded");items.set(key,value);},
    removeItem:key=>items.delete(key)
  };
}
const context={uid:"learner-uid",schoolId:"school-one",taskId:"task-one",source:"text"};
test("a student recovery draft is distinct per school, login, task and response type",()=>{
  assert.notEqual(assessmentDraftKey(context),assessmentDraftKey({...context,uid:"other"}));
  assert.notEqual(assessmentDraftKey(context),assessmentDraftKey({...context,schoolId:"school-two"}));
  assert.notEqual(assessmentDraftKey(context),assessmentDraftKey({...context,taskId:"other"}));
  assert.notEqual(assessmentDraftKey(context),assessmentDraftKey({...context,source:"link"}));
  const db=storage(),payload={response:"Student code / explanation\nUnicode: ß 一"};
  assert.equal(writeDeviceAssessmentDraft(db,context,{payload,pending:true,revision:2,submissionVersion:0}),true);
  assert.deepEqual(readDeviceAssessmentDraft(db,context).payload,payload);
  assert.equal(readDeviceAssessmentDraft(db,{...context,uid:"other"}),null);
  assert.equal(readDeviceAssessmentDraft(db,{...context,schoolId:"other"}),null);
});
test("unfinished text and links can be saved before they satisfy final submission validation",()=>{
  assert.deepEqual(draftPayload("text",{response:""}),{response:""});
  assert.deepEqual(draftPayload("link",{url:"https://not-complete",note:"not yet done"}),{
    url:"https://not-complete",note:"not yet done"});
  assert.equal(sameDraftPayload("link",{url:"",note:"a"},{url:"",note:"b"}),false);
  assert.equal(sameDraftPayload("text",{response:"a"},{response:"a"}),true);
});
test("losing drafts have discoverable local recovery copies even after active draft clears",()=>{
  const db=storage(),payload={response:"Unsynced draft on computer A"};
  assert.equal(preserveRecoveryAssessmentDraft(db,context,{
    ...context,payload,pending:true,revision:3}),true);
  assert.equal(writeDeviceAssessmentDraft(db,context,{
    payload:{response:"Cloud draft from computer B"},pending:false,revision:4}),true);
  clearDeviceAssessmentDraft(db,context);
  assert.equal(readDeviceAssessmentDraft(db,context),null);
  assert.deepEqual(readRecoveryAssessmentDraft(db,context).payload,payload);
});
test("storage corruption or quota pressure never creates a false confirmed save",()=>{
  const db=storage({limit:true});
  assert.equal(writeDeviceAssessmentDraft(db,context,{
    payload:{response:"Unsent"},pending:true}),false);
  assert.equal(preserveRecoveryAssessmentDraft(db,context,{
    payload:{response:"Unsent"}}),false);
  assert.equal(readDeviceAssessmentDraft(db,context),null);
  const bad=storage();
  bad.setItem(assessmentDraftKey(context),"{incomplete");
  assert.equal(readDeviceAssessmentDraft(bad,context),null);
});
test("school draft and submitted evidence remain server-authoritative and separate",()=>{
  const backend=readFileSync("functions/school-assessment-submissions.js","utf8");
  const rules=readFileSync("firestore.rules","utf8");
  assert.match(backend,/if\(input\.action==="get_draft"\)/);
  assert.match(backend,/if\(input\.action==="save_draft"\)/);
  assert.match(backend,/assessment_response_drafts\//);
  assert.match(backend,/verifyMembership\(tx,"student"\)/);
  assert.match(backend,/rowKey\(personId,offeringId\)/);
  assert.match(backend,/newer cloud draft is already saved/);
  assert.match(backend,/tx\.delete\(draftRef\)/);
  const indexPolicy=JSON.parse(readFileSync("firestore.indexes.json","utf8"));
  assert.deepEqual(indexPolicy.fieldOverrides.find(row=>
    row.collectionGroup==="assessment_response_drafts"&&row.fieldPath==="payload"),{
      collectionGroup:"assessment_response_drafts",fieldPath:"payload",indexes:[]
    });
  assert.match(rules,/match \/schools\/\{schoolId\}\/\{record=\*\*\} \{ allow read, write: if false;/);
});

test("recovered student cloud drafts use canonical person identity and preserve historical submission ownership",()=>{
  const backend=readFileSync("functions/school-assessment-submissions.js","utf8");
  assert.match(backend,/assessment_response_drafts\/"\+hash\(ctx\.schoolId,taskId,personId\)/);
  assert.match(backend,/resolveStudentSubmission\(personId,person\.data\(\),ref=>tx\.get\(ref\)\)/);
  assert.match(backend,/studentRecordUidAllowed\(person\.data\(\),ctx\.uid,submission\.data\(\)\.studentUid\)/);
  assert.match(backend,/tx\.delete\(draftRef\)/);
});

test("memory-only draft cannot be discarded by Close or Escape before cloud confirmation",()=>{
  const client=readFileSync("js/student/v4-assessments.mjs","utf8");
  assert.match(client,/function mayCloseGeneralSubmission\(\)/);
  assert.match(client,/session\.memoryDraft\?\.pending/);
  assert.match(client,/if\(generalBusy\|\|!mayCloseGeneralSubmission\(\)\)return/);
  assert.match(client,/if\(generalBusy\|\|!mayCloseGeneralSubmission\(\)\)\{event\.preventDefault\(\);return;\}/);
});

test("identification recovery preserves typed answers without exposing answer keys",()=>{
 const idContext={...context,source:"identification"};
 const original={answers:[{questionId:"q1",text:"  Hyper Text Markup Language  "},{questionId:"q2",text:" Pa "}]};
 assert.deepEqual(draftPayload("identification",{answers:[...original.answers].reverse()}),original);
 assert.equal(sameDraftPayload("identification",original,{answers:[{questionId:"q1",text:original.answers[0].text.trim()},original.answers[1]]}),false);
 assert.throws(()=>draftPayload("identification",{answers:[original.answers[0],original.answers[0]]}));
 assert.throws(()=>draftPayload("identification",{answers:[{questionId:"q1",text:"x".repeat(501)}]}));
 const db=storage();
 assert.equal(writeDeviceAssessmentDraft(db,idContext,{payload:original,pending:true,revision:2}),true);
 assert.deepEqual(readDeviceAssessmentDraft(db,idContext).payload,original);
 assert.equal(readDeviceAssessmentDraft(db,{...idContext,schoolId:"other"}),null);
 assert.equal(readDeviceAssessmentDraft(db,{...idContext,source:"multiple_choice"}),null);
 const saved=readDeviceAssessmentDraft(db,idContext);
 assert.equal(preserveRecoveryAssessmentDraft(db,idContext,saved),true);
 clearDeviceAssessmentDraft(db,idContext);
 assert.deepEqual(readRecoveryAssessmentDraft(db,idContext).payload,original);
 const service=readFileSync("functions/school-gradebook.js","utf8");
 assert.match(service,/identification_review","identification_preview"/);
 assert.match(service,/previewOnly:true/);
 const student=readFileSync("js/student/v4-assessments.mjs","utf8");
 assert.match(student,/expectedDraftRevision:session\.revision/);
 assert.match(student,/data-identification-answer/);
});

test("delayed response saves cannot acquire another school or login scope",async()=>{
 const source=readFileSync("js/student/v4-assessments.mjs","utf8");
 const start=source.indexOf("  async function scopedDraft("),end=source.indexOf("  function setDraftInputsEnabled",start);
 assert.ok(start>=0&&end>start);
 const auth={currentUser:{uid:"student"}},lease={schoolId:"school-a"},scope={current:{schoolId:"school-a"},assertLease(value){if(value!==lease)throw Error("Stale lease");}};
 const calls=[],api=async input=>{calls.push(input);return {data:{revision:1}};};
 const scoped=new Function("picker","auth","generalSubmissionsApi",source.slice(start,end)+";return scopedDraft;")({scope},auth,api);
 const session={context:{uid:"student",schoolId:"school-a",taskId:"task-a"},lease};
 assert.deepEqual(await scoped(session,"save_draft",{schoolId:"other",taskId:"other",answers:[]}),{revision:1});
 assert.equal(calls[0].schoolId,"school-a");assert.equal(calls[0].taskId,"task-a");
 scope.current.schoolId="school-b";await assert.rejects(scoped(session,"save_draft"),/school or login changed/);
 scope.current.schoolId="school-a";auth.currentUser.uid="other";await assert.rejects(scoped(session,"submit"),/school or login changed/);
 auth.currentUser.uid="student";await assert.rejects(scoped({...session,lease:{}},"save_draft"),/Stale lease/);
 assert.equal(calls.length,1);
 assert.equal((source.match(/session\.memoryDraft\|\|readDeviceAssessmentDraft\(deviceDraftStorage,session\.context\)/g)||[]).length,3);
 assert.match(source,/Submission confirmed; assignment refresh failed/);
});

test("matching drafts retain partial selected IDs under existing school and login scope",()=>{
 const scope={...context,source:"matching"},db=storage(),payload={answers:[{questionId:"p2",optionId:"b"},{questionId:"p1",optionId:"a"}]};
 assert.equal(writeDeviceAssessmentDraft(db,scope,{payload,pending:true,revision:4,submissionVersion:1}),true);
 const stored=readDeviceAssessmentDraft(db,scope);
 assert.equal(stored.revision,4);assert.equal(stored.submissionVersion,1);
 assert.equal(sameDraftPayload("matching",stored.payload,payload),true);
 assert.equal(readDeviceAssessmentDraft(db,{...scope,schoolId:"other"}),null);
 assert.equal(readDeviceAssessmentDraft(db,{...scope,source:"multiple_choice"}),null);
 assert.throws(()=>draftPayload("matching",{answers:[payload.answers[0],payload.answers[0]]}));
 assert.equal(preserveRecoveryAssessmentDraft(db,scope,stored),true);
 clearDeviceAssessmentDraft(db,scope);
 assert.deepEqual(readRecoveryAssessmentDraft(db,scope).payload,stored.payload);
});

test("explicit device/cloud choice pauses autosave and keeps the chosen response when storage fills",()=>{
 const source=readFileSync("js/student/v4-assessments.mjs","utf8");
 const start=source.indexOf("  function offerDraftConflict("),end=source.indexOf("  async function restoreGeneralCloudDraft(",start);
 assert.ok(start>=0&&end>start);
 const scope={...context,source:"matching"},device={answers:[{questionId:"p1",optionId:"a"}]},cloud={answers:[{questionId:"p1",optionId:"b"}]};
 const callbacks=[],backups=[],scheduled=[],enabled=[],messages=[],applied=[],cancelled=[];
 const node=()=>({addEventListener(event,cb){callbacks.push(cb);}});
 const conflict=new Function("setDraftInputsEnabled","showDraftStatus","node","preserveRecoveryAssessmentDraft","deviceDraftStorage","applyGeneralPayload","draftPayload","writeDeviceAssessmentDraft","recoveryChoices","scheduleGeneralCloudDraft","clearTimeout",source.slice(start,end)+";return offerDraftConflict;")(
 value=>enabled.push(value),(session,msg)=>messages.push(msg),node,(db,ctx,row)=>{backups.push(row);return true;},{},(type,payload)=>applied.push(payload),draftPayload,()=>false,{replaceChildren(){}},session=>scheduled.push(session.memoryDraft),id=>cancelled.push(id));
 const session={context:scope,revision:3,submissionVersion:0,timer:7,conflict:false,remoteVerified:true,memoryDraft:{payload:device,pending:true}};
 conflict(session,{payload:device,pending:true},cloud);
 assert.equal(session.conflict,true);assert.equal(session.timer,null);assert.deepEqual(cancelled,[7]);assert.deepEqual(enabled,[false]);assert.equal(scheduled.length,0);
 callbacks[1]();
 assert.equal(session.conflict,false);assert.deepEqual(applied.at(-1),cloud);assert.deepEqual(backups.at(-1).payload,device);assert.equal(session.memoryDraft.pending,false);assert.deepEqual(session.memoryDraft.payload,cloud);assert.equal(scheduled.length,0);
 conflict(session,{payload:device,pending:true},cloud);
 callbacks[2]();
 assert.equal(session.conflict,false);assert.equal(session.memoryDraft.pending,true);assert.deepEqual(session.memoryDraft.payload,device);assert.deepEqual(backups.at(-1).payload,cloud);assert.equal(scheduled.length,1);
});


test("AI question review rejects normalized duplicate options, including after preserving the correct answer",()=>{
 const original={prompt:"Choose one",options:["Café","Other","Third"],correctIndex:0};
 assert.throws(()=>validateQuestionEnhancement({prompt:"Choose one",options:["Café","Cafe\u0301","Third"],correctIndex:0},3),/duplicate/);
 assert.throws(()=>validateQuestionEnhancement({prompt:"Choose one",options:["New York","New  York","Third"],correctIndex:0},3),/duplicate/);
 const proposal={prompt:"Choose one",options:["Replacement","Cafe\u0301","Third"],correctIndex:0};
 assert.throws(()=>constrainQuestionProposal(original,proposal,"distractors"),/duplicate/);
 assert.deepEqual(constrainQuestionProposal(original,{...proposal,options:["Replacement","Second","Fourth"]},"distractors").options,["Café","Second","Fourth"]);
 const findings=inspectQuestionDrafts([{id:"q1",prompt:"Café?",options:["One","Two"],correctIndex:0},{id:"q2",prompt:"Cafe\u0301?",options:["One","Two"],correctIndex:0}]);
 assert.match(findings[0].message,/duplicates question 1/);
});
test("AI learning support abstentions never delete teacher content",()=>{
 const before={hint:"Teacher hint",correctFeedback:"Teacher feedback",incorrectFeedback:"Try again",hintEnabled:true};
 assert.equal(shouldPreselectLearningSupport(before.hint,""),false);
 assert.equal(shouldPreselectLearningSupport(before.hint,"   "),false);
 assert.equal(shouldPreselectLearningSupport(before.hint,before.hint),false);
 assert.equal(shouldPreselectLearningSupport(before.hint,"New hint"),true);
 assert.throws(()=>resolveReviewedLearningSupport(before,[{key:"hint",selected:true,value:""}]),/cannot clear/);
 assert.throws(()=>resolveReviewedLearningSupport(before,[{key:"hint",selected:false,value:""}]),/Select at least one/);
 assert.throws(()=>resolveReviewedLearningSupport(before,[{key:"hintEnabled",selected:true,value:"false"}]),/cannot clear/);
 assert.deepEqual(resolveReviewedLearningSupport(before,[{key:"hint",selected:false,value:""},{key:"correctFeedback",selected:true,value:"New feedback"}]),{hint:"Teacher hint",correctFeedback:"New feedback",incorrectFeedback:"Try again"});
});
test("assessment AI review requires explicit key choice and emits draft input after support or identification acceptance",()=>{
 const source=readFileSync(new URL("../js/repo-review/teacher-assessment-library.mjs",import.meta.url),"utf8");
 assert.match(source,/key\.value="keep";key\.disabled=/);
 assert.match(source,/\(mode==="all"\|\|mode==="key"\)&&key\.value!=="keep"/);
 assert.match(source,/resolveReviewedLearningSupport\(before,fields\.map/);
 assert.match(source,/resolveReviewedLearningSupport\(original\.support,chosen\.map/);
 assert.match(source,/answers\.querySelector\("textarea"\)\?\.dispatchEvent/);
});


test("question-set generation enforces the requested distribution and objective references",()=>{
 const request={topic:"Fractions",objectives:["Compare fractions","Solve problems"],counts:{foundational:1,intermediate:1,advanced:0}};
 const rows=[{prompt:"Which fraction equals one half?",options:["1/2","1/3","1/4","2/3"],correctIndex:0,level:"foundational",objectiveIndex:0},{prompt:"Which expression represents the problem?",options:["1+2","1-2","1/2+1/4","1/2-1/4"],correctIndex:2,level:"intermediate",objectiveIndex:1}];
 const valid=validateQuestionSet({questions:rows},request);
 assert.equal(valid.length,2);
 assert.deepEqual(summarizeQuestionSet(valid,2),{count:2,levels:{foundational:1,intermediate:1,advanced:0},objectives:[1,1]});
 assert.throws(()=>validateQuestionSet({questions:rows.slice(0,1)},request),/question count/);
 assert.throws(()=>validateQuestionSet({questions:[rows[0],{...rows[1],level:"advanced"}]},request),/difficulty distribution/);
 assert.throws(()=>validateQuestionSet({questions:[rows[0],{...rows[1],objectiveIndex:2}]},request),/unknown learning objective/);
 assert.throws(()=>validateQuestionSet({questions:rows},request,[" WHICH FRACTION EQUALS ONE HALF? "]),/duplicates/);
 assert.throws(()=>validateQuestionSet({questions:[rows[0],{...rows[1],prompt:rows[0].prompt}]},request),/duplicates/);
 assert.throws(()=>validateQuestionSet({questions:[rows[0],{...rows[1],correctIndex:4}]},request),/answer key/);
 assert.throws(()=>normalizeQuestionSetRequest({...request,counts:{foundational:12,intermediate:1,advanced:0}}),/1–12/);
 assert.throws(()=>normalizeQuestionSetRequest({...request,counts:{foundational:"1",intermediate:1,advanced:0}}),/whole question counts/);
 assert.throws(()=>normalizeQuestionSetRequest({...request,objectives:["Same"," same "]}),/distinct/);
 assert.match(questionSetPayload(request).contents[0].parts[0].text,/not measured difficulty/);
 assert.deepEqual(summarizeQuestionSet(valid.slice(1),2).objectives,[0,1]);
});
test("generated questions remain private, explicitly reviewed and append-only",()=>{
 const source=readFileSync(new URL("../js/repo-review/teacher-assessment-library.mjs",import.meta.url),"utf8");
 assert.match(source,/I reviewed this question and its proposed key; add it/);
 assert.match(source,/snapshot\(\)!==fingerprint/);
 assert.match(source,/const chosen=questions\.filter\(\(_,index\)=>selected\[index\]\.checked\)/);
 assert.match(source,/appendChoiceQuestion\(\{id:choiceId\(\),prompt:q\.prompt,points:1,options,correctOptionId:options\[q\.correctIndex\]\.id\},true\)/);
});


test("True/False generation preserves strict Boolean keys and canonical options",()=>{
 const request={format:"true_false",topic:"Science",objectives:[],counts:{foundational:2,intermediate:0,advanced:0}};
 const rows=[{prompt:"Water freezes at zero degrees Celsius under standard pressure.",isTrue:true,level:"foundational",objectiveIndex:-1},{prompt:"The Moon is a star.",isTrue:false,level:"foundational",objectiveIndex:-1}];
 const valid=validateQuestionSet({questions:rows},request);
 assert.deepEqual(valid.map(row=>row.correctIndex),[0,1]);
 assert.deepEqual(valid[0].options,["True","False"]);
 for(const value of ["false",0,null,undefined])assert.throws(()=>validateQuestionSet({questions:[rows[0],{...rows[1],isTrue:value}]},request),/explicit Boolean/);
 assert.match(questionSetPayload(request).contents[0].parts[0].text,/single unambiguous factual statement/);
});
test("Identification generation validates accepted answers under initial matching settings",()=>{
 const request={format:"identification",topic:"Science",objectives:[],counts:{foundational:1,intermediate:0,advanced:0}};
 const row={prompt:"Name the process by which liquid becomes gas.",acceptedAnswers:["Vaporization","Vaporisation"],level:"foundational",objectiveIndex:-1};
 assert.deepEqual(validateQuestionSet({questions:[row]},request)[0].acceptedAnswers,row.acceptedAnswers);
 for(const answers of [[],[" "],["Answer"," answer "],["a","b","c","d","e","f"]])assert.throws(()=>validateQuestionSet({questions:[{...row,acceptedAnswers:answers}]},request),/accepted answers|nonempty|duplicate/);
 assert.match(questionSetPayload(request).contents[0].parts[0].text,/genuinely equivalent/);
});
test("AI rubric proposals enforce exact totals and canonical criterion syntax",()=>{
 const request={task:"Compare two sources",count:2,total:30};
 const criteria=[{name:"Evidence quality",points:20},{name:"Clarity",points:10}];
 assert.deepEqual(validateRubricGeneration({criteria},request),criteria);
 assert.throws(()=>validateRubricGeneration({criteria:criteria.slice(0,1)},request),/criterion count/);
 assert.throws(()=>validateRubricGeneration({criteria:[criteria[0],{name:" evidence  QUALITY ",points:10}]},request),/Duplicate/);
 for(const points of ["10",null,0,101,10.5])assert.throws(()=>validateRubricGeneration({criteria:[criteria[0],{name:"Clarity",points}]},request),/Invalid rubric/);
 for(const name of ["A | B","A\nB"," "])assert.throws(()=>validateRubricGeneration({criteria:[criteria[0],{name,points:10}]},request),/Invalid rubric/);
 assert.throws(()=>validateRubricGeneration({criteria:[criteria[0],{name:"Clarity",points:11}]},request),/requested total/);
 assert.throws(()=>normalizeRubricGenerationRequest({...request,total:201}),/total points/);
 assert.match(rubricGenerationPayload(request).contents[0].parts[0].text,/Avoid subjective traits/);
});
test("new generation formats reuse private editor gates and rubric replacement requires consent",()=>{
 const source=readFileSync(new URL("../js/repo-review/teacher-assessment-library.mjs",import.meta.url),"utf8");
 assert.match(source,/if\(identification&&!identificationDraftReady\)return/);
 assert.match(source,/acceptedAnswers:q.acceptedAnswers,matching:\{version:1,ignoreCase:true,normalizeWhitespace:true\}/);
 assert.match(source,/authorize replacing my current private rubric/);
 assert.match(source,/if\(!reviewed.checked\)throw Error/);
 assert.match(source,/parseRubric\(text\);rubric.value=text/);
});

 test("multiple-answer public response navigation, recovery application and locking",async()=>{
 const {publicMultipleAnswerPreview,normalizeMultipleAnswerResponse,createMultipleAnswerResponse}=await import("../js/student/multiple-answer-response.mjs");

 const privateQuestions=[{id:"q2",prompt:"Select two",points:3,selectionMode:"multiple",options:[{id:"b",text:"B"},{id:"a",text:"A"}],correctOptionIds:["a","b"],learningSupport:{hint:"Private"}},{id:"q1",prompt:"Select all applicable",points:2,selectionMode:"multiple",options:[{id:"a",text:"Alpha"},{id:"c",text:"Gamma"}],correctOptionIds:["a","c"]}];
 const questions=publicMultipleAnswerPreview(privateQuestions);
 assert.equal(JSON.stringify(questions).includes("correctOption"),false);
 assert.equal(JSON.stringify(questions).includes("Private"),false);
 assert.throws(()=>normalizeMultipleAnswerResponse(privateQuestions,[]));
 assert.deepEqual(normalizeMultipleAnswerResponse(questions,[{questionId:"q2",optionIds:["b","a"]},{questionId:"q1",optionIds:[]}]),[{questionId:"q2",optionIds:["a","b"]}]);
 for(const answers of [[{questionId:"unknown",optionIds:[]}],[{questionId:"q2",optionIds:["x"]}],[{questionId:"q2",optionIds:["a","a"]}],[{questionId:"q2",optionIds:[],correct:true}],null])assert.throws(()=>normalizeMultipleAnswerResponse(questions,answers));
 class Element{
  constructor(tag,doc){this.tag=tag;this.ownerDocument=doc;this.children=[];this.style={};this.events={};this.checked=false;this.disabled=false;this.hidden=false;this.value="";this.textContent="";}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
  setAttribute(k,v){this[k]=v;}
  addEventListener(k,fn){this.events[k]=fn;}
  focus(){this.focused=true;}
  scrollIntoView(){this.scrolled=true;}
 }
 const doc={createElement:tag=>new Element(tag,doc),createTextNode:text=>text};
 const host=new Element("div",doc),changes=[];
 const response=createMultipleAnswerResponse(host,questions,{onChange:value=>changes.push(value)});
 const [toolbar,,first,second]=host.children,[progress,navigator,next]=toolbar.children;
 const firstInputs=first.children.filter(n=>n.tag==="label").map(n=>n.children[0]),secondInputs=second.children.filter(n=>n.tag==="label").map(n=>n.children[0]);
 const clear=first.children.at(-1);
 assert.equal(progress.textContent,"0 of 2 answered");assert.equal(clear.hidden,true);
 firstInputs[0].checked=true;firstInputs[0].events.change();
 firstInputs[1].checked=true;firstInputs[1].events.change();
 assert.deepEqual(response.read(),[{questionId:"q2",optionIds:["a","b"]}]);
 assert.equal(progress.textContent,"1 of 2 answered");assert.equal(changes.length,2);
 next.events.click();assert.equal(secondInputs[0].focused,true);assert.equal(changes.length,2);
 response.apply([{questionId:"q1",optionIds:["a"]},{questionId:"q2",optionIds:["b"]}]);
 assert.equal(next.hidden,true);assert.equal(changes.length,2);
 assert.throws(()=>response.apply([{questionId:"q2",optionIds:["x"]}]));
 assert.deepEqual(response.read(),[{questionId:"q1",optionIds:["a"]},{questionId:"q2",optionIds:["b"]}]);
 response.setEnabled(false);assert.equal(firstInputs[0].disabled,true);assert.equal(navigator.disabled,true);assert.equal(clear.disabled,true);
 clear.events.click();assert.equal(changes.length,2);
 response.setEnabled(true);clear.events.click();assert.equal(changes.length,3);assert.equal(next.hidden,false);
 assert.deepEqual(response.read(),[{questionId:"q1",optionIds:["a"]}]);assert.equal(progress.textContent,"1 of 2 answered");
});

 test("multiple-answer device draft recovery canonicalizes selection sets within existing scope",()=>{

 const scope={...context,source:"multiple_answer"},db=storage();
 const payload={answers:[{questionId:"q2",optionIds:["b","a"]},{questionId:"q1",optionIds:[]}]};
 assert.deepEqual(draftPayload(scope.source,payload),{answers:[{questionId:"q2",optionIds:["a","b"]}]});
 assert.equal(sameDraftPayload(scope.source,payload,{answers:[{questionId:"q2",optionIds:["a","b"]}]}),true);
 assert.equal(sameDraftPayload(scope.source,payload,{answers:[{questionId:"q2",optionIds:["a"]}]}),false);
 assert.equal(writeDeviceAssessmentDraft(db,scope,{payload,pending:true,revision:2}),true);
 assert.deepEqual(readDeviceAssessmentDraft(db,scope).payload,draftPayload(scope.source,payload));
 assert.equal(readDeviceAssessmentDraft(db,{...scope,schoolId:"other"}),null);
 assert.equal(readDeviceAssessmentDraft(db,{...scope,uid:"other"}),null);
 assert.equal(readDeviceAssessmentDraft(db,{...scope,source:"multiple_choice"}),null);
 for(const answers of [[{questionId:"q",optionIds:["a","a"]}],[{questionId:"q",optionIds:[],extra:true}],[{questionId:"q",optionId:"a"}],[{questionId:"q",optionIds:[]},{questionId:"q",optionIds:["a"]}]])assert.throws(()=>draftPayload(scope.source,{answers}));
});

test("student Multiple Answer editor uses canonical payload and draft recovery dispatch",()=>{
 const source=readFileSync("js/student/v4-assessments.mjs","utf8");
 const from=source.indexOf("  function currentGeneralPayload("),to=source.indexOf("  function showDraftStatus(",from);
 assert.ok(from>=0&&to>from);
 const restored=[],component={read:()=>[{questionId:"q",optionIds:["b","a"]}],apply:rows=>restored.push(rows)};
 const api=new Function("draftPayload","multipleAnswerResponse",source.slice(from,to)+";return {currentGeneralPayload,applyGeneralPayload};")(draftPayload,component);
 const payload={answers:[{questionId:"q",optionIds:["a","b"]}]};
 assert.deepEqual(api.currentGeneralPayload("multiple_answer"),payload);
 api.applyGeneralPayload("multiple_answer",payload);
 assert.deepEqual(restored[0],payload.answers);
 api.applyGeneralPayload("multiple_answer",{});
 assert.deepEqual(restored[1],[]);
 assert.throws(()=>api.applyGeneralPayload("multiple_answer",{answers:[{questionId:"q",optionIds:["a","a"]}]}));
 const start=source.indexOf("const isObjectiveSource="),end=source.indexOf("const panel=",start);
 const objective=new Function(source.slice(start,end)+";return {isObjectiveSource,objectiveQuestions,objectiveCount};")();
 const task={submissionSource:"multiple_answer",multipleAnswerQuestions:[{id:"q"}],multipleAnswerQuestionCount:3};
 assert.equal(objective.isObjectiveSource(task.submissionSource),true);
 assert.equal(objective.objectiveQuestions(task).length,1);
 assert.equal(objective.objectiveCount(task),3);
 assert.ok(source.includes("if(matchingResponse||multipleAnswerResponse)return;"));
 assert.ok(source.includes("multipleAnswerResponse?.setEnabled(enabled)"));
 assert.ok(source.includes("expectedDraftRevision:session.revision"));
 assert.ok(source.includes("detail.assignment.submissionSource!==task.submissionSource"));
 assert.ok(source.includes("normalizeMultipleAnswerResponse(generalTask.multipleAnswerQuestions,old.payload.answers??[])"));
 assert.ok(readFileSync("student-assessments.html","utf8").includes("v4-assessments.mjs?v=20261229-multiple-answer-learner"));
});
