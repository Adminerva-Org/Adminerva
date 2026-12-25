import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";
const require=createRequire(import.meta.url);
function checks({normalizeNumericConductRubric,calculateNumericConduct,summarizeNumericConduct}){
 let n=0;const ck=v=>{assert.ok(v);n++;},reject=fn=>{assert.throws(fn);n++;};
 // Synthetic non-institutional fixture; not a policy or default.
 const count={id:"attendance",label:"Attendance",kind:"verified_count",metric:"unexcused_absences",maximumPoints:10,bands:[{minimumCount:0,points:10},{minimumCount:1,points:8},{minimumCount:3,points:6},{minimumCount:5,points:4},{minimumCount:7,points:2}]};
 const behavior={id:"behavior",label:"Behavior",kind:"observed_indicators",maximumPoints:10,indicators:["a","b","c","d"].map(id=>({id,label:id})),pointsByDemonstratedCount:[2,4,6,8,10]};
 const rubric={criteria:[count,behavior],gradeByScore:Array.from({length:21},(_,i)=>60+2*i),letterBands:[{minimumGrade:0,code:"L",label:"Lower"},{minimumGrade:85,code:"H",label:"Higher"}]};
 const obs={behavior:{a:"demonstrated",b:"demonstrated",c:"demonstrated",d:"demonstrated"}};
 const run=(value,complete=true,observations=obs)=>calculateNumericConduct(rubric,{counts:{unexcused_absences:{value,complete}},observations});
 ck(normalizeNumericConductRubric(rubric).maximumScore===20);
 ck(run(0).grade===100&&run(0).totalScore===20);ck(run(1).totalScore===18);ck(run(2).totalScore===18);ck(run(3).totalScore===16);ck(run(4).totalScore===16);ck(run(5).totalScore===14);ck(run(6).totalScore===14);ck(run(7).totalScore===12);ck(run(99).totalScore===12);
 ck(!run(0,false).complete&&run(0,false).grade===null);ck(!run(-1).complete);ck(!run(1.5).complete);ck(!run(0,true,{}).complete);
 ck(!run(0,true,{behavior:{...obs.behavior,d:"unknown"}}).complete);ck(run(0,true,{behavior:{...obs.behavior,d:"not_demonstrated"}}).totalScore===18);
 ck(run(0,true,{behavior:{a:"not_demonstrated",b:"not_demonstrated",c:"not_demonstrated",d:"not_demonstrated"}}).totalScore===12);
 ck(!calculateNumericConduct(rubric,{}).complete);reject(()=>normalizeNumericConductRubric({...rubric,gradeByScore:[60]}));reject(()=>normalizeNumericConductRubric({...rubric,criteria:[count,count]}));
 reject(()=>normalizeNumericConductRubric({...rubric,criteria:[{...count,bands:[{minimumCount:1,points:10}]},behavior]}));
 reject(()=>normalizeNumericConductRubric({...rubric,criteria:[count,{...behavior,pointsByDemonstratedCount:[2,4,8,6,10]}]}));
 reject(()=>normalizeNumericConductRubric({...rubric,letterBands:[{minimumGrade:5,code:"X",label:"X"}]}));
 const periods=["q1","q2","q3","q4"],grades=periods.map((periodId,i)=>({periodId,approved:true,grade:[84,85,84,85][i]}));
 const sum=periodGrades=>summarizeNumericConduct(rubric,{requiredPeriodIds:periods,periodGrades});
 ck(sum(grades).average===84.5&&sum(grades).grade===85&&sum(grades).letter==="H");
 ck(!sum(grades.slice(0,3)).complete);ck(!sum([...grades,grades[0]]).complete);ck(!sum([{...grades[0],approved:false},...grades.slice(1)]).complete);
 return n;
}
test("configurable numeric conduct rubric rejects incomplete and ambiguous evidence",()=>assert.equal(checks(require("../functions/school-numeric-conduct-rubric.js")),27));
