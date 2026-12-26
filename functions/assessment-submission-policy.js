"use strict";
// Purpose is independent of response format. Only new deployments receive
// this policy; historical tasks retain their original submission contract.
function deriveSubmissionPolicy(type){
 const value=String(type||"").trim().toLowerCase();
 const exam=/\bexam(?:ination)?s?\b/.test(value);
 const quiz=/\bquiz(?:zes)?\b/.test(value);
 return {version:1,mode:exam||quiz?"single":"coursework",integrity:exam?"exam":"none"};
}
function singleSubmission(task){return task?.submissionPolicy?.version===1&&task.submissionPolicy.mode==="single";}
function courseworkResubmission(task,head,hasGrade,now=Date.now()){
 const opens=task?.opensAt?.toMillis?.(),due=task?.dueAt?.toMillis?.();
 return task?.submissionPolicy?.version===1&&task.submissionPolicy.mode==="coursework"&&
  head?.status==="submitted"&&!hasGrade&&!task.choiceResultsReleasedAt&&
  task.published===true&&(task.lifecycle||"active")==="active"&&
  task.manualOpenRequired!==true&&Number.isSafeInteger(head.currentVersion)&&head.currentVersion>=1&&head.currentVersion<30&&
  Number.isFinite(now)&&Number.isFinite(opens)&&Number.isFinite(due)&&opens<due&&
  (task.allowLateSubmissions===undefined||typeof task.allowLateSubmissions==="boolean")&&
  now>=opens&&(task.allowLateSubmissions===true||now<=due);
}
module.exports={deriveSubmissionPolicy,singleSubmission,courseworkResubmission};
