import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {queueMatches,nextUngradedRow,gradeFormFingerprint,initialAssessmentTask,assessmentClassLabel} from "../js/repo-review/services/review-queue.mjs";
const queue=[
 {row:{studentUid:"a"},search:"alice section a",gradeStatus:"draft",attention:true},
 {row:{studentUid:"b"},search:"bob section a",gradeStatus:"ungraded",attention:false},
 {row:{studentUid:"c"},search:"cara section b",gradeStatus:"published",attention:false},
 {row:{studentUid:"d"},search:"dan section b",gradeStatus:"ungraded",attention:true}
];
test("queue search combines learner or section with exact grading state",()=>{
 assert.deepEqual(queue.filter(item=>queueMatches(item," SECTION A ","ungraded")).map(item=>item.row.studentUid),["b"]);
 assert.deepEqual(queue.filter(item=>queueMatches(item,"","attention")).map(item=>item.row.studentUid),["a","d"]);
 assert.equal(queueMatches(queue[2],"cara","draft"),false);
});
test("next ungraded respects visible reviewable learners and wraps without selecting the current learner",()=>{
 const rows=queue.map(item=>item.row);
 assert.equal(nextUngradedRow(rows,queue,"a").studentUid,"b");
 assert.equal(nextUngradedRow(rows,queue,"d").studentUid,"b");
 assert.equal(nextUngradedRow([rows[1]],queue,"b"),undefined);
 assert.equal(nextUngradedRow([rows[0],rows[2]],queue,"a"),undefined);
});
test("unscored and legitimate zero inputs are different and feedback edits mark the grade dirty",()=>{
 const saved=gradeFormFingerprint(["0","0","initial"]);
 assert.notEqual(saved,gradeFormFingerprint(["","0","initial"]));
 assert.notEqual(saved,gradeFormFingerprint(["0","0","changed"]));
 assert.equal(saved,gradeFormFingerprint(["0","0","initial"]));
});
test("the canonical review markup has unique persistent controls and separate disclosures",()=>{
 const html=readFileSync("school-gradebook.html","utf8");
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
 assert.equal(ids.length,new Set(ids).size);
 for(const id of ["gbV4QueueSearch","gbV4QueueFilter","gbV4Previous","gbV4Next","gbV4NextUngraded","gbV4GradeHistory","gbV4EvidenceColumn","gbV4GradeColumn","gbV4ConversationPanel","gbV4RevisionPanel"])assert.ok(ids.includes(id),id);
 assert.match(html,/<footer[^>]*>[\s\S]*?id="gbV4SaveDraft"[\s\S]*?id="gbV4Publish"[\s\S]*?id="gbV4NextUngraded"[\s\S]*?<\/footer>/);
 assert.doesNotMatch(html,/id="gbV4PageDescription"/);
 assert.match(html,/@media\(max-width:480px\)/);
});

test("all-assessment queue uses bounded school-scoped reads and direct learner handoffs",()=>{
 const js=readFileSync("js/repo-review/v4-gradebook.mjs","utf8");
 assert.match(js,/allTasks\.slice\(allOffset,allOffset\+4\)/);
 assert.match(js,/token!==generation\|\|taskSelect\.value!==ALL_TASKS/);
 assert.match(js,/pendingStudentDeepLink=row\.rosterOnly\?"":row\.studentUid/);
 assert.match(js,/bulkEvaluator\?\.hasUnsaved\(\)/);
});

