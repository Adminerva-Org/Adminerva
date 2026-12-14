"use strict";
const {TenantAccessError}=require("./tenant-access.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
function freezeMatches(head,schoolId,offeringId,submissionId,sourceDigest){
  const lock=head?.submissionFreeze;
  return !!lock&&(head.gradeComputation!=="exact_table_v1"||(lock.computationEvidenceVersion===2&&lock.computationEvidenceDigest===head.computationEvidence?.digest&&lock.exactAssignmentDigest===head.exactAssignmentDigest&&lock.exactGradeSetDigest===head.exactGradeSetDigest&&lock.subjectAssignmentRevision===head.computationEvidence?.assignmentRevision&&lock.schemeId===head.computationEvidence?.schemeId&&lock.schemeRevision===head.computationEvidence?.schemeRevision))&&head.schoolId===schoolId&&head.offeringId===offeringId&&lock.schoolId===schoolId&&lock.offeringId===offeringId&&lock.submissionId===submissionId&&lock.finalizationRevision===head.revision&&lock.sourceDigest===sourceDigest&&head.sourceDigest===sourceDigest&&positive(lock.subjectAssignmentRevision)&&["locked","returned"].includes(lock.state);
}
function assertSubmissionWritable(head,schoolId,offeringId){
  if(!head||!Object.prototype.hasOwnProperty.call(head,"submissionFreeze"))return;
  const lock=head.submissionFreeze;
  if(!lock||!freezeMatches(head,schoolId,offeringId,lock.submissionId,lock.sourceDigest)||typeof lock.submissionId!=="string"||!/^[a-f0-9]{64}$/.test(lock.submissionId))deny("data-loss","Submission freeze requires reconciliation.");
  if(lock.state!=="returned")deny("failed-precondition","Grades are submitted and locked. An authorized return is required before editing scores or layout.");
  if(!positive(lock.returnDecisionRevision)||!id(lock.returnedByPersonId))deny("data-loss","Correction window requires reconciliation.");
}
async function assertOfferingGradeWritable({db,tx,schoolId,offeringId}){
  if(typeof offeringId!=="string"||!/^[A-Za-z0-9_-]{1,330}$/.test(offeringId))deny("invalid-argument","Exact class offering required.");
  const head=(await tx.get(db.doc("schools/"+schoolId+"/class_record_finalizations/"+offeringId))).data();
  if(head&&(head.schoolId!==schoolId||head.offeringId!==offeringId))deny("data-loss","Class Record ownership requires reconciliation.");
  if(head&&Object.prototype.hasOwnProperty.call(head,"officialRecording"))deny("failed-precondition","Official grades are locked. Formal correction is required.");
  assertSubmissionWritable(head,schoolId,offeringId);
}
module.exports={freezeMatches,assertSubmissionWritable,assertOfferingGradeWritable};
