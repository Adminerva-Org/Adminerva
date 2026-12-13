import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {computePeriodSnapshot,cleanSettings}=require("../functions/school-class-record.js");
const {exactWeightedPercentage}=require("../functions/school-academic-transmutation.js");
// Synthetic data only; exact-table mode is explicitly preview-only.
function checks(compute,clean,weighted,assert){
 const table={version:1,precision:2,inputRounding:"floor",gradeFloor:70,bands:[{from:0,to:5999,grade:60},{from:6000,to:9999,grade:75},{from:10000,to:10000,grade:100}]};
 const columns=[{columnId:"a",kind:"manual",label:"A",category:"W",maxPoints:0.3},{columnId:"b",kind:"manual",label:"B",category:"W",maxPoints:0.2},{columnId:"c",kind:"assessment",taskId:"task",label:"C",category:"P",maxPoints:5}];
 const base={columns,settings:{gradeComputation:"exact_table_v1",academicTable:table,categoryWeights:[{category:"W",weight:50},{category:"P",weight:50}]},roster:[{personId:"p",name:"Learner"}],manualScores:[{columnId:"a",personId:"p",score:0.1,revision:1},{columnId:"b",personId:"p",score:0.2,revision:1}],publishedGrades:[{taskId:"task",personId:"p",awarded:3,total:5,revision:1}],cellStates:[]};
 const preview=(patch={})=>compute({...base,...patch},{exactPreview:true});
 const p=preview();
 assert.equal(p.ready,false);assert.equal(p.previewComplete,true);assert.equal(p.grades[0].initialGrade,60);assert.equal(p.grades[0].finalGrade,75);assert.equal(p.grades[0].exactTransmutation.initialTicks,6000);
 assert.equal(compute(base).grades.length,0);assert.equal(compute(base).ready,false);assert.throws(()=>clean(base.settings));
 const legacy={...base.settings,gradeComputation:"deped_60_100"};delete legacy.academicTable;
 assert.equal(compute({...base,settings:legacy}).grades[0].finalGrade,84);
 assert.equal(compute({...base,settings:legacy}).ready,true);
 assert.equal(preview({manualScores:[{...base.manualScores[0],score:0.099999},base.manualScores[1]]}).grades[0].finalGrade,70);
 const floor=preview({settings:{...base.settings,academicTable:{...table,gradeFloor:80}}});
 assert.equal(floor.grades[0].finalGrade,80);assert.equal(floor.grades[0].exactTransmutation.tableGrade,75);assert.notEqual(p.sourceDigest,floor.sourceDigest);
 assert.equal(preview({settings:{...base.settings,academicTable:{...table,version:2}}}).grades.length,0);
 assert.equal(preview({manualScores:[{...base.manualScores[0],score:0.10000000001},base.manualScores[1]]}).previewComplete,false);
 assert.equal(preview({manualScores:[base.manualScores[0]]}).previewComplete,false);
 assert.equal(preview({publishedGrades:[{...base.publishedGrades[0],total:5.0000001}]}).previewComplete,false);
 assert.equal(preview({manualScores:[...base.manualScores,base.manualScores[0]]}).previewComplete,false);
 assert.equal(preview({cellStates:[{personId:"p",columnId:"a",status:"exempt",revision:1}]}).grades[0].finalGrade,75);
 assert.equal(preview({cellStates:[{personId:"p",columnId:"a",status:"incomplete",revision:1}]}).previewComplete,false);
 const w=weighted([{weightTicks:100000,scores:[{score:0.1,max:0.3},{score:0.2,max:0.2}]}]);assert.equal(w.numerator,60n);assert.equal(w.denominator,1n);
 assert.throws(()=>weighted([{weightTicks:99999,scores:[{score:1,max:1}]}]));
 assert.throws(()=>weighted([{weightTicks:100000,scores:[{score:1,max:0}]}]));
}
test("canonical period preview uses exact score evidence and cannot finalize",()=>checks(computePeriodSnapshot,cleanSettings,exactWeightedPercentage,assert));