test("missing historical Review & Grade assessments hand off to the existing verified Class Record finder",()=>{
 const html=readFileSync("school-gradebook.html","utf8");
 const review=readFileSync("js/repo-review/v4-gradebook.mjs","utf8");
 const classRecord=readFileSync("js/class-record/class-record.mjs","utf8");
 assert.match(html,/id="gbV4FindEarlier"/);
 assert.match(html,/id="gbV4HistoricalLoadError"/);
 assert.match(review,/updateEarlierHandoff\(task\)/);
 assert.match(review,/loadError:error\?\.message/);
 assert.match(review,/historicalLoadError\.hidden=!legacyResult\.loadError/);
 assert.match(classRecord,/pendingEarlierSearch=initialParams\.has\("findEarlier"\)/);
 assert.match(classRecord,/maybeOpenEarlierSearchDeepLink\(\)/);
 assert.match(classRecord,/if\(!canEditClassRecord\(\)\)/);
 assert.match(classRecord,/openColumnDialog\(null,"assessment"\)/);
 assert.match(classRecord,/findEarlierAssessment\(\)/);
});

test("revision deadline label updates never remove the persistent date input",()=>{
 const html=readFileSync("school-gradebook.html","utf8");
 const js=readFileSync("js/repo-review/v4-gradebook.mjs","utf8");
 assert.match(html,/<span id="gbV4RevisionDueLabel">[^<]*<\/span>\s*<input id="gbV4RevisionDue"/);
 assert.match(js,/if\(!currentTask\.legacyCompatibility&&revisionDue&&revisionDueLabel\)/);
});

