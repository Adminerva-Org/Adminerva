"use strict";
// Deliberation-owned reviewed outcomes; no changes to source grades, attendance,
// official awards, discipline, student records or certificates.
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
function conductScale(raw,values){
 const scale=raw??[];
 if(!Array.isArray(scale)||scale.length>8||scale.some(v=>typeof v!=="string"||!v.trim()||v.trim().length>60)||new Set(scale.map(v=>v.trim().toLowerCase())).size!==scale.length||(scale.length&&(!values.length||scale.length<2)))deny("invalid-argument","Provide two to eight distinct school-approved conduct ratings, or leave consolidation disabled.");
 return scale.map(v=>v.trim());
}
function normalizeConsolidation(input,criteria,observations){
 const note=typeof input.reason==="string"?input.reason.trim():"";
 if(!criteria.conductScale?.length||!Array.isArray(input.ratings)||input.ratings.length!==criteria.conductValues.length||note.length<8||note.length>500)deny("invalid-argument","Review all configured conduct values and document the basis.");
 const seen=new Set();
 const ratings=input.ratings.map(r=>{
  if(!criteria.conductValues.includes(r?.value)||seen.has(r.value)||!criteria.conductScale.includes(r.rating)||!observations.some(o=>o.value===r.value&&["observed_strength","needs_support"].includes(o.observation)))deny("failed-precondition","Every rated value requires configured rating and recorded observation evidence.");
  seen.add(r.value);return {value:r.value,rating:r.rating};
 }).sort((a,b)=>a.value.localeCompare(b.value));
 return {ratings,reason:note};
}
function conductCurrent(row,observationDigest,criteria){
 return Boolean(row&&row.observationDigest===observationDigest&&positive(row.revision)&&validId(row.adviserPersonId)&&["submitted","approved","returned"].includes(row.state)&&Array.isArray(row.ratings)&&row.ratings.length===criteria.conductValues.length&&new Set(row.ratings.map(r=>r.value)).size===row.ratings.length&&row.ratings.every(r=>criteria.conductValues.includes(r.value)&&criteria.conductScale.includes(r.rating))&&(row.state!=="approved"||validId(row.approvedByPersonId)&&row.approvedByPersonId!==row.adviserPersonId));
}
function conductDecision(row,actor,decision,reason,observationDigest,criteria){
 if(!conductCurrent(row,observationDigest,criteria)||row.state!=="submitted"||!validId(actor)||actor===row.adviserPersonId||!["approve","return"].includes(decision)||typeof reason!=="string"||reason.trim().length<8||reason.trim().length>500)deny("failed-precondition","An independent leader must review the current adviser consolidation.");
 return {state:decision==="approve"?"approved":"returned",approvedByPersonId:decision==="approve"?actor:null,decisionReason:reason.trim(),decidedByPersonId:actor};
}
function correctionOutcome(row,scope,review){
 const f=review.followUp;
 if(!row||!f||review.decision!=="correction_referral"||Object.keys(scope).some(k=>row[k]!==scope[k])||row.personId!==review.personId||row.offeringId!==f.offeringId||row.officialRevision!==f.officialRevision||!positive(row.revision)||!["applied","rejected","withdrawn"].includes(row.state))return null;
 if(row.state==="applied"&&(!positive(row.appliedRevision)||row.appliedRevision<=row.officialRevision))return null;
 return {caseId:row.caseId,caseRevision:row.revision,caseState:row.state,appliedRevision:row.appliedRevision||null};
}
function nextFollowUp({review,prior,actor,leader,action,reason,caseOutcome,now}){
 if(!review?.followUp||!positive(review.revision)||!validId(actor)||!validId(leader)||typeof reason!=="string"||reason.trim().length<8||reason.trim().length>500)deny("failed-precondition","Review the assigned follow-up and document the outcome.");
 const owner=review.followUp.ownerPersonId,state=prior?.state||"pending";
 if(action==="report_follow_up"){
  if(actor!==owner||actor===leader||!["pending","returned"].includes(state))deny("permission-denied","Only the assigned independent owner may report completion.");
  if(review.decision==="correction_referral"&&!caseOutcome)deny("failed-precondition","The exact formal correction case must reach an applied, rejected or withdrawn outcome.");
  return {state:"reported",reportReason:reason.trim(),reportedByPersonId:actor,reportedAtMillis:now,caseOutcome:caseOutcome||null};
 }
 if(action==="verify_follow_up"){
  if(actor!==leader||actor===owner||state!=="reported"||prior.reportedByPersonId!==owner)deny("permission-denied","Only the independent session leader may verify reported completion.");
  if(review.decision==="correction_referral"&&(!caseOutcome||JSON.stringify(caseOutcome)!==JSON.stringify(prior.caseOutcome)))deny("failed-precondition","Formal correction outcome changed. Return the report for review.");
  return {...prior,state:"resolved",verifiedByPersonId:actor,verificationReason:reason.trim(),verifiedAtMillis:now};
 }
 if(action==="return_follow_up"){
  if(actor!==leader||actor===owner||state!=="reported"||prior.reportedByPersonId!==owner)deny("permission-denied","Only the independent session leader may return reported completion.");
  return {...prior,state:"returned",verifiedByPersonId:actor,verificationReason:reason.trim(),verifiedAtMillis:now};
 }
 deny("invalid-argument","Unknown follow-up decision.");
}
module.exports={conductScale,normalizeConsolidation,conductCurrent,conductDecision,correctionOutcome,nextFollowUp};
