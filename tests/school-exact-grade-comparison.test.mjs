import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {computePeriodSnapshot,compareExactGradePreview}=require("../functions/school-class-record.js");
async function comparisonChecks(compute,compare,assert){
 const inputs={columns:[{columnId:"a",kind:"manual",label:"Quiz",category:"Written",maxPoints:10}],settings:{gradeComputation:"deped_60_100",categoryWeights:[{category:"Written",weight:100}]},roster:[{personId:"p",name:"Learner"}],manualScores:[{columnId:"a",personId:"p",score:6,revision:1}],publishedGrades:[],cellStates:[]};
 const candidate={revision:1,approvalRevision:2,digest:"approved",policy:{categoryWeights:inputs.settings.categoryWeights,academicTable:{version:1,precision:2,inputRounding:"floor",gradeFloor:70,bands:[{from:0,to:5999,grade:60},{from:6000,to:10000,grade:75}]}}};
 const baseline=compute(inputs),args={inputs,baseline,candidate,expectedSourceDigest:baseline.sourceDigest};
 const result=compare(args);
 assert.equal(result.ready,false);assert.equal(result.previewOnly,true);assert.equal(result.previewComplete,true);
 assert.equal(result.grades[0].candidateFinalGrade,75);assert.equal(result.grades[0].currentFinalGrade,84);assert.equal(result.grades[0].exactTransmutation.initialTicks,6000);assert.equal(result.grades[0].exactTransmutation.tableGrade,75);
 assert.equal(result.candidateRevision,1);assert.equal(result.approvalRevision,2);assert.equal(result.candidateDigest,"approved");assert.notEqual(result.sourceDigest,result.candidateSourceDigest);
 assert.throws(()=>compare({...args,expectedSourceDigest:"stale"}));
 const incomplete={...inputs,manualScores:[]},partial=compute(incomplete);
 const p=compare({...args,inputs:incomplete,baseline:partial,expectedSourceDigest:partial.sourceDigest});assert.equal(p.previewComplete,false);assert.equal(p.grades.length,0);assert.equal(p.ready,false);
 assert.equal(compute(inputs).grades[0].finalGrade,84);assert.equal(inputs.settings.gradeComputation,"deped_60_100");
}
test("exact grade comparison is revision-bound, read-only and withholds incomplete grades",()=>comparisonChecks(computePeriodSnapshot,compareExactGradePreview,assert));
