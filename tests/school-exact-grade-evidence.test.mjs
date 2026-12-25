import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const helpers=require("../functions/school-academic-transmutation.js");
function checks({exactGradeEvidence:make,exactGradeEvidenceMatches:verify,exactWeightedPercentage:weighted},assert){
 const table={version:1,precision:2,inputRounding:"floor",gradeFloor:70,bands:[{from:0,to:5999,grade:60},{from:6000,to:10000,grade:75}]};
 const a=make(table,599999n,10000n),b=make(table,60n,1n);
 assert.equal(a.initialGrade,60);assert.equal(a.exactTransmutation.initialTicks,5999);assert.equal(a.finalGrade,70);assert.equal(b.finalGrade,75);
 assert.equal(verify(table,a),true);assert.equal(verify(table,b),true);
 assert.equal(a.exactInitial.numerator,"599999");assert.equal(a.exactInitial.denominator,"10000");
 assert.equal(verify(table,{...a,finalGrade:75}),false);
 assert.equal(verify(table,{...a,exactTransmutation:{...a.exactTransmutation,initialTicks:6000}}),false);
 assert.equal(verify(table,{...a,exactInitial:{version:1,numerator:"1199998",denominator:"20000"}}),false);
 assert.equal(verify(table,{...a,exactInitial:{version:1,numerator:"0599999",denominator:"10000"}}),false);
 assert.equal(verify(table,{...a,exactInitial:{version:1,numerator:"1",denominator:"0"}}),false);
 assert.equal(verify(table,{...a,exactInitial:{version:1,numerator:"1".repeat(321),denominator:"1"}}),false);
 assert.equal(verify({...table,gradeFloor:72},a),false);
 assert.equal(verify(table,{...a,exactInitial:null}),false);
 const z=make(table,0n,27n);assert.equal(z.exactInitial.denominator,"1");assert.equal(verify(table,z),true);
 const w=weighted([{weightTicks:100000,scores:[{score:1,max:3}]}]);const f=make(table,w.numerator,w.denominator);
 assert.equal(f.exactInitial.numerator,"100");assert.equal(f.exactInitial.denominator,"3");assert.equal(f.initialGrade,33.33);assert.equal(verify(table,f),true);
 assert.equal(JSON.parse(JSON.stringify(f)).exactInitial.numerator,"100");
}
test("exact rational computation evidence replays boundary grades without display rounding",()=>checks(helpers,assert));
