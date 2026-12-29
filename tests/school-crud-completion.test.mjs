import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const backend=readFileSync(new URL("../functions/teacher-blueprints.js",import.meta.url),"utf8");
const library=readFileSync(new URL("../js/repo-review/teacher-assessment-library.mjs",import.meta.url),"utf8");
const campus=readFileSync(new URL("../functions/school-profile.js",import.meta.url),"utf8");
const page=readFileSync(new URL("../assessment-studio.html",import.meta.url),"utf8");
const shell=readFileSync(new URL("../js/assessment/assessment-studio-library-shell.mjs",import.meta.url),"utf8");
const indexes=JSON.parse(readFileSync(new URL("../firestore.indexes.json",import.meta.url),"utf8"));

test("archived assessment blueprints are owner-private and indexed",()=>{
  assert.match(backend,/if\(action==="list_archived"\)/);
  assert.match(backend,/where\("ownerUid","==",ctx\.uid\)\s*\.where\("status","==","archived"\)/);
  assert.match(backend,/orderBy\(FieldPath\.documentId\(\)\)\.limit\(26\)/);
  assert.match(backend,/query=query\.startAfter\(after\)/);
  assert.match(backend,/nextCursor:archived\.size>25\?page\[page\.length-1\]\.id:null/);
  assert.match(backend,/page\.some\(doc=>doc\.data\(\)\.schoolId!==ctx\.schoolId\|\|/);
  assert.match(backend,/doc\.data\(\)\.ownerUid!==ctx\.uid\|\|doc\.data\(\)\.status!=="archived"/);
  // Maintain the legacy owner listing contract: older drafts may lack a status field.
  assert.match(backend,/collection\.where\("ownerUid","==",ctx\.uid\)\.limit\(50\)\.get\(\)/);
  assert.match(backend,/value\.status!=="archived"/);
  assert.ok(indexes.indexes.some(item=>item.collectionGroup==="assessment_blueprints"&&
    item.queryScope==="COLLECTION"&&item.fields?.[0]?.fieldPath==="ownerUid"&&
    item.fields?.[1]?.fieldPath==="status"));
});

test("restore keeps the same blueprint identity and requires school owner and revision with automatic audit context",()=>{
  const start=backend.indexOf('if(action==="restore")'),end=backend.indexOf('if(action==="share")',start);
  assert.ok(start>0&&end>start);
  const restore=backend.slice(start,end);
  assert.match(restore,/assertCurrentTeacher\(member\);assertCurrentSchool\(school\)/);
  assert.match(restore,/original\.data\(\)\.schoolId!==ctx\.schoolId/);
  assert.match(restore,/original\.data\(\)\.ownerUid!==ctx\.uid/);
  assert.match(restore,/data\.status!=="archived"/);
  assert.match(restore,/contentRevision\)\|\|1\)!==expectedRevision/);
  assert.match(restore,/Private draft blueprint restored/);
  assert.match(restore,/cleanText\(input\.reason\?\?"",500,"Optional restore note"\)/);
  assert.doesNotMatch(restore,/reason\.length<12/);
  assert.match(restore,/status:"draft",visibility:"private",sharedWithUids:\[\]/);
  assert.match(restore,/aclRevision:\(Number\(data\.aclRevision\)\|\|1\)\+1/);
  assert.match(restore,/action:"restore",reason,previousVisibility/);
  assert.doesNotMatch(restore,/tx\.delete\(/);
  assert.doesNotMatch(restore,/tx\.create\(ref/);
});

test("canonical Assessment Studio separates archived blueprint restore from deployed task restore",()=>{
  assert.match(page,/data-filter="archived"/);
  assert.match(library,/filter==="archived"\?perform\("list_archived"\)/);
  assert.match(library,/item\.ownerUid===uid&&item\.status==="archived"/);
  assert.match(library,/Restore private draft/);
  assert.match(library,/Load more archived blueprints/);
  assert.match(library,/perform\("list_archived",\{cursor\}\)/);
  assert.match(library,/openBlueprintLifecycle\(item,"restore"\)/);
  assert.match(library,/openBlueprintLifecycle\(item,"archive"\)/);
  assert.match(library,/await perform\(action,\{resourceId:item\.id,expectedRevision:item\.contentRevision,reason\}\)/);
  assert.match(library,/performScoped\(scopedAssessmentApi,action,details\)/);
  assert.match(shell,/teacher-assessment-library\.mjs\?v=20261229-multiple-answer-reconcile/);
});

test("blueprint archival automatically audits the action and retains original history",()=>{
  const start=backend.indexOf('if(action==="update" || action==="archive")');
  const end=backend.indexOf('if(action==="restore")',start);
  assert.ok(start>0&&end>start);
  const archive=backend.slice(start,end);
  assert.match(archive,/Private draft blueprint archived/);
  assert.match(archive,/reasonSource:suppliedReason&&suppliedReason!=="Private draft blueprint archived"\?"teacher_supplied":"automatic_action"/);
  assert.match(archive,/cleanText\(input\.reason\?\?"",500,"Optional archive note"\)/);
  assert.doesNotMatch(archive,/reason.length<12/);
  assert.match(archive,/archivedByUid:ctx.uid,archivedAt:now,archiveReason:reason/);
  assert.match(archive,/action,contentRevision:expectedRevision\+1/);
  assert.doesNotMatch(archive,/tx.delete\(/);
});
test("school campus lifecycle disallows updating archived records until reviewed restore",()=>{
  const start=campus.indexOf('if(input.action==="update_campus")');
  const end=campus.indexOf('if(["archive_campus","restore_campus"]',start);
  assert.ok(start>0&&end>start);
  const update=campus.slice(start,end);
  assert.match(update,/if\(current\.data\(\)\.status!=="active"\)/);
  assert.match(update,/Restore this campus before editing its details/);
  assert.match(update,/currentRevision!==expectedRevision/);
  assert.match(campus,/if\(restoring&&row\.status!=="archived"\)/);
  assert.match(campus,/if\(!restoring&&row\.status!=="active"\)/);
});


test("objective assessment routes preserve exact deployed task and existing workspace destinations",()=>{
  const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const nav=read("js/core/navigation-ia.mjs"),student=read("js/student/v4-assessments.mjs"),subject=read("js/student/classroom-subject.mjs"),review=read("js/repo-review/v4-gradebook.mjs");
  for(const path of ["assessment-studio.html","school-gradebook.html","student-assessments.html","student-subject.html","class-record.html"])assert.ok(read(path).length>0);
  assert.match(nav,/needs\("assessment-library","Assessment Studio","assessment-studio\.html"/);
  assert.match(nav,/needs\("assessment-review","Review & Grade","school-gradebook\.html\?view=review"/);
  assert.match(library,/school-gradebook\.html\?view=review&task=/);
  assert.match(review,/new URLSearchParams\(\{view:"deployed",task:task\.taskId\}\)/);
  assert.match(library,/row\.dataset\.deploymentTask===requestedDeployment/);
  assert.match(subject,/return "student-assessments\.html"\+q\+"#"\+encodeURIComponent\(task\.taskId\)/);
  assert.match(student,/item\.dataset\.taskId===targetId/);
  assert.match(subject,/list_student",\{includeChoiceQuestions:false\}/);
});

test("objective authoring and response feedback are inside persistent modal controls",()=>{
  const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const student=read("js/student/v4-assessments.mjs"),studentPage=read("student-assessments.html"),review=read("js/repo-review/v4-gradebook.mjs"),reviewPage=read("school-gradebook.html");
  assert.match(shell,/<footer class="tl-dialog-footer">\s*<p id="tl-editor-status"/);
  assert.match(shell,/id="tl-choice-jump"/);
  assert.match(library,/editorStatus\(error\.message\)/);
  assert.match(library,/if\(pendingWrite\)event\.preventDefault\(\)/);
  assert.match(studentPage,/<footer[^>]+>\s*<p id="v4GeneralSubmissionStatus"/);
  assert.match(student,/choiceInstructions\.textContent=task\.instructions/);
  assert.match(student,/Submit final answers/);
  assert.match(student,/View item scores/);
  assert.match(reviewPage,/id="gbV4ChoiceGuide"/);
  assert.match(review,/bulkEvaluator\?\.reset\(\);document\.getElementById\("gbV4BulkPanel"\)\.hidden=true/);
});


test("objective editor has a responsive two-pane layout and independent shuffle controls",()=>{
 assert.match(shell,/tl-choice-mode\{max-width:min\(1440px/);
 assert.match(shell,/@media\(min-width:900px\)[^\n]+tl-choice-layout/);
 assert.match(shell,/type="checkbox" name="shuffleQuestions"/);
 assert.match(shell,/type="checkbox" name="shuffleChoices"/);
 assert.match(library,/type:"radio",name:"key_"/);
 assert.match(library,/tl-choice-remove-option",textContent:"×"/);
 assert.match(library,/tl-choice-add-option",textContent:"\+ Add answer option"/);
 assert.match(library,/layout\.append\(questionPane,answerPane\)/);
});


test("objective editor surfaces per-question field errors and renders formatted content in all views",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 assert.match(library,/Select a correct answer/);
 assert.match(library,/aria-invalid/);
 assert.match(library,/tl-choice-error/);
 assert.match(library,/choiceContentVersion===1/);
 assert.match(library,/createAssessmentContentEditor/);
 for(const path of ["js/student/v4-assessments.mjs","js/repo-review/v4-gradebook.mjs"])assert.match(read(path),/renderAssessmentContent/);
 assert.doesNotMatch(read("js/assessment/question-content.mjs"),/\.innerHTML\s*=/);
});

test("objective question duplication uses current draft content and new answer IDs",()=>{
 const start=library.indexOf("function copyChoiceDraft(row){"),end=library.indexOf("function moveChoiceQuestion",start);
 assert.ok(start>=0&&end>start);
 let n=0;
 const copy=new Function("choiceId",library.slice(start,end)+";return copyChoiceDraft;")(()=> "copy"+(++n));
 const image={mime:"image/jpeg",base64:"fixture",alt:"Diagram"};
 const lines=[{dataset:{optionId:"old-a"},querySelector:()=>({value:"A"}),readOptionContent:()=>({contentFormat:"formatted_v1"})},{dataset:{optionId:"old-b"},querySelector:()=>({value:"B"}),readOptionContent:()=>({image})}];
 let selected=true;
 const row={querySelector:s=>s.includes("radio")?(selected?{closest:()=>lines[1]}:null):{value:s.includes("points")?"3":"Edited prompt"},querySelectorAll:()=>lines,readPromptContent:()=>({contentFormat:"formatted_v1"})};
 const result=copy(row);
 assert.equal(result.prompt,"Edited prompt");assert.equal(result.points,"3");
 assert.equal(result.correctOptionId,result.options[1].id);
 assert.equal(result.options[1].image,image);assert.equal(result.contentFormat,"formatted_v1");
 assert.notEqual(result.options[1].id,"old-b");assert.notEqual(result.id,result.options[0].id);
 selected=false;assert.equal(copy(row).correctOptionId,undefined);
 assert.equal(lines[1].dataset.optionId,"old-b");
 row.readPromptContent=()=>{throw Error("Incomplete image");};assert.throws(()=>copy(row),/Incomplete image/);
});
test("objective question ordering retains existing DOM rows and IDs",()=>{
 const start=library.indexOf("function moveChoiceQuestion"),end=library.indexOf("function appendChoiceQuestion",start);
 assert.ok(start>=0&&end>start);
 const rows=["a","b","c"].map(id=>({id,querySelector:()=>({focus(){}}),scrollIntoView(){}}));
 const host={insertBefore(item,target){rows.splice(rows.indexOf(item),1);rows.splice(rows.indexOf(target),0,item);}};
 for(const row of rows)Object.defineProperties(row,{parentElement:{value:host},previousElementSibling:{get:()=>rows[rows.indexOf(row)-1]},nextElementSibling:{get:()=>rows[rows.indexOf(row)+1]}});
 let updates=0;
 const move=new Function("pendingWrite","updateChoiceTotal",library.slice(start,end)+";return moveChoiceQuestion;")(false,()=>updates++);
 const first=rows[0];move(first,-1);assert.equal(updates,0);
 move(first,1);assert.deepEqual(rows.map(r=>r.id),["b","a","c"]);
 move(first,-1);assert.deepEqual(rows.map(r=>r.id),["a","b","c"]);assert.equal(updates,2);
 assert.match(library,/up\.disabled=index===0;down\.disabled=index===rows\.length-1/);
 assert.match(shell,/tl-choice-item-tools\{display:flex;flex-wrap:wrap/);
});

test("objective content tool panels are exclusive, collapsible and preserve content",()=>{
 const source=readFileSync(new URL("../js/assessment/question-content.mjs",import.meta.url),"utf8");
 // Minimal DOM double exercises the actual editor implementation, not a duplicate state machine.
 class Node {
  constructor(tag,doc){this.tagName=tag;this.ownerDocument=doc;this.children=[];this.attrs={};this.events={};this.style={};this.value="";this.maxLength=2000;this.hidden=false;this.classes=new Set();this.classList={toggle:(key,on)=>on?this.classes.add(key):this.classes.delete(key)};}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
  setAttribute(key,value){this.attrs[key]=String(value);}
  removeAttribute(key){delete this.attrs[key];}
  addEventListener(key,fn){(this.events[key]??=[]).push(fn);}
  dispatchEvent(event){for(const fn of this.events[event.type]||[])fn(event);}
  click(){this.dispatchEvent({type:"click"});}
  focus(){this.focused=true;}
  setRangeText(value,start,end){this.value=this.value.slice(0,start)+value+this.value.slice(end);this.selectionStart=this.selectionEnd=start+value.length;}
 }
 const doc={createElement:tag=>new Node(tag,doc),createElementNS:(_,tag)=>new Node(tag,doc),createTextNode:text=>({textContent:text})};
 const implementation=source.replace(/export (async )?function /g,"$1function ");
 let id=0;
 const create=new Function("globalThis","Event",implementation+";return createAssessmentContentEditor;")({crypto:{randomUUID:()=>String(++id)}},class {constructor(type){this.type=type;}});
 const input=doc.createElement("textarea");input.value="Example";input.selectionStart=0;input.selectionEnd=7;
 const editor=create(input),[strip,format,equation,image,status,preview]=editor.element.children;
 const [formatTab,equationTab,imageTab]=strip.children;
 const state=()=>[format.hidden,equation.hidden,image.hidden];
 assert.deepEqual(state(),[true,true,true]);
 assert.equal(preview.hidden,true);
 formatTab.click();assert.deepEqual(state(),[false,true,true]);assert.equal(formatTab.attrs["aria-expanded"],"true");
 format.children[0].children[0].click();assert.equal(input.value,"[[b:Example]]");assert.equal(editor.read().contentFormat,"formatted_v1");
 equationTab.click();assert.deepEqual(state(),[true,false,true]);assert.equal(formatTab.attrs["aria-expanded"],"false");
 equation.children[1].children[0].click();assert.equal(equation.children[0].value,"\\frac{a}{b}");
 equation.children[1].children.at(-1).click();assert.match(input.value,/\[\[math:/);
 imageTab.click();assert.deepEqual(state(),[true,true,false]);assert.equal(imageTab.attrs["aria-controls"],image.id);
 imageTab.click();assert.deepEqual(state(),[true,true,true]);assert.equal(preview.hidden,true);assert.equal(editor.read().contentFormat,"formatted_v1");
 const another=create(doc.createElement("input"),{image:{mime:"image/jpeg",base64:"AAAA",alt:""}});
 assert.notEqual(another.element.children[1].id,format.id);
 assert.throws(()=>another.read(),/description/);assert.equal(another.element.children[3].hidden,false);
 const alt=another.element.children[3].children.at(-1);alt.value="Diagram";assert.equal(another.read().image.alt,"Diagram");
 another.element.children[3].children[0].children[1].click();assert.equal(another.read().image,undefined);
 assert.match(shell,/input\[type=radio\]\{[^}]*min-width:20px!important;min-height:20px!important;max-width:20px!important;max-height:20px!important/);
 assert.match(shell,/\.tl-choice-option\{[^}]*align-items:start/);
 assert.match(shell,/\.tl-content-tools \[hidden\]\{display:none!important\}/);
});

test("AI question proposals require a bounded, complete, distinct option set and valid answer index",async()=>{
 const {questionEnhancementPayload,validateQuestionEnhancement,parseQuestionEnhancement}=await import("../js/assessment/question-ai-enhancement.mjs");
 const input={prompt:"Meaning of HTML?",options:["HTML","blabla","dadada","none"],correctIndex:0};
 assert.equal(questionEnhancementPayload(input).generationConfig.responseMimeType,"application/json");
 const proposal={prompt:"What does HTML stand for?",options:["HyperText Markup Language","High Text Machine Language","Hyperlink Transfer Markup Language","Home Tool Markup Language"],correctIndex:0};
 assert.deepEqual(parseQuestionEnhancement({candidates:[{content:{parts:[{text:JSON.stringify(proposal)}]}}]},4),proposal);
 for(const invalid of [{...proposal,correctIndex:9},{...proposal,options:["a","a","c","d"]},{...proposal,prompt:""},{...proposal,options:["a","b"]}])assert.throws(()=>validateQuestionEnhancement(invalid,4));
 assert.match(library,/Apply selected changes/);
 assert.match(library,/JSON\.stringify\(aiSnapshot\(\)\)!==fingerprint/);
});

test("targeted authoring tools preserve unrelated fields and quality findings reference only supplied questions",async()=>{
 const {constrainQuestionProposal,questionEnhancementPayload,validateDetailsProposal,parseDetailsProposal,inspectQuestionDrafts,qualityInspectionPayload,parseQualityInspection}=await import("../js/assessment/question-ai-enhancement.mjs");
 const original={prompt:"Meaning HTML?",options:["HTML","blabla","Other"],correctIndex:0};
 const p={prompt:"What does HTML stand for?",options:["HyperText Markup Language","High Text Machine Language","Hyperlink Transfer Markup Language"],correctIndex:1};
 assert.deepEqual(constrainQuestionProposal(original,p,"wording"),{...original,prompt:p.prompt});
 assert.deepEqual(constrainQuestionProposal(original,p,"key"),{...original,correctIndex:1});
 assert.deepEqual(constrainQuestionProposal(original,p,"distractors"),{...original,options:["HTML",...p.options.slice(1)]});
 assert.deepEqual(constrainQuestionProposal(original,p,"all"),p);
 assert.throws(()=>questionEnhancementPayload({...original,correctIndex:-1},"distractors"));
 assert.throws(()=>questionEnhancementPayload(original,"unknown"));
 assert.equal(questionEnhancementPayload(original,"key").generationConfig.responseMimeType,"application/json");
 const details={title:"HTML quiz",description:"",instructions:"Choose one answer."};
 assert.deepEqual(validateDetailsProposal({...details,points:10}),details);
 assert.throws(()=>validateDetailsProposal({...details,title:""}));
 assert.throws(()=>validateDetailsProposal({...details,title:"a".repeat(141)}));
 const response=value=>({candidates:[{content:{parts:[{text:JSON.stringify(value)}]}}]});
 assert.deepEqual(parseDetailsProposal(response(details)),details);
 const rows=[{id:"q1",...original},{id:"q2",prompt:" meaning HTML? ",options:["","A","a"],correctIndex:-1}];
 assert.equal(inspectQuestionDrafts(rows).length,5);
 assert.deepEqual(parseQualityInspection(response({findings:[{id:"q1",message:"Ambiguous stem"}]}),rows),[{id:"q1",message:"Ambiguous stem"}]);
 assert.throws(()=>parseQualityInspection(response({findings:[{id:"foreign",message:"bad"}]}),rows));
 assert.throws(()=>qualityInspectionPayload(Array(21).fill(rows[0])));
 assert.match(library,/epoch!==aiEditorEpoch/);
 assert.match(library,/JSON\.stringify\(detailsSnapshot\(\)\)!==fingerprint/);
 assert.match(library,/fields\[index\+1\]\.accept\.checked/);
 assert.match(shell,/id="tl-ai-details"/);
 assert.match(shell,/id="tl-ai-quality"/);
});

test("learning support AI proposals do not change the key or enable hints automatically",async()=>{
 const {learningSupportPayload,validateLearningSupportProposal,parseLearningSupportProposal}=await import("../js/assessment/question-ai-enhancement.mjs");
 const p={hint:"Think of page structure",correctFeedback:"Correct",incorrectFeedback:"Review"};
 const response={candidates:[{content:{parts:[{text:JSON.stringify(p)}]}}]};
 assert.deepEqual(parseLearningSupportProposal(response),p);
 assert.deepEqual(validateLearningSupportProposal({...p,hintEnabled:true,correctIndex:1}),p);
 assert.throws(()=>validateLearningSupportProposal({...p,hint:"a".repeat(501)}));
 assert.throws(()=>learningSupportPayload({prompt:"HTML",options:["a","b"],correctIndex:-1},{}));
 assert.equal(learningSupportPayload({prompt:"HTML",options:["a","b"],correctIndex:0},{}).generationConfig.responseMimeType,"application/json");
 assert.match(library,/choiceLearningSupportReady=result\.choiceLearningSupportVersion===1&&deployed\.choiceLearningSupportVersion===1/);
 assert.match(library,/row\.readLearningSupport/);
});

test("identification authoring and deployment negotiate a separate school capability",()=>{
 assert.match(shell,/id="tl-identification-editor"/);
 assert.match(shell,/value="identification" disabled/);
 assert.match(library,/identificationDraftReady=result\.identificationDraftVersion===1/);
 assert.match(library,/identificationQuestions,identificationDraftVersion:1/);
 assert.match(library,/Private preparation · deployment pending/);
 assert.match(library,/identificationDeploymentReady=identificationDraftReady&&deployed\.identificationDeploymentVersion===1/);
 assert.match(library,/item\.defaultSubmissionSource==="identification"&&!identificationDeploymentReady/);
 assert.match(library,/\["multiple_choice","identification","matching","multiple_answer"\]\.includes\(item\.defaultSubmissionSource\)/);
 assert.match(shell,/<option value="identification" disabled>Identification in Adminerva<\/option>/);
 assert.match(library,/row\.readIdentification/);
});

test("identification AI proposals are bounded, mode-specific and preserve matching semantics",async()=>{
 const {identificationEnhancementPayload,validateIdentificationProposal,parseIdentificationProposal,validateIdentificationAcceptedAnswers}=await import("../js/assessment/question-ai-enhancement.mjs");
 const draft={prompt:"Meaning of HTML?",acceptedAnswers:["HyperText Markup Language"],matching:{ignoreCase:true,normalizeWhitespace:true},studentUid:"NEVER_SEND"};
 for(const [mode,fields] of [["wording",["prompt"]],["answers",["acceptedAnswers"]],["key",["acceptedAnswers","findings"]],["quality",["findings"]],["support",["hint","correctFeedback","incorrectFeedback"]]]){
  const payload=identificationEnhancementPayload(draft,mode);
  assert.deepEqual(payload.generationConfig.responseSchema.required,fields);
  assert.equal(JSON.stringify(payload).includes("NEVER_SEND"),false);
 }
 assert.deepEqual(validateIdentificationProposal({prompt:"What does HTML stand for?",acceptedAnswers:["Wrong"]},"wording"),{prompt:"What does HTML stand for?"});
 assert.deepEqual(validateIdentificationAcceptedAnswers([" Pa ","pa"],{ignoreCase:false,normalizeWhitespace:false}),[" Pa ","pa"]);
 assert.throws(()=>validateIdentificationAcceptedAnswers(["HTML"," html "],{}));
 assert.throws(()=>validateIdentificationProposal({acceptedAnswers:[""]},"answers"));
 assert.throws(()=>validateIdentificationProposal({acceptedAnswers:Array(11).fill("a")},"answers"));
 assert.throws(()=>validateIdentificationProposal({findings:["x".repeat(501)]},"quality"));
 assert.throws(()=>identificationEnhancementPayload({...draft,acceptedAnswers:[]},"support"));
 assert.deepEqual(validateIdentificationProposal({hint:"Think of structure",correctFeedback:"Correct",incorrectFeedback:"Review",hintEnabled:true},"support"),{hint:"Think of structure",correctFeedback:"Correct",incorrectFeedback:"Review"});
 const response={candidates:[{content:{parts:[{text:JSON.stringify({acceptedAnswers:["Hypertext markup language"],findings:["Check wording"]})}]}}]};
 assert.deepEqual(parseIdentificationProposal(response,"key",draft.matching),{acceptedAnswers:["Hypertext markup language"],findings:["Check wording"]});
 const source=library;
 assert.match(source,/identificationEnhancementPayload\(original,mode\)/);
 assert.match(source,/Existing answers are retained/);
 assert.match(source,/JSON\.stringify\(snapshot\(\)\)===fingerprint/);
});

test("class deployment retries pin actor, revision, settings and request identity",()=>{
  assert.match(library,/expectedBlueprintRevision:resource\.contentRevision/);
  assert.match(library,/deployRun=\{lease,settings:Object\.freeze\(\{\.\.\.settings\}\),ids:Object\.freeze\(\[\.\.\.ids\]\)\}/);
  assert.match(library,/for\(const offeringId of run\.ids\)/);
  assert.match(library,/picker\.scope\.assertLease\(run\.lease\)/);
  assert.match(library,/schoolId:run\.lease\.schoolId,\.\.\.run\.settings,offeringId,requestKey/);
  assert.match(library,/checkbox\.disabled=already\|\|pendingWrite\|\|deployAttempted/);
  assert.match(library,/canCloseDeployment/);
});

test("deployment recovery retains exact scoped requests and confirmed progress",async()=>{
 const {readDeploymentRecovery,writeDeploymentRecovery,clearDeploymentRecovery}=await import("../js/assessment/teacher-deployment-recovery.mjs");
 const data=new Map(),storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)};
 const scope={uid:"teacher",schoolId:"school",blueprintId:"draft"};
 const run={version:1,uid:scope.uid,schoolId:scope.schoolId,settings:{blueprintId:"draft",expectedBlueprintRevision:3,submissionSource:"identification",opensAt:"2026-12-13T00:00:00Z",dueAt:"2026-12-14T00:00:00Z",allowLateSubmissions:false,manualOpenRequired:false},entries:[{offeringId:"class-a",requestKey:"key-a",confirmed:false},{offeringId:"class-b",requestKey:"key-b",confirmed:false}]};
 assert.equal(readDeploymentRecovery(storage,scope),null);
 writeDeploymentRecovery(storage,scope,run);
 assert.deepEqual(readDeploymentRecovery(storage,scope),run);
 assert.equal(readDeploymentRecovery(storage,{...scope,uid:"other"}),null);
 assert.equal(readDeploymentRecovery(storage,{...scope,schoolId:"other-school"}),null);
 const progress=structuredClone(run);progress.entries[0].confirmed=true;writeDeploymentRecovery(storage,scope,progress);
 assert.equal(writeDeploymentRecovery(storage,scope,run).entries[0].confirmed,true);
 const conflicting=structuredClone(run);conflicting.entries[0].requestKey="new-key";
 assert.throws(()=>writeDeploymentRecovery(storage,scope,conflicting));
 assert.throws(()=>clearDeploymentRecovery(storage,scope,conflicting));
 assert.throws(()=>writeDeploymentRecovery(storage,scope,{...run,uid:"other"}));
 clearDeploymentRecovery(storage,scope,run);assert.equal(readDeploymentRecovery(storage,scope),null);
 assert.match(library,/persistDeploymentRecovery\(deployRun\)/);
 assert.match(library,/Recovered .* confirmed class deployments/);
});

test("teacher draft recovery preserves incomplete private content in the exact tab scope",async()=>{
 const {teacherDraftFields,readTeacherDraftRecovery,writeTeacherDraftRecovery,clearTeacherDraftRecovery}=await import("../js/assessment/teacher-draft-recovery.mjs");
 const map=new Map(),storage={getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value),removeItem:key=>map.delete(key)};
 const scope={uid:"teacher",schoolId:"school",slot:"new"},support={hint:"",correctFeedback:"",incorrectFeedback:"",hintEnabled:false};
 const record={version:1,...scope,revision:0,createKey:"original-create",fields:Object.fromEntries(Object.keys(teacherDraftFields).map(key=>[key,""])),shuffleQuestions:true,shuffleChoices:false,multipleChoiceQuestions:[{id:"q1",prompt:"Unfinished",points:"",options:[{id:"a",text:""},{id:"b",text:""}],correctOptionId:null,learningSupport:support}],identificationQuestions:[{id:"q2",prompt:"",points:"1",acceptedAnswers:[""],matching:{version:1,ignoreCase:true,normalizeWhitespace:true},learningSupport:support}]};
 writeTeacherDraftRecovery(storage,scope,record);assert.deepEqual(readTeacherDraftRecovery(storage,scope),record);
 assert.equal(readTeacherDraftRecovery(storage,{...scope,uid:"other"}),null);
 assert.equal(readTeacherDraftRecovery(storage,{...scope,schoolId:"other"}),null);
 assert.throws(()=>writeTeacherDraftRecovery(storage,scope,{...record,slot:"other"}));
 assert.throws(()=>writeTeacherDraftRecovery(storage,scope,{...record,multipleChoiceQuestions:[{...record.multipleChoiceQuestions[0],correctOptionId:"not-an-option"}]}));
 clearTeacherDraftRecovery(storage,scope);assert.equal(readTeacherDraftRecovery(storage,scope),null);
 assert.match(library,/saved\.revision!==c\.revision/);
 assert.match(library,/stopEditorRecovery\(\{confirmed:true\}\)/);
 assert.match(library,/editorCreateKey=saved\.createKey/);
});

test("objective lifecycle actions and larger read-only analysis stay in canonical workspaces",()=>{
 assert.match(library,/objective&&task\.published&&lifecycle==="active"&&!task\.choiceResultsReleased/);
 assert.match(library,/school-gradebook\.html\?view=results&task=/);
 const review=readFileSync(new URL("../js/repo-review/v4-gradebook.mjs",import.meta.url),"utf8");
 assert.match(review,/summary\.approvalCapacityAvailable===false/);
 assert.match(review,/if\(!readOnly\)actions\.append/);
 const record=readFileSync(new URL("../functions/school-class-record.js",import.meta.url),"utf8");
 assert.match(record,/projectPublishedSchoolGrades\(gradeSnap\.docs\.map/);
});

test("identification approval uses the shared grade fence without blocking confirmed receipts",()=>{
 const grade=readFileSync(new URL("../functions/school-gradebook.js",import.meta.url),"utf8");
 const review=readFileSync(new URL("../js/repo-review/v4-gradebook.mjs",import.meta.url),"utf8");
 assert.match(grade,/school-grade-write-fence\.js/);
 assert.ok(grade.indexOf("alreadyAccepted:true")<grade.indexOf("let governanceBlocked=false"));
 assert.match(grade,/const ready=!governanceBlocked&&task\.published===true/);
 assert.match(review,/data\.governanceBlocked\?"Grades are locked/);
});

test("teacher integrity overview separates readiness from observation and incident review",()=>{
 assert.match(library,/addStatus\("Exam access",result\.session\.open\?"Open":"Not open"\)/);
 assert.match(library,/addStatus\("School notice",gates\.informationalNoticePrepared\?/);
 assert.match(library,/addStatus\("Observation","Off"\)/);
 assert.match(library,/addStatus\("Incident review","Not available · no observation data"\)/);
 assert.match(library,/Not live attendance, device presence, monitoring or cheating evidence/);
 assert.match(library,/exam_companion_stop_session/);
});


test("class deployment selection shares bounded eligibility and preserves cross-filter context",()=>{
 const start=library.indexOf("function eligibleDeploymentIds("),end=library.indexOf("function renderDeploymentOfferings()",start);
 assert.ok(start>=0&&end>start);
 const eligible=new Function(library.slice(start,end)+";return eligibleDeploymentIds;")();
 const visible=["a","b","b","c","d","e"].map(offeringId=>({offeringId}));
 const selected=new Set(["a","hidden"]),existing=new Set(["c"]),succeeded=new Set(["d"]);
 assert.deepEqual(eligible(visible,selected,existing,succeeded,3),["b"]);
 assert.deepEqual(eligible(visible,selected,existing,succeeded,9),["b","e"]);
 assert.deepEqual(eligible(visible,selected,existing,succeeded,2),[]);
 assert.deepEqual(eligible([],selected,existing,succeeded,9),[]);
 assert.deepEqual([...selected],["a","hidden"]);
 assert.match(library,/const outside=\[\.\.\.deploySelectedOfferings\]\.filter\(id=>!visibleIds\.has\(id\)\)/);
 assert.match(library,/selected\.hidden=!outside\.length/);
 assert.match(library,/selectVisible\.disabled=.*!eligible\.length/);
 assert.match(library,/list\.scrollTop=scrollTop/);
 assert.match(library,/focus\(\{preventScroll:true\}\)/);
 assert.match(library,/if\(deployAttempted\|\|pendingWrite\|\|!deployReady\)return/);
 assert.match(shell,/id="tl-deploy-selected"[^>]* hidden/);
});

 test("student assessment search counts match visible search scope and resets locally",()=>{
 const source=readFileSync(new URL("../js/student/v4-assessments.mjs",import.meta.url),"utf8");
 const markup=readFileSync(new URL("../student-assessments.html",import.meta.url),"utf8");

 const begin=source.indexOf('  let taskView="action";'),end=source.indexOf("  let githubCommits=",begin);
 assert.ok(begin>=0&&end>begin);
 const control=(view,label)=>({dataset:{taskView:view,label},setAttribute(k,v){this[k]=v;},addEventListener(k,fn){this[k]=fn;},focus(){this.focused=true;}});
 const search=control(),clear=control(),showAll=control(),count=control(),empty=control(),filters=control();
 search.value="";
 const views=[control("action","Active"),control("completed","Completed"),control("all","All")];
 const rows=[{dataset:{filterGroups:"action",searchText:"math"}},{dataset:{filterGroups:"completed",searchText:"math"}},{dataset:{filterGroups:"action",searchText:"english"}}];
 const list={querySelectorAll:()=>rows};
 const run=new Function("taskSearch","clearTaskSearch","showAllTasks","taskViews","filterCount","noMatches","filters","list",source.slice(begin,end)+";return {applyTaskFilters,resetTaskFilters};")(search,clear,showAll,views,count,empty,filters,list);
 run.applyTaskFilters();assert.equal(count.textContent,"2 of 3 tasks");
 search.value="math";search.input();assert.equal(views[0].textContent,"Active (1)");assert.equal(views[2].textContent,"All (2)");
 assert.deepEqual(rows.map(r=>r.hidden),[false,true,true]);assert.equal(clear.hidden,false);
 search.value="nothing";search.input();assert.equal(empty.hidden,false);assert.equal(showAll.hidden,false);
 showAll.click();assert.equal(search.value,"");assert.equal(count.textContent,"3 of 3 tasks");assert.equal(views[2].focused,true);assert.equal(showAll.hidden,true);
 search.value="math";search.input();clear.click();assert.equal(search.value,"");assert.equal(search.focused,true);assert.equal(views[2]["aria-pressed"],"true");
 run.resetTaskFilters(true);assert.equal(clear.hidden,true);assert.equal(showAll.hidden,true);
 assert.match(markup,/id="v4AssignmentClearSearch"[^>]*hidden/);assert.match(markup,/id="v4AssignmentShowAll"[^>]*hidden/);
});

 test("question reorder keeps keyboard focus on an available move control",()=>{
 const start=library.indexOf("function moveChoiceQuestion"),end=library.indexOf("function appendChoiceQuestion",start);
 let moved=[];let target={disabled:false,focus(){moved.push("same")}},other={disabled:false,focus(){moved.push("other")}},prompt={focus(){moved.push("prompt")}};
 let row={parentElement:{insertBefore(){}},nextElementSibling:{},previousElementSibling:{},querySelector:s=>s.includes("move-down")?target:s.includes("move-up")?other:prompt,scrollIntoView(){}};
 const move=new Function("pendingWrite","updateChoiceTotal",library.slice(start,end)+";return moveChoiceQuestion;")(false,()=>{});
 move(row,1);target.disabled=true;move(row,1);other.disabled=true;move(row,1);
 assert.deepEqual(moved,["same","other","prompt"]);
});

 test("Gradebook work view counts loaded records and preserves review eligibility",async()=>{
 const source=readFileSync(new URL("../js/repo-review/v4-gradebook.mjs",import.meta.url),"utf8");
 const markup=readFileSync(new URL("../school-gradebook.html",import.meta.url),"utf8");
 const {queueMatches}=await import("../js/repo-review/services/review-queue.mjs");

 const start=source.indexOf("  function queueViewMatches"),end=source.indexOf("  let reflectionNarrative",start);
 assert.ok(start>=0&&end>start);
 const control=(value="")=>({value,hidden:false,addEventListener(k,fn){this[k]=fn;},focus(){this.focused=true;}});
 const queueSearch=control(),queueFilter=control("all"),queueClear=control(),queueEmpty=control(),queueCount=control(),queueTools=control();
 queueFilter.options=["work","all","ungraded","draft","published","attention"].map(value=>({value,dataset:{label:value}}));
 const item=(studentUid,gradeStatus,attention,search,reviewable=true)=>({row:{studentUid},gradeStatus,attention,search,reviewable,card:{hidden:false,classList:{toggle(){}}}});
 const rows=[item("a","ungraded",false,"math"),item("b","draft",true,"math"),item("c","published",false,"math"),item("d","published",true,"english",false)];
 let nav=0;
 const build=new Function("queueMatches","view","queueSearch","queueFilter","queueClear","queueEmpty","queueCount","queueTools","clearRecovery","refreshQueueNavigation", "let queueRows=[],reviewRows=[];"+source.slice(start,end)+";return {resetQueue,filterQueue,setRows:r=>queueRows=r,reviewRows:()=>reviewRows};");
 const run=build(queueMatches,"review",queueSearch,queueFilter,queueClear,queueEmpty,queueCount,queueTools,()=>{},()=>nav++);
 run.resetQueue();assert.equal(queueFilter.value,"work");run.setRows(rows);run.filterQueue();
 assert.deepEqual(rows.map(x=>x.card.hidden),[false,false,true,false]);assert.deepEqual(run.reviewRows().map(x=>x.studentUid),["a","b"]);assert.equal(queueCount.textContent,"3 of 4 loaded records");
 queueSearch.value="math";queueSearch.input();assert.equal(queueFilter.options[0].textContent,"work (2)");assert.equal(queueFilter.options[1].textContent,"all (3)");assert.equal(queueFilter.options[5].textContent,"attention (1)");
 queueSearch.value="absent";queueSearch.input();assert.equal(queueEmpty.hidden,false);assert.equal(queueClear.hidden,false);
 queueClear.click();assert.equal(queueSearch.value,"");assert.equal(queueFilter.value,"all");assert.equal(queueCount.textContent,"4 of 4 loaded records");assert.equal(queueFilter.focused,true);assert.equal(queueEmpty.hidden,true);
 assert.deepEqual(run.reviewRows().map(x=>x.studentUid),["a","b","c"]);
 run.resetQueue();assert.equal(queueEmpty.hidden,true);assert.equal(queueClear.hidden,true);assert.ok(nav>0);
 const results=build(queueMatches,"results",queueSearch,queueFilter,queueClear,queueEmpty,queueCount,queueTools,()=>{},()=>{});results.resetQueue();assert.equal(queueFilter.value,"all");
 assert.match(source,/if\(linked\?\.card\.hidden\)\{queueSearch\.value="";queueFilter\.value="all";filterQueue\(\);\}/);
 assert.match(markup,/id="gbV4QueueClear"[^>]*hidden/);
});

 test("objective response navigation uses local answer state and respects draft locks",()=>{
 const source=readFileSync(new URL("../js/student/v4-assessments.mjs",import.meta.url),"utf8");

 const start=source.indexOf("  function objectiveFieldAnswered("),end=source.indexOf("  function renderChoiceFields(",start);
 assert.ok(start>=0&&end>start);
 const radio={dataset:{questionId:"q1"},checked:true,querySelector(s){return s.includes("radio")&&this.checked?{}:null;}};
 const text={dataset:{questionId:"q2"},answer:{value:" "},querySelector(s){return s.includes("identification")?this.answer:null;}};
 const fields=[radio,text],choiceFields={querySelectorAll:()=>fields};
 const choiceProgress={},choiceJump={},choiceNavigator={options:[],replaceChildren(...options){this.options=options;}};
 class Option{constructor(text,value){this.textContent=text;this.value=value;}}
 const run=new Function("choiceFields","choiceProgress","choiceJump","choiceNavigator","Option","let choiceNavigationEnabled=true;"+source.slice(start,end)+";return {updateChoiceProgress,enable:value=>{choiceNavigationEnabled=value;updateChoiceProgress();}};")(choiceFields,choiceProgress,choiceJump,choiceNavigator,Option);
 run.updateChoiceProgress();assert.equal(choiceProgress.textContent,"1 of 2 answered");assert.equal(choiceNavigator.options[1].textContent,"Question 1 · Answered");assert.equal(choiceNavigator.options[2].textContent,"Question 2 · Unanswered");assert.equal(choiceJump.hidden,false);
 text.answer.value="answer";run.updateChoiceProgress();assert.equal(choiceProgress.textContent,"2 of 2 answered");assert.equal(choiceJump.hidden,true);assert.equal(choiceJump.disabled,true);
 radio.checked=false;run.updateChoiceProgress();assert.equal(choiceJump.hidden,false);assert.equal(choiceJump.disabled,false);
 run.enable(false);assert.equal(choiceJump.disabled,true);assert.equal(choiceNavigator.disabled,true);
 run.enable(true);assert.equal(choiceNavigator.disabled,false);assert.equal(choiceJump.disabled,false);
 assert.match(source,/if\(!choiceNavigationEnabled\|\|!field\)return/);assert.match(source,/choiceNavigator\.setAttribute\("aria-label","Go to question"\)/);
});

 test("objective bulk check communicates full assessment scope and hides no-op actions",()=>{
 const source=readFileSync(new URL("../js/repo-review/v4-gradebook.mjs",import.meta.url),"utf8");

 const start=source.indexOf("  function updateChoiceBulkControls("),end=source.indexOf('  choiceCheck.addEventListener',start);
 assert.ok(start>=0&&end>start);
 const choiceBulk={},dialog={open:false};
 const run=new Function("choiceBulk","dialog","let choiceCandidates=[],busy=false;"+source.slice(start,end)+";return {update:(choice,count,isBusy)=>{choiceCandidates=Array(count);busy=isBusy;updateChoiceBulkControls(choice);}};")(choiceBulk,dialog);
 run.update(true,0,false);assert.equal(choiceBulk.hidden,true);assert.equal(choiceBulk.disabled,true);
 run.update(true,3,false);assert.equal(choiceBulk.hidden,false);assert.equal(choiceBulk.disabled,false);assert.equal(choiceBulk.textContent,"Check all ungraded (3)");assert.match(choiceBulk.title,/regardless of the current queue filters/);
 run.update(true,3,true);assert.equal(choiceBulk.hidden,false);assert.equal(choiceBulk.disabled,true);
 dialog.open=true;run.update(true,3,false);assert.equal(choiceBulk.hidden,true);assert.equal(choiceBulk.disabled,true);
 dialog.open=false;run.update(false,3,false);assert.equal(choiceBulk.hidden,true);assert.equal(choiceBulk.disabled,true);
 assert.match(source,/const taskId=currentTask\.taskId,lease=picker\.scope\.lease\(\),candidates=choiceCandidates\.slice\(\)/);
 assert.match(source,/expectedGradeRevision:0/);
});

 test("AI authoring preserves the existing answer key until explicitly changed and rejects empty proposals",()=>{
 const start=library.indexOf('   const keyLabel=choiceControl("label"'),end=library.indexOf('   const message=choiceControl',start);
 assert.ok(start>=0&&end>start);
 const choiceControl=(tag,attrs={})=>({tag,...attrs,children:[],add(node){this.children.push(node);},append(...nodes){this.children.push(...nodes);}});
 class Option{constructor(text,value){this.text=text;this.value=value;}}
 const original={correctIndex:0},suggestion={correctIndex:1,options:["A","B"]};
 const build=new Function("choiceControl","Option","suggestion","mode","aiPanel",library.slice(start,end)+";return key;");
 for(const mode of ["all","key","wording","distractors"]){
  const panel=choiceControl("section"),key=build(choiceControl,Option,suggestion,mode,panel);
  assert.equal(key.value,"keep");assert.equal(key.disabled,mode==="wording"||mode==="distractors");
  if(!key.disabled)assert.match(panel.children[1].textContent,/AI proposes option B/);
 }
 const guardStart=library.indexOf("     if(!fields.some(f=>f.accept.checked&&!f.accept.disabled)"),guardEnd=library.indexOf("     // Narrow wording changes",guardStart);
 assert.ok(guardStart>=0&&guardEnd>guardStart);
 const proposed=new Function("fields","key","original",library.slice(guardStart,guardEnd)+";return proposedKey;");
 const values=[{accept:{checked:true,disabled:false},value:{value:"Revised prompt"},before:"Original prompt"}];
 assert.equal(proposed(values,{value:"keep"},original),0);
 assert.equal(proposed([],{value:"1"},original),1);
 assert.throws(()=>proposed([],{value:"keep"},original),/Select at least one change/);
 assert.throws(()=>proposed([{accept:{checked:true,disabled:true}}],{value:"keep"},original),/Select at least one change/);
 assert.match(library,/if\(!fields.some\(f=>f.accept.checked&&f.value.value!==original\[f.key\]\)\)throw Error\("Select at least one changed detail/);
});

 test("authoring jump selectors share stable draft navigation and avoid point-edit rebuilds",()=>{
 const start=library.indexOf("function syncQuestionJump("),end=library.indexOf("function updateChoiceTotal(",start);
 assert.ok(start>=0&&end>start);
 class Option{constructor(text,value){this.textContent=text;this.value=value;}}
 const {syncQuestionJump,jumpToDraftQuestion}=new Function("Option",library.slice(start,end)+";return {syncQuestionJump,jumpToDraftQuestion};")(Option);
 let rebuilds=0;
 const jump={options:[],value:"",replaceChildren(...nodes){this.options=nodes;rebuilds++;}};
 const row=id=>({dataset:{questionId:id},scrollIntoView(){this.scrolled=true;},querySelector(){return {focus:()=>{this.focused=true;}};}});
 const a=row("a"),b=row("b"),c=row("c");
 syncQuestionJump(jump,[a,b]);assert.equal(jump.disabled,false);assert.deepEqual(jump.options.map(o=>o.value),["","a","b"]);
 jump.value="b";syncQuestionJump(jump,[a,b]);assert.equal(rebuilds,1);assert.equal(jump.value,"b");
 syncQuestionJump(jump,[b,a,c]);assert.deepEqual(jump.options.map(o=>o.value),["","b","a","c"]);assert.equal(jump.value,"b");assert.equal(jump.options[1].textContent,"Question 1");
 jumpToDraftQuestion({children:[b,a,c]},jump);assert.equal(b.focused,true);assert.equal(b.scrolled,true);
 syncQuestionJump(jump,[a,c]);assert.equal(jump.value,"");
 syncQuestionJump(jump,[]);assert.equal(jump.disabled,true);
 assert.match(library,/syncQuestionJump\(el\("tl-choice-jump"\),rows\)/);
 assert.match(library,/syncQuestionJump\(el\("tl-identification-jump"\),rows\)/);
 assert.match(shell,/for="tl-identification-jump"/);
});

 test("teacher preview hides answer keys until explicitly revealed and resets per assessment",()=>{
 const start=library.indexOf("function setPreviewAnswerKeyVisible("),end=library.indexOf("function showPreview(",start);
 assert.ok(start>=0&&end>start);
 const markers=[{hidden:false},{hidden:false}],toggle={hidden:false,dataset:{interactive:"false"},setAttribute(key,value){this[key]=value;}},list={hidden:false,querySelectorAll:()=>markers};
 const el=id=>id==="tl-preview-key-toggle"?toggle:list;
 const set=new Function("el",library.slice(start,end)+";return setPreviewAnswerKeyVisible;")(el);
 set(false);assert.equal(markers.every(m=>m.hidden),true);assert.equal(list.hidden,false);assert.equal(toggle["aria-expanded"],"false");
 set(true);assert.equal(markers.every(m=>!m.hidden),true);assert.equal(toggle.textContent,"Hide teacher answer key");assert.equal(toggle["aria-expanded"],"true");
 toggle.dataset.interactive="true";set(false);assert.equal(list.hidden,true);set(true);assert.equal(list.hidden,false);
 toggle.hidden=true;toggle.dataset.interactive="false";set(true);assert.equal(markers.every(m=>m.hidden),true);assert.equal(list.hidden,false);
 assert.match(library,/setPreviewAnswerKeyVisible\(false\);\s*previewDialog.showModal\(\)/);
 assert.match(shell,/id="tl-preview-key-toggle"[^>]*aria-expanded="false"/);
 assert.match(library,/marker.dataset.previewKey=""/);
});

 test("multiple-answer editor shares duplication and preserves keys when switching response modes",()=>{

 const start=library.indexOf("function convertChoiceDraftMode("),end=library.indexOf("function moveChoiceQuestion",start);
 assert.ok(start>=0&&end>start);
 let n=0;
 const {copyChoiceDraft,convertChoiceDraftMode}=new Function("choiceId",library.slice(start,end)+";return {copyChoiceDraft,convertChoiceDraftMode};")(()=> "fresh"+(++n));
 const original={id:"q",prompt:"Select answers",points:"3",options:[{id:"a",text:"A"},{id:"b",text:"B"}],correctOptionId:"a"};
 const multi=convertChoiceDraftMode([original],true)[0];
 assert.deepEqual(multi.correctOptionIds,["a"]);assert.equal(multi.selectionMode,"multiple");assert.equal("correctOptionId" in multi,false);assert.equal(multi.id,"q");
 assert.deepEqual(convertChoiceDraftMode([multi],false),[original]);
 assert.throws(()=>convertChoiceDraftMode([{...multi,correctOptionIds:["a","b"]}],false),/reduce each answer key/);
 const lines=original.options.map(o=>({dataset:{optionId:o.id},querySelector:s=>s.includes("checkbox")?{checked:true}:{value:o.text},readOptionContent:()=>({})}));
 const row={dataset:{selectionMode:"multiple"},querySelector:s=>s.includes("radio")?null:{value:s.includes("points")?"3":"Select answers"},querySelectorAll:()=>lines,readPromptContent:()=>({})};
 const copy=copyChoiceDraft(row);
 assert.equal(copy.selectionMode,"multiple");assert.deepEqual(copy.correctOptionIds,copy.options.map(o=>o.id));assert.equal("correctOptionId" in copy,false);assert.notEqual(copy.id,"q");
 assert.match(library,/if\(item.defaultSubmissionSource==="multiple_answer"\)\{say\("Multiple-answer questions are available for private preparation only/);
 assert.match(shell,/value="multiple_answer" disabled/);
});

 test("multiple-answer tab recovery permits incomplete keys but rejects scope and format drift",async()=>{
 const {teacherDraftFields,writeTeacherDraftRecovery,readTeacherDraftRecovery}=await import("../js/assessment/teacher-draft-recovery.mjs");

 const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 const scope={uid:"teacher",schoolId:"school",slot:"new"},support={hint:"",correctFeedback:"",incorrectFeedback:"",hintEnabled:false};
 const fields=Object.fromEntries(Object.keys(teacherDraftFields).map(key=>[key,""]));fields.defaultSubmissionSource="multiple_answer";
 const q={id:"q",prompt:"Unfinished",points:"",options:[{id:"a",text:"A"},{id:"b",text:"B"}],selectionMode:"multiple",correctOptionIds:["a"],learningSupport:support};
 const record={version:1,...scope,revision:0,createKey:"request",fields,shuffleQuestions:false,shuffleChoices:true,multipleChoiceQuestions:[q],identificationQuestions:[]};
 writeTeacherDraftRecovery(storage,scope,record);assert.deepEqual(readTeacherDraftRecovery(storage,scope),record);
 assert.equal(readTeacherDraftRecovery(storage,{...scope,schoolId:"other"}),null);
 for(const ids of [["x"],["a","a"]])assert.throws(()=>writeTeacherDraftRecovery(storage,scope,{...record,multipleChoiceQuestions:[{...q,correctOptionIds:ids}]}));
 assert.throws(()=>writeTeacherDraftRecovery(storage,scope,{...record,multipleChoiceQuestions:[{...q,correctOptionId:"a"}]}));
 assert.throws(()=>writeTeacherDraftRecovery(storage,scope,{...record,fields:{...fields,defaultSubmissionSource:"multiple_choice"}}));
 writeTeacherDraftRecovery(storage,scope,{...record,multipleChoiceQuestions:[{...q,correctOptionIds:[]}]});
 assert.deepEqual(readTeacherDraftRecovery(storage,scope).multipleChoiceQuestions[0].correctOptionIds,[]);
});
