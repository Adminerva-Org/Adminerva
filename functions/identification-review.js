"use strict";
const {TenantAccessError}=require("./tenant-access.js");
const {studentRecordUidAllowed}=require("./student-account-history.js");
const {checkedIdentificationScores}=require("./multiple-choice-assessment.js");
function deny(message){throw new TenantAccessError("failed-precondition",message);}
function sameScores(grade,scores){
 return grade.awarded===scores.awarded&&grade.total===scores.total&&grade.pending===scores.pending&&
 Array.isArray(grade.criteria)&&grade.criteria.length===scores.criteria.length&&
 scores.criteria.every((item,index)=>{
  const old=grade.criteria[index];
  return old&&["name","maximum","awardedPoints","pendingPoints","comment"].every(key=>old[key]===item[key]);
 });
}
// A plan only; the caller must verify all evidence and commit the complete
// key/grade/audit change in the same transaction. Never create missing grades
// here or rewrite a teacher's judgment.
function planIdentificationGradeUpdates({context,questions,key,rubric,answers,bindings,records,preview}){
 const byPerson=new Map(),byId=new Set(),bindingMap=new Map(bindings.map(b=>[b.head.personId,b]));
 if(bindingMap.size!==bindings.length||answers.length!==bindings.length)deny("Ambiguous response identities.");
 for(const record of records){
  const g=record.data;
  if(!g||g.schoolId!==context.schoolId||g.taskId!==context.taskId||g.offeringId!==context.offeringId||
     !g.personId||byPerson.has(g.personId)||byId.has(record.id))deny("Grade identity requires reconciliation before approval.");
  byPerson.set(g.personId,record);byId.add(record.id);
 }
 const updates=[];let manualPreserved=0,missingGrades=0,pointsAdded=0,writeBytes=0;
 for(const change of preview.changes){
  const binding=bindings[change.responseIndex],head=binding?.head;
  if(!head)deny("Response preview changed.");
  const record=byPerson.get(head.personId);
  if(!record){missingGrades++;continue;}
  const g=record.data;
  if(g.status==="published"||g.draftSource!=="auto_checker"){manualPreserved++;continue;}
  if(g.status!=="draft"||g.gradeSchema!=="rubric_v1"||
     g.evidenceType!=="identification"||g.submissionId!==binding.submissionId||
     g.submissionVersion!==head.currentVersion||g.submissionDigest!==head.submissionDigest||
     !studentRecordUidAllowed(binding.identity,binding.identity.authUid,g.studentUid)||
     !Number.isSafeInteger(g.revision)||g.revision<1||g.revision>=1000)
   deny("An automatic grade no longer matches the verified response. Reconcile it before approval.");
  const before=checkedIdentificationScores(questions,key,answers[change.responseIndex],rubric);
  const scores=checkedIdentificationScores(questions,preview.key,answers[change.responseIndex],rubric);
  if(before.awarded!==change.before||scores.awarded!==change.after||scores.awarded<before.awarded)
   deny("Score preview no longer matches the answer key.");
  // Even an auto-check label is insufficient if the actual criteria or
  // feedback were manually altered. Preserve the entire grade in that case.
  if(!sameScores(g,before)||String(g.feedback||"").trim()){manualPreserved++;continue;}
  updates.push({id:record.id,previous:g,scores});
  pointsAdded+=scores.awarded-before.awarded;
  writeBytes+=Buffer.byteLength(JSON.stringify([g,scores,{...g,...scores}]),"utf8")+4096;
 }
 return {updates,manualPreserved,missingGrades,pointsAdded,writeBytes};
}
module.exports={planIdentificationGradeUpdates};
