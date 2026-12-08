"use strict";
/** Read-only indicators from distinct assessment blueprints; never a grade or promotion decision. */
const {TenantAccessError}=require("./tenant-access.js");
const {studentRecordUidAllowed}=require("./student-account-history.js");
const {rubricOf,rubricIdentity,eligibleGrade,canonicalMappings}=require("./school-assessment-curriculum.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const key=(unitId,code)=>JSON.stringify([unitId,code]);
const ms=value=>value?.toMillis?.()??(typeof value==="number"?value:null);
const DAY=86400000;
function validatePolicy(input){
 const {enabled,threshold,minimumAssessments,windowDays,includeRetrospective}=input||{};
 if(typeof enabled!=="boolean"||!Number.isInteger(threshold)||threshold<50||threshold>100||!Number.isInteger(minimumAssessments)||minimumAssessments<2||minimumAssessments>10||!Number.isInteger(windowDays)||windowDays<7||windowDays>366||typeof includeRetrospective!=="boolean")deny("invalid-argument","Choose a threshold 50–100%, 2–10 distinct assessments, a 7–366 day evidence window and retrospective evidence policy.");
 return {enabled,threshold,minimumAssessments,windowDays,includeRetrospective};
}
const DEFAULT_POLICY={enabled:false,threshold:80,minimumAssessments:2,windowDays:90,includeRetrospective:false};
function classify(samples,policy,asOf){
 const recent=samples.filter(s=>s.publishedAt<=asOf&&s.publishedAt>=asOf-policy.windowDays*DAY).sort((a,b)=>b.publishedAt-a.publishedAt||a.taskId.localeCompare(b.taskId));
 const distinct=new Map();
 for(const s of recent)if(!distinct.has(s.blueprintId))distinct.set(s.blueprintId,s);
 const evidence=[...distinct.values()],n=evidence.length,average=n?evidence.reduce((sum,e)=>sum+e.percent,0)/n:null;
 const meets=n?evidence.filter(e=>e.percent>=policy.threshold).length:0;
 const status=!samples.length?"not_assessed":!policy.enabled?"evidence_only":n<policy.minimumAssessments?"insufficient_evidence":meets===n?"consistent_at_target":meets===0?"below_target":"mixed_evidence";
 return {status,assessments:n,availableAssessments:samples.length,average,atTarget:policy.enabled?meets:null,latestPublishedAt:evidence[0]?.publishedAt||null,latestPercent:evidence[0]?.percent??null,earliestPercent:evidence.at(-1)?.percent??null,evidence:evidence.map(s=>({taskId:s.taskId,title:s.title,gradeRevision:s.gradeRevision,mappingRevision:s.mappingRevision,publishedAt:s.publishedAt,awarded:s.awarded,possible:s.possible,percent:s.percent,retrospective:s.retrospective}))};
}
function buildReport({publication,policy,people,tasks,grades,schoolId,offeringId,asOf,personId=null,groupOccurrence=null}){
 const units=publication.content.units||[],competencies=units.flatMap(u=>u.competencies.map(c=>({unitId:u.unitId,week:u.week,code:c.code,description:c.description})));
 const roster=new Map(people.map(p=>[p.personId,p])),byTask=new Map(),samples=new Map(),mapped=new Set();
 const diagnostics={eligibleTasks:0,excludedTasks:0,retrospectiveTasks:0,olderVersionTasks:0,excludedPublishedRows:0,eligiblePublishedRows:0};
 for(const grade of grades)if(grade.schoolId===schoolId&&grade.offeringId===offeringId&&grade.status==="published"){const list=byTask.get(grade.taskId)||[];list.push(grade);byTask.set(grade.taskId,list);}
 for(const {taskId,task,alignment} of tasks){
  if(!alignment||alignment.schoolId!==schoolId||alignment.offeringId!==offeringId||alignment.taskId!==taskId||!alignment.mappings?.length)continue;
  if(alignment.mapId!==publication.mapId||alignment.version!==publication.version){diagnostics.olderVersionTasks++;continue;}
  if(alignment.retrospective&&!policy.includeRetrospective){diagnostics.retrospectiveTasks++;continue;}
  let rubric,mappings;
  try{
   rubric=rubricOf(task);
   if(alignment.rubricFingerprint!==rubricIdentity(task)||!task.blueprintId)throw Error("Unverified assessment");
   mappings=canonicalMappings(alignment.mappings,publication,rubric);
  }catch{diagnostics.excludedTasks++;continue;}
  diagnostics.eligibleTasks++;
  const grouped=new Map();
  for(const m of mappings){const k=key(m.unitId,m.code),indices=grouped.get(k)||[];indices.push(m.criterionIndex);grouped.set(k,indices);mapped.add(k);}
  const rows=byTask.get(taskId)||[],counts=new Map();
  for(const g of rows)counts.set(g.personId,(counts.get(g.personId)||0)+1);
  for(const g of rows){
   const p=roster.get(g.personId),publishedAt=ms(g.publishedAt);
   if(!p||counts.get(g.personId)!==1||!p.authUid||!studentRecordUidAllowed(p,p.authUid,g.studentUid)||!eligibleGrade(g,task,rubric,schoolId,taskId)||!Number.isFinite(publishedAt)||publishedAt<=0||publishedAt>asOf){diagnostics.excludedPublishedRows++;continue;}
   diagnostics.eligiblePublishedRows++;
   for(const [k,indices] of grouped){
    const awarded=indices.reduce((s,i)=>s+g.criteria[i].awardedPoints,0),possible=indices.reduce((s,i)=>s+rubric[i].maximum,0),pk=JSON.stringify([g.personId,k]),list=samples.get(pk)||[];
    list.push({taskId,blueprintId:task.blueprintId,title:String(task.title||"Assessment").slice(0,180),gradeRevision:g.revision,mappingRevision:alignment.revision,publishedAt,awarded,possible,percent:100*awarded/possible,retrospective:Boolean(alignment.retrospective)});samples.set(pk,list);
   }
  }
 }
 const results=competencies.filter(c=>!groupOccurrence||c.unitId===groupOccurrence.unitId&&c.code===groupOccurrence.code).map(c=>{
  const k=key(c.unitId,c.code);
  if(groupOccurrence){return {...c,mapped:mapped.has(k),learners:people.map(p=>({personId:p.personId,name:p.name,...classify(samples.get(JSON.stringify([p.personId,k]))||[],policy,asOf)}))};}
  if(personId){const s=classify(samples.get(JSON.stringify([personId,k]))||[],policy,asOf);return {...c,mapped:mapped.has(k),...s};}
  const counts={not_assessed:0,evidence_only:0,insufficient_evidence:0,consistent_at_target:0,mixed_evidence:0,below_target:0};
  for(const p of people){const s=classify(samples.get(JSON.stringify([p.personId,k]))||[],policy,asOf);counts[s.status]++;}
  return {...c,mapped:mapped.has(k),counts};
 });
 return {asOf,policy,rosterCount:people.length,diagnostics,competencies:results};
}
module.exports={validatePolicy,DEFAULT_POLICY,classify,buildReport};
