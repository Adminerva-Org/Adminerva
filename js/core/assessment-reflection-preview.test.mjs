import test from "node:test";
import assert from "node:assert/strict";
import {summarizeAssessmentReflection as summarize,renderAssessmentReflection as render} from "./assessment-reflection-preview.mjs";
const taskId="task-a",source="text";
const row={studentUid:"uid-a",personId:"person-a",status:"submitted",version:2};
const grade={studentUid:row.studentUid,personId:row.personId,status:"published",submissionVersion:2,revision:3,evidenceType:source,pending:0,awarded:0,total:10};
const input=(submissions=[row],results=[grade])=>({taskId,source,submissionReceipt:{taskId,submissions},gradeReceipt:{taskId,results}});
test("valid published zero counts; unknown or absent scores do not become zeros",()=>{
 const b={...row,studentUid:"uid-b",personId:"person-b"};
 const c={...row,studentUid:"uid-c",personId:"person-c"};
 const m=summarize(input([row,b,c],[grade,{...grade,studentUid:b.studentUid,personId:b.personId,awarded:8,total:10}]));
 assert.equal(m.matchedPublished,2);assert.equal(m.meanPublishedPercentage,40);assert.equal(m.ungradedEvidence,1);
 assert.equal(m.rosterCoverageVerified,false);assert.equal(m.competencyMasteryVerified,false);
 assert.equal(m.gradeMutationAuthorized,false);assert.equal(m.remediationAuthorized,false);
 assert.ok(!JSON.stringify(m).includes("uid-a"));assert.ok(!JSON.stringify(m).includes("person-a"));
});
test("stale, incomplete, reopened and wrong identity evidence is excluded",()=>{
 for(const invalid of [{...grade,submissionVersion:1},{...grade,personId:"other"},{...grade,pending:1},{...grade,awarded:11},{...grade,evidenceType:"studio"},{...grade,revision:0},{...grade,total:0}]){
  const m=summarize(input([row],[invalid]));assert.equal(m.unverifiedPublished,1);assert.equal(m.meanPublishedPercentage,null);
 }
 assert.equal(summarize(input([{...row,status:"reopened"}])).unverifiedPublished,1);
 assert.equal(summarize(input([], [grade])).unverifiedPublished,1);
 assert.equal(summarize(input([row],[{...grade,status:"draft"}])).draft,1);
});
test("duplicate identities, foreign task receipts and incomplete arrays fail closed",()=>{
 assert.throws(()=>summarize(input([row,row])),/identity/);
 assert.throws(()=>summarize(input([row],[grade,{...grade,studentUid:"another"}])),/identity/);
 assert.throws(()=>summarize({...input(),gradeReceipt:{taskId:"different",results:[grade]}}),/context/);
 assert.throws(()=>summarize({...input(),submissionReceipt:{taskId}}),/bounded/);
 assert.equal(summarize(input([],[])).meanPublishedPercentage,null);
});
test("GitHub uses its evidence receipt, not a fabricated submission collection",()=>{
 const m=summarize({...input(),source:"github",submissionReceipt:{taskId,evidence:[{...row,status:"approved"}]},gradeReceipt:{taskId,results:[{...grade,evidenceType:"github"}]}});
 assert.equal(m.matchedPublished,1);
});
test("preview displays draft limitation and no learner identities",()=>{
 const doc={createElement:tag=>({tag,textContent:"",dataset:{},children:[],append(...nodes){this.children.push(...nodes);}})};
 const panel=render(doc,summarize(input()));
 const json=JSON.stringify(panel);assert.match(json,/DRAFT PREVIEW/);assert.match(json,/Mean of matching published percentages/);
 assert.match(json,/0.00%/);assert.ok(!json.includes("person-a"));
 assert.throws(()=>render(doc,{...summarize(input()),gradeMutationAuthorized:true}));
});

test("objective reflection uses exact source and supports the existing 200-row receipt limit",()=>{
 for(const objective of ["multiple_choice","identification","matching"]){
  const rows=Array.from({length:200},(_,i)=>({...row,studentUid:"uid-"+i,personId:"person-"+i}));
  const grades=rows.map(r=>({...grade,studentUid:r.studentUid,personId:r.personId,evidenceType:objective,awarded:5}));
  const args={taskId,source:objective,submissionReceipt:{taskId,submissions:rows},gradeReceipt:{taskId,results:grades}};
  const m=summarize(args);assert.equal(m.matchedPublished,200);assert.equal(m.meanPublishedPercentage,50);
  assert.equal(summarize({...args,gradeReceipt:{taskId,results:[{...grades[0],evidenceType:"text"}]}}).unverifiedPublished,1);
  assert.throws(()=>summarize({...args,submissionReceipt:{taskId,submissions:[...rows,{...row,studentUid:"extra",personId:"extra"}]}}),/bounded/);
 }
 const rows=Array.from({length:101},(_,i)=>({...row,studentUid:"uid-"+i,personId:"person-"+i}));
 assert.throws(()=>summarize(input(rows,[])),/bounded/);
 assert.throws(()=>summarize({...input(),source:"unknown"}),/Unsupported/);
});
