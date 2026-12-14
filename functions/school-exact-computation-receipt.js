"use strict";
// Version 2 evidence contract. No caller authorization, persistence or official activation.
const {createHash}=require("node:crypto");
const {normalizeAcademicTable,exactGradeEvidenceMatches}=require("./school-academic-transmutation.js");
const {settingsCoreKey}=require("./school-grade-computation-evidence.js");
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
const hash=value=>createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const candidateDigest=(scope,revision,policy)=>hash([scope,revision,policy]);
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const positive=v=>Number.isSafeInteger(v)&&v>0;
const id=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!/^__.*__$/.test(v);
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const fail=()=>{throw new RangeError("Exact computation receipt requires verified scoped policy and grade evidence.");};
function exactComputationReceipt({scope,settings,candidate,assignmentRevision,handoffRevision=null,sheetRevision,sourceDigest,finalizationRevision=null}){
  if(!scope||!["schoolId","subjectId","termId","yearId","programId","sectionId"].every(k=>id(scope[k]))||
    typeof scope.offeringId!=="string"||!/^[A-Za-z0-9_-]{1,330}$/.test(scope.offeringId)||/^__.*__$/.test(scope.offeringId)||
    !["term","semester","quarter","trimester","custom"].includes(scope.periodType)||
    !positive(assignmentRevision)||!positive(sheetRevision)||!hex(sourceDigest)||
    (finalizationRevision===null?handoffRevision!==null:!positive(finalizationRevision)||!positive(handoffRevision))||
    settings?.gradeComputation!=="exact_table_v1"||!id(settings.appliedSchemeId)||!positive(settings.appliedSchemeRevision)||
    !candidate||!positive(candidate.revision)||!positive(candidate.approvalRevision)||candidate.approvalRevision<=candidate.revision||
    candidate.baseSchemeRevision!==settings.appliedSchemeRevision||!hex(candidate.digest))fail();
  const policy=candidate.policy,app=policy?.applicability,weights=policy?.categoryWeights;
  if(!policy||typeof policy.source!=="string"||policy.source.trim()!==policy.source||policy.source.length<8||policy.source.length>300||
    !["raw_weighted","deped_60_100"].includes(policy.baseComputation)||!app||typeof app!=="object"||Array.isArray(app)||app.sectionId||
    (app.subjectId&&app.subjectId!==scope.subjectId)||(app.programId&&app.programId!==scope.programId)||
    (app.periodTypes!==undefined&&(!Array.isArray(app.periodTypes)||app.periodTypes.some(v=>!["term","semester","quarter","trimester","custom"].includes(v))||app.periodTypes.length&&!app.periodTypes.includes(scope.periodType)))||
    !Array.isArray(weights)||!weights.length||weights.length>20||
    weights.some(w=>typeof w?.category!=="string"||!w.category.trim()||typeof w.weight!=="number"||!Number.isFinite(w.weight)||w.weight<0||w.weight>100||Math.abs(w.weight*1000-Math.round(w.weight*1000))>1e-7)||
    new Set(weights.map(w=>w.category.toLocaleLowerCase("en"))).size!==weights.length||weights.reduce((n,w)=>n+Math.round(w.weight*1000),0)!==100000||
    !same(normalizeAcademicTable(policy.academicTable),policy.academicTable)||!same(settings.academicTable,policy.academicTable)||!same(settings.categoryWeights,weights)||
    candidateDigest({schoolId:scope.schoolId,schemeId:settings.appliedSchemeId,baseSchemeRevision:candidate.baseSchemeRevision},candidate.revision,policy)!==candidate.digest)fail();
  const exactScope=Object.fromEntries(["schoolId","offeringId","yearId","programId","termId","sectionId","subjectId","periodType"].map(k=>[k,scope[k]]));
  const receipt={version:2,kind:finalizationRevision===null?"exact_preview":"exact_finalization_contract",...exactScope,
    schemeId:settings.appliedSchemeId,schemeRevision:settings.appliedSchemeRevision,assignmentRevision,handoffRevision,
    candidateRevision:candidate.revision,approvalRevision:candidate.approvalRevision,candidateDigest:candidate.digest,
    policy:canonical(policy),settingsDigest:hash(settingsCoreKey({...settings,academicTable:normalizeAcademicTable(settings.academicTable)})),sheetRevision,sourceDigest,finalizationRevision};
  return {...receipt,digest:hash(receipt)};
}
function exactComputationReceiptMatches(receipt){
  try{
    const expected=exactComputationReceipt({scope:receipt,settings:{gradeComputation:"exact_table_v1",academicTable:receipt.policy.academicTable,categoryWeights:receipt.policy.categoryWeights,appliedSchemeId:receipt.schemeId,appliedSchemeRevision:receipt.schemeRevision},candidate:{revision:receipt.candidateRevision,approvalRevision:receipt.approvalRevision,baseSchemeRevision:receipt.schemeRevision,digest:receipt.candidateDigest,policy:receipt.policy},assignmentRevision:receipt.assignmentRevision,handoffRevision:receipt.handoffRevision,sheetRevision:receipt.sheetRevision,sourceDigest:receipt.sourceDigest,finalizationRevision:receipt.finalizationRevision});
    return same(receipt,expected);
  }catch{return false;}
}
function exactStudentComputationReceipt(receipt,grade){
  if(!exactComputationReceiptMatches(receipt)||!id(grade?.personId)||!exactGradeEvidenceMatches(receipt.policy.academicTable,grade))fail();
  const proof={version:2,computationEvidenceDigest:receipt.digest,personId:grade.personId,sourceDigest:receipt.sourceDigest,
    finalizationRevision:receipt.finalizationRevision,initialGrade:grade.initialGrade,periodGrade:grade.periodGrade,finalGrade:grade.finalGrade,
    exactInitial:grade.exactInitial,exactTransmutation:grade.exactTransmutation};
  return {...proof,digest:hash(proof)};
}
function exactStudentComputationReceiptMatches(receipt,grade,proof){
  try{return same(proof,exactStudentComputationReceipt(receipt,grade));}catch{return false;}
}
module.exports={canonical,candidateDigest,exactComputationReceipt,exactComputationReceiptMatches,exactStudentComputationReceipt,exactStudentComputationReceiptMatches};
