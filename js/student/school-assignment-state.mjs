/** Presentation projection only; not an assessment permission or submission gate.
 * Both canonical student task surfaces use these states. A published grade is
 * still shown independently, even when submission or revision status is unknown.
 */
export function schoolAssignmentState(task={},submission,grade,now=Date.now()){
  const state=(label,tone,groups,unknown=false)=>({label,tone,groups,unknown,action:!unknown&&groups.split(" ").includes("action")});
  if(!submission||submission.error)return state("Status unavailable","slate","action unknown",true);
  if(submission.canSubmitClosedExam===true&&submission.closedExamCheckpoint)
    return state("Saved exam work ready to submit","indigo","action");
  if(submission.status==="reopened"){
    const due=Number(submission.revisionDueAt);
    if(!Number.isFinite(due)||due<=0)return state("Revision status unavailable","amber","action unknown",true);
    return due>now?state("Revision requested","amber","action"):state("Revision window closed","rose","overdue");
  }
  if(grade)return state("Graded","emerald","completed");
  if(submission.submitted===true)return state(task.submissionSource==="studio"&&submission.canResubmit===true?"Submitted · Revision allowed":submission.status==="reviewed"?"Reviewed":submission.status==="approved"?"Evidence approved":"Submitted","blue","completed");
  if(task.lifecycle==="closed")return state("Closed · No submission","slate","history");
  const manual=task.manualOpenRequired===true;
  if(manual&&task.manualAccessState==="closed")
    return task.submissionDeadlinePassed===true?state("Closed · No submission","slate","history"):
      state("Closed by teacher · Check saved work","amber","action");
  if(task.submissionDeadlinePassed===true||task.windowStatus==="closed")
    return state(manual&&task.manualAccessState==="open"?"Class open · Submission past due":"Past due","rose","overdue");
  if(task.windowStatus==="upcoming")return state("Upcoming","slate","waiting");
  if(task.windowStatus==="waiting_for_teacher"||(manual&&task.manualAccessState!=="open"))
    return state(["closed","closing","held"].includes(task.manualAccessState)?"Closed by teacher":"Waiting for teacher","amber","waiting");
  if(task.late===true)return state("Late submission allowed","amber","action overdue");
  if(task.windowStatus==="open")return state("Ready to work","indigo","action");
  return state("Status unavailable","slate","action unknown",true);
}
export const schoolAssignmentToneClass=tone=>({
  emerald:"bg-emerald-100 text-emerald-800",amber:"bg-amber-100 text-amber-900",
  blue:"bg-blue-100 text-blue-800",slate:"bg-slate-100 text-slate-700",
  rose:"bg-rose-100 text-rose-800",indigo:"bg-indigo-100 text-indigo-800"
})[tone]||"bg-slate-100 text-slate-700";
