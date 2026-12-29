import {schoolAssignmentState,schoolAssignmentToneClass} from "./school-assignment-state.mjs?v=20261213-objective";
import {renderAssessmentContent} from "../assessment/question-content.mjs?v=20261212-question-content";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {GithubAuthProvider,linkWithPopup,reauthenticateWithPopup} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {observedAcademicCallable} from "../core/academic-callable-diagnostics.mjs?v=20261128-academic-trace";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";
import {createGithubEvidenceClient,parseGithubRepository} from "../repo-review/services/github-evidence-client.mjs?v=1.3.0";
import {activateConnectionOwner} from "../core/connection-cache.mjs?v=1.3.0";
import {
  draftPayload,sameDraftPayload,readDeviceAssessmentDraft,writeDeviceAssessmentDraft,
  preserveRecoveryAssessmentDraft,readRecoveryAssessmentDraft,clearDeviceAssessmentDraft
} from "./assessment-draft-recovery.mjs?v=20261229-multiple-answer-response";
import {createMatchingResponse} from "./matching-response.mjs?v=20261227-matching-prompt-navigation";
import {createMultipleAnswerResponse,normalizeMultipleAnswerResponse} from "./multiple-answer-response.mjs?v=20261229-learner-integration";

const isObjectiveSource=source=>["multiple_choice","identification","matching","multiple_answer"].includes(source);
const objectiveQuestions=task=>task?.submissionSource==="matching"?(task.matchingGroups||[]).flatMap(g=>g.pairs):task?.submissionSource==="identification"?task.identificationQuestions||[]:task?.submissionSource==="multiple_answer"?task.multipleAnswerQuestions||[]:task?.multipleChoiceQuestions||[];
const objectiveCount=task=>task.submissionSource==="matching"?task.matchingQuestionCount||objectiveQuestions(task).length:task.submissionSource==="identification"?task.identificationQuestionCount||objectiveQuestions(task).length:task.submissionSource==="multiple_answer"?task.multipleAnswerQuestionCount||objectiveQuestions(task).length:task.choiceQuestionCount||objectiveQuestions(task).length;
const panel=document.getElementById("v4AssignmentsPanel");
const list=document.getElementById("v4AssignmentsList");
const status=document.getElementById("v4AssignmentsStatus");
const schoolHost=document.getElementById("v4AssignmentsSchoolSwitcher");
const assignmentSubjectLabel=document.getElementById("assignmentSubjectLabel");
const assignmentParams=new URLSearchParams(location.search);
const requestedSubjectId=assignmentParams.get("subjectId")||"";
const requestedOfferingId=assignmentParams.get("offeringId")||"";
const requestedSubjectName=assignmentParams.get("subject")||"";

