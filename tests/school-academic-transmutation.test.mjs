import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {normalizeAcademicTable,lookupAcademicTable}=require("../functions/school-academic-transmutation.js");
// Synthetic fixture only: not an approved school transmutation table.
function runCases(normalize,lookup,assert) {
 const p={version:1,precision:2,inputRounding:"floor",gradeFloor:70,bands:[{from:0,to:5999,grade:60},{from:6000,to:9999,grade:75},{from:10000,to:10000,grade:100}]};
 const result=(n,d,policy=p)=>lookup(policy,n,d).finalGrade;
 assert.equal(result(0n,1n),70);
 assert.equal(lookup(p,0n,1n).tableGrade,60);
 assert.equal(result(59999n,1000n),70);
 assert.equal(result(60000n,1000n),75);
 assert.equal(result(59995n,1000n,{...p,inputRounding:"half_up"}),75);
 assert.equal(result(59994n,1000n,{...p,inputRounding:"half_up"}),70);
 assert.equal(result(59991n,1000n,{...p,inputRounding:"ceil"}),75);
 assert.equal(result(100n,1n),100);
 assert.equal(result(0n,1n,{...p,gradeFloor:null}),60);
 assert.equal(result(59995n,1000n,{...p,inputRounding:"floor"}),70);
 assert.throws(()=>normalize({...p,bands:[{from:1,to:10000,grade:75}]}),RangeError);
 assert.throws(()=>normalize({...p,bands:[{from:0,to:9999,grade:75}]}),RangeError);
 assert.throws(()=>normalize({...p,bands:[{from:0,to:6000,grade:60},{from:6000,to:10000,grade:75}]}),RangeError);
 assert.throws(()=>normalize({...p,bands:[{from:0,to:5999,grade:80},{from:6000,to:10000,grade:75}]}),RangeError);
 assert.throws(()=>normalize({...p,gradeFloor:"70"}),RangeError);
 assert.throws(()=>normalize({...p,inputRounding:"unknown"}),RangeError);
 assert.throws(()=>normalize({...p,precision:5}),RangeError);
 assert.throws(()=>normalize({...p,version:2}),RangeError);
 assert.throws(()=>lookup(p,101n,1n),RangeError);
 assert.throws(()=>lookup(p,-1n,1n),RangeError);
 assert.throws(()=>lookup(p,0n,0n),RangeError);
 assert.throws(()=>lookup(p,60,1n),RangeError);
 const copy=normalize(p);copy.bands[0].grade=5;
 assert.equal(p.bands[0].grade,60);
 assert.equal(result(1n,3n,{...p,precision:0,bands:[{from:0,to:100,grade:75}]}),75);
}
test("exact academic table validates bounds, rounding and grade floors",()=>runCases(normalizeAcademicTable,lookupAcademicTable,assert));
