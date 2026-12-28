"use strict";
/** Teacher-directed instructional follow-up; no score or student notification writes. */
const {createHash}=require("node:crypto");
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const CASE_ACTIONS=new Set(["list_interventions","plan_interventions","update_intervention","intervention_history","get_remediation_group"]);
const TYPES=new Set(["evidence_check","reteach","guided_practice","individual_support","enrichment"]);
const OPEN=new Set(["planned","delivered"]);
const occurrence=(unitId,code)=>JSON.stringify([unitId,code]);
const caseId=(offeringId,personId,mapId,version,unitId,code)=>createHash("sha256").update(JSON.stringify([offeringId,personId,mapId,version,unitId,code])).digest("hex");
function recommendation(status,mapped){
 if(!mapped)return {type:"evidence_check",label:"Check curriculum alignment or collect evidence",reason:"No eligible mapped assessment. Do not infer a learning difficulty."};
 if(["not_assessed","insufficient_evidence","evidence_only"].includes(status))return {type:"evidence_check",label:"Collect or verify additional evidence",reason:"Available evidence does not support a below-target conclusion."};
 if(status==="below_target")return {type:"reteach",label:"Review misconceptions and reteach",reason:"Recent distinct assessment results are consistently below the school target."};
 if(status==="mixed_evidence")return {type:"guided_practice",label:"Provide targeted practice and reassess",reason:"Recent results are inconsistent."};
 if(status==="consistent_at_target")return {type:"enrichment",label:"Consider extension or enrichment",reason:"Recent results consistently meet the configured target."};
 return {type:"evidence_check",label:"Review evidence",reason:"No reliable classification."};
}
function optionalInstructionText(value,max,label){
 if(value===undefined||value===null)return null;
 if(typeof value!=="string"||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))deny("invalid-argument",label+" must be plain text of at most "+max+" characters.");
 return value.trim()||null;
}
function cleanPlan(input){
 if(!TYPES.has(input.type))deny("invalid-argument","Choose an instructional action.");
 const activity=typeof input.activity==="string"?input.activity.trim():"";
 if(!activity||activity.length>600)deny("invalid-argument","Describe the learning action in 1–600 characters.");
 const targetDate=input.targetDate||null;
 if(targetDate&&(typeof targetDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)||!Number.isFinite(Date.parse(targetDate+"T00:00:00Z"))||new Date(targetDate+"T00:00:00Z").toISOString().slice(0,10)!==targetDate))deny("invalid-argument","Choose a valid follow-up date.");
 return {type:input.type,activity,targetDate,...(Object.hasOwn(input,"frequency")?{frequency:optionalInstructionText(input.frequency,160,"Frequency / timeframe")}: {})};
}
function baselineFor(indicator,policy,asOf){
 return {status:indicator.status,policyRevision:policy.revision,asOf,assessmentCount:indicator.assessments,sources:(indicator.evidence||[]).map(e=>({taskId:e.taskId,gradeRevision:e.gradeRevision,mappingRevision:e.mappingRevision,publishedAt:e.publishedAt}))};
}
function laterEvidence(indicator,record){
 const baselineTasks=new Set((record.baseline?.sources||[]).map(e=>e.taskId));
 const deliveredAt=record.deliveredAt?.toMillis?.()??record.deliveredAt??null;
 if(!Number.isFinite(deliveredAt))return [];
 return (indicator?.evidence||[]).filter(e=>e.publishedAt>deliveredAt&&!baselineTasks.has(e.taskId)).map(e=>({taskId:e.taskId,gradeRevision:e.gradeRevision,mappingRevision:e.mappingRevision,publishedAt:e.publishedAt}));
}
function transition(record,input,indicator,policy,asOf){
 if(!OPEN.has(record.status))deny("failed-precondition","This intervention is closed. Start a new cycle to continue.");
 const action=input.transition;
 if(action==="edit"){
  if(record.status!=="planned")deny("failed-precondition","Only planned interventions may be edited.");
  return cleanPlan(input);
 }
 if(action==="delivered"){
  if(record.status!=="planned")deny("failed-precondition","This instructional action is already recorded as delivered.");
  return {status:"delivered",deliveryNote:optionalInstructionText(input.deliveryNote,600,"Delivery narrative")};
 }
 if(action==="close"){
  if(record.status!=="delivered")deny("failed-precondition","Record delivery before completing a review.");
  const note=typeof input.note==="string"?input.note.trim():"";
  if(!note||note.length>600)deny("invalid-argument","Record the teacher's review conclusion in 1–600 characters.");
  const evidence=laterEvidence(indicator,record);
  if(!evidence.length&&input.confirmWithoutEvidence!==true)deny("failed-precondition","No new eligible published assessment evidence. Acknowledge closing without reassessment evidence.");
  return {status:"closed",closureType:evidence.length?"reviewed_with_later_publication":"closed_without_later_evidence",reviewNote:note,reviewEvidence:evidence,reviewPolicyRevision:policy.revision,reviewAsOf:asOf};
 }
 if(action==="cancel"){
  const note=typeof input.note==="string"?input.note.trim():"";
  if(!note||note.length>600)deny("invalid-argument","Explain cancellation briefly.");
  return {status:"cancelled",reviewNote:note};
 }
 deny("invalid-argument","Unknown intervention action.");
}
function view(doc){
 const r=doc.data();return {...r,interventionId:doc.id,createdAt:r.createdAt?.toMillis?.()||null,updatedAt:r.updatedAt?.toMillis?.()||null,deliveredAt:r.deliveredAt?.toMillis?.()||null,archivedAt:r.archivedAt?.toMillis?.()||null};
}
function summary(rows,currentVersion){
 const counts={planned:0,delivered:0,closed:0,cancelled:0,olderVersion:0};
 for(const r of rows){if(r.version!==currentVersion){counts.olderVersion++;continue;}if(Object.hasOwn(counts,r.status))counts[r.status]++;}
 return counts;
}
module.exports={CASE_ACTIONS,OPEN,occurrence,caseId,recommendation,cleanPlan,baselineFor,laterEvidence,transition,view,summary};