test("class deep links focus an authorized deployment without removing other classes",()=>{
 const items=[
  {taskId:"legacy:peta@philip",legacyCompatibility:true,legacyOfferingId:"philip",originalSection:"St. Philip"},
  {taskId:"legacy:peta@carlo",legacyCompatibility:true,legacyOfferingId:"carlo",originalSection:"St. Carlo"},
  {taskId:"native",offeringId:"carlo",sectionId:"carlo"}
 ];
 assert.equal(initialAssessmentTask(items,"legacy:peta@carlo","philip"),"legacy:peta@carlo");
 assert.equal(initialAssessmentTask(items,"","philip"),"legacy:peta@philip");
 assert.equal(initialAssessmentTask(items,"","carlo"),"");
 assert.equal(initialAssessmentTask(items,"foreign","foreign"),"");
 assert.equal(assessmentClassLabel(items[0]),"St. Philip");
 assert.equal(assessmentClassLabel(items[1]),"St. Carlo");
 assert.equal(assessmentClassLabel({legacyCompatibility:true,legacyOfferingId:"year__term__subject__section-b"}),"section-b");
 assert.equal(assessmentClassLabel({legacyCompatibility:true,deploymentCount:2}),"Original deployments (2)");
 assert.equal(items.length,3);
 const js=readFileSync("js/repo-review/v4-gradebook.mjs","utf8");
 assert.doesNotMatch(js,/item\.(?:legacyOfferingId|offeringId)===requestedOfferingId/);
 assert.match(js,/All assessments · all my classes/);
 assert.match(js,/const classId=currentTask\.legacyOfferingId;/);
 assert.match(js,/else url\.searchParams\.delete\("offeringId"\)/);
 assert.match(js,/gbV4Refresh"\)\.addEventListener\("click",[\s\S]*?void loadTasks\(\)/);
});

test("historical roster manual scoring uses the linked Class Record and remains outside evidence navigation",()=>{
 const source=readFileSync("js/repo-review/v4-gradebook.mjs","utf8");
 assert.match(source,/historical_manual_score_options/);
 assert.match(source,/save_historical_manual_score/);
 assert.match(source,/personId:row\.officialPersonId,score,expectedRevision:option\.revision/);
 assert.match(source,/reviewable:!button\.disabled&&!useManual/);
 assert.match(source,/Enter manual score/);
 const backend=readFileSync("functions/school-class-record.js","utf8");
 assert.match(backend,/verifyOffering\(\{requirePrimary:writing\}\)/);
 assert.match(backend,/await requirePrimaryInTransaction\(tx,liveOffering\.data\(\)\)/);
 assert.match(backend,/action:"historical_manual_score_saved"/);
 assert.match(backend,/historicalManualGrades/);
});

test("receipt-less historical rows offer manual scoring even if evidence is discoverable or approved",()=>{
 const source=readFileSync("js/repo-review/v4-gradebook.mjs","utf8");
 const predicate=source.match(/const useManual=([^;]+);/)?.[1];
 assert.ok(predicate);
 assert.match(predicate,/row\.hasSubmission===false/);
 assert.doesNotMatch(predicate,/manualCheckpointGradeable|checkpointGradeable/);
 assert.match(source,/Inspect evidence/);
 const backend=readFileSync("functions/school-class-record-historical.js","utf8");
 assert.match(backend,/const pairs=\[\.\.\.students\.entries\(\)\]\.filter\(\(\[id\]\)=>!grantedIds\|\|grantedIds\.has\(id\)\)/);
});


test("repository queue opens the canonical bulk workspace and surfaces eligibility before evaluation",()=>{const html=readFileSync("school-gradebook.html","utf8"),js=readFileSync("js/repo-review/v4-gradebook.mjs","utf8"),bulk=readFileSync("js/repo-review/v4-bulk-evaluation.mjs","utf8");assert.match(js,/task\.submissionSource==="github"&&!error/);assert.match(js,/loadInbox\(\{openBulk:true\}\)/);assert.match(html,/id="gbV4BulkSummary"/);assert.match(html,/id="gbV4BulkAvailability"/);assert.match(html,/id="gbV4BulkDiscard"/);assert.match(bulk,/bulkRowBlocker\(next,row\)/);assert.match(bulk,/remaining\.length===0\|\|Boolean\(batchId\)/);assert.match(bulk,/frozen\.savedInExchange\|\|staged\.has\(frozen\.key\)/);});

test("staged bulk review uses one responsive modal and retains the existing batch on close",()=>{
 const html=readFileSync("school-gradebook.html","utf8"),bulk=readFileSync("js/repo-review/v4-bulk-evaluation.mjs","utf8");
 assert.equal((html.match(/id="gbV4BulkStaged"/g)||[]).length,1);
 assert.match(html,/<dialog id="gbV4BulkReviewDialog"[^>]*>[\s\S]*?id="gbV4BulkStaged"[\s\S]*?id="gbV4BulkReviewSave"[\s\S]*?<\/dialog>/);
 assert.match(html,/#gbV4BulkReviewBody\{flex:1 1 auto;min-height:0;overflow-y:auto/);
 assert.match(bulk,/function closeStagedReview\(\)\{if\(reviewDialog.open\)reviewDialog.close\(\);\}/);
 assert.match(bulk,/line.open=expanded.get\(data.key\)===true/);
 assert.match(bulk,/if\(collapseAfterFinalCriterion\(previous,data.review\)\)line.open=false/);
 assert.match(bulk,/btn\("gbV4BulkReviewSave"\)\.addEventListener\("click",\(\)=>void saveDrafts\(\)\)/);
 assert.match(bulk,/render\(\);if\(imported\)openStagedReview\(\)/);
});

test("external exchange has one primary import/review action outside the collapsible JSON panel",()=>{
 const html=readFileSync("school-gradebook.html","utf8"),bulk=readFileSync("js/repo-review/v4-bulk-evaluation.mjs","utf8");
 assert.equal((html.match(/id="gbV4BulkImport"/g)||[]).length,1);
 assert.doesNotMatch(html,/id="gbV4BulkReviewOpen"/);
 assert.match(html,/<details id="gbV4BulkExchange"[\s\S]*?id="gbV4BulkImportRemaining"[\s\S]*?<\/details>\s*<div id="gbV4BulkReviewBar"[\s\S]*?id="gbV4BulkImport"/);
 assert.match(bulk,/if\(imported\)\{const exchange=el\("gbV4BulkExchange"\);if\(exchange\)exchange.open=false;\}/);
 assert.match(bulk,/if\(action.action==="review"\)openStagedReview\(\)/);
 assert.match(bulk,/savedIds.add\(item.key\);savedInBatch.add\(item.key\)/);
 assert.match(bulk,/frozen.savedInExchange\|\|staged.has\(frozen.key\)/);
});
