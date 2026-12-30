/** Read-only post-assessment evidence summary from existing scoped inbox/result receipts.
 * Not a roster, competency mastery calculation, grade calculation or remediation decision.
 */
const id=v=>typeof v==="string"&&v.length>0&&v.length<=330;
const revision=v=>Number.isSafeInteger(v)&&v>0;
const finite=v=>typeof v==="number"&&Number.isFinite(v);
export function summarizeAssessmentReflection({taskId,submissionReceipt,gradeReceipt,source}={}){
 if(!id(taskId)||submissionReceipt?.taskId!==taskId||gradeReceipt?.taskId!==taskId)
  throw Error("Assessment receipt context mismatch.");
 const objective=["multiple_choice","identification","matching"].includes(source);
 if(!objective&&!["text","link","studio","github"].includes(source))throw Error("Unsupported assessment source.");
 // Match the existing bounded inbox and result service capacities; no new queries.
 const limit=objective?200:100;
 const submissions=source==="github"?submissionReceipt.evidence:submissionReceipt.submissions,grades=gradeReceipt.results;
 if(!Array.isArray(submissions)||!Array.isArray(grades)||submissions.length>limit||grades.length>limit)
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
  basis:"matching_published_result_and_current_submission_version",receiptRowLimit:limit,rosterCoverageVerified:false,
  competencyMasteryVerified:false,gradeMutationAuthorized:false,remediationAuthorized:false});
}

/** Aggregate-only preview inside the existing Results view. No storage or grade writes. */
export function renderAssessmentReflection(doc,summary){
 if(!doc||typeof doc.createElement!=="function"||summary?.basis!=="matching_published_result_and_current_submission_version"||summary.gradeMutationAuthorized!==false||summary.remediationAuthorized!==false)
  throw Error("Read-only assessment summary required.");
 const el=(tag,text="",className="")=>{const node=doc.createElement(tag);node.textContent=text;node.className=className;return node;};
 const panel=el("details","","rounded-lg border border-slate-200 bg-white p-3 text-sm");
 panel.dataset.assessmentReflection="true";
 panel.append(el("summary","Post-assessment reflective report · preview","cursor-pointer font-bold"),
  el("p","DRAFT PREVIEW — Not a class-wide average, official report, competency mastery score or remediation decision.","mt-2 text-xs font-bold"),
  el("p","Based only on the loaded assessment result and submission snapshots. Refresh before review; the complete class roster is not established here.","mt-1 text-xs text-slate-600"));
 const list=el("dl","","grid grid-cols-2 gap-2 mt-3");
 const values=[
  ["Submission rows",summary.submissionRows],["Grade rows",summary.gradeRows],
  ["Matching published results",summary.matchedPublished],["Draft results",summary.draft],
  ["Submission rows without result",summary.ungradedEvidence],["Published results not matched",summary.unverifiedPublished],
  ["Other grade states",summary.otherGradeState],
  ["Mean of matching published percentages",summary.meanPublishedPercentage===null?"Unavailable":summary.meanPublishedPercentage.toFixed(2)+"%"]
 ];
 for(const [label,value] of values){
  const cell=el("div","","rounded border p-2 min-w-0 break-words");
  cell.append(el("dt",label,"text-xs text-slate-600"),el("dd",String(value),"font-semibold"));list.append(cell);
 }
 panel.append(list,el("p","Overall analysis: review excluded and missing results before drawing conclusions. Competency-based analysis and reflective action require teacher-reviewed evidence and approved school criteria; they are not generated automatically.","mt-3 text-xs text-slate-600"));
 return panel;
}