function node(tag,className,text){
  const item=document.createElement(tag);
  if(className)item.className=className;
  if(text!==undefined)item.textContent=String(text);
  return item;
}
function date(value){return value?new Date(value).toLocaleString():"—";}
function sourceLabel(source,task={}){
  return ({multiple_choice:"Multiple choice",multiple_answer:"Multiple answer",identification:"Identification",matching:"Matching type",text:"Written response",link:"Submission link",studio:task.personalizedTask?.enabled===true?"Personalized Adminerva Studio":"Adminerva Studio",github:"GitHub / repository evidence"})[source]||"Assessment response";
}
function submissionReceipt(submission,grade){
  if(!submission?.submitted||submission.status==="reopened")return null;
  const revision=String(submission.revisionSha||submission.checkpointSha||"").trim();
  const version=Number(submission.version||0);
  const submittedAt=submission.submittedAt||submission.updatedAt||submission.createdAt||0;
  let title="Submitted successfully",detail="Your work is recorded and awaiting teacher review.";
  let className="border-blue-200 bg-blue-50 text-blue-950",iconClass="bg-blue-600";
  if(submission.status==="approved"){
    title="Submission verified";detail="Your submitted evidence has been verified. Published grading appears separately when available.";
    className="border-emerald-200 bg-emerald-50 text-emerald-950";iconClass="bg-emerald-600";
  }else if(submission.status==="reviewed"){
    title="Submission reviewed";detail="Your teacher has reviewed this submission. Check the published feedback or grade shown with this task.";
    className="border-emerald-200 bg-emerald-50 text-emerald-950";iconClass="bg-emerald-600";
  }else if(grade){
    title="Submitted and graded";detail="This submission is already recorded and has a published grade.";
    className="border-emerald-200 bg-emerald-50 text-emerald-950";iconClass="bg-emerald-600";
  }
  const meta=[];
  if(submittedAt)meta.push("Recorded "+date(submittedAt));
  if(version>0)meta.push("Version "+version);
  if(revision)meta.push("Revision "+revision.slice(0,12));
  return {title,detail,meta:meta.join(" · "),className,iconClass};
}
if(panel&&list&&status&&schoolHost){
  const functions=getFunctions(app,"asia-southeast1");
  const assessmentsApi=httpsCallable(functions,"schoolAssessments");
  const profileApi=httpsCallable(functions,"schoolStudentProfile");
  const submissionsApi=observedAcademicCallable("schoolStudioSubmissions",httpsCallable(functions,"schoolStudioSubmissions"));
  const generalSubmissionsApi=observedAcademicCallable("schoolAssessmentSubmissions",httpsCallable(functions,"schoolAssessmentSubmissions"));
  const gradebookApi=observedAcademicCallable("schoolGradebook",httpsCallable(functions,"schoolGradebook"));
  const githubEvidenceApi=observedAcademicCallable("schoolGithubEvidence",httpsCallable(functions,"schoolGithubEvidence"));
  const reclaimsApi=httpsCallable(functions,"schoolReclaims");
  let renderGeneration=0,picker=null,githubTask=null,githubTaskStatus=null;
  const filters=document.getElementById("v4AssignmentFilters"),taskSearch=document.getElementById("v4AssignmentSearch"),taskViews=[...document.querySelectorAll("#v4AssignmentFilters [data-task-view]")],filterCount=document.getElementById("v4AssignmentFilterCount"),noMatches=document.getElementById("v4AssignmentNoMatches");
  const clearTaskSearch=document.getElementById("v4AssignmentClearSearch"),showAllTasks=document.getElementById("v4AssignmentShowAll");
  let taskView="action";
  function resetTaskFilters(clear=false){
    if(filters)filters.hidden=true;
    if(noMatches)noMatches.hidden=true;
    if(filterCount)filterCount.textContent="";
    if(clearTaskSearch)clearTaskSearch.hidden=true;
    if(showAllTasks)showAllTasks.hidden=true;
    if(clear){if(taskSearch)taskSearch.value="";taskView="action";}
  }
  function applyTaskFilters(){
    const rows=[...list.querySelectorAll("[data-task-id]")];
    const term=String(taskSearch?.value||"").trim().toLowerCase(),mode=taskView;
    const counts=new Map();let matching=0;
    for(const row of rows){
      if(term&&!String(row.dataset.searchText||"").includes(term))continue;
      matching++;
      for(const group of new Set(String(row.dataset.filterGroups||"").split(" ")))counts.set(group,(counts.get(group)||0)+1);
    }
    for(const button of taskViews){const key=button.dataset.taskView;button.setAttribute("aria-pressed",String(key===mode));button.textContent=button.dataset.label+" ("+(key==="all"?matching:counts.get(key)||0)+")";}
    if(clearTaskSearch)clearTaskSearch.hidden=!String(taskSearch?.value||"").length;
    let shown=0;
    for(const row of rows){
      const groups=String(row.dataset.filterGroups||"").split(" ");
      row.hidden=Boolean((term&&!String(row.dataset.searchText||"").includes(term))||(mode!=="all"&&!groups.includes(mode)));
      if(!row.hidden)shown++;
    }
    if(filterCount)filterCount.textContent=shown+" of "+rows.length+" tasks";
    const empty=shown===0&&rows.length>0;
    if(noMatches){noMatches.hidden=!empty;noMatches.textContent=!term&&mode==="action"?"You’re all caught up. Check other assignments below.":"No tasks match this view. Clear filters to see all loaded assignments."; }
    if(showAllTasks)showAllTasks.hidden=!empty||(mode==="all"&&!term);
  }
  taskSearch?.addEventListener("input",applyTaskFilters);
  clearTaskSearch?.addEventListener("click",()=>{if(taskSearch){taskSearch.value="";applyTaskFilters();taskSearch.focus();}});
  showAllTasks?.addEventListener("click",()=>{if(taskSearch)taskSearch.value="";taskView="all";applyTaskFilters();taskViews.find(button=>button.dataset.taskView==="all")?.focus();});
  for(const button of taskViews)button.addEventListener("click",()=>{taskView=button.dataset.taskView;applyTaskFilters();});
  let githubCommits=[],githubSelected=new Set(),githubCheckpoint="",githubBusy=false,reclaimTarget=null,githubSessionToken="";
  let githubClaims=new Map(),historyRepository="",githubTokenOwner="";
  async function scoped(scope,api,action,details={}){
    const lease=scope.lease();
    const result=(await api({schoolId:lease.schoolId,action,...details})).data;
    scope.assertLease(lease);
    return result;
  }
  async function displayExamCloseReceipt(scope){
    const taskId=assignmentParams.get("examClosed")||"";
    if(!taskId)return;
    let banner=document.getElementById("v4ExamCloseReceipt");
    if(!banner){
      banner=node("div","mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-950");
      banner.id="v4ExamCloseReceipt";banner.setAttribute("role","status");
      panel.prepend(banner);
    }
    const sessionEpoch=Number(assignmentParams.get("examSession"));
    if(!Number.isSafeInteger(sessionEpoch)||sessionEpoch<1){
      banner.textContent="Your teacher closed the Studio exam. The cloud checkpoint has not been independently verified.";
      return;
    }
    banner.textContent="Verifying your final practical-exam save with school cloud storage…";
    try{
      const receipt=await scoped(scope,assessmentsApi,"exam_close_status",{taskId,sessionEpoch});
      if(receipt?.confirmed===true){
        banner.className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-950";
        banner.textContent="Exam session "+sessionEpoch+" closed · Final project revision "+
          receipt.projectRevision+" confirmed in school cloud"+
          (receipt.savedAt?" at "+date(receipt.savedAt):"")+
          ". You can submit this saved work from My Assessments while the submission window is open. This save alone is not a formal submission or grade.";
      }else{
        banner.textContent="Exam session "+sessionEpoch+" closed · No final cloud checkpoint confirmation is recorded for this account. Earlier cloud saves may still be present. Contact your teacher if the latest changes are missing.";
      }
    }catch(error){
      banner.textContent="Exam session "+sessionEpoch+" closed · Cloud checkpoint verification is unavailable. Your school-saved revision has not been independently confirmed on this page.";
    }
  }
  function assignmentState(task,submission,grade){
    const state=schoolAssignmentState(task,submission,grade);
    return {...state,className:schoolAssignmentToneClass(state.tone)};
  }
  function filterGroups(task,submission,grade,now=Date.now()){
    return schoolAssignmentState(task,submission,grade,now).groups;
  }
  function appendDetails(article,title,body){
    if(!body)return;
    const details=node("details","mt-3 text-sm");
    const summary=node("summary","font-bold cursor-pointer",title);
    const content=node("p","whitespace-pre-wrap mt-2 text-slate-700",body);
    details.append(summary,content);article.append(details);
  }
  async function render(scope){
    const generation=++renderGeneration;
    panel.classList.remove("hidden");
    status.textContent="Loading verified school assignments…";
    resetTaskFilters();list.replaceChildren();
    try{
      const results=await Promise.all([
        scoped(scope,assessmentsApi,"list_student",{includeChoiceQuestions:false}),
        scoped(scope,gradebookApi,"my_published").catch(error=>({grades:[],error:error?.message||"Grades unavailable"})),
        scoped(scope,profileApi,"my_profile")
      ]);
      if(generation!==renderGeneration)return;
      // Receipt verification is independent of the assessment list.
      // Do not block the student's assignment page on a separate history lookup.
      void displayExamCloseReceipt(scope);
      const profile=results[2]||{},classes=profile.classes||[];
      let subjectId=requestedSubjectId,subjectName=requestedSubjectName,offeringId=requestedOfferingId;
      const allowedOfferings=new Set(classes.filter(item=>
        (!offeringId||item.offeringId===offeringId)&&(!subjectId||item.subjectId===subjectId)&&(!subjectName||Boolean(subjectId)||String(item.subject||"").toLowerCase()===subjectName.toLowerCase())
      ).map(item=>item.offeringId));
      if(!subjectName&&subjectId)subjectName=classes.find(item=>item.subjectId===subjectId)?.subject||subjectName;
      if(assignmentSubjectLabel)assignmentSubjectLabel.textContent=subjectName||"All subjects";
      const allTasks=results[0].assignments||[];
      const tasks=(subjectId||offeringId||subjectName)?allTasks.filter(task=>allowedOfferings.has(task.offeringId)):allTasks;
      const grades=new Map((results[1].grades||[]).map(item=>[item.taskId,item]));
      const statuses=new Map();
      let next=0;
      const worker=async()=>{while(next<tasks.length&&generation===renderGeneration){const task=tasks[next++];
        try{
          const api=task.submissionSource==="github"?githubEvidenceApi:task.submissionSource==="studio"?submissionsApi:generalSubmissionsApi;
          statuses.set(task.taskId,await scoped(scope,api,"my_status",{taskId:task.taskId}));
        }catch(error){
          statuses.set(task.taskId,{error:error?.message||"Status unavailable"});
        }
      }};
      await Promise.all(Array.from({length:Math.min(5,tasks.length)},worker));
      if(generation!==renderGeneration)return;
      if(!tasks.length){
        status.textContent="No verified school assignments are currently deployed"+(subjectName?" for "+subjectName:"")+".";
        list.append(node("div","rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600",
          "No other active verified-school tasks are available in this school."));
        return;
      }
      const unavailable=[...statuses.values()].filter(row=>row?.error).length;
      status.textContent=tasks.length+" verified school assignment"+(tasks.length===1?"":"s")+" loaded"+(subjectName?" for "+subjectName:"")+"."+(unavailable?" "+unavailable+" submission status(es) unavailable. Refresh before submitting.":"")+(results[1].error?" Published grades temporarily unavailable.":"");
      for(const task of tasks){
        const submission=statuses.get(task.taskId),grade=grades.get(task.taskId);
        const state=assignmentState(task,submission,grade);
        const article=node("article","rounded-xl border border-slate-200 bg-white p-4 shadow-sm");
        article.dataset.taskId=task.taskId;article.tabIndex=-1;
        article.dataset.filterGroups=state.groups;
        article.dataset.searchText=[task.title,classes.find(item=>item.offeringId===task.offeringId)?.subject,task.assessmentType].filter(Boolean).join(" ").toLowerCase();
        const top=node("div","flex flex-col sm:flex-row sm:justify-between gap-3");
        const identity=node("div","min-w-0");
        identity.append(
          node("h3","font-extrabold text-slate-900",task.title),
          node("p","text-xs text-slate-500 mt-1",
            [classes.find(item=>item.offeringId===task.offeringId)?.subject,task.assessmentType||"Assessment","Due "+date(task.dueAt),sourceLabel(task.submissionSource,task)].filter(Boolean).join(" · "))
        );
        const badge=node("span","self-start rounded-full px-3 py-1 text-xs font-bold "+state.className,state.label);
        top.append(identity,badge);article.append(top);
        const receipt=submissionReceipt(submission,grade);
        if(receipt){
          const confirmation=node("div","mt-3 rounded-xl border p-3 "+receipt.className);
          confirmation.setAttribute("role","status");
          confirmation.setAttribute("aria-label",receipt.title);
          const row=node("div","flex items-start gap-3");
          const icon=node("span","mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-sm font-extrabold text-white "+receipt.iconClass,"✓");
          const copy=node("div","min-w-0 flex-1");
          copy.append(node("p","text-sm font-extrabold",receipt.title),node("p","mt-0.5 text-xs leading-5",receipt.detail));
          if(receipt.meta)copy.append(node("p","mt-1 text-[11px] font-semibold opacity-80 break-words",receipt.meta));
          row.append(icon,copy);confirmation.append(row);article.append(confirmation);
        }
        if(task.description)article.append(node("p","text-sm text-slate-700 mt-3",task.description));
        appendDetails(article,"Instructions",task.instructions||"");
        if(isObjectiveSource(task.submissionSource)){
          article.append(node("p","mt-3 text-sm font-semibold text-slate-700",(objectiveCount(task)||task.rubric?.length||0)+" questions · "+task.rubricMax+" points · "+(task.submissionSource==="multiple_answer"?"Select all that apply":"One answer per question")));
        }else if(Array.isArray(task.rubric)&&task.rubric.length){
          const rubric=node("details","mt-2 text-sm");
          rubric.append(node("summary","font-bold cursor-pointer","Rubric · "+task.rubricMax+" pts"));
          const rows=node("div","mt-2 text-slate-700 space-y-1");
          for(const row of task.rubric)rows.append(node("p","",row.name+" · "+row.points+" pts"));
          rubric.append(rows);article.append(rubric);
        }
        if(submission?.requestMessage){
          const request=node("div","mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950");
          request.append(node("strong","","Teacher revision request"),
            node("p","mt-1 whitespace-pre-wrap",submission.requestMessage));
          if(submission.revisionDueAt)request.append(node("p","text-xs mt-2","Extension deadline: "+date(submission.revisionDueAt)));
          article.append(request);
        }
        if(grade){
          const result=node("div","mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950");
          result.append(node("strong","","Published grade: "+grade.awarded+" / "+grade.total));
          if(Array.isArray(grade.criteria)&&grade.criteria.length){
            if(isObjectiveSource(task.submissionSource)){
              const items=node("details","mt-2"),summary=node("summary","cursor-pointer font-semibold","View item scores ("+grade.criteria.length+")");
              const breakdown=node("div","mt-2 grid grid-cols-2 sm:grid-cols-3 gap-2");
              const order=task.choiceDisplayOrder;
              const validOrder=Array.isArray(order)&&order.length===grade.criteria.length&&new Set(order).size===order.length&&order.every(index=>Number.isInteger(index)&&index>=0&&index<grade.criteria.length);
              const ordered=validOrder?order.map(index=>grade.criteria[index]):grade.criteria;
              for(const [index,item] of ordered.entries()){
                const card=node("div","rounded border border-emerald-200 bg-white px-2 py-1 text-xs break-words");
                card.append(node("p","font-semibold",(validOrder?"Question "+(index+1):item.name)+": "+item.awardedPoints+"/"+item.maximum));
                if(item.comment)card.append(node("p","mt-1 whitespace-pre-wrap",item.comment));
                breakdown.append(card);
              }
              items.append(summary,breakdown);result.append(items);
            }else result.append(node("p","text-xs mt-1",grade.criteria.map(item=>item.name+": "+item.awardedPoints+"/"+item.maximum).join(" · ")));
          }
          if(grade.feedback)result.append(node("p","mt-2 whitespace-pre-wrap",grade.feedback));
          article.append(result);
        }
        const actions=node("div","mt-4 flex flex-wrap gap-2");
        if(submission?.error)article.append(node("p","mt-3 text-sm text-amber-900","Submission status could not be confirmed. Refresh this page before starting a new submission."));
        const canSubmit=Boolean(submission&&!submission.error&&(submission.status==="reopened"?
          Number(submission.revisionDueAt||0)>Date.now():
          (!submission.submitted||submission.canResubmit===true)&&!grade&&!task.submissionDeadlinePassed&&
          !["upcoming","closed","waiting_for_teacher"].includes(task.windowStatus)));
        if(task.submissionSource==="studio"&&task.manualOpenRequired===true&&task.manualAccessState!=="open"){
          article.append(node("p","mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-950",
            ["closed","closing","held"].includes(task.manualAccessState)
              ?((task.lifecycle==="closed"||task.submissionDeadlinePassed===true)&&submission?.canSubmitClosedExam!==true?"This exam’s submission window has ended. Your teacher can assist with any recovery or review.":"Your teacher has closed this class session. Editing and personalized tasks are locked. You may submit your confirmed final cloud checkpoint while the submission window is open.")
              :"Your teacher has not opened this section's Studio examination. Review the general instructions above; the personalized scenario remains locked until opening."));
          const checkpoint=submission?.closedExamCheckpoint;
          if(submission?.canSubmitClosedExam===true&&checkpoint){
            const handoff=node("button","rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-bold text-white","Submit saved exam work");
            handoff.type="button";
            const feedback=node("p","mt-2 text-sm text-slate-700",
              "Confirmed final save · Revision "+checkpoint.projectRevision+(checkpoint.savedAt?" · "+date(checkpoint.savedAt):""));
            feedback.setAttribute("role","status");
            article.append(feedback);
            handoff.addEventListener("click",async()=>{
              if(handoff.disabled||generation!==renderGeneration)return;
              if(!window.confirm("Submit the confirmed final cloud checkpoint? This records your examination work without reopening the editor."))return;
              handoff.disabled=true;handoff.textContent="Submitting…";
              try{
                const result=await scoped(scope,submissionsApi,"submit_closed_exam",{
                  taskId:task.taskId,sessionEpoch:checkpoint.sessionEpoch,expectedVersion:submission.version||0});
                if(!Number.isSafeInteger(result?.version)||result.version<1)throw Error("Submission receipt unavailable. Refresh to verify.");
                if(generation===renderGeneration)await render(scope);
              }catch(error){
                if(generation===renderGeneration){
                  feedback.textContent=error?.message||"Submission could not be confirmed. Refresh and retry.";
                  handoff.disabled=false;handoff.textContent="Submit saved exam work";
                }
              }
            });
            actions.append(handoff);
            // The existing verified hand-in action is classified before any closed state.
          }else if(task.manualAccessState==="closed"&&!submission?.submitted&&!submission?.error){
            article.append(node("p","mt-2 text-sm text-slate-700",checkpoint?
              "Your checkpoint is saved, but hand-in is not currently eligible (deadline, submission lock, or assigned task verification). Contact your teacher if needed.":
              "No confirmed final checkpoint is available yet. Refresh or contact your teacher to recover your work."));
          }
          const check=node("button","rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700","Refresh exam status");
          check.type="button";
          check.addEventListener("click",()=>void render(scope));
          actions.append(check);
        }else if(task.submissionSource==="studio"){
          const studioSubmitted=submission?.submitted&&submission.status!=="reopened";
          const link=node("a","rounded-lg px-4 py-2.5 text-sm font-bold "+(studioSubmitted?"border border-emerald-200 bg-emerald-50 text-emerald-800":"bg-indigo-700 text-white"),
            submission?.status==="reopened"?"Open Studio to revise":
              studioSubmitted&&submission.canResubmit===true?"Continue or improve project":
              studioSubmitted?"Open submitted project":
              task.personalizedTask?.enabled===true?"Open my personalized Studio task":"Open Adminerva Studio");
          link.href="student-playground.html?assessment="+encodeURIComponent(task.taskId);
          actions.append(link);
        }else if(task.submissionSource==="github"){
          const canEdit=canSubmit;
          const canOpen=canEdit||submission?.status==="submitted"||submission?.status==="approved"||submission?.status==="reviewed";
          const evidenceButton=node("button",
            "rounded-lg px-4 py-2.5 text-sm font-bold "+(canOpen?"bg-indigo-700 text-white":"border border-slate-300 text-slate-600"),
            canEdit?(submission?.status==="reopened"?"Revise GitHub evidence":"Select GitHub evidence"):
              submission?.status==="submitted"?"✓ Submitted · Review evidence":
              submission?.status==="approved"?"✓ Evidence approved":submission?.status==="reviewed"?"✓ Evidence reviewed":"Evidence unavailable for submission");
          evidenceButton.type="button";evidenceButton.disabled=!canOpen;
          if(canOpen)evidenceButton.addEventListener("click",()=>void openGithubEvidence(task,submission));
          actions.append(evidenceButton);
          if(submission?.repository){
            const repoLink=node("a","rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700","Open repository ↗");
            repoLink.href="https://github.com/"+submission.repository;repoLink.target="_blank";repoLink.rel="noopener noreferrer";
            actions.append(repoLink);
          }
        }else if(["text","link","multiple_choice","identification","matching","multiple_answer"].includes(task.submissionSource)){
          const canEdit=canSubmit&&(!isObjectiveSource(task.submissionSource)||objectiveCount(task)>0);
          const responseButton=node("button",
            "rounded-lg px-4 py-2.5 text-sm font-bold "+(canEdit?"bg-indigo-700 text-white":"border border-slate-300 text-slate-600"),
            canEdit?(submission?.status==="reopened"||submission?.canResubmit===true?"Revise response":isObjectiveSource(task.submissionSource)?"Answer assessment":"Open response editor"):submission?.submitted?"✓ Response submitted":"Response unavailable for submission");
          responseButton.type="button";responseButton.disabled=!canEdit;
          if(canEdit)responseButton.addEventListener("click",()=>void (async()=>{
            if(!isObjectiveSource(task.submissionSource)){openGeneralSubmission(task,submission);return;}
            if(responseButton.disabled)return;
            const originalLabel=responseButton.textContent;
            const lease=scope.lease();responseButton.disabled=true;responseButton.textContent="Loading questions…";
            try{
              const detail=await scoped(scope,assessmentsApi,"student_task",{taskId:task.taskId});
              scope.assertLease(lease);
              if(generation!==renderGeneration||!responseButton.isConnected)return;
              if(!detail.assignment||detail.assignment.taskId!==task.taskId||detail.assignment.offeringId!==task.offeringId||detail.assignment.submissionSource!==task.submissionSource||!objectiveQuestions(detail.assignment).length)throw Error("This assessment is no longer open or its verified context changed. Refresh assignments.");
              openGeneralSubmission(detail.assignment,submission);
            }catch(error){
              if(generation===renderGeneration&&responseButton.isConnected)status.textContent=error?.message||"Questions unavailable. Refresh and retry.";
            }finally{if(responseButton.isConnected){responseButton.disabled=false;responseButton.textContent=originalLabel;}}
          })());
          actions.append(responseButton);
        }
        if(actions.children.length)article.append(actions);
        list.append(article);
      }
      if(filters)filters.hidden=false;
      applyTaskFilters();
      let targetId=(location.hash||"").replace(/^#/,"");try{targetId=decodeURIComponent(targetId);}catch{}
      if(targetId){
        const target=[...list.querySelectorAll("[data-task-id]")].find(item=>item.dataset.taskId===targetId);
        if(target){
          if(target.hidden){if(taskSearch)taskSearch.value="";taskView=String(target.dataset.filterGroups||"").split(" ")[0]||"all";applyTaskFilters();}
          target.classList.add("ring-2","ring-indigo-400");
          requestAnimationFrame(()=>{target.scrollIntoView({behavior:"smooth",block:"center"});target.focus({preventScroll:true});});
        }
      }
    }catch(error){
      if(generation!==renderGeneration)return;
      resetTaskFilters();
      status.textContent="Verified school assignments are temporarily unavailable: "+(error?.message||"retry later");
      list.append(node("p","text-xs text-slate-500",
        "No school assignment data was changed. Retry when the verified-school service is available."));
    }
  }
  const generalDialog=document.getElementById("v4GeneralSubmissionDialog");
  const generalForm=document.getElementById("v4GeneralSubmissionForm");
  const generalStatus=document.getElementById("v4GeneralSubmissionStatus");
  let generalTask=null,generalTaskStatus=null,generalBusy=false;

  const deviceDraftStorage=(()=>{
    try{return window.localStorage;}
    catch{
      return {getItem:()=>null,setItem:()=>{throw Error("Device storage blocked");},removeItem:()=>{}};
    }
  })();
  let generalDraft=null,matchingResponse=null,multipleAnswerResponse=null;
  const responseInput=document.getElementById("v4TextResponse");
  const linkInput=document.getElementById("v4LinkResponseUrl");
  const noteInput=document.getElementById("v4LinkResponseNote");
  const responseFields=[responseInput,linkInput,noteInput];
  const choiceFields=node("div","space-y-3 hidden");
  const choiceProgress=node("p","text-sm font-bold text-slate-700");
  const choiceToolbar=node("div","sticky top-0 z-10 bg-white border-b border-slate-200 py-2 flex flex-wrap items-center justify-between gap-2");
  const choiceJump=node("button","min-h-11 px-2 rounded-md text-sm font-semibold text-indigo-700 underline","Next unanswered");
  const choiceNavigator=node("select","min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-base");
  choiceNavigator.setAttribute("aria-label","Go to question");
  choiceJump.type="button";choiceToolbar.append(choiceProgress,choiceNavigator,choiceJump);
  let choiceNavigationEnabled=true;
  const choiceInstructions=node("p","whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-sm text-slate-700");
  function goToObjectiveField(field){
    if(!choiceNavigationEnabled||!field)return;
    field.scrollIntoView({block:"center"});
    const target=field.querySelector("input:not(:disabled)");
    target?.focus({preventScroll:true});
  }
  choiceJump.addEventListener("click",()=>{
    goToObjectiveField([...choiceFields.querySelectorAll("fieldset[data-question-id]")].find(field=>!objectiveFieldAnswered(field)));
  });
  choiceNavigator.addEventListener("change",()=>{
    const field=[...choiceFields.querySelectorAll("fieldset[data-question-id]")].find(field=>field.dataset.questionId===choiceNavigator.value);
    goToObjectiveField(field);choiceNavigator.value="";
  });
  choiceProgress.setAttribute("aria-live","polite");
  document.getElementById("v4TextResponseFields").after(choiceFields);
  function objectiveFieldAnswered(field){const text=field.querySelector("[data-identification-answer]");return text?Boolean(text.value.trim()):Boolean(field.querySelector('input[type="radio"]:checked'));}
  function updateChoiceProgress(){
    const fields=[...choiceFields.querySelectorAll("fieldset[data-question-id]")];
    const answered=fields.filter(objectiveFieldAnswered).length;
    choiceProgress.textContent=answered+" of "+fields.length+" answered";
    choiceJump.hidden=answered===fields.length;
    choiceJump.disabled=!choiceNavigationEnabled||answered===fields.length;
    choiceNavigator.disabled=!choiceNavigationEnabled||!fields.length;
    const options=[...choiceNavigator.options];
    if(options.length!==fields.length+1||fields.some((field,index)=>options[index+1]?.value!==field.dataset.questionId)){
      choiceNavigator.replaceChildren(new Option("Go to question…",""),...fields.map((field,index)=>new Option("Question "+(index+1),field.dataset.questionId)));
    }
    fields.forEach((field,index)=>{
      const label="Question "+(index+1)+" · "+(objectiveFieldAnswered(field)?"Answered":"Unanswered");
      if(choiceNavigator.options[index+1].textContent!==label)choiceNavigator.options[index+1].textContent=label;
    });
  }
  function renderChoiceFields(task){
    matchingResponse=null;multipleAnswerResponse=null;
    if(task.submissionSource==="multiple_answer"){
      choiceFields.replaceChildren();
      choiceInstructions.textContent=task.instructions||"Select all applicable answers. Your unfinished response is saved as a draft.";
      const host=node("div","space-y-3 min-w-0");choiceFields.append(choiceInstructions,host);
      multipleAnswerResponse=createMultipleAnswerResponse(host,task.multipleAnswerQuestions,{onChange:()=>{if(generalDraft)storeGeneralDraftFromInputs(generalDraft);}});
      return;
    }
    if(task.submissionSource==="matching"){
      choiceFields.replaceChildren();
      choiceInstructions.textContent=task.instructions||"Match each prompt to an answer from its group. Your unfinished responses are saved as a draft.";
      const host=node("div","space-y-3 min-w-0");choiceFields.append(choiceInstructions,host);
      matchingResponse=createMatchingResponse(host,task.matchingGroups,{onChange:()=>{if(generalDraft)storeGeneralDraftFromInputs(generalDraft);}});
      return;
    }
    choiceFields.replaceChildren(choiceToolbar);
    choiceInstructions.textContent=task.instructions||(task.submissionSource==="identification"?"Enter your answer for each question. Drafts are saved while the assessment is open.":"Select one answer for each question. You may save and return before the deadline.");
    choiceFields.append(choiceInstructions);
    for(const [index,question] of objectiveQuestions(task).entries()){
      const field=node("fieldset","rounded-lg border border-slate-300 p-3 min-w-0 space-y-2");
      field.dataset.questionId=question.id;
      field.append(node("legend","font-bold text-sm break-words","Question "+(index+1)+" · "+question.points+" pts"));
      const prompt=node("div","font-semibold text-sm break-words");renderAssessmentContent(prompt,question.prompt,question);field.append(prompt);
      if(typeof question.hint==="string"&&question.hint.trim()){
        const hint=node("details","rounded-lg bg-slate-50 p-2 text-sm");
        hint.append(node("summary","cursor-pointer font-semibold","Show hint"),node("p","mt-2 whitespace-pre-wrap break-words",question.hint));field.append(hint);
      }
      if(task.submissionSource==="identification"){
        const label=node("label","block text-sm font-semibold","Your answer"),answer=node("input","mt-1 w-full min-w-0 rounded-lg border border-slate-300 p-3 text-sm");
        answer.type="text";answer.maxLength=500;answer.autocomplete="off";answer.spellcheck=false;answer.dataset.identificationAnswer="";
        answer.setAttribute("aria-label","Answer to question "+(index+1));label.append(answer);field.append(label);choiceFields.append(field);continue;
      }
      for(const option of question.options||[]){
        const label=node("label","flex min-h-11 gap-3 items-start rounded-lg border border-slate-200 p-3 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50 focus-within:ring-2 focus-within:ring-indigo-500");
        const radio=node("input","mt-1 shrink-0");
        radio.type="radio";radio.name="v4Choice_"+question.id;radio.value=option.id;
        const optionContent=node("span","min-w-0 break-words text-sm");renderAssessmentContent(optionContent,option.text,option);label.append(radio,optionContent);
        field.append(label);
      }
      const clear=node("button","min-h-11 px-2 text-sm font-semibold text-slate-600 underline","Clear selection");
      clear.type="button";
      clear.addEventListener("click",()=>{
        const selected=field.querySelector('input[type="radio"]:checked');
        if(selected){selected.checked=false;updateChoiceProgress();if(generalDraft)storeGeneralDraftFromInputs(generalDraft);}
      });
      field.append(clear);choiceFields.append(field);
    }
    updateChoiceProgress();
  }
  choiceFields.addEventListener("change",()=>{
    if(matchingResponse||multipleAnswerResponse)return;
    updateChoiceProgress();if(generalDraft)storeGeneralDraftFromInputs(generalDraft);
  });
  choiceFields.addEventListener("input",event=>{if(event.target.hasAttribute("data-identification-answer")){updateChoiceProgress();if(generalDraft)storeGeneralDraftFromInputs(generalDraft);}});
  const generalSubmitButton=document.getElementById("v4GeneralSubmissionSubmit");
  const recoveryChoices=node("div","w-full flex flex-wrap gap-2");
  recoveryChoices.setAttribute("role","group");
  recoveryChoices.setAttribute("aria-label","Choose the assessment draft to recover");
  generalStatus.after(recoveryChoices);
  function currentGeneralPayload(source){
    if(source==="matching")return draftPayload(source,{answers:matchingResponse.read()});
    if(source==="multiple_answer")return draftPayload(source,{answers:multipleAnswerResponse.read()});
    if(source==="identification"){const answers=[...choiceFields.querySelectorAll("[data-identification-answer]")].filter(field=>field.value!=="").map(field=>({questionId:field.closest("fieldset").dataset.questionId,text:field.value}));return draftPayload(source,{answers});}
    if(source==="multiple_choice"){
      const answers=[...choiceFields.querySelectorAll('input[type="radio"]:checked')].map(radio=>({
        questionId:radio.closest("fieldset").dataset.questionId,optionId:radio.value
      }));
      return draftPayload(source,{answers});
    }
    return draftPayload(source,source==="text"?
      {response:responseInput.value}:{url:linkInput.value,note:noteInput.value});
  }
  function applyGeneralPayload(source,payload){
    const row=draftPayload(source,payload);
    if(source==="matching")matchingResponse.apply(row.answers);
    else if(source==="multiple_answer")multipleAnswerResponse.apply(payload.answers??[]);
    else if(source==="text")responseInput.value=row.response;
    else if(source==="identification"){const selected=new Map(row.answers.map(answer=>[answer.questionId,answer.text]));choiceFields.querySelectorAll("[data-identification-answer]").forEach(field=>{field.value=selected.get(field.closest("fieldset").dataset.questionId)??"";});updateChoiceProgress();}
    else if(source==="multiple_choice"){
      const selected=new Map(row.answers.map(answer=>[answer.questionId,answer.optionId]));
      choiceFields.querySelectorAll('input[type="radio"]').forEach(radio=>{radio.checked=selected.get(radio.closest("fieldset").dataset.questionId)===radio.value;});
      updateChoiceProgress();
    }else{linkInput.value=row.url;noteInput.value=row.note;}
  }
  function showDraftStatus(session,message){
    if(generalDraft===session&&generalDialog.open)generalStatus.textContent=message;
  }
  function draftContext(task){
    const scope=picker?.scope;
    if(!auth.currentUser?.uid||!scope?.current)return null;
    return {uid:auth.currentUser.uid,schoolId:scope.lease().schoolId,
      taskId:task.taskId,source:task.submissionSource};
  }
  // A delayed save from a closed editor must never acquire a new school's
  // or a replacement login's scope. Reuse the editor's original lease.
  async function scopedDraft(session,action,details={}){
    const scope=picker?.scope;
    if(!scope||auth.currentUser?.uid!==session.context.uid||scope.current?.schoolId!==session.context.schoolId)
      throw Error("The school or login changed. Your device copy has been retained.");
    scope.assertLease(session.lease);
    const result=(await generalSubmissionsApi({...details,schoolId:session.context.schoolId,action,taskId:session.context.taskId})).data;
    scope.assertLease(session.lease);
    if(auth.currentUser?.uid!==session.context.uid)throw Error("The login changed. Refresh before continuing.");
    return result;
  }
  function setDraftInputsEnabled(enabled){
    responseFields.forEach(field=>{field.disabled=!enabled;});
    choiceFields.querySelectorAll("input,button,select").forEach(field=>{field.disabled=!enabled;});
    matchingResponse?.setEnabled(enabled);
    multipleAnswerResponse?.setEnabled(enabled);
    choiceNavigationEnabled=enabled;
    if(!matchingResponse&&!multipleAnswerResponse)updateChoiceProgress();
    generalSubmitButton.disabled=!enabled;
  }
  function scheduleGeneralCloudDraft(session,delay=1200){
    if(!session||session.submitted||session.conflict||!session.remoteVerified)return;
    clearTimeout(session.timer);
    session.timer=setTimeout(()=>{session.timer=null;void syncGeneralCloudDraft(session);},delay);
  }
  async function syncGeneralCloudDraft(session){
    if(session.submitted||session.conflict||!session.remoteVerified)return false;
    if(session.inFlight)return session.inFlight;
    const local=session.memoryDraft||readDeviceAssessmentDraft(deviceDraftStorage,session.context);
    if(!local?.pending)return true;
    if(navigator.onLine===false){
      showDraftStatus(session,"Saved on this device · waiting for a connection to school cloud.");
      return false;
    }
    const submittedSnapshot=local;
    const work=(async()=>{
      try{
        const receipt=await scopedDraft(session,"save_draft",{
          taskId:session.context.taskId,...submittedSnapshot.payload,
          expectedRevision:session.revision,submissionVersion:session.submissionVersion
        });
        if(session.submitted){clearDeviceAssessmentDraft(deviceDraftStorage,session.context);return true;}
        session.revision=receipt.revision;
        const current=session.memoryDraft||readDeviceAssessmentDraft(deviceDraftStorage,session.context);
        if(current){
          const unchanged=sameDraftPayload(session.context.source,current.payload,submittedSnapshot.payload);
          const updated={
            payload:current.payload,pending:!unchanged,revision:session.revision,
            submissionVersion:session.submissionVersion
          };
          const stored=writeDeviceAssessmentDraft(deviceDraftStorage,session.context,updated);
          session.memoryDraft=stored?null:{...updated};
          if(!unchanged)scheduleGeneralCloudDraft(session,100);
          else showDraftStatus(session,"Draft saved to school cloud · revision "+session.revision+
            ". Not submitted for grading.");
        }
        return true;
      }catch(error){
        const message=String(error?.message||error||"");
        if(/newer cloud draft|newer submission version|different revision/i.test(message))
          session.conflict=true;
        showDraftStatus(session,session.conflict?
          "Another device saved a different draft. Your work is preserved on this device. Close and reopen to compare versions.":
          "Draft saved on this device, but school cloud has not confirmed it. "+
            (message||"Reconnect and retry."));
        return false;
      }
    })();
    session.inFlight=work;
    try{return await work;}finally{if(session.inFlight===work)session.inFlight=null;}
  }
  function storeGeneralDraftFromInputs(session){
    if(generalDraft!==session||session.loading||session.submitted)return;
    const draft={
      payload:currentGeneralPayload(session.context.source),pending:true,
      revision:session.revision,submissionVersion:session.submissionVersion
    };
    const saved=writeDeviceAssessmentDraft(deviceDraftStorage,session.context,draft);
    session.memoryDraft=saved?null:draft;
    showDraftStatus(session,saved?
      "Draft saved on this device · syncing to school cloud (not submitted).":
      "Device storage is unavailable. Keep this tab open; do not assume the response was saved.");
    scheduleGeneralCloudDraft(session);
  }
  for(const field of responseFields){
    field.addEventListener("input",()=>{if(generalDraft)storeGeneralDraftFromInputs(generalDraft);});
  }
  function detachGeneralDraft(){
    const session=generalDraft;
    if(session){
      clearTimeout(session.timer);
      session.timer=null;
      if(!session.submitted&&!session.conflict&&session.remoteVerified)
        void syncGeneralCloudDraft(session);
    }
    generalDraft=null;
    recoveryChoices.replaceChildren();
  }
  function offerArchivedDraftRecovery(session){
    const old=readRecoveryAssessmentDraft(deviceDraftStorage,session.context);
    if(!old||!generalDialog.open||generalDraft!==session)return;
    const button=node("button","rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800",
      "Restore an older device draft");
    button.type="button";
    button.addEventListener("click",()=>{
      if(!confirm("Restore the older device draft into this editor? The current school copy will be kept in device recovery storage before any cloud save."))return;
      if(session.context.source==="multiple_answer"){
        try{normalizeMultipleAnswerResponse(generalTask.multipleAnswerQuestions,old.payload.answers??[]);}
        catch{showDraftStatus(session,"The older device response no longer matches the verified questions. Both saved copies are unchanged.");return;}
      }
      const current={schemaVersion:1,...session.context,
        payload:currentGeneralPayload(session.context.source),
        pending:false,revision:session.revision,
        submissionVersion:session.submissionVersion};
      if(!preserveRecoveryAssessmentDraft(deviceDraftStorage,session.context,current)){
        showDraftStatus(session,"Device recovery storage is full. Keep a separate copy before changing drafts.");
        return;
      }
      try{applyGeneralPayload(session.context.source,old.payload);}
      catch{showDraftStatus(session,"The older device response no longer matches the verified questions. No draft was replaced.");return;}
      storeGeneralDraftFromInputs(session);
      recoveryChoices.replaceChildren();
    });
    recoveryChoices.replaceChildren(button);
  }
  function offerDraftConflict(session,deviceDraft,cloudPayload){
    // Pause every automatic writer until the learner explicitly chooses a copy.
    session.conflict=true;
    clearTimeout(session.timer);session.timer=null;
    setDraftInputsEnabled(false);
    showDraftStatus(session,"Different unfinished drafts exist on this device and in school cloud. Choose which to continue. Neither copy will be discarded silently.");
    const localButton=node("button","rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-950",
      "Continue device draft");
    const cloudButton=node("button","rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-950",
      "Continue school draft");
    for(const button of [localButton,cloudButton])button.type="button";
    localButton.addEventListener("click",()=>{
      if(!preserveRecoveryAssessmentDraft(deviceDraftStorage,session.context,{
        schemaVersion:1,...session.context,payload:cloudPayload,pending:false,
        revision:session.revision,submissionVersion:session.submissionVersion
      })){
        showDraftStatus(session,"The device cannot hold a recovery backup. Free space or copy both drafts before choosing.");
        return;
      }
      try{applyGeneralPayload(session.context.source,deviceDraft.payload);}
      catch{showDraftStatus(session,"The device response no longer matches the verified questions. No draft was replaced.");return;}
      retainRestoredDraft(session,deviceDraft.payload,true);
      session.conflict=false;
      setDraftInputsEnabled(true);
      recoveryChoices.replaceChildren();
      showDraftStatus(session,"Device draft restored. School copy retained in device recovery history; syncing selected changes.");
      scheduleGeneralCloudDraft(session,100);
    });
    cloudButton.addEventListener("click",()=>{
      if(!preserveRecoveryAssessmentDraft(deviceDraftStorage,session.context,deviceDraft)){
        showDraftStatus(session,"The device cannot hold a recovery backup. Free space or copy both drafts before choosing.");
        return;
      }
      try{applyGeneralPayload(session.context.source,cloudPayload);}
      catch{showDraftStatus(session,"The school response no longer matches the verified questions. No draft was replaced.");return;}
      retainRestoredDraft(session,cloudPayload,false);
      session.conflict=false;
      setDraftInputsEnabled(true);
      recoveryChoices.replaceChildren();
      showDraftStatus(session,"School draft restored. The previous device copy is retained in local recovery history.");
    });
    recoveryChoices.replaceChildren(localButton,cloudButton);
  }
  function retainRestoredDraft(session,payload,pending){
    const row={payload:draftPayload(session.context.source,payload),pending,revision:session.revision,submissionVersion:session.submissionVersion};
    const stored=writeDeviceAssessmentDraft(deviceDraftStorage,session.context,row);
    session.memoryDraft=stored?null:row;
  }
  async function restoreGeneralCloudDraft(session,submittedResponse){
    const local=session.memoryDraft||readDeviceAssessmentDraft(deviceDraftStorage,session.context);
    let cloud;
    try{
      cloud=await scopedDraft(session,"get_draft");
      if(!cloud||cloud.taskId!==session.context.taskId||
         !Number.isSafeInteger(Number(cloud.revision))||
         !Number.isSafeInteger(Number(cloud.submissionVersion)))
        throw Error("The school cloud did not confirm this assessment draft.");
    }catch(error){
      if(generalDraft!==session)return;
      session.loading=false;
      const fallback=local?.payload||submittedResponse;
      applyGeneralPayload(session.context.source,fallback);
      // Preserve edits locally; never claim an unverified cloud revision.
      session.revision=local?.revision||0;
      session.submissionVersion=local?.submissionVersion||session.submissionVersion;
      session.remoteVerified=false;
      setDraftInputsEnabled(true);
      generalSubmitButton.disabled=true;
      showDraftStatus(session,"School cloud could not be reached. Device draft restored if available; editing is local-only until cloud verification succeeds.");
      return;
    }
    if(generalDraft!==session)return;
    if(cloud?.submitted){
      session.loading=false;session.submitted=true;
      setDraftInputsEnabled(false);
      showDraftStatus(session,"This response was already submitted on another device. Refresh your assignments to view its official status.");
      return;
    }
    if(Number(cloud.submissionVersion)!==session.submissionVersion){
      session.loading=false;session.remoteVerified=false;session.conflict=true;
      setDraftInputsEnabled(false);
      showDraftStatus(session,"A newer submission was recorded. Close this editor and refresh assignments before revising.");
      return;
    }
    session.revision=Number(cloud?.revision||0);
    session.submissionVersion=Number(cloud?.submissionVersion||0);
    session.remoteVerified=true;session.loading=false;
    const cloudPayload=cloud?.payload||submittedResponse;
    if(local?.pending&&!sameDraftPayload(session.context.source,local.payload,cloudPayload)){
      // If there is no cloud draft, the unsubmitted device copy can be
      // restored without overwriting someone else's newer revision.
      if(!cloud?.payload&&local.submissionVersion===session.submissionVersion){
        applyGeneralPayload(session.context.source,local.payload);
        setDraftInputsEnabled(true);
        retainRestoredDraft(session,local.payload,true);
        showDraftStatus(session,"Unsynced device draft restored · saving it to school cloud.");
        scheduleGeneralCloudDraft(session,100);
      }else offerDraftConflict(session,local,cloudPayload);
      return;
    }
    applyGeneralPayload(session.context.source,cloudPayload);
    setDraftInputsEnabled(true);
    retainRestoredDraft(session,cloudPayload,false);
    showDraftStatus(session,cloud?.payload?
      "Unsubmitted school draft restored · revision "+session.revision+".":
      "No unfinished school draft yet. Your response will save as you type.");
    offerArchivedDraftRecovery(session);
  }
  async function restoreGeneralCloudDraftSafely(session,submittedResponse){
    try{await restoreGeneralCloudDraft(session,submittedResponse);}
    catch{
      if(generalDraft!==session)return;
      session.loading=false;session.conflict=true;session.remoteVerified=false;
      clearTimeout(session.timer);session.timer=null;
      setDraftInputsEnabled(false);
      showDraftStatus(session,"The saved response could not be matched to the verified assessment. Your saved copies are unchanged. Close and refresh before retrying, or contact your teacher.");
    }
  }
  // Try to synchronize when students move away from the form. If the
  // browser's storage is blocked and the only copy lives in memory, warn
  // before navigating away; an asynchronous network request is not a backup.
  document.addEventListener("visibilitychange",()=>{
    const session=generalDraft;
    if(document.visibilityState!=="hidden"||!session||session.loading||
       session.submitted||!generalDialog.open)return;
    clearTimeout(session.timer);session.timer=null;
    void syncGeneralCloudDraft(session);
  });
  window.addEventListener("beforeunload",event=>{
    const session=generalDraft;
    if(!session||session.submitted||!session.memoryDraft?.pending)return;
    event.preventDefault();
    event.returnValue="";
  });
  window.addEventListener("online",()=>{
    const session=generalDraft;
    if(!session||session.loading||session.submitted||session.conflict||!generalDialog.open)return;
    if(session.remoteVerified)scheduleGeneralCloudDraft(session,100);
    else{
      session.loading=true;
      setDraftInputsEnabled(false);
      void restoreGeneralCloudDraftSafely(session,
        currentGeneralPayload(session.context.source));
    }
  });


  function openGeneralSubmission(task,current){
    generalTask=task;generalTaskStatus=current||null;
    const isLink=task.submissionSource==="link",isChoice=isObjectiveSource(task.submissionSource);
    document.getElementById("v4GeneralSubmissionType").textContent=sourceLabel(task.submissionSource,task);
    document.getElementById("v4GeneralSubmissionTitle").textContent=task.title;
    document.getElementById("v4GeneralSubmissionMeta").textContent=
      "Due "+date(task.dueAt)+" · version "+(current?.version||0);
    document.getElementById("v4TextResponseFields").classList.toggle("hidden",isLink||isChoice);
    choiceFields.classList.toggle("hidden",!isChoice);
    if(isChoice)renderChoiceFields(task);else{matchingResponse=null;multipleAnswerResponse=null;choiceFields.replaceChildren();}
    generalDialog.classList.toggle("av-choice-response",isChoice);
    document.getElementById("v4GeneralSubmissionClose").setAttribute("aria-label",isChoice?"Close and keep draft":"Close response editor");
    document.getElementById("v4GeneralSubmissionCancel").textContent=isChoice?"Exit (keep draft)":"Cancel";
    const repeatable=task.submissionPolicy?.version===1&&task.submissionPolicy.mode==="coursework";
    generalSubmitButton.textContent=repeatable?"Submit response":isChoice?"Submit final answers":"Submit frozen response";
    generalDialog.querySelector(".overflow-y-auto").scrollTop=0;
    document.getElementById("v4LinkResponseFields").classList.toggle("hidden",!isLink);
    document.getElementById("v4TextResponse").value=current?.payload?.response||"";
    document.getElementById("v4LinkResponseUrl").value=current?.payload?.url||"";
    document.getElementById("v4LinkResponseNote").value=current?.payload?.note||"";
    const notice=document.getElementById("v4GeneralRevisionNotice");
    notice.classList.toggle("hidden",current?.status!=="reopened");
    notice.textContent=current?.status==="reopened"
      ?"Teacher revision request: "+(current.requestMessage||"Revise and resubmit this response.")+
        (current.revisionDueAt?" · Extension deadline: "+date(current.revisionDueAt):""):"";
    generalStatus.textContent=current?.status==="reopened"?
      "Edit the prior frozen response and submit a new immutable version.":
      repeatable?"You may submit an improved version while this task is open and before grading begins.":isChoice||task.submissionPolicy?.mode==="single"?"Your final submission cannot be edited.":"Your response becomes read-only after submission unless your teacher requests a revision.";
    detachGeneralDraft();
    const context=draftContext(task);
    if(!context){
      generalStatus.textContent="Choose a verified school before editing this response.";
      return;
    }
    const session={context,lease:picker.scope.lease(),loading:true,remoteVerified:false,revision:0,
      submissionVersion:Number(current?.version||0),timer:null,inFlight:null,
      conflict:false,submitted:false,memoryDraft:null};
    generalDraft=session;
    setDraftInputsEnabled(false);
    generalDialog.showModal();
    generalStatus.textContent="Checking school cloud for an unfinished response draft…";
    void restoreGeneralCloudDraftSafely(session,current?.payload||{});
  }
  function mayCloseGeneralSubmission(){
    const session=generalDraft;
    if(!session||session.submitted||!session.memoryDraft?.pending)return true;
    // With storage blocked, the only unfinished copy exists in this tab.
    // Closing (including Escape) must not erase it before a verified cloud save.
    showDraftStatus(session,
      "This browser cannot retain an unfinished device copy. Keep this editor open until the school cloud confirms the latest draft.");
    if(session.remoteVerified&&!session.conflict){
      clearTimeout(session.timer);session.timer=null;
      void syncGeneralCloudDraft(session);
    }
    return false;
  }
  function closeGeneralSubmission(){
    if(generalBusy||!mayCloseGeneralSubmission())return;
    detachGeneralDraft();
    generalDialog.close();generalTask=null;generalTaskStatus=null;
  }
  document.getElementById("v4GeneralSubmissionClose").addEventListener("click",closeGeneralSubmission);
  document.getElementById("v4GeneralSubmissionCancel").addEventListener("click",closeGeneralSubmission);
  generalDialog.addEventListener("cancel",event=>{
    if(generalBusy||!mayCloseGeneralSubmission()){event.preventDefault();return;}
    detachGeneralDraft();
  });
  generalForm.addEventListener("submit",event=>void (async()=>{
    event.preventDefault();
    if(generalBusy||!generalTask||!picker?.scope.current||generalDraft?.loading||
       generalDraft?.conflict||!generalDraft?.remoteVerified)return;
    const source=generalTask.submissionSource;
    const details=currentGeneralPayload(source);
    const repeatable=generalTask.submissionPolicy?.version===1&&generalTask.submissionPolicy.mode==="coursework";
    const policyNotice=repeatable?" You may submit a new version before grading begins and while the task is open.":isObjectiveSource(source)||generalTask.submissionPolicy?.mode==="single"?" This submission is final.":" Changes require a teacher revision request after submission.";
    const choiceNotice=(isObjectiveSource(source)?"\n"+details.answers.filter(a=>source!=="identification"||a.text.trim()).length+" of "+objectiveQuestions(generalTask).length+" answered. Unanswered questions earn zero.":"")+policyNotice;
    if(!confirm("Submit this "+sourceLabel(source,generalTask).toLowerCase()+" for "+generalTask.title+"?"+choiceNotice))return;
    generalBusy=true;
    const submit=document.getElementById("v4GeneralSubmissionSubmit");
    const editable=[...generalForm.querySelectorAll("input,textarea,button,select")].filter(control=>!control.disabled);editable.forEach(control=>control.disabled=true);
    submit.disabled=true;generalStatus.textContent="Freezing your assessment response…";
    try{
      const session=generalDraft,taskId=generalTask.taskId;
      if(source==="multiple_answer")multipleAnswerResponse.setEnabled(false);
      if(isObjectiveSource(source)){
        clearTimeout(session.timer);session.timer=null;
        if(session.inFlight)await session.inFlight;
        clearTimeout(session.timer);session.timer=null;
        if(generalDraft!==session||session.conflict||!session.remoteVerified)
          throw Error("A newer cloud draft exists or the verified school changed. Reopen the editor before submitting.");
      }
      const receipt=await scopedDraft(session,"submit",{taskId,...details,expectedSubmissionVersion:session.submissionVersion,
        ...(isObjectiveSource(source)?{expectedDraftRevision:session.revision}:{})});
      generalStatus.textContent=receipt.alreadyExisted?
        "This exact response was already submitted. No duplicate version was created.":
        "Response submitted as frozen version "+receipt.version+".";
      if(generalDraft){
        generalDraft.submitted=true;
        clearDeviceAssessmentDraft(deviceDraftStorage,generalDraft.context);
      }
      detachGeneralDraft();
      generalDialog.close();generalTask=null;generalTaskStatus=null;
      // A failed list refresh after the receipt is not a failed submission.
      try{await render(picker.scope);}catch(error){console.warn("Submission confirmed; assignment refresh failed",error);}
    }catch(error){
      if(isObjectiveSource(source)&&generalDraft&&/newer cloud draft/i.test(String(error?.message||"")))generalDraft.conflict=true;
      generalStatus.textContent=(error?.message||"Submission could not be confirmed.")+" Your draft is retained. Retry the same response or refresh assignments to verify its official status.";
    }finally{
      generalBusy=false;editable.forEach(control=>control.disabled=false);
      submit.disabled=Boolean(generalDraft?.conflict||generalDraft?.submitted||generalDraft?.loading||generalDraft&&!generalDraft.remoteVerified);
      if(source==="multiple_answer")multipleAnswerResponse?.setEnabled(Boolean(generalDraft&&!submit.disabled));
    }
  })());

  const ghDialog=document.getElementById("v4GithubEvidenceDialog");
  const ghRepository=document.getElementById("v4GithubRepository");
  const ghList=document.getElementById("v4GithubCommitList");
  const ghStatus=document.getElementById("v4GithubEvidenceStatus");
  const ghSelectedCount=document.getElementById("v4GithubSelectedCount");
  const ghCheckpoint=document.getElementById("v4GithubCheckpoint");
  const ghSubmit=document.getElementById("v4GithubEvidenceSubmit");
  function renderGithubCommits(){
    ghList.replaceChildren();
    ghSelectedCount.textContent=githubSelected.size+" selected";
    ghCheckpoint.textContent=githubCheckpoint||"No checkpoint selected";
    if(!githubCommits.length){
      ghList.append(node("p","rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600",
        "Load the repository commit history to choose evidence."));
      return;
    }
    for(const commit of githubCommits){
      const full=String(commit.sha||"").toLowerCase();
      if(!/^[a-f0-9]{40}$/.test(full))continue;
      const row=node("article","rounded-xl border border-slate-200 p-3");
      const controls=node("div","flex flex-wrap items-center gap-3");
      const include=node("label","inline-flex items-center gap-2 text-xs font-bold text-slate-700");
      const editable=!githubTaskStatus?.submitted||githubTaskStatus?.status==="reopened";
      const check=document.createElement("input");check.type="checkbox";check.checked=githubSelected.has(full);
      check.disabled=githubBusy||!editable||commit.unavailable===true;
      check.addEventListener("change",()=>{
        if(check.checked)githubSelected.add(full);else githubSelected.delete(full);
        renderGithubCommits();
      });
      include.append(check,node("span","","Include"));
      const checkpointLabel=node("label","inline-flex items-center gap-2 text-xs font-bold text-indigo-800");
      const radio=document.createElement("input");radio.type="radio";radio.name="v4GithubCheckpoint";
      radio.checked=githubCheckpoint===full;radio.disabled=githubBusy||!editable||commit.unavailable===true;
      radio.addEventListener("change",()=>{githubCheckpoint=full;renderGithubCommits();});
      checkpointLabel.append(radio,node("span","","Checkpoint"));
      controls.append(include,checkpointLabel,node("span","font-mono text-xs text-indigo-800",full.slice(0,12)));
      row.append(controls);
      row.append(node("p","mt-2 text-sm font-bold text-slate-900",
        String(commit.commit?.message||"Commit unavailable").split("\n")[0].slice(0,180)));
      const author=commit.commit?.author||{};
      row.append(node("p","mt-1 text-xs text-slate-500",
        (author.name||"Unknown Git author")+" · "+(author.date?new Date(author.date).toLocaleString():"Date unavailable")));
      if(commit.unavailable)row.append(node("p","mt-2 text-xs text-amber-800",
        "This commit is part of your prior frozen selection but was not returned in the loaded history window."));
      if(githubTaskStatus?.status==="submitted"&&githubSelected.has(full)){
        const claim=githubClaims.get(full),claimBox=node("div","mt-2 flex flex-wrap items-center gap-2");
        if(claim){
          claimBox.append(node("span","text-xs font-bold "+(
            claim.status==="approved"||claim.status==="shared"?"text-emerald-800":
            claim.status==="rejected"?"text-rose-800":"text-amber-800"),
            "Attribution: "+claim.status.replace(/_/g," ")));
          if(claim.status==="pending"){
            const withdraw=node("button","text-xs font-bold text-rose-700 underline","Withdraw request");
            withdraw.type="button";withdraw.addEventListener("click",()=>void withdrawReclaim(claim));
            claimBox.append(withdraw);
          }
          if(claim.decisionReason)claimBox.append(node("span","text-xs text-slate-500",claim.decisionReason));
        }else{
          const request=node("button","text-xs font-bold text-amber-800 underline","Request attribution review");
          request.type="button";request.addEventListener("click",()=>openReclaim(commit));
          claimBox.append(request);
        }
        row.append(claimBox);
      }
      ghList.append(row);
    }
  }
  async function loadGithubClaims(){
    githubClaims=new Map();
    if(!githubTask||githubTaskStatus?.status!=="submitted")return;
    try{
      const result=await scoped(picker.scope,reclaimsApi,"mine",{taskId:githubTask.taskId});
      githubClaims=new Map((result.claims||[]).map(claim=>[claim.sha,claim]));
    }catch(error){ghStatus.textContent="Attribution status unavailable: "+(error?.message||"retry later");}
  }
  function openReclaim(commit){
    reclaimTarget=commit;
    document.getElementById("v4GithubReclaimSubject").textContent=String(commit.sha||"");
    document.getElementById("v4GithubReclaimReason").value="";
    document.getElementById("v4GithubReclaimStatus").textContent="";
    document.getElementById("v4GithubReclaimEditor").classList.remove("hidden");
    document.getElementById("v4GithubReclaimReason").focus();
  }
  function closeReclaim(){
    reclaimTarget=null;document.getElementById("v4GithubReclaimEditor").classList.add("hidden");
  }
  async function withdrawReclaim(claim){
    if(githubBusy||!confirm("Withdraw this pending attribution request? The evidence submission itself remains unchanged."))return;
    githubBusy=true;renderGithubCommits();
    try{
      await scoped(picker.scope,reclaimsApi,"withdraw",{claimId:claim.claimId});
      await loadGithubClaims();renderGithubCommits();
      ghStatus.textContent="Attribution request withdrawn. Your frozen evidence was not changed.";
    }catch(error){ghStatus.textContent=error?.message||"Attribution request could not be withdrawn.";}
    finally{githubBusy=false;renderGithubCommits();}
  }
  async function openGithubEvidence(task,current){
    githubTask=task;githubTaskStatus=current||null;
    githubCommits=[];githubSelected=new Set(current?.selectedCommitShas||[]);
    githubCheckpoint=current?.checkpointSha||"";githubClaims=new Map();historyRepository="";closeReclaim();
    const savedKey="adminerva:v4:github-repository:"+(auth.currentUser?.uid||"")+":"+
      (picker?.scope.current?.schoolId||"");
    let remembered="";try{remembered=sessionStorage.getItem(savedKey)||"";}catch{}
    ghRepository.value=current?.repository||remembered;
    ghRepository.readOnly=Boolean(current?.submitted&&current.status!=="reopened");
    document.getElementById("v4GithubEvidenceMeta").textContent=
      task.title+" · due "+date(task.dueAt);
    ghStatus.textContent=current?.status==="reopened"?
      "Your teacher requested a revision. Load the repository, adjust the frozen commit selection, and resubmit before the extension deadline.":
      "Choose commits representing your work and a project checkpoint containing that work.";
    const editable=!current?.submitted||current?.status==="reopened";
    ghSubmit.classList.toggle("hidden",!editable);ghSubmit.disabled=true;
    renderGithubCommits();ghDialog.showModal();
    if(current?.status==="submitted")await loadGithubClaims();
    if(ghRepository.value)await loadGithubHistory().catch(error=>{ghStatus.textContent=error.message;});
    renderGithubCommits();
  }
  async function loadGithubHistory(){
    if(githubBusy)return;
    const repositoryValue=ghRepository.value.trim();
    let parsed;try{parsed=parseGithubRepository(repositoryValue);}catch(error){ghStatus.textContent=error.message;return;}
    const uid=auth.currentUser?.uid,taskId=githubTask?.taskId;
    const priorRepository=historyRepository||githubTaskStatus?.repository||"";
    githubBusy=true;ghRepository.disabled=true;document.getElementById("v4GithubLoad").disabled=true;ghSubmit.disabled=true;
    ghStatus.textContent="Loading pinned GitHub commit history…";
    try{
      const preferences=auth.currentUser?activateConnectionOwner(auth.currentUser.uid):{};
      const client=createGithubEvidenceClient({
        token:(githubTokenOwner===uid?githubSessionToken:"")||preferences.githubToken||null,maxPages:5,retryCount:1
      });
      const head=await client.getBranchHead(parsed.fullName);
      const sameRepository=!priorRepository||priorRepository.toLowerCase()===parsed.fullName.toLowerCase();
      const ref=sameRepository&&githubTaskStatus?.checkpointSha||head.sha;
      const history=await client.listCommits({repository:parsed.fullName,ref});
      if(auth.currentUser?.uid!==uid||!ghDialog.open||githubTask?.taskId!==taskId)return;
      if(!sameRepository){githubSelected.clear();githubCheckpoint="";}
      githubCommits=history.commits.slice(0,500);historyRepository=parsed.fullName;
      const returned=new Set(githubCommits.map(item=>String(item.sha||"").toLowerCase()));
      for(const oldSha of githubSelected){
        if(!returned.has(oldSha))githubCommits.push({sha:oldSha,unavailable:true,commit:{message:"Previously frozen evidence commit"}});
      }
      if(!githubCheckpoint)githubCheckpoint=head.sha;
      if(!githubCommits.some(item=>String(item.sha||"").toLowerCase()===githubCheckpoint))
        githubCommits.unshift({sha:githubCheckpoint,unavailable:false,commit:{message:"Selected checkpoint"}});
      try{
        sessionStorage.setItem("adminerva:v4:github-repository:"+
          auth.currentUser.uid+":"+picker.scope.current.schoolId,parsed.fullName);
      }catch{}
      ghRepository.value=parsed.fullName;
      ghStatus.textContent=history.historyComplete?
        githubCommits.length+" commits loaded from pinned repository history.":
        githubCommits.length+" commits loaded. History hit the safe page limit; do not treat absent commits as proof of no contribution.";
    }catch(error){
      ghStatus.textContent=(error?.message||"GitHub history unavailable")+
        ". For a private repository, reconnect the account-owned GitHub integration before retrying.";
      throw error;
    }finally{
      githubBusy=false;ghRepository.disabled=false;document.getElementById("v4GithubLoad").disabled=false;
      ghSubmit.disabled=!historyRepository||historyRepository.toLowerCase()!==ghRepository.value.trim().toLowerCase()||Boolean(githubTaskStatus?.submitted&&githubTaskStatus.status!=="reopened");
      renderGithubCommits();
    }
  }
  document.getElementById("v4GithubReclaimCancel").addEventListener("click",closeReclaim);
  document.getElementById("v4GithubReclaimSubmit").addEventListener("click",()=>void (async()=>{
    if(githubBusy||!reclaimTarget||githubTaskStatus?.status!=="submitted")return;
    const explanation=document.getElementById("v4GithubReclaimReason").value.trim();
    if(explanation.length<10){
      document.getElementById("v4GithubReclaimStatus").textContent=
        "Explain the attribution issue in at least 10 characters.";return;
    }
    const author=reclaimTarget.commit?.author||{};
    if(!confirm("Send this commit attribution request to your school administrator?"))return;
    githubBusy=true;document.getElementById("v4GithubReclaimSubmit").disabled=true;
    try{
      await scoped(picker.scope,reclaimsApi,"request",{
        taskId:githubTask.taskId,evidenceId:githubTaskStatus.evidenceId,
        sha:String(reclaimTarget.sha||"").toLowerCase(),explanation,
        detectedAuthorName:String(author.name||""),
        detectedAuthorLogin:String(reclaimTarget.author?.login||"")
      });
      await loadGithubClaims();closeReclaim();renderGithubCommits();
      ghStatus.textContent="Attribution request sent. Evidence approval waits for any pending claim decision.";
    }catch(error){
      document.getElementById("v4GithubReclaimStatus").textContent=
        error?.message||"Attribution request was not sent.";
    }finally{githubBusy=false;document.getElementById("v4GithubReclaimSubmit").disabled=false;}
  })());
  document.getElementById("v4GithubLoad").addEventListener("click",()=>
    void loadGithubHistory().catch(()=>{}));
  const authorizeButton=document.getElementById("v4GithubAuthorize");
  authorizeButton?.addEventListener("click",()=>void (async()=>{
    if(githubBusy)return;
    const user=auth.currentUser;if(!user)return;
    const provider=new GithubAuthProvider();provider.addScope("repo");provider.addScope("read:user");
    githubBusy=true;authorizeButton.disabled=true;ghStatus.textContent="Authorizing GitHub for this browser session…";
    try{
      const linked=user.providerData.some(item=>item.providerId==="github.com");
      const result=linked?await reauthenticateWithPopup(user,provider):await linkWithPopup(user,provider);
      if(auth.currentUser?.uid!==user.uid)throw new Error("Adminerva account changed during GitHub authorization.");
      const credential=GithubAuthProvider.credentialFromResult(result);
      if(!credential?.accessToken)throw new Error("GitHub did not return a usable session credential.");
      githubSessionToken=credential.accessToken;githubTokenOwner=user.uid;
      ghStatus.textContent="GitHub authorized for this page session only. The OAuth token was not written to school Firestore.";
      if(ghRepository.value.trim()){githubBusy=false;await loadGithubHistory();}
    }catch(error){
      ghStatus.textContent=error?.code==="auth/credential-already-in-use"?
        "This GitHub identity is linked to another Adminerva sign-in. No school data changed.":
        error?.message||"GitHub authorization did not finish.";
    }finally{githubBusy=false;authorizeButton.disabled=false;renderGithubCommits();}
  })());
  document.getElementById("v4GithubEvidenceClose").addEventListener("click",()=>{if(!githubBusy)ghDialog.close();});
  ghRepository.addEventListener("input",()=>{ghSubmit.disabled=true;ghStatus.textContent="Load this repository before selecting or submitting evidence.";});
  ghDialog.addEventListener("cancel",event=>{if(githubBusy)event.preventDefault();});
  ghSubmit.addEventListener("click",()=>void (async()=>{
    if(githubBusy||!githubTask)return;
    let parsed;
    try{parsed=parseGithubRepository(ghRepository.value);}
    catch(error){ghStatus.textContent=error.message;return;}
    if(!historyRepository||historyRepository.toLowerCase()!==parsed.fullName.toLowerCase()){ghStatus.textContent="Load this repository before submitting evidence.";return;}
    if(githubTaskStatus?.submitted&&githubTaskStatus.status!=="reopened")return;
    if(!githubSelected.size){ghStatus.textContent="Select at least one evidence commit.";return;}
    if(!/^[a-f0-9]{40}$/.test(githubCheckpoint)){
      ghStatus.textContent="Choose a full Git commit as the project checkpoint.";return;
    }
    if(!confirm("Submit "+githubSelected.size+" frozen GitHub commit(s) for \""+githubTask.title+
      "\"? Changes require a teacher revision request after submission."))return;
    githubBusy=true;ghSubmit.disabled=true;document.getElementById("v4GithubLoad").disabled=true;
    ghStatus.textContent="Freezing the verified-school evidence selection…";
    try{
      const receipt=await scoped(picker.scope,githubEvidenceApi,"submit",{
        taskId:githubTask.taskId,repository:parsed.fullName,
        selectedCommitShas:[...githubSelected],checkpointSha:githubCheckpoint
      });
      ghStatus.textContent=receipt.alreadyExisted?
        "This exact evidence version was already submitted; no duplicate was created.":
        "GitHub evidence version "+receipt.version+" submitted for teacher verification.";
      ghDialog.close();githubTask=null;githubTaskStatus=null;historyRepository="";
      await render(picker.scope);
    }catch(error){ghStatus.textContent=error?.message||"GitHub evidence was not submitted.";}
    finally{githubBusy=false;ghSubmit.disabled=!historyRepository;document.getElementById("v4GithubLoad").disabled=false;}
  })());

  await auth.authStateReady();
  if(auth.currentUser){
    picker=createTenantSchoolPicker({
      host:schoolHost,status:null,
      onReady:scope=>void render(scope),
      onBeforeChange:async()=>{
        if(githubBusy||generalBusy||ghDialog.open||generalDialog.open)throw Error("Close the open assessment editor before switching schools.");
        renderGeneration++;resetTaskFilters(true);list.replaceChildren();
        status.textContent="Switching verified school…";
      }
    });
    try{
      const state=await picker.load();
      if(state?.state==="choose_school"){
        panel.classList.remove("hidden");
        status.textContent="Choose your active school to load verified assignments.";
      }
    }catch(error){
      console.warn("Verified school assignment panel unavailable:",error?.message||error);
    }
  }
}
