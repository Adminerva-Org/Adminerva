/** Read-only post-assessment evidence summary from existing scoped inbox/result receipts.
 * Not a roster, competency mastery calculation, grade calculation or remediation decision.
 */
const id=v=>typeof v==="string"&&v.length>0&&v.length<=330;
const revision=v=>Number.isSafeInteger(v)&&v>0;
const finite=v=>typeof v==="number"&&Number.isFinite(v);
export function summarizeAssessmentReflection({taskId,submissionReceipt,gradeReceipt,source}={}){
 if(!id(taskId)||submissionReceipt?.taskId!==taskId||gradeReceipt?.taskId!==taskId)
  throw Error("Assessment receipt context mismatch.");
 if(!["multiple_choice","text","link","studio","github"].includes(source))throw Error("Unsupported assessment source.");
 const submissions=source==="github"?submissionReceipt.evidence:submissionReceipt.submissions,grades=gradeReceipt.results;
 if(!Array.isArray(submissions)||!Array.isArray(grades)||submissions.length>100||grades.length>100)
  throw Error("Complete bounded assessment receipts are required.");
 const index=rows=>{
  const byUid=new Map(),people=new Set();
  for(const row of rows){
   if(!id(row?.studentUid)||!id(row.personId)||byUid.has(row.studentUid)||people.has(row.personId))
    throw Error("Assessment identity coverage requires reconciliation.");
   byUid.set(row.studentUid,row);people.add(row.personId);
  }
  return byUid;
 };
 const evidence=index(submissions),results=index(grades);
 const counts={submissionRows:submissions.length,gradeRows:grades.length,matchedPublished:0,draft:0,ungradedEvidence:0,unverifiedPublished:0,otherGradeState:0};
 let percentageSum=0;
 for(const grade of grades){
  const row=evidence.get(grade.studentUid);
  if(grade.status==="draft"){counts.draft++;continue;}
  if(grade.status!=="published"){counts.otherGradeState++;continue;}
  const valid=row&&row.personId===grade.personId&&["submitted","reviewed","approved"].includes(row.status)&&
   revision(row.version)&&revision(grade.revision)&&grade.submissionVersion===row.version&&grade.evidenceType===source&&
   grade.pending===0&&finite(grade.awarded)&&finite(grade.total)&&grade.total>0&&grade.awarded>=0&&grade.awarded<=grade.total;
  if(!valid){counts.unverifiedPublished++;continue;}
  counts.matchedPublished++;percentageSum+=grade.awarded/grade.total*100;
 }
 for(const uid of evidence.keys())if(!results.has(uid))counts.ungradedEvidence++;
 return Object.freeze({...counts,meanPublishedPercentage:counts.matchedPublished?percentageSum/counts.matchedPublished:null,
  basis:"matching_published_result_and_current_submission_version",rosterCoverageVerified:false,
  competencyMasteryVerified:false,gradeMutationAuthorized:false,remediationAuthorized:false});
}
