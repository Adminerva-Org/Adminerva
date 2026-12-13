"use strict";
// Pure school-configurable numeric conduct calculator. No institution defaults,
// persistence, grade publication, or assignment of policy to any tenant.
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const key=v=>typeof v==="string"&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(v)&&!["constructor","prototype"].includes(v);
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function normalizeNumericConductRubric(raw){
 if(!raw||!Array.isArray(raw.criteria)||!raw.criteria.length||raw.criteria.length>20)deny("invalid-argument","Configure one to twenty conduct criteria.");
 const seen=new Set(),criteria=raw.criteria.map(c=>{
  if(!c||!key(c.id)||seen.has(c.id)||typeof c.label!=="string"||!c.label.trim()||c.label.length>100||!["verified_count","observed_indicators"].includes(c.kind)||!int(c.maximumPoints,1,100))deny("invalid-argument","Invalid or duplicate conduct criterion.");
  seen.add(c.id);
  if(c.kind==="verified_count"){
   if(!["unexcused_absences","unexcused_tardiness"].includes(c.metric)||!Array.isArray(c.bands)||!c.bands.length||c.bands.length>30)deny("invalid-argument","Specify a verified attendance metric and count bands.");
   let previous=-1,lastPoints=c.maximumPoints;
   const bands=c.bands.map((b,i)=>{
    if(!b||!int(b.minimumCount,0,10000)||b.minimumCount<=previous||(i===0&&b.minimumCount!==0)||!int(b.points,0,c.maximumPoints)||b.points>lastPoints)deny("invalid-argument","Count bands must start at zero, increase without ambiguity, and not reward higher adverse counts.");
    previous=b.minimumCount;lastPoints=b.points;return {minimumCount:b.minimumCount,points:b.points};
   });
   return {id:c.id,label:c.label.trim(),kind:c.kind,metric:c.metric,maximumPoints:c.maximumPoints,bands};
  }
  if(!Array.isArray(c.indicators)||!c.indicators.length||c.indicators.length>20||!Array.isArray(c.pointsByDemonstratedCount)||c.pointsByDemonstratedCount.length!==c.indicators.length+1)deny("invalid-argument","Specify observable indicators and every possible demonstrated-count score.");
  const indicatorIds=new Set(),indicators=c.indicators.map(i=>{if(!i||!key(i.id)||indicatorIds.has(i.id)||typeof i.label!=="string"||!i.label.trim()||i.label.length>250)deny("invalid-argument","Invalid or duplicate observation indicator.");indicatorIds.add(i.id);return {id:i.id,label:i.label.trim()};});
  const points=c.pointsByDemonstratedCount;if(points.some((p,i)=>!int(p,0,c.maximumPoints)||(i>0&&p<points[i-1]))||points.at(-1)!==c.maximumPoints)deny("invalid-argument","Indicator points must be nondecreasing and reach the configured maximum.");
  return {id:c.id,label:c.label.trim(),kind:c.kind,maximumPoints:c.maximumPoints,indicators,pointsByDemonstratedCount:[...points]};
 });
 const maximumScore=criteria.reduce((s,c)=>s+c.maximumPoints,0);
 if(maximumScore>1000||!Array.isArray(raw.gradeByScore)||raw.gradeByScore.length!==maximumScore+1||raw.gradeByScore.some((v,i)=>!int(v,0,100)||(i>0&&v<raw.gradeByScore[i-1])))deny("invalid-argument","Supply an exact nondecreasing transmutation entry for every possible integer score.");
 if(!Array.isArray(raw.letterBands)||!raw.letterBands.length||raw.letterBands.length>20)deny("invalid-argument","Specify letter grade bands.");
 let previous=-1;const codes=new Set(),letterBands=raw.letterBands.map((b,i)=>{if(!b||!int(b.minimumGrade,0,100)||b.minimumGrade<=previous||(i===0&&b.minimumGrade!==0)||typeof b.code!=="string"||!b.code.trim()||b.code.length>12||codes.has(b.code)||typeof b.label!=="string"||!b.label.trim()||b.label.length>80)deny("invalid-argument","Letter bands must be ordered, distinct and cover the full grade scale.");previous=b.minimumGrade;codes.add(b.code);return {minimumGrade:b.minimumGrade,code:b.code,label:b.label.trim()};});
 return {criteria,maximumScore,gradeByScore:[...raw.gradeByScore],letterBands};
}
function letterFor(grade,rubric){return rubric.letterBands.filter(b=>b.minimumGrade<=grade).at(-1);}
function calculateNumericConduct(raw,{counts={},observations={}}={}){
 const rubric=normalizeNumericConductRubric(raw),results=[],missing=[];
 for(const c of rubric.criteria){
  if(c.kind==="verified_count"){
   const count=counts[c.metric];
   // Coverage and explicit excused/unexcused classification must be verified
   // by the authoritative attendance adapter. Unknown never means zero.
   if(!count||count.complete!==true||!int(count.value,0,10000)){missing.push(c.id);continue;}
   results.push({criterionId:c.id,points:c.bands.filter(b=>b.minimumCount<=count.value).at(-1).points});
  }else{
   const marks=Object.hasOwn(observations,c.id)?observations[c.id]:null;
   if(!marks||typeof marks!=="object"||Array.isArray(marks)||Object.keys(marks).length!==c.indicators.length||c.indicators.some(i=>!Object.hasOwn(marks,i.id)||!["demonstrated","not_demonstrated"].includes(marks[i.id]))){missing.push(c.id);continue;}
   const demonstrated=c.indicators.filter(i=>marks[i.id]==="demonstrated").length;
   results.push({criterionId:c.id,points:c.pointsByDemonstratedCount[demonstrated]});
  }
 }
 if(missing.length)return {complete:false,missing,results,maximumScore:rubric.maximumScore,totalScore:null,grade:null,letter:null};
 const totalScore=results.reduce((s,r)=>s+r.points,0),grade=rubric.gradeByScore[totalScore],band=letterFor(grade,rubric);
 return {complete:true,missing:[],results,maximumScore:rubric.maximumScore,totalScore,grade,letter:band.code,descriptor:band.label};
}
function summarizeNumericConduct(raw,{requiredPeriodIds,periodGrades}){
 const rubric=normalizeNumericConductRubric(raw);
 if(!Array.isArray(requiredPeriodIds)||!requiredPeriodIds.length||requiredPeriodIds.length>12||requiredPeriodIds.some(p=>!key(p))||new Set(requiredPeriodIds).size!==requiredPeriodIds.length||!Array.isArray(periodGrades))deny("invalid-argument","Specify the exact required academic periods.");
 const selected=requiredPeriodIds.map(p=>periodGrades.filter(g=>g?.periodId===p));
 if(selected.some(g=>g.length!==1||g[0].approved!==true||!int(g[0].grade,0,100)))return {complete:false,average:null,grade:null,letter:null};
 const total=selected.reduce((s,g)=>s+g[0].grade,0),count=selected.length,average=Math.floor((total*200+count)/(2*count))/100,grade=Math.floor((Math.round(average*100)+50)/100),band=letterFor(grade,rubric);
 return {complete:true,average,grade,letter:band.code,descriptor:band.label};
}
module.exports={normalizeNumericConductRubric,calculateNumericConduct,summarizeNumericConduct};
