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
function exactFinalizationRecordsMatch(header,grades){
  try{
    const receipt=header?.computationEvidence;
    if(!exactComputationReceiptMatches(receipt)||receipt.kind!=="exact_finalization_contract"||receipt.finalizationRevision!==header.revision||header.status!=="finalized"||
      header.gradeComputation!=="exact_table_v1"||!hex(header.exactAssignmentDigest)||header.sheetRevision!==receipt.sheetRevision||header.sourceDigest!==receipt.sourceDigest||
      header.appliedSchemeId!==receipt.schemeId||header.appliedSchemeRevision!==receipt.schemeRevision||
      JSON.stringify(canonical(header.academicTable))!==JSON.stringify(canonical(receipt.policy.academicTable))||JSON.stringify(canonical(header.categoryWeights))!==JSON.stringify(canonical(receipt.policy.categoryWeights))||
      scopeKeys.some(k=>header[k]!==receipt[k])||!Array.isArray(header.personIds)||!Array.isArray(grades)||grades.length<1||grades.length>100||header.studentCount!==grades.length||header.personIds.length!==grades.length||new Set(header.personIds).size!==grades.length||
      new Set(grades.map(g=>g.personId)).size!==grades.length||grades.some(g=>!header.personIds.includes(g.personId)||scopeKeys.some(k=>g[k]!==header[k])||g.status!=="finalized"||g.finalizationRevision!==header.revision||g.sheetRevision!==header.sheetRevision||g.sourceDigest!==receipt.sourceDigest||g.computationEvidenceDigest!==receipt.digest||!Array.isArray(g.categoryScores)||!Array.isArray(g.cellStatuses)||!exactStudentComputationReceiptMatches(receipt,g,g.exactStudentReceipt)))return false;
    return header.exactGradeSetDigest===gradeSetDigest(grades);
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
module.exports={exactOfficialFinalizationEnabled,buildExactFinalization,exactFinalizationRecordsMatch,exactSubmissionEvidenceMatches,exactSubmissionBinding,submissionBindingMatches,writeExactFinalization};
