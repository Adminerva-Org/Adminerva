"use strict";
// Canonical corrected-release receipt. No grade store or mutable policy lookup.
const {createHash}=require("node:crypto");
const hash=(...values)=>createHash("sha256").update(JSON.stringify(canonical(values))).digest("hex");
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const positive=v=>Number.isSafeInteger(v)&&v>0;
const text=v=>typeof v==="string"&&v.length>0;
const sha=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const keys=["schoolId","offeringId","yearId","termId","programId","sectionId","subjectId"];
function gradeDigest(grade){
 return hash("corrected_grade_value_v1",Object.fromEntries(["schoolId","offeringId","personId","yearId","termId","programId","sectionId","subjectId","finalizationRevision","sheetRevision","sourceDigest","status","initialGrade","periodGrade","finalGrade","categoryScores","cellStatuses","computationEvidenceDigest"].map(k=>[k,grade[k]??null])));
}
function receiptDigest(receipt){
 const {digest,releasedAt,...body}=receipt;
 return hash("corrected_release_v1",body);
}
function buildCorrectedReleaseReceipt({row,head,header,grades,actorPersonId,actorUid,deliberation}){
 const body={version:1,...Object.fromEntries(keys.map(k=>[k,row[k]])),caseId:row.caseId,caseRevision:row.revision,correctedPersonId:row.personId,
   previousRevision:row.officialRevision,previousReleasedRevision:head.releasedRevision??0,revision:row.appliedRevision,
   previousSourceDigest:row.officialSourceDigest,sourceDigest:row.appliedSourceDigest,sheetRevision:header.sheetRevision,
   policyRevision:row.policyRevision,computationEvidenceDigest:header.computationEvidence?.digest??null,
   studentCount:grades.length,gradeBindings:grades.map(g=>({personId:g.personId,digest:gradeDigest(g)})).sort((a,b)=>a.personId.localeCompare(b.personId)),
   actorPersonId,actorUid,deliberation:deliberation??null};
 return {...body,digest:receiptDigest(body)};
}
function correctedReleaseMatches({head,header,grade,receipt,scope}){
 try{
  const o=head?.officialRecording,c=header?.correction,r=receipt;
  if(!r||!header||!grade||!o||!c||!scope||r.version!==1||!sha(r.digest)||r.digest!==receiptDigest(r)||
     head.correctedReleaseDigest!==r.digest||Object.hasOwn(head,"academicRecordReview")||head.gradeComputation==="exact_table_v1"||header.gradeComputation==="exact_table_v1"||
     !keys.every(k=>text(scope[k])&&r[k]===scope[k]&&(k==="programId"?(head[k]===undefined||head[k]===scope[k])&&(header[k]===undefined||header[k]===scope[k])&&(grade[k]===undefined||grade[k]===scope[k]):head[k]===scope[k]&&header[k]===scope[k]&&grade[k]===scope[k]))||
     !positive(r.revision)||!positive(r.previousRevision)||r.revision!==r.previousRevision+1||!positive(r.caseRevision)||!positive(r.policyRevision)||
     ![0,r.previousRevision].includes(r.previousReleasedRevision)||!sha(r.caseId)||!text(r.correctedPersonId)||!text(r.actorPersonId)||!text(r.actorUid)||!text(r.previousSourceDigest)||!text(r.sourceDigest)||
     head.revision!==r.revision||head.releasedRevision!==r.revision||header.revision!==r.revision||grade.finalizationRevision!==r.revision||
     !positive(r.sheetRevision)||[head,header,grade].some(x=>x.sheetRevision!==r.sheetRevision||x.sourceDigest!==r.sourceDigest||x.status!=="finalized")||
     o.origin!=="approved_grade_correction"||o.schoolId!==r.schoolId||o.offeringId!==r.offeringId||o.correctionCaseId!==r.caseId||
     o.finalizationRevision!==r.revision||o.sourceDigest!==r.sourceDigest||o.policyRevision!==r.policyRevision||o.submissionId!==createHash("sha256").update(JSON.stringify([r.offeringId,r.revision])).digest("hex")||
     c.caseId!==r.caseId||c.personId!==r.correctedPersonId||c.previousOfficialRevision!==r.previousRevision||c.appliedRevision!==r.revision||c.policyRevision!==r.policyRevision||
     r.caseId!==createHash("sha256").update(JSON.stringify([r.offeringId,r.correctedPersonId,r.previousRevision])).digest("hex")||
     (header.computationEvidence?.digest??null)!==r.computationEvidenceDigest||(grade.computationEvidenceDigest??null)!==r.computationEvidenceDigest||(o.computationEvidenceDigest??null)!==r.computationEvidenceDigest||
     !positive(r.studentCount)||r.studentCount>100||head.studentCount!==r.studentCount||header.studentCount!==r.studentCount||
     !Array.isArray(header.personIds)||header.personIds.length!==r.studentCount||!Array.isArray(r.gradeBindings)||r.gradeBindings.length!==r.studentCount||
     new Set(header.personIds).size!==r.studentCount||new Set(r.gradeBindings.map(b=>b.personId)).size!==r.studentCount||
     r.gradeBindings.some(b=>!text(b.personId)||!sha(b.digest)||!header.personIds.includes(b.personId))||!header.personIds.includes(r.correctedPersonId)||
     !Number.isSafeInteger(grade.finalGrade)||grade.finalGrade<0||grade.finalGrade>100||
     !r.gradeBindings.some(b=>b.personId===grade.personId&&b.digest===gradeDigest(grade)))return false;
  if(r.deliberation!==null){
   const d=r.deliberation;
   if(!d||!sha(d.sessionId)||d.sessionId!==createHash("sha256").update(JSON.stringify([r.yearId,r.programId,r.termId,r.sectionId])).digest("hex")||!positive(d.revision)||
      !["scheduled","open"].includes(d.state)||(d.previousClosedRevision!==null&&(!positive(d.previousClosedRevision)||d.previousClosedRevision>=d.revision||d.state!=="open")))return false;
  }
  return true;
 }catch{return false;}
}
// Progression and working packets must not turn an affected prior closure
// into a current academic outcome merely because the grade is released.
function correctedClosureMatches({receipt,scope,session,closure,personId,registrationId}){
 try{
   if(!receipt||!scope||!text(personId)||!text(registrationId))return false;
   const d=receipt.deliberation;
   if(!d&&!session)return true;
   if(!session||!closure)return false;
   const sessionId=createHash("sha256").update(JSON.stringify([scope.yearId,scope.programId,scope.termId,scope.sectionId])).digest("hex");
   if(!["schoolId","yearId","programId","termId","sectionId"].every(k=>scope[k]===receipt[k]&&session[k]===scope[k]&&closure[k]===scope[k])||
      session.sessionId!==sessionId||closure.sessionId!==sessionId||session.state!=="closed"||!positive(session.closedRevision)||session.closedRevision!==closure.revision||
      !positive(session.revision)||session.revision<session.closedRevision||!text(session.evidenceDigest)||session.evidenceDigest!==closure.evidenceDigest||
      (d&&(d.sessionId!==sessionId||closure.revision<=d.revision))||!Array.isArray(closure.studentBindings)||closure.studentBindings.length>100)return false;
   const rows=closure.studentBindings.filter(b=>b.personId===personId&&b.registrationId===registrationId);
   if(rows.length!==1||!positive(rows[0].reviewRevision)||!text(rows[0].contextDigest)||!Array.isArray(rows[0].gradeBindings)||rows[0].gradeBindings.length>20)return false;
   const matches=rows[0].gradeBindings.filter(g=>g.offeringId===receipt.offeringId);
   return matches.length===1&&matches[0].subjectId===receipt.subjectId&&matches[0].revision===receipt.revision&&matches[0].sourceDigest===receipt.sourceDigest;
 }catch{return false;}
}
async function readCorrectedAcademicRelease({get,head,header,grade,scope,personId,registrationId}){
 const receipt=await get("class_record_finalizations/"+scope.offeringId+"/corrected_releases/"+head.revision);
 if(!correctedReleaseMatches({head,header,grade,receipt,scope})||grade.personId!==personId)return null;
 const sessionId=createHash("sha256").update(JSON.stringify([scope.yearId,scope.programId,scope.termId,scope.sectionId])).digest("hex"),path="academic_deliberations/"+sessionId;
 const session=await get(path);
 const closure=positive(session?.closedRevision)?await get(path+"/closures/"+session.closedRevision):null;
 if(!correctedClosureMatches({receipt,scope,session,closure,personId,registrationId}))return null;
 if(session){
  const b=closure.studentBindings.find(row=>row.personId===personId&&row.registrationId===registrationId);
  const review=await get(path+"/student_reviews/"+personId+"/revisions/"+b.reviewRevision);
  if(!review||!["schoolId","yearId","programId","termId","sectionId"].every(k=>review[k]===scope[k])||
     review.sessionId!==sessionId||review.personId!==personId||review.revision!==b.reviewRevision||
     review.evidenceDigest!==closure.evidenceDigest||review.contextDigest!==b.contextDigest)return null;
 }
 return {releaseDigest:receipt.digest,closureRevision:closure?.revision??null};
}
module.exports={buildCorrectedReleaseReceipt,correctedReleaseMatches,correctedClosureMatches,readCorrectedAcademicRelease,gradeDigest,receiptDigest};
