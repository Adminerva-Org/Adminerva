import test from "node:test";
import assert from "node:assert/strict";
import {summarizeAssessmentReflection} from "./assessment-reflection-preview.mjs";
import {buildReflectionWorkingText as build} from "./assessment-reflection-narrative.mjs";
const summary=summarizeAssessmentReflection({taskId:"task-a",source:"text",submissionReceipt:{taskId:"task-a",submissions:[]},gradeReceipt:{taskId:"task-a",results:[]}});
const fields={subject:"Sample subject",period:"Period 1",overall:"Review incomplete evidence.",competency:"Further mapping needed.",action:"Plan a follow-up lesson.\nRecheck evidence."};
test("working text preserves required school report sections and unknown result",()=>{
 const s=build(summary,fields);
 for(const label of ["WORKING DRAFT, NOT ISSUED","Subject: Sample subject","Assessment period: Period 1","Overall analysis","Competency-based analysis","Reflective action","Mean of matching published percentages: Unavailable","not verified full-roster coverage","No grades changed"])assert.ok(s.includes(label));
 assert.ok(s.includes(fields.action));
});
test("requires all fields and bounded narrative, rejects control characters and arbitrary fields",()=>{
 for(const bad of [{...fields,action:" "},{...fields,overall:"x".repeat(2001)},{...fields,subject:"Subject\nOther"},{...fields,competency:"bad\0text"},{...fields,studentId:"x"}])assert.throws(()=>build(summary,bad));
});
test("draft cannot impersonate official grade, coverage or remediation decision",()=>{
 for(const key of ["gradeMutationAuthorized","remediationAuthorized","rosterCoverageVerified","competencyMasteryVerified"])assert.throws(()=>build({...summary,[key]:true},fields),/Read-only/);
 assert.throws(()=>build({...summary,matchedPublished:101},fields),/Invalid evidence/);
 assert.throws(()=>build({...summary,meanPublishedPercentage:Infinity},fields),/Invalid evidence/);
 assert.match(build({...summary,meanPublishedPercentage:0},fields),/0.00%/);
});

test("objective narrative honors the bounded objective receipt capacity",()=>{
 const rows=Array.from({length:200},(_,i)=>({studentUid:"uid-"+i,personId:"person-"+i,status:"submitted",version:1}));
 for(const source of ["multiple_choice","identification","matching"]){
  const results=rows.map(r=>({...r,status:"published",revision:1,submissionVersion:1,evidenceType:source,pending:0,awarded:1,total:2}));
  const evidence=summarizeAssessmentReflection({taskId:"task-a",source,submissionReceipt:{taskId:"task-a",submissions:rows},gradeReceipt:{taskId:"task-a",results}});
  assert.match(build(evidence,fields),/Matching published results: 200/);
  assert.throws(()=>build({...evidence,matchedPublished:201},fields),/Invalid evidence/);
 }
 assert.throws(()=>build({...summary,receiptRowLimit:201},fields),/Invalid evidence/);
});
