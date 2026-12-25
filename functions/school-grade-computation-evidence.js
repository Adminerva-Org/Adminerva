"use strict";
// Shared computation receipt verifier. No dependency on Class Record callable or mutable school policy.
const {createHash}=require("node:crypto");
const {TenantAccessError}=require("./tenant-access.js");
const hash=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
function settingsCoreKey(settings){
  return JSON.stringify({
    gradeComputation:settings.gradeComputation,
    ...(settings.gradeComputation==="exact_table_v1"?{academicTable:settings.academicTable}:{}),
    categoryWeights:[...(settings.categoryWeights||[])].map(row=>({
      category:String(row.category||"").toLocaleLowerCase("en"),
      weight:Number(row.weight)||0
    })).sort((a,b)=>a.category.localeCompare(b.category))
  });
}
function pinnedComputationEvidence({schoolId,offering,settings,policy}){
  if(!policy?.subjectAssignmentRevision||!["raw_weighted","deped_60_100"].includes(settings.gradeComputation)||
    ![schoolId,offering.subjectId,offering.termId,offering.yearId,settings.appliedSchemeId].every(v=>typeof v==="string"&&v.length>0)||
    policy.subjectId!==offering.subjectId||policy.termId!==offering.termId||policy.schemeId!==settings.appliedSchemeId||policy.revision!==settings.appliedSchemeRevision||
    !Number.isSafeInteger(policy.revision)||policy.revision<1||!Number.isSafeInteger(policy.subjectAssignmentRevision)||policy.subjectAssignmentRevision<1)
    deny("failed-precondition","A verified pinned subject computation policy is required.");
  const evidence={version:1,schoolId,subjectId:offering.subjectId,termId:offering.termId,yearId:offering.yearId,schemeId:policy.schemeId,schemeRevision:policy.revision,assignmentRevision:policy.subjectAssignmentRevision,settingsDigest:hash(settingsCoreKey(settings))};
  return {...evidence,digest:hash(evidence)};
}
function storedComputationEvidenceMatches(header){
  if(!header||!Object.hasOwn(header,"computationEvidence"))return false;
  const e=header.computationEvidence;
  try{
    if(!e||e.version!==1||!["raw_weighted","deped_60_100"].includes(header.gradeComputation)||!Number.isSafeInteger(e.assignmentRevision)||e.assignmentRevision<1||
      !Number.isSafeInteger(e.schemeRevision)||e.schemeRevision<1||!["schoolId","subjectId","termId","yearId"].every(k=>typeof e[k]==="string"&&e[k]&&e[k]===header[k])||
      typeof e.schemeId!=="string"||!e.schemeId||e.schemeId!==header.appliedSchemeId||e.schemeRevision!==header.appliedSchemeRevision||!Array.isArray(header.categoryWeights))return false;
    const expected=pinnedComputationEvidence({schoolId:header.schoolId,offering:header,settings:header,policy:{subjectId:header.subjectId,termId:header.termId,schemeId:e.schemeId,revision:e.schemeRevision,subjectAssignmentRevision:e.assignmentRevision}});
    return Object.keys(e).length===Object.keys(expected).length&&Object.keys(expected).every(k=>e[k]===expected[k]);
  }catch{return false;}
}
function computationEvidenceSetMatches(head,header,grades){
  if([head,header].some(r=>r?.gradeComputation==="exact_table_v1"))return false;
  const marked=[head,header].some(r=>r&&Object.hasOwn(r,"computationEvidence"))||grades.some(g=>g&&Object.hasOwn(g,"computationEvidenceDigest"));
  if(!marked)return true;
  return storedComputationEvidenceMatches(head)&&storedComputationEvidenceMatches(header)&&head.computationEvidence.digest===header.computationEvidence.digest&&grades.every(g=>g?.computationEvidenceDigest===header.computationEvidence.digest);
}
// Verify immutable released evidence without substituting today's mutable policy.
function releasedComputationEvidenceMatches(header,grade,head){
 if(!header||!grade||!head||header.gradeComputation==="exact_table_v1")return false;
 const marked=Object.hasOwn(header,"computationEvidence")||Object.hasOwn(grade,"computationEvidenceDigest");
 if(!marked){
   // A newer head may carry a different receipt, but a same-revision head cannot silently lose it.
   return head.revision!==header.revision||(!Object.hasOwn(head,"computationEvidence")&&head.gradeComputation!=="exact_table_v1");
 }
 if(!storedComputationEvidenceMatches(header)||grade.computationEvidenceDigest!==header.computationEvidence.digest)return false;
 if(head.revision===header.revision&&(!storedComputationEvidenceMatches(head)||head.computationEvidence.digest!==header.computationEvidence.digest))return false;
 return true;
}
module.exports={settingsCoreKey,pinnedComputationEvidence,storedComputationEvidenceMatches,computationEvidenceSetMatches,releasedComputationEvidenceMatches};
