"use strict";
// Gradebook is authoritative. Never coerce missing, invalid, or ambiguous
// published scores to a legitimate zero in a Class Record projection.
function validPublishedAssessmentScore(row){
 return row?.status==="published"&&typeof row.awarded==="number"&&Number.isFinite(row.awarded)&&
  typeof row.total==="number"&&Number.isFinite(row.total)&&row.total>0&&row.awarded>=0&&row.awarded<=row.total&&
  (row.pending===undefined||row.pending===0)&&Number.isSafeInteger(row.revision)&&row.revision>0;
}
function projectPublishedSchoolGrades(rows,{schoolId,offeringId,taskIds,personIds}){
 const groups=new Map();
 for(const row of rows){
  if(row.schoolId!==schoolId||row.offeringId!==offeringId||row.status!=="published"||
     !taskIds.has(row.taskId)||!personIds.has(row.personId))continue;
  const key=JSON.stringify([row.taskId,row.personId]);
  if(groups.has(key)){groups.set(key,null);continue;}
  groups.set(key,validPublishedAssessmentScore(row)?row:null);
 }
 return [...groups.values()].filter(Boolean);
}
function linkedAssessmentScore(row,maxPoints){
 return validPublishedAssessmentScore(row)&&Number.isFinite(maxPoints)&&Math.abs(row.total-maxPoints)<0.000001?row.awarded:null;
}
module.exports={validPublishedAssessmentScore,projectPublishedSchoolGrades,linkedAssessmentScore};
