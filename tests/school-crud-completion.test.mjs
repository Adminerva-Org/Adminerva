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
  assert.match(shell,/teacher-assessment-library\.mjs\?v=20261215-companion-session3/);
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

test("teacher integrity overview separates readiness from observation and incident review",()=>{
 assert.match(library,/addStatus\("Exam access",result\.session\.open\?"Open":"Not open"\)/);
 assert.match(library,/addStatus\("School notice",gates\.informationalNoticePrepared\?/);
 assert.match(library,/addStatus\("Observation","Off"\)/);
 assert.match(library,/addStatus\("Incident review","Not available · no observation data"\)/);
 assert.match(library,/Not live attendance, device presence, monitoring or cheating evidence/);
 assert.match(library,/exam_companion_stop_session/);
});

test("teacher separates frozen exam preparation from current school planning",()=>{
 assert.match(library,/candidate\.planningSnapshot/);
 assert.match(library,/Frozen session preparation/);
 assert.match(library,/Planning only; observation not authorized/);
 assert.match(library,/No verified planning snapshot/);
});
