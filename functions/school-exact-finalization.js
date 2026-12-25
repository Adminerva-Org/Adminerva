"use strict";
// Exact finalization uses the existing Class Record collections. No parallel grade store.
// The official release gate stays closed until approval, correction and Registrar readers
// consume the exact receipt; a deployment environment variable alone cannot open it.
const {createHash}=require("node:crypto");
const {TenantAccessError}=require("./tenant-access.js");
const {canonical,exactComputationReceipt,exactComputationReceiptMatches,exactStudentComputationReceipt,exactStudentComputationReceiptMatches}=require("./school-exact-computation-receipt.js");
const {exactGradeEvidenceMatches}=require("./school-academic-transmutation.js");
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const hash=value=>createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const rowKey=(...values)=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const scopeKeys=["schoolId","offeringId","yearId","programId","termId","sectionId","subjectId"];
const gradeSetDigest=grades=>hash(grades.map(g=>[g.personId,g.exactStudentReceipt.digest,g.categoryScores,g.cellStatuses]).sort((a,b)=>a[0].localeCompare(b[0])));
function exactOfficialFinalizationEnabled(environment=process.env){
  const allOfficialConsumersVerified=false;
  return allOfficialConsumersVerified&&environment.ADMINERVA_ENABLE_EXACT_OFFICIAL_GRADES==="true";
}
function buildExactFinalization({scope,assignment,assignmentDigest,snapshot,roster,columns,sheetRevision,expectedSourceDigest,expectedAssignmentDigest,expectedAssignmentRevision,actorUid,now,offeringSnapshot}){
  if(!assignment||assignment.previewOnly!==true||!positive(assignment.assignmentRevision)||assignment.assignmentRevision!==expectedAssignmentRevision||
    !hex(assignmentDigest)||assignmentDigest!==expectedAssignmentDigest||!positive(assignment.handoffRevision)||!id(actorUid)||
    !positive(sheetRevision)||!hex(expectedSourceDigest)||snapshot?.sourceDigest!==expectedSourceDigest||snapshot.previewOnly!==true||snapshot.previewComplete!==true||snapshot.ready!==false||snapshot.blockerCount!==0||
    !Array.isArray(roster)||!roster.length||roster.length>100||!Array.isArray(snapshot.grades)||snapshot.grades.length!==roster.length||
    !Array.isArray(columns)||!columns.length||columns.some(c=>c.archived===true)||snapshot.activeColumnCount!==columns.length)
    deny("failed-precondition","Exact finalization requires a current complete canonical score review and verified assignment.");
  const ids=roster.map(g=>g.personId),gradeIds=snapshot.grades.map(g=>g.personId);
  if(ids.some(v=>!id(v))||new Set(ids).size!==ids.length||new Set(gradeIds).size!==ids.length||gradeIds.some(v=>!ids.includes(v))||
    snapshot.grades.some(g=>!exactGradeEvidenceMatches(assignment.settings.academicTable,g)||!Array.isArray(g.categoryScores)||!Array.isArray(g.cellStatuses)))
    deny("failed-precondition","Exact finalization requires one reproducible grade per current roster identity.");
  const receipt=exactComputationReceipt({scope,settings:assignment.settings,candidate:assignment.candidate,assignmentRevision:assignment.assignmentRevision,handoffRevision:assignment.handoffRevision,sheetRevision,sourceDigest:snapshot.sourceDigest,finalizationRevision:1});
  const base=Object.fromEntries(scopeKeys.map(k=>[k,scope[k]]));
  const grades=snapshot.grades.map(g=>({...base,personId:g.personId,status:"finalized",finalizationRevision:1,sheetRevision,sourceDigest:receipt.sourceDigest,computationEvidenceDigest:receipt.digest,
    initialGrade:g.initialGrade,periodGrade:g.periodGrade,finalGrade:g.finalGrade,categoryScores:g.categoryScores,cellStatuses:g.cellStatuses,exactInitial:g.exactInitial,exactTransmutation:g.exactTransmutation,
    exactStudentReceipt:exactStudentComputationReceipt(receipt,g),studentNameSnapshot:g.name||"Student",finalizedByUid:actorUid,finalizedAt:now,updatedAt:now}));
  const header={...base,status:"finalized",revision:1,sheetRevision,sourceDigest:receipt.sourceDigest,gradeComputation:"exact_table_v1",academicTable:assignment.settings.academicTable,categoryWeights:assignment.settings.categoryWeights,
    appliedSchemeId:assignment.settings.appliedSchemeId,appliedSchemeRevision:assignment.settings.appliedSchemeRevision,appliedSchemeName:assignment.settings.appliedSchemeName,
    exactAssignmentDigest:assignmentDigest,computationEvidence:receipt,exactGradeSetDigest:gradeSetDigest(grades),offeringSnapshot,columns,studentCount:grades.length,personIds:gradeIds,finalizedByUid:actorUid,finalizedAt:now,updatedAt:now};
  if(!exactFinalizationRecordsMatch(header,grades))deny("data-loss","Prepared exact finalization failed its evidence verification.");
  return {header,grades};
}
function exactFinalizationHeaderMatches(header){
  try{
    const receipt=header?.computationEvidence;
    if(!exactComputationReceiptMatches(receipt)||receipt.kind!=="exact_finalization_contract"||receipt.finalizationRevision!==header.revision||header.status!=="finalized"||
      header.gradeComputation!=="exact_table_v1"||!hex(header.exactAssignmentDigest)||header.sheetRevision!==receipt.sheetRevision||header.sourceDigest!==receipt.sourceDigest||
      header.appliedSchemeId!==receipt.schemeId||header.appliedSchemeRevision!==receipt.schemeRevision||
      JSON.stringify(canonical(header.academicTable))!==JSON.stringify(canonical(receipt.policy.academicTable))||JSON.stringify(canonical(header.categoryWeights))!==JSON.stringify(canonical(receipt.policy.categoryWeights))||
      scopeKeys.some(k=>header[k]!==receipt[k])||!hex(header.exactGradeSetDigest)||!Array.isArray(header.personIds)||header.personIds.length<1||header.personIds.length>100||header.studentCount!==header.personIds.length||new Set(header.personIds).size!==header.personIds.length||header.personIds.some(v=>!id(v)))return false;
    return true;
  }catch{return false;}
}
function exactFinalizationRecordsMatch(header,grades){
  try{
    if(!exactFinalizationHeaderMatches(header)||!Array.isArray(grades)||grades.length!==header.studentCount||new Set(grades.map(g=>g.personId)).size!==grades.length||grades.some(g=>!exactFinalizedStudentMatches(header,g)))return false;
    return header.exactGradeSetDigest===gradeSetDigest(grades);
  }catch{return false;}
}
function exactFinalizedStudentMatches(header,g){
  const receipt=header.computationEvidence;
  return !!g&&header.personIds.includes(g.personId)&&scopeKeys.every(k=>g[k]===header[k])&&g.status==="finalized"&&g.finalizationRevision===header.revision&&g.sheetRevision===header.sheetRevision&&g.sourceDigest===receipt.sourceDigest&&g.computationEvidenceDigest===receipt.digest&&Array.isArray(g.categoryScores)&&Array.isArray(g.cellStatuses)&&exactStudentComputationReceiptMatches(receipt,g,g.exactStudentReceipt);
}
function exactRecordingEvidenceMatches(head,schoolId,offeringId){
  const o=head?.officialRecording;
  return exactFinalizationHeaderMatches(head)&&head.schoolId===schoolId&&head.offeringId===offeringId&&!!o&&o.schoolId===schoolId&&o.offeringId===offeringId&&
    o.finalizationRevision===head.revision&&o.sourceDigest===head.sourceDigest&&o.computationEvidenceDigest===head.computationEvidence.digest&&submissionBindingMatches(o,head)&&positive(o.policyRevision)&&id(o.recordedByPersonId)&&o.submissionId===rowKey(offeringId,head.revision);
}
function exactRecordedSubmissionMatches(head,submission){
  if(!exactRecordingEvidenceMatches(head,head?.schoolId,head?.offeringId)||!submission||submission.state!=="officially_recorded")return false;
  const o=head.officialRecording,a=submission.approval,r=submission.officialRecording;
  return scopeKeys.every(k=>submission[k]===head[k])&&submission.finalizationRevision===head.revision&&submission.sheetRevision===head.sheetRevision&&submission.studentCount===head.studentCount&&submission.sourceDigest===head.sourceDigest&&submission.computationEvidenceDigest===head.computationEvidence.digest&&submissionBindingMatches(submission,head)&&
    a?.policyRevision===o.policyRevision&&a.officialRecordingEnabled===true&&a.submissionFreezeEnabled===true&&!!r&&["schoolId","offeringId","submissionId","finalizationRevision","sourceDigest","computationEvidenceDigest","computationEvidenceVersion","exactAssignmentDigest","exactGradeSetDigest","policyRevision","recordedByPersonId","recordedByUid"].every(k=>r[k]===o[k]);
}
// Immutable release evidence uses the same grade-set digest input as finalization.
// Per-student consumers must verify the entire immutable grade set before trusting this receipt.
function exactReleaseReceipt({head,header,grades,submission,actorUid}){
  if(!id(actorUid)||!exactSubmissionEvidenceMatches({head,header,grades,offering:header,schoolId:header.schoolId,offeringId:header.offeringId,revision:header.revision,sheetRevision:header.sheetRevision,sourceDigest:header.sourceDigest})||!exactRecordedSubmissionMatches(head,submission)||head.academicRecordReview)deny("failed-precondition","Verified official exact grade evidence is required before release.");
  const o=head.officialRecording;
  const receipt={version:2,kind:"exact_grade_release",...Object.fromEntries(scopeKeys.map(k=>[k,header[k]])),finalizationRevision:header.revision,sheetRevision:header.sheetRevision,sourceDigest:header.sourceDigest,computationEvidenceDigest:header.computationEvidence.digest,...exactSubmissionBinding(header),studentCount:header.studentCount,submissionId:o.submissionId,policyRevision:o.policyRevision,recordedByPersonId:o.recordedByPersonId,releasedByUid:actorUid};
  return {...receipt,digest:hash(receipt)};
}
function exactReleasedRecordsMatch({header,grades,head,release}){
  try{
    if(!exactFinalizationRecordsMatch(header,grades)||!release||head?.academicRecordReview||head?.releasedRevision!==header.revision||scopeKeys.some(k=>head[k]!==header[k])||head.exactReleasedEvidenceDigest!==release.digest)return false;
    const expected={version:2,kind:"exact_grade_release",...Object.fromEntries(scopeKeys.map(k=>[k,header[k]])),finalizationRevision:header.revision,sheetRevision:header.sheetRevision,sourceDigest:header.sourceDigest,computationEvidenceDigest:header.computationEvidence.digest,...exactSubmissionBinding(header),studentCount:header.studentCount,submissionId:rowKey(header.offeringId,header.revision),policyRevision:release.policyRevision,recordedByPersonId:release.recordedByPersonId,releasedByUid:release.releasedByUid};
    if(!positive(release.policyRevision)||!id(release.recordedByPersonId)||!id(release.releasedByUid)||JSON.stringify(canonical(release))!==JSON.stringify(canonical({...expected,digest:hash(expected)})))return false;
    if(head.revision===header.revision)return exactRecordingEvidenceMatches(head,header.schoolId,header.offeringId)&&head.exactAssignmentDigest===header.exactAssignmentDigest&&head.exactGradeSetDigest===header.exactGradeSetDigest&&head.computationEvidence.digest===header.computationEvidence.digest&&head.officialRecording.submissionId===release.submissionId&&head.officialRecording.policyRevision===release.policyRevision&&head.officialRecording.recordedByPersonId===release.recordedByPersonId;
    return positive(head.revision)&&head.revision>header.revision;
  }catch{return false;}
}
function exactSubmissionEvidenceMatches({head,header,grades,offering,schoolId,offeringId,revision,sheetRevision,sourceDigest}){
  if(!exactFinalizationRecordsMatch(header,grades)||!exactFinalizationRecordsMatch(head,grades)||
    header.schoolId!==schoolId||header.offeringId!==offeringId||header.revision!==revision||header.sheetRevision!==sheetRevision||header.sourceDigest!==sourceDigest||
    ["yearId","programId","termId","sectionId","subjectId"].some(k=>offering?.[k]!==header[k]))return false;
  return ["revision","sheetRevision","sourceDigest","exactAssignmentDigest","exactGradeSetDigest","studentCount"].every(k=>head[k]===header[k])&&head.computationEvidence.digest===header.computationEvidence.digest;
}
function exactSubmissionBinding(header){
  return header?.gradeComputation==="exact_table_v1"?{computationEvidenceVersion:2,exactAssignmentDigest:header.exactAssignmentDigest,exactGradeSetDigest:header.exactGradeSetDigest}:{};
}
function submissionBindingMatches(row,header){
  const keys=["computationEvidenceVersion","exactAssignmentDigest","exactGradeSetDigest"],binding=exactSubmissionBinding(header);
  return keys.every(k=>row?.[k]===binding[k]);
}
// Caller must have transactionally verified first-finalization, primary teacher, active assignment,
// current layout, canonical sources and all existing grade document absence. Only create, never overwrite.
function writeExactFinalization({db,tx,prefix,header,grades,auditRef}){
  if(prefix!=="schools/"+header?.schoolId+"/"||header.revision!==1||!exactFinalizationRecordsMatch(header,grades))deny("data-loss","Exact finalization record set requires reconciliation.");
  const ref=db.doc(prefix+"class_record_finalizations/"+header.offeringId);
  tx.create(ref,header);tx.create(db.doc(ref.path+"/revisions/1"),header);
  for(const g of grades){
    const gradeRef=db.doc(prefix+"class_record_period_grades/"+rowKey(header.offeringId,g.personId));
    tx.create(gradeRef,g);tx.create(db.doc(gradeRef.path+"/revisions/1"),g);
  }
  tx.create(auditRef,{schoolId:header.schoolId,offeringId:header.offeringId,actorUid:header.finalizedByUid,action:"class_record_period_finalized",revision:1,sheetRevision:header.sheetRevision,sourceDigest:header.sourceDigest,computationEvidenceDigest:header.computationEvidence.digest,exactAssignmentDigest:header.exactAssignmentDigest,studentCount:header.studentCount,createdAt:header.finalizedAt});
}
module.exports={exactOfficialFinalizationEnabled,buildExactFinalization,exactFinalizationHeaderMatches,exactFinalizationRecordsMatch,exactRecordingEvidenceMatches,exactRecordedSubmissionMatches,exactReleaseReceipt,exactReleasedRecordsMatch,exactSubmissionEvidenceMatches,exactSubmissionBinding,submissionBindingMatches,writeExactFinalization};
