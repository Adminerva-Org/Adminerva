import {summarizeAssessmentReflection,renderAssessmentReflection} from "../core/assessment-reflection-preview.mjs?v=20261215-objective3";
import {mountReflectionNarrative} from "../core/assessment-reflection-narrative.mjs?v=20261215-objective2";
import {renderAssessmentContent} from "../assessment/question-content.mjs?v=20261212-question-content";
import {queueMatches,nextUngradedRow,gradeFormFingerprint,initialAssessmentTask,assessmentClassLabel} from "./services/review-queue.mjs?v=20261130-cross-section";
import {observedAcademicCallable} from "../core/academic-callable-diagnostics.mjs?v=20261128-academic-trace";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";
import {createGithubEvidenceClient} from "./services/github-evidence-client.mjs?v=20261129-bulk-checkpoint";
import {buildV4RepositoryEvaluationSnapshot,buildHistoricalCheckpointEvaluationSnapshot,classifyCommitAttribution} from "./services/v4-repository-evidence.mjs?v=20261207-ui-stability";
import {activateConnectionOwner} from "../core/connection-cache.mjs?v=1.3.0";
import {buildGeneralExternalEvaluationPackage,parseGeneralExternalEvaluationResponse} from "../assessment/general-external-evaluation.mjs?v=20261218-ai-runtime-evidence";
import {generateSchoolContent} from "../core/school-ai.mjs?v=1.3.0";
import {evaluationJSON} from "./services/request-backoff.mjs?v=1.3.0";
import {clearEvaluationReview,renderEvaluationReview} from "../assessment/evaluation-review-ui.mjs?v=1.0.0";
import {historicalApprovedEvaluationInput,historicalApprovedEvaluationResponse} from "./services/v4-historical-contribution-evaluation.mjs?v=20261207-ui-stability";
import {createV4BulkEvaluationController} from "./v4-bulk-evaluation.mjs?v=20261218-ai-runtime-evidence";

const panel=document.getElementById("gbV4Panel");
const taskSelect=document.getElementById("gbV4Task");
const inbox=document.getElementById("gbV4Inbox");
const status=document.getElementById("gbV4Status");
const dialog=document.getElementById("gbV4ReviewDialog");
const bulkPublish=document.getElementById("gbV4BulkPublish");

function make(tag,className,text){
  const element=document.createElement(tag);
  if(className)element.className=className;
  if(text!==undefined)element.textContent=String(text);
  return element;
}
function sourceLabel(source){
  return ({multiple_choice:"Multiple choice",multiple_answer:"Multiple answer",identification:"Identification",matching:"Matching Type",text:"Written response",link:"Submission link",studio:"Adminerva Studio",github:"GitHub / repository evidence"})[source]||"Assessment response";
}
const objectiveSource=source=>["multiple_choice","identification","matching","multiple_answer"].includes(source);
function choiceReleaseReady(task){
  if(!objectiveSource(task?.submissionSource))return true;
  return task.lifecycle==="closed"||(!["archived","cancelled"].includes(task.lifecycle)&&
    Number(task.dueAt)>0&&Date.now()>Number(task.dueAt)&&task.allowLateSubmissions!==true);
}
function sourceApi(source,{studio,general,github}){
  return source==="github"?github:source==="studio"?studio:general;
}
function localIso(value){
  if(!value)return null;
  const date=new Date(value);
  return Number.isFinite(date.getTime())?date.toISOString():null;
}
if(panel&&taskSelect&&inbox&&status&&dialog){
  const pageParams=new URL(location.href).searchParams;
  const view=pageParams.get("view")||"review";
  const requestedOfferingId=String(pageParams.get("offeringId")||"");
  const findEarlierLink=document.getElementById("gbV4FindEarlier");
  const historicalLoadError=document.getElementById("gbV4HistoricalLoadError");
  function updateEarlierHandoff(task=null){
    if(!findEarlierLink)return;
    const offeringId=task?.offeringId||task?.legacyOfferingId||new URL(location.href).searchParams.get("offeringId");
    const params=new URLSearchParams({findEarlier:"1"});
    if(offeringId)params.set("offering",offeringId);
    findEarlierLink.href="class-record.html?"+params.toString();
  }
  updateEarlierHandoff();
  function syncGradebookUrl(task){
    const url=new URL(location.href);url.searchParams.set("view",view);
    if(task?.taskId)url.searchParams.set("task",task.taskId);else url.searchParams.delete("task");
    if(task?.offeringId||task?.legacyOfferingId)url.searchParams.set("offeringId",task.offeringId||task.legacyOfferingId);
    else url.searchParams.delete("offeringId");
    history.replaceState(null,"",url.pathname+"?"+url.searchParams.toString()+url.hash);
    updateEarlierHandoff(task);
    updateChoiceGuide(task);
    document.querySelectorAll('nav[aria-label="Assessment workflow views"] a').forEach(link=>{const target=new URL(link.href,location.href);for(const key of ["task","offeringId"]){const value=url.searchParams.get(key);if(value)target.searchParams.set(key,value);else target.searchParams.delete(key);}link.href=target.pathname+target.search;});
  }
  function updateChoiceGuide(task){
    const guide=document.getElementById("gbV4ChoiceGuide");if(!guide)return;
    guide.hidden=!objectiveSource(task?.submissionSource)||task?.legacyCompatibility===true;
    if(guide.hidden)return;
    document.getElementById("gbV4ChoiceGuideText").textContent=choiceReleaseReady(task)?
      "Publish ready scores in bulk. Check all eligible ungraded responses when needed, including those hidden by filters. Individual review is optional; no AI evaluation is needed.":
      "Check all eligible ungraded responses when ready, including those hidden by filters. Checked scores remain private until results can be released.";
    document.getElementById("gbV4ChoiceDeployment").href="assessment-studio.html?"+new URLSearchParams({view:"deployed",task:task.taskId}).toString();
  }
  const requestedStudentUid=String(pageParams.get("studentUid")||"");
  const viewCopy={
    submissions:["Submissions","Inspect frozen learner responses and open the exact submitted version when review is needed."],
    review:["Review & Grade","Review immutable assessment evidence, save grade drafts, and publish deliberately."],
    results:["Assessment Results","Review saved draft/published outcomes and open any learner result against its frozen submission."]
  }[view]||["Review & Grade","Review immutable assessment evidence, save grade drafts, and publish deliberately."];
  const pageTitle=document.getElementById("gbV4PageTitle");
  if(pageTitle)pageTitle.textContent=viewCopy[0];
  document.querySelectorAll('nav[aria-label="Assessment workflow views"] a').forEach(link=>{
    const target=new URL(link.href,location.href);
    const active=target.searchParams.get("view")===view;
    if(requestedOfferingId)target.searchParams.set("offeringId",requestedOfferingId);
    link.href=target.pathname+target.search+target.hash;
    link.classList.toggle("bg-cyan-900",active);
    if(active)link.setAttribute("aria-current","page");else link.removeAttribute("aria-current");
  });

  const functions=getFunctions(app,"asia-southeast1");
  const assessmentApi=httpsCallable(functions,"schoolAssessments");
  const migrationApi=httpsCallable(functions,"schoolAssessmentMigration");
  const submissionApi=observedAcademicCallable("schoolStudioSubmissions",httpsCallable(functions,"schoolStudioSubmissions"));
  const generalSubmissionApi=observedAcademicCallable("schoolAssessmentSubmissions",httpsCallable(functions,"schoolAssessmentSubmissions"));
  const githubEvidenceApi=observedAcademicCallable("schoolGithubEvidence",httpsCallable(functions,"schoolGithubEvidence"));
  const gradeApi=observedAcademicCallable("schoolGradebook",httpsCallable(functions,"schoolGradebook"));
  const classRecordApi=observedAcademicCallable("schoolClassRecord",httpsCallable(functions,"schoolClassRecord"));
  const verificationApi=httpsCallable(functions,"studioSubmissionVerification");
  const conversationApi=httpsCallable(functions,"schoolAssessmentConversation");
  let picker=null,tasks=new Map(),currentTask=null,currentRow=null,currentSnapshot=null,currentGrade=null,currentPrivateConfig=null,currentConversation=null,currentClassRecordStatus=null;
  let generation=0,busy=false,githubVerification=null,currentDraftSource="teacher",reviewNeedsRefresh=false,pendingStudentDeepLink=requestedStudentUid;
  let bulkEvaluator=null;
  let queueRows=[],reviewRows=[],savedForm=null,checkpointPackageDigest=null,allOffset=0,allTasks=[];
  let choiceCandidates=[],objectivePublication=null;
  const choiceSummary=make("section","rounded-xl border border-slate-200 bg-white p-4 space-y-3 mb-4");
  choiceSummary.hidden=true;inbox.before(choiceSummary);
  const otherAnswersDialog=make("dialog","w-[min(94vw,760px)] max-h-[88vh] overflow-y-auto rounded-xl p-4 border border-slate-300 bg-white");
  otherAnswersDialog.setAttribute("aria-label","Review other identification answers");
  document.body.append(otherAnswersDialog);
  let otherAnswersEpoch=0;
  function clearChoiceSummary(){
    otherAnswersEpoch++;if(otherAnswersDialog.open)otherAnswersDialog.close();
    choiceSummary.hidden=true;choiceSummary.replaceChildren();
  }
  async function openOtherAnswers(task,token,summary){
    if(token!==generation||currentTask?.taskId!==task.taskId)return;
    const lease=picker.scope.lease(),epoch=++otherAnswersEpoch;
    const active=()=>epoch===otherAnswersEpoch&&token===generation&&currentTask?.taskId===task.taskId&&otherAnswersDialog.open;
    const header=make("div","flex flex-wrap items-center justify-between gap-2");
    const close=make("button","rounded-lg border px-3 py-2 text-sm font-semibold","Close");close.type="button";
    close.addEventListener("click",()=>{if(!otherAnswersDialog.dataset.accepting)otherAnswersDialog.close();});
    header.append(make("h2","font-bold text-lg","Review other answers"),close);
    const select=make("select","w-full rounded-lg border border-slate-300 p-2 text-sm");select.setAttribute("aria-label","Question to review");
    const readOnly=summary.approvalCapacityAvailable===false;
    const entries=summary.items.filter(item=>item.unmatched.length);
    for(const item of entries)select.add(new Option("Question "+item.number+" · "+item.unmatched.length+" unmatched groups",item.questionId));
    const content=make("div","space-y-3 mt-3"),message=make("p","text-sm mt-2 text-slate-700");
    message.setAttribute("role","status");
    const previewButton=make("button","rounded-lg bg-indigo-700 px-3 py-2 text-sm font-bold text-white","Preview selected answers");
    previewButton.type="button";previewButton.disabled=true;
    const selected=new Map(),questions=new Map((task.identificationQuestions||[]).map(q=>[q.id,q]));
    let approval=null,accepting=false,previewEpoch=0;
    const acceptButton=make("button","rounded-lg bg-emerald-700 px-3 py-2 text-sm font-bold text-white","Accept selected answers");acceptButton.type="button";acceptButton.disabled=true;
    function resetPreview(){previewEpoch++;approval=null;acceptButton.disabled=true;message.textContent="";previewButton.disabled=readOnly||!selected.size||accepting;}
    function render(){
      content.replaceChildren();const item=entries.find(row=>row.questionId===select.value);
      if(!item){content.append(make("p","text-sm","No unmatched nonblank answers to review."));return;}
      const question=questions.get(item.questionId);
      if(question){const prompt=make("div","font-semibold text-sm break-words");renderAssessmentContent(prompt,question.prompt,question);content.append(prompt);}
      content.append(make("p","text-xs text-slate-600",item.correct+" correct · "+item.unanswered+" unanswered · "+summary.responses+" verified responses"));
      const accepted=make("div","rounded-lg bg-slate-50 p-3 space-y-1");
      accepted.append(make("p","font-bold text-sm","Accepted answers"));
      for(const answer of item.acceptedAnswers)accepted.append(make("p","text-sm whitespace-pre-wrap break-words",answer));
      content.append(accepted);
      for(const group of item.unmatched){
        const key=JSON.stringify([item.questionId,group.value]),label=make("label","flex items-start gap-3 rounded-lg border p-3 cursor-pointer");
        const checkbox=make("input","mt-1 shrink-0");checkbox.type="checkbox";checkbox.checked=selected.has(key);checkbox.disabled=readOnly;
        checkbox.setAttribute("aria-label","Accept answer group "+group.variants[0].text);
        const text=make("div","min-w-0 flex-1");
        text.append(make("p","font-semibold text-sm whitespace-pre-wrap break-words",group.variants[0].text),make("p","text-xs text-slate-600",group.count+" response(s)"));
        if(group.variants.length>1){const variants=make("details","mt-1 text-xs");variants.append(make("summary","cursor-pointer","Original variations ("+group.variants.length+")"));for(const variant of group.variants)variants.append(make("p","whitespace-pre-wrap break-words",variant.text+" · "+variant.count));text.append(variants);}
        checkbox.addEventListener("change",()=>{if(checkbox.checked)selected.set(key,{questionId:item.questionId,value:group.value});else selected.delete(key);resetPreview();});
        label.append(checkbox,text);content.append(label);
      }
      resetPreview();
    }
    select.addEventListener("change",render);
    previewButton.addEventListener("click",()=>void (async()=>{
      if(readOnly||!active()||!selected.size||accepting)return;
      const turn=++previewEpoch,snapshot=JSON.stringify([...selected.values()]);approval=null;acceptButton.disabled=true;previewButton.disabled=true;message.textContent="Checking current frozen responses…";
      try{
        const data=await scoped(gradeApi,"identification_preview",{taskId:task.taskId,selections:JSON.parse(snapshot)});
        picker.scope.assertLease(lease);
        if(!active()||turn!==previewEpoch||snapshot!==JSON.stringify([...selected.values()]))return;
        message.textContent=data.affectedResponses+" affected responses · "+data.pointsAdded+" raw points. "+data.eligibleDrafts+" automatic grade drafts eligible for "+data.eligiblePointsAdded+" additional points; "+data.manualPreserved+" manual or protected grades retained; "+data.missingGrades+" affected responses not yet graded. "+(data.approvalAllowed?"Review and accept if correct.":data.governanceBlocked?"Grades are locked by the Class Record submission or official recording. Use the authorized grade governance workflow.":"Acceptance requires an ended submission window and no released grades.");
        if(data.approvalAllowed&&typeof data.previewToken==="string"){approval={snapshot,token:data.previewToken};acceptButton.disabled=false;}
      }catch(error){if(active()&&turn===previewEpoch)message.textContent=error?.message||"Preview unavailable. Refresh responses.";}
      finally{if(active()&&turn===previewEpoch)previewButton.disabled=!selected.size;}
    })());
    acceptButton.addEventListener("click",()=>void (async()=>{
      if(!active()||accepting||!approval||approval.snapshot!==JSON.stringify([...selected.values()]))return;
      if(!confirm("Accept these answer variations for this assessment? Only eligible automatic private grade drafts will be recalculated. Manual and published scores are protected."))return;
      const request=approval;approval=null;accepting=true;otherAnswersDialog.dataset.accepting="true";
      acceptButton.disabled=true;previewButton.disabled=true;close.disabled=true;select.disabled=true;
      content.querySelectorAll("input").forEach(control=>control.disabled=true);
      message.textContent="Applying accepted answers and recording grade revisions…";
      try{
        picker.scope.assertLease(lease);
        const result=await scoped(gradeApi,"identification_accept",{taskId:task.taskId,selections:JSON.parse(request.snapshot),previewToken:request.token});
        picker.scope.assertLease(lease);
        if(!active())return;
        message.textContent="Accepted · key revision "+result.keyRevision+" · "+result.recalculatedDrafts+" private grades updated · "+result.pointsAdded+" points added. "+result.manualPreserved+" manual or protected grades unchanged.";
        previewButton.disabled=true;
        // Invalidate the old selection and refresh the ordinary results view.
        selected.clear();accepting=false;delete otherAnswersDialog.dataset.accepting;
        otherAnswersDialog.close();
        try{await loadInbox();status.textContent="Accepted answer variations saved. "+result.recalculatedDrafts+" automatic grade drafts recalculated.";}catch(error){status.textContent="Approval confirmed. Results could not refresh; reload the assessment.";}
      }catch(error){
        if(active()){
          const code=String(error?.code||"");
          const uncertain=!code||/unavailable|deadline-exceeded|internal|unknown|cancelled/.test(code);
          if(uncertain){approval=request;acceptButton.disabled=false;message.textContent="Approval could not be confirmed. Retry Accept selected answers to recover the same operation without applying it twice.";}
          else message.textContent=(error?.message||"Approval rejected.")+" Refresh or preview the selection again.";
        }
      }
      finally{
        if(active()){accepting=false;delete otherAnswersDialog.dataset.accepting;close.disabled=false;select.disabled=false;content.querySelectorAll("input").forEach(control=>control.disabled=false);previewButton.disabled=!selected.size;}
      }
    })());
    const actions=make("div","flex flex-wrap gap-2 mt-3");if(!readOnly)actions.append(previewButton,acceptButton);
    otherAnswersDialog.replaceChildren(header,make("p","text-sm text-slate-600 my-2",readOnly?"Read-only analysis: this class exceeds the 100-record atomic approval limit. No alternatives can be accepted in this view.":"Select acceptable variations by question. Preview the impact before accepting. Acceptance is deployment-specific and available only after submissions end, before any grades are released."),select,content,actions,message);
    select.hidden=!entries.length;render();if(!otherAnswersDialog.open)otherAnswersDialog.showModal();
  }
  otherAnswersDialog.addEventListener("cancel",event=>{if(otherAnswersDialog.dataset.accepting)event.preventDefault();});
  otherAnswersDialog.addEventListener("close",()=>{otherAnswersEpoch++;delete otherAnswersDialog.dataset.accepting;otherAnswersDialog.replaceChildren();});
  async function loadChoiceSummary(task,token){
    if(view!=="results"||!objectiveSource(task.submissionSource)||task.legacyCompatibility)return;
    const lease=picker.scope.lease();
    choiceSummary.hidden=false;choiceSummary.replaceChildren(make("p","text-sm text-slate-600","Loading verified response analysis…"));
    try{
      const identification=task.submissionSource==="identification";
      const matching=task.submissionSource==="matching",multiple=task.submissionSource==="multiple_answer";
      const data=await scoped(gradeApi,identification?"identification_review":matching?"matching_summary":multiple?"multiple_answer_summary":"choice_summary",{taskId:task.taskId});
      picker.scope.assertLease(lease);
      if(token!==generation||currentTask?.taskId!==task.taskId)return;
      choiceSummary.replaceChildren(make("h2","text-base font-bold","Response summary"),
        make("p","text-xs text-slate-600","Latest frozen responses, scored against the deployed key. These raw scores are not published grades or teacher adjustments."));
      // Older Identification backends omit aggregate metrics; retain the review action.
      const hasMetrics=Number.isFinite(data.maximum)&&data.maximum>0&&Array.isArray(data.distribution);
      const metrics=make("div","grid grid-cols-2 sm:grid-cols-4 gap-2");
      const fmt=n=>n===null?"—":Number(n).toLocaleString(undefined,{maximumFractionDigits:2});
      for(const [name,value] of [["Responses",data.responses],["Average",fmt(data.mean)+" / "+data.maximum],["Lowest",fmt(data.min)],["Highest",fmt(data.max)]]){
        const box=make("div","rounded-lg bg-slate-50 p-3");
        box.append(make("p","text-xs text-slate-600",name),make("p","text-lg font-bold",value));metrics.append(box);
      }
      if(hasMetrics)choiceSummary.append(metrics);
      else choiceSummary.append(make("p","text-sm",data.responses+" verified responses · score statistics unavailable."));
      if(data.excluded)choiceSummary.append(make("p","text-xs text-slate-600",data.excluded+" reopened or non-final records excluded."));
      if(!data.responses){choiceSummary.append(make("p","text-sm text-slate-600","No verified final responses yet."));return;}
      function bar(label,count,denominator,correct=false){
        const row=make("div","space-y-1"),heading=make("div","flex items-start justify-between gap-2 text-xs");
        heading.append(make("span","min-w-0 break-words",label),make("span","shrink-0 font-semibold",count+" · "+Math.round(100*count/denominator)+"%"));
        const track=make("div","h-2 rounded-full bg-slate-100 overflow-hidden"),fill=make("div",correct?"h-full bg-emerald-600":"h-full bg-indigo-500");
        fill.style.width=Math.max(0,Math.min(100,100*count/denominator))+"%";track.append(fill);row.append(heading,track);return row;
      }
      const distribution=make("details","rounded-lg border p-3");
      distribution.append(make("summary","cursor-pointer font-bold text-sm","Score distribution"));
      const hist=make("div","mt-3 space-y-2");
      for(const entry of data.distribution||[])hist.append(bar(entry.score+" / "+data.maximum,entry.count,data.responses));
      distribution.append(hist);if(hasMetrics)choiceSummary.append(distribution);
      if(identification){
        const count=(data.items||[]).reduce((n,item)=>n+item.unmatched.length,0);
        const review=make("button","rounded-lg border border-indigo-300 px-3 py-2 text-sm font-bold text-indigo-800","Review other answers ("+count+")");
        review.type="button";review.disabled=count===0;review.addEventListener("click",()=>void openOtherAnswers(task,token,data));
        choiceSummary.append(make("p","text-sm",count+" unmatched answer groups"),review);
        if(data.approvalCapacityAvailable===false)choiceSummary.append(make("p","text-xs text-amber-900","Read-only review: more than 100 response records. Alternative approval is not available."));
        return;
      }

      const groups=new Map((task.matchingGroups||[]).map((g,i)=>[g.id,{...g,number:i+1}]));
      const questions=new Map((matching?(task.matchingGroups||[]).flatMap(g=>g.pairs.map(p=>({...p,options:g.options}))):multiple?task.multipleAnswerQuestions||[]:task.multipleChoiceQuestions||[]).map(q=>[q.id,q]));
      const items=make("details","rounded-lg border p-3");items.append(make("summary","cursor-pointer font-bold text-sm",(matching?"Matching prompt analysis (":"Question analysis (")+(data.items||[]).length+")"));
      const content=make("div","mt-3 space-y-3");
      if(multiple)content.append(make("p","text-xs text-slate-600","Correct means the exact full set. Option percentages use all verified responses and may add to more than 100%."));
      for(const item of data.items||[]){
        const q=questions.get(item.questionId),card=make("div","border rounded-lg p-3 space-y-2");
        const group=groups.get(item.groupId);
        card.append(make("h3","font-bold text-sm",(matching?"Group "+(group?.number??"—")+" · Prompt ":"Question ")+item.number+" · "+item.correct+"/"+data.responses+" correct"));
        if(matching&&group)card.append(make("p","text-xs text-slate-600 break-words",group.prompt));
        if(q){const prompt=make("div","text-sm");renderAssessmentContent(prompt,q.prompt,{contentFormat:q.contentFormat});card.append(prompt);}
        for(const [index,option] of item.options.entries()){
          const label=q?.options?.find(o=>o.id===option.optionId)?.text||"";
          card.append(bar(String.fromCharCode(65+index)+". "+label+(option.correct?(multiple?" · Required option":" · Correct answer"):""),option.count,data.responses,option.correct));
        }
        card.append(bar("Unanswered",item.unanswered,data.responses));content.append(card);
      }
      items.append(content);choiceSummary.append(items);
    }catch(error){
      if(token===generation&&currentTask?.taskId===task.taskId){
        try{picker.scope.assertLease(lease);}catch{return;}
        const retry=make("button","rounded-lg border px-3 py-2 text-sm font-semibold","Retry response analysis");retry.type="button";
        retry.addEventListener("click",()=>{try{picker.scope.assertLease(lease);}catch{return;}if(token===generation&&currentTask?.taskId===task.taskId&&!busy)void loadChoiceSummary(task,token);});
        choiceSummary.replaceChildren(make("p","text-sm text-amber-900","Response analysis unavailable: "+(error?.message||"refresh results")),retry);
      }
    }
  }
  const choiceCheck=make("button","rounded-lg bg-indigo-700 text-white px-3 py-2 text-sm font-bold","Check answers");
  choiceCheck.type="button";choiceCheck.hidden=true;
  document.getElementById("gbV4SaveDraft").before(choiceCheck);
  const choiceBulk=make("button","rounded-lg border border-indigo-300 px-3 py-2 text-sm font-bold text-indigo-800","Check all ungraded (0)");
  choiceBulk.type="button";choiceBulk.hidden=true;
  bulkPublish?.before(choiceBulk);
  function updateChoiceBulkControls(choice){
    const count=choiceCandidates.length;
    choiceBulk.hidden=!choice||dialog.open||!count;
    choiceBulk.disabled=busy||!count||!choice||dialog.open;
    choiceBulk.textContent="Check all ungraded ("+count+")";
    choiceBulk.title="Check all eligible ungraded responses in this assessment, regardless of the current queue filters. Saves private drafts only.";
  }
  choiceCheck.addEventListener("click",()=>void (async()=>{
    if(busy||!objectiveSource(currentTask?.submissionSource)||!currentSnapshot||!currentRow||currentGrade||isGradeDirty())return;
    let saved=false;
    try{
      setBusy(true,"Checking the frozen answers against the private key…");
      await scoped(gradeApi,"auto_check",{taskId:currentTask.taskId,studentUid:currentRow.studentUid,
        submissionVersion:currentSnapshot.version,expectedGradeRevision:0});
      saved=true;
      const result=await scoped(gradeApi,"get_draft",{taskId:currentTask.taskId,studentUid:currentRow.studentUid});
      currentGrade=result.grade;currentDraftSource=currentGrade?.draftSource||"teacher";
      renderRubric(currentGrade);rememberForm();
      document.getElementById("gbV4ReviewStatus").textContent="Checked and saved as a private draft. Review before publishing.";
    }catch(error){
      if(saved)reviewNeedsRefresh=true;
      document.getElementById("gbV4ReviewStatus").textContent=saved?"Draft saved; refresh the review before publishing.":error?.message||"Checking failed.";
    }finally{setBusy(false);if(saved)await loadInbox();}
  })());
  choiceBulk.addEventListener("click",()=>void (async()=>{
    if(busy||!objectiveSource(currentTask?.submissionSource)||!choiceCandidates.length||dialog.open)return;
    const taskId=currentTask.taskId,lease=picker.scope.lease(),candidates=choiceCandidates.slice();
    let checked=0,failed=0,stopped=false;
    try{
      setBusy(true);
      for(const candidate of candidates){
        try{picker.scope.assertLease(lease);if(auth.currentUser?.uid!==lease.uid||currentTask?.taskId!==taskId)throw Error("Assessment changed.");}catch{stopped=true;break;}
        try{
          await gradeApi({action:"auto_check",schoolId:lease.schoolId,taskId,...candidate,expectedGradeRevision:0});
          picker.scope.assertLease(lease);
          if(auth.currentUser?.uid!==lease.uid)throw Error("Account changed.");
          checked++;
        }catch{failed++;}
        status.textContent="Objective checking · "+checked+" confirmed · "+failed+" skipped or unconfirmed · "+(checked+failed)+"/"+candidates.length;
      }
      if(!stopped&&auth.currentUser?.uid===lease.uid&&currentTask?.taskId===taskId){
        picker.scope.assertLease(lease);
        await loadInbox();
        status.textContent="Confirmed "+checked+" private drafts; "+failed+" skipped or unconfirmed. Review refreshed results before retrying. "+status.textContent;
      }
    }finally{setBusy(false);}
  })());
  const ALL_TASKS="__all_assessments__";
  const queueTools=document.getElementById("gbV4QueueTools"),queueSearch=document.getElementById("gbV4QueueSearch"),queueFilter=document.getElementById("gbV4QueueFilter"),queueCount=document.getElementById("gbV4QueueCount");
  const recoveryPanel=document.getElementById("gbV4HistoricalRecovery"),recoveryPreview=document.getElementById("gbV4RecoveryPreview"),recoveryAccept=document.getElementById("gbV4RecoveryAccept"),recoveryRetry=document.getElementById("gbV4RecoveryRetry"),recoveryStatus=document.getElementById("gbV4RecoveryStatus"),recoveryRows=document.getElementById("gbV4RecoveryRows");
  const recoveryConnectedGithub=document.getElementById("gbV4RecoveryConnectedGithub"),recoveryClassLabel=document.getElementById("gbV4RecoveryClassLabel"),recoveryClass=document.getElementById("gbV4RecoveryClass"),recoveryClear=document.getElementById("gbV4RecoveryClear");
  let recoveryContext="",recoveryBatch=[],recoveryExceptions=new Set(),recoveryClassesLoaded=false;
  function recoveryAvailable(){return Boolean(currentTask?.legacyCompatibility&&currentTask.submissionSource==="github"&&(!currentTask.legacyOfferingId||currentTask.custodyApproved&&currentTask.originalSection));}
  function ownerRecoveryView(){return recoveryAvailable()&&!currentTask.legacyOfferingId;}
  function recoveryRequestKey(){return recoveryKey()+"|"+(ownerRecoveryView()?recoveryClass?.value||"":"");}
  function recoveryKey(){return [picker?.scope.current?.schoolId||"",currentTask?.taskId||"",currentTask?.legacyOfferingId||""].join("|");}
  function clearRecovery(){recoveryContext="";recoveryBatch=[];recoveryExceptions.clear();recoveryClassesLoaded=false;if(recoveryClass)recoveryClass.replaceChildren(new Option("Find linked classes",""));if(recoveryConnectedGithub)recoveryConnectedGithub.checked=false;if(recoveryPanel)recoveryPanel.hidden=true;if(recoveryRows)recoveryRows.replaceChildren();if(recoveryStatus)recoveryStatus.textContent="";}
  function renderRecovery(){
    if(!recoveryPanel)return;
    if(!recoveryAvailable()){clearRecovery();return;}
    if(recoveryContext!==recoveryKey()){clearRecovery();recoveryContext=recoveryKey();}
    recoveryPanel.hidden=false;
    const ready=recoveryBatch.filter(item=>item.status==="ready");
    const owner=ownerRecoveryView();
    if(recoveryClassLabel)recoveryClassLabel.hidden=!owner;
    if(recoveryClass)recoveryClass.disabled=busy||dialog.open||ready.length>0||!recoveryClassesLoaded;
    if(recoveryClear){recoveryClear.hidden=!ready.length;recoveryClear.disabled=busy||dialog.open;}
    recoveryPreview.disabled=busy||dialog.open||ready.length>0||(owner&&recoveryClassesLoaded&&!recoveryClass.value);
    if(recoveryConnectedGithub)recoveryConnectedGithub.disabled=busy||dialog.open||ready.length>0;
    recoveryPreview.textContent=owner&&!recoveryClassesLoaded?"Find linked classes":"Preview next "+(recoveryConnectedGithub?.checked?10:3);
    recoveryAccept.hidden=!ready.length;
    recoveryAccept.disabled=busy||dialog.open||!ready.length;
    recoveryAccept.textContent="Accept "+ready.length+" verified record"+(ready.length===1?"":"s");
    recoveryRetry.hidden=!recoveryExceptions.size;
    recoveryRetry.disabled=busy||dialog.open||ready.length>0;
    recoveryRows.replaceChildren();
    for(const item of recoveryBatch){
      const row=make("div","rounded border border-slate-200 p-2 text-xs break-words");
      row.append(make("p","font-bold",item.name||"Learner"));
      if(item.status==="ready"){
        row.append(make("p","text-slate-700",(item.mode==="gather"?"Recover missing evidence":"Verify gathered evidence")+" · "+item.verified+" / "+item.selected+" verified commit(s)"));
        row.append(make("p","text-slate-600",(item.repository?item.repository+" · ":"")+"Frozen checkpoint "+String(item.checkpoint||"").slice(0,12)));
      }else if(item.status==="accepted")row.append(make("p","text-emerald-800","Accepted · "+item.verified+" verified contribution(s)"));
      else row.append(make("p","text-amber-800",item.message||"Individual review required."));
      recoveryRows.append(row);
    }
  }
  async function runRecovery(accept=false){
    if(!recoveryAvailable()||busy||dialog.open||bulkEvaluator?.hasUnsaved()){
      if(recoveryStatus&&bulkEvaluator?.hasUnsaved())recoveryStatus.textContent="Save or discard the current AI suggestions or external exchange before changing evidence.";
      return;
    }
    const task=currentTask,owner=ownerRecoveryView();
    if(owner&&!recoveryClassesLoaded){
      const key=recoveryKey();setBusy(true);
      try{
        recoveryStatus.textContent="Finding active classes already linked to this original assessment…";
        const result=await scoped(migrationApi,"legacy_github_recovery_classes",{legacyAssessmentId:task.legacyAssessmentId});
        if(key!==recoveryKey())return;
        const classes=result.items||[];
        recoveryClass.replaceChildren(new Option("Choose original class",""),...classes.map(item=>new Option(item.section,item.offeringId)));
        if(classes.length===1)recoveryClass.value=classes[0].offeringId;
        recoveryClassesLoaded=classes.length>0;
        recoveryStatus.textContent=classes.length?"Choose the verified class, then preview missing or unapproved evidence.":"No active, linked historical Class Record with an original deadline was found. Link or reconcile the assessment through Class Record first.";
      }catch(error){if(key===recoveryKey())recoveryStatus.textContent=error?.message||"Verified classes are unavailable.";}
      finally{setBusy(false);renderRecovery();}
      return;
    }
    if(owner&&!recoveryClass.value)return;
    const context=recoveryRequestKey(),details={legacyAssessmentId:task.legacyAssessmentId,...(owner?{recoveryOfferingId:recoveryClass.value}:{legacyOfferingId:task.legacyOfferingId})};
    const ready=recoveryBatch.filter(item=>item.status==="ready");
    if(accept&&!ready.length)return;
    if(accept&&!confirm("Accept "+ready.length+" verified historical evidence record(s)? This creates or updates only teacher-recovered evidence and its audit history; no grades or student submission receipts will be created."))return;
    let githubRecoveryToken=null;
    if(recoveryConnectedGithub?.checked){
      try{githubRecoveryToken=auth.currentUser?activateConnectionOwner(auth.currentUser.uid).githubToken:null;}catch{}
      if(!githubRecoveryToken){recoveryStatus.textContent="No connected GitHub credential is available for this account. Connect GitHub in Settings or turn off connected access.";return;}
    }
    const credential=githubRecoveryToken?{githubRecoveryToken}:{};
    setBusy(true);
    try{
      if(accept){
        recoveryStatus.textContent="Revalidating and accepting exact frozen contributions…";
        const results=[];
        for(const item of ready){
          if(recoveryRequestKey()!==context)break;
          try{
            const result=await scoped(migrationApi,"legacy_github_recovery_accept",{...details,...credential,items:[{studentId:item.studentId,digest:item.digest}]});
            results.push(...result.items);
          }catch(error){results.push({...item,status:"exception",message:error?.message||"Recovery acceptance failed."});}
        }
        if(recoveryRequestKey()!==context)return;
        recoveryBatch=[...recoveryBatch.filter(item=>item.status!=="ready"),...results];
        for(const item of results)if(item.status!=="accepted")recoveryExceptions.add(item.studentId);
        const count=results.filter(item=>item.status==="accepted").length;
        recoveryStatus.textContent=count+" record(s) accepted · "+(results.length-count)+" exception(s). No grades changed.";
        await loadInbox({openBulk:true});
      }else{
        recoveryStatus.textContent="Checking original class roster and evidence…";
        const queue=await scoped(migrationApi,"legacy_github_recovery_candidates",details);
        if(recoveryRequestKey()!==context)return;
        const next=queue.items.filter(item=>!recoveryExceptions.has(item.studentId)).slice(0,githubRecoveryToken?10:3);
        if(!next.length){recoveryBatch=[];recoveryStatus.textContent="No further eligible records in this class."+(recoveryExceptions.size?" Retry or review the "+recoveryExceptions.size+" exception(s) individually.":"");return;}
        const results=[];
        for(const item of next){
          if(recoveryRequestKey()!==context)break;
          recoveryStatus.textContent="Verifying "+(results.length+1)+" / "+next.length+" against original deadline "+new Date(queue.cutoff).toLocaleString()+"…";
          try{
            const result=await scoped(migrationApi,"legacy_github_recovery_preview",{...details,...credential,studentIds:[item.studentId]});
            results.push(...result.items.map(row=>({...row,name:row.name||item.name})));
          }catch(error){results.push({...item,status:"exception",message:error?.message||"Repository verification failed."});}
        }
        if(recoveryRequestKey()!==context)return;
        recoveryBatch=results;
        for(const item of results)if(item.status!=="ready")recoveryExceptions.add(item.studentId);
        const count=results.filter(item=>item.status==="ready").length;
        recoveryStatus.textContent=count+" ready · "+(results.length-count)+" exceptions. Deadline: "+new Date(queue.cutoff).toLocaleString()+". Git commit dates do not prove push time.";
      }
    }catch(error){if(recoveryRequestKey()===context)recoveryStatus.textContent=error?.message||"Historical recovery unavailable.";}
    finally{setBusy(false);renderRecovery();}
  }
  recoveryConnectedGithub?.addEventListener("change",renderRecovery);
  recoveryClass?.addEventListener("change",()=>{recoveryBatch=[];recoveryExceptions.clear();recoveryStatus.textContent="Class selected. Preview its missing or unapproved evidence.";renderRecovery();});
  recoveryClear?.addEventListener("click",()=>{if(busy)return;recoveryBatch=[];recoveryStatus.textContent="Preview discarded. No evidence changed.";renderRecovery();});
  recoveryPreview?.addEventListener("click",()=>void runRecovery());
  recoveryAccept?.addEventListener("click",()=>void runRecovery(true));
  recoveryRetry?.addEventListener("click",()=>{if(busy||recoveryBatch.some(item=>item.status==="ready"))return;recoveryExceptions.clear();recoveryBatch=[];void runRecovery();});
  const queueClear=document.getElementById("gbV4QueueClear"),queueEmpty=document.getElementById("gbV4QueueEmpty");
  function queueViewMatches(item,query,mode){
    return mode==="work"?(queueMatches(item,query,"ungraded")||queueMatches(item,query,"attention")):queueMatches(item,query,mode);
  }
  function resetQueue(){clearRecovery();queueRows=[];reviewRows=[];queueTools.hidden=true;queueSearch.value="";queueFilter.value=view==="review"?"work":"all";queueClear.hidden=true;queueEmpty.hidden=true;}
  function filterQueue(){
    const query=queueSearch.value.trim().toLocaleLowerCase(),mode=queueFilter.value;
    const options=[...queueFilter.options],counts=new Map(options.map(option=>[option.value,0]));
    let visible=0;reviewRows=[];
    for(const item of queueRows){
      for(const option of options)if(queueViewMatches(item,query,option.value))counts.set(option.value,counts.get(option.value)+1);
      const match=queueViewMatches(item,query,mode);
      item.card.hidden=!match;item.card.classList.toggle("hidden",!match);
      if(match){visible++;if(item.reviewable)reviewRows.push(item.row);}
    }
    for(const option of options)option.textContent=option.dataset.label+" ("+counts.get(option.value)+")";
    queueCount.textContent=visible+" of "+queueRows.length+" loaded records";
    queueClear.hidden=!queueSearch.value&&mode==="all";
    queueEmpty.hidden=visible!==0||queueRows.length===0;
    if(!queueEmpty.hidden)queueEmpty.textContent=!query&&mode==="work"?"No ungraded records or flagged exceptions in the loaded queue. Show all to inspect results.":"No loaded records match these filters.";
    refreshQueueNavigation();
  }
  queueSearch.addEventListener("input",filterQueue);queueFilter.addEventListener("change",filterQueue);
  queueClear.addEventListener("click",()=>{queueSearch.value="";queueFilter.value="all";filterQueue();queueFilter.focus();});

  let reflectionNarrative=null;
  function clearReflection(){reflectionNarrative?.clear();reflectionNarrative=null;inbox.querySelectorAll("[data-assessment-reflection]").forEach(node=>node.remove());}
  function clearTaskContext(){clearReflection();clearChoiceSummary();updateChoiceGuide(null);choiceCandidates=[];objectivePublication=null;choiceBulk.hidden=true;choiceBulk.disabled=true;choiceCheck.hidden=true;resetQueue();bulkEvaluator?.reset();currentTask=null;currentRow=null;currentSnapshot=null;currentGrade=null;currentPrivateConfig=null;currentConversation=null;currentClassRecordStatus=null;githubVerification=null;reviewNeedsRefresh=false;inbox.replaceChildren();renderClassRecordHandoff();if(bulkPublish){bulkPublish.dataset.ready="false";bulkPublish.disabled=true;bulkPublish.textContent="Publish all drafts (0)";}}

  async function scoped(api,action,details={}){
    if(!picker?.scope.current)throw Error("Choose a verified school first.");
    const lease=picker.scope.lease();
    const result=(await api({schoolId:lease.schoolId,action,...details})).data;
    picker.scope.assertLease(lease);
    return result;
  }
  function renderClassRecordHandoff(){
    const panel=document.getElementById("gbV4ClassRecordHandoff"),
      copy=document.getElementById("gbV4ClassRecordStatus"),
      link=document.getElementById("gbV4ClassRecordLink");
    if(!panel||!copy||!link)return;
    if(!currentTask){panel.hidden=true;return;}
    if(currentTask.legacyCompatibility){
      const classId=currentTask.legacyOfferingId;
      panel.hidden=!classId;
      if(!classId)return;
      link.href="class-record.html?"+new URLSearchParams({
        offering:classId,assessment:currentTask.legacyAssessmentId,source:"legacy_historical"
      }).toString();
      link.textContent="Open historical Class Record";
      copy.textContent="Historical assessment · verified Class Record link";
      return;
    }
    panel.hidden=false;
    link.href="class-record.html?"+new URLSearchParams({
      offering:currentTask.offeringId,assessment:currentTask.taskId,source:"school"
    }).toString();
    const state=currentClassRecordStatus?.status;
    if(state==="linked"){
      const column=currentClassRecordStatus.column;
      copy.textContent=(column?.label||currentTask.title)+" · Linked"+(column?.category?" · "+column.category:"");
      link.textContent="Open linked Class Record";
    }else if(state==="archived"){
      copy.textContent="Archived Class Record column";
      link.textContent="Review Class Record";
    }else if(state==="unlinked"){
      copy.textContent="Not linked to Class Record";
      link.textContent="Add to Class Record";
    }else{
      copy.textContent=state==="unavailable"?"Class Record status unavailable":"Checking Class Record…";
      link.textContent="Open Class Record";
    }
  }
  function renderConversation(){
    const host=document.getElementById("gbV4Conversation"),form=document.getElementById("gbV4ConversationForm"),
      statusNode=document.getElementById("gbV4ConversationStatus");
    host.replaceChildren();
    const messages=currentConversation?.messages||[];
    if(!currentConversation){
      host.append(make("p","text-sm text-slate-500","Private messages are unavailable until the learner review loads."));
      statusNode.textContent="";form.hidden=true;return;
    }
    form.hidden=false;
    if(!messages.length)host.append(make("p","text-sm text-slate-500","No private messages yet. Start a learner-specific conversation here."));
    for(const message of messages){
      const mine=message.authorUid===auth.currentUser?.uid,row=make("div","rounded-lg border p-3 "+(mine?"border-cyan-200 bg-cyan-50":"border-slate-200 bg-slate-50"));
      row.append(make("p","text-xs font-bold "+(mine?"text-cyan-800":"text-slate-600"),(mine?"You":message.authorName||"Learner")+" · "+(message.createdAt?new Date(message.createdAt).toLocaleString():"")),
        make("p","mt-1 text-sm text-slate-800 whitespace-pre-wrap break-words",message.body||""));
      host.append(row);
    }
    host.scrollTop=host.scrollHeight;
    statusNode.textContent=currentConversation.canSend===false?"This assessment conversation is closed.":"Messages are private to this learner and the currently responsible teacher.";
    const body=document.getElementById("gbV4ConversationBody"),send=document.getElementById("gbV4ConversationSend");
    body.disabled=busy||currentConversation.canSend===false;send.disabled=busy||currentConversation.canSend===false;
  }
  async function reloadConversation(){
    if(!currentTask||!currentRow)return;
    try{
      currentConversation=await scoped(conversationApi,"list",{taskId:currentTask.taskId,studentUid:currentRow.studentUid});
    }catch(error){
      currentConversation={messages:[],canSend:false,error:error?.message||"Private messages unavailable"};
      document.getElementById("gbV4ConversationStatus").textContent=currentConversation.error;
    }
    renderConversation();
  }
  function refreshReviewControls(){
    const published=currentGrade?.status==="published",activityOnly=currentSnapshot?.activityOnly===true,gradeHistoryOnly=currentSnapshot?.gradeHistoryOnly===true;
    const dirty=isGradeDirty();
    document.getElementById("gbV4DirtyIndicator").hidden=!dirty;
    document.getElementById("gbV4ReloadReview").disabled=busy||!currentRow;
    for(const field of document.querySelectorAll("#gbV4Rubric input,#gbV4Rubric textarea,#gbV4Feedback"))field.disabled=busy||!currentSnapshot||reviewNeedsRefresh||gradeHistoryOnly;
    const reopened=currentRow?.status==="reopened";
    const loaded=Boolean(currentTask&&currentRow&&currentSnapshot&&!reviewNeedsRefresh);
    const manualCheckpoint=currentTask?.legacyCompatibility===true&&currentTask?.submissionSource==="github"&&currentSnapshot?.manualCheckpointGradeable===true;
    const evidenceReady=manualCheckpoint||currentTask?.submissionSource!=="github"||
      (["submitted","approved","reviewed"].includes(currentSnapshot?.status)&&
        currentSnapshot?.hasSubmission!==false&&
        ((currentSnapshot?.selectedCommitShas?.length||0)>0||currentSnapshot?.checkpointOnly===true));
    const readThrough=Boolean(currentTask?.legacyCompatibility);
    const historicalGithub=readThrough&&currentTask?.submissionSource==="github";
    const historicalStudio=readThrough&&currentTask?.submissionSource==="studio";
    const historicalScalar=historicalGithub&&currentGrade?.gradeSchema==="legacy_scalar_v1";
    const legacyScalar=currentGrade?.gradeSchema==="legacy_scalar_v1"&&!readThrough;
    for(const id of ["gbV4SystemCheck","gbV4ExternalCopy","gbV4ExternalApply"])
      document.getElementById(id).disabled=busy||!loaded||activityOnly||gradeHistoryOnly||manualCheckpoint||currentTask?.historicalRubricMode==="scalar_manual";
    const choice=objectiveSource(currentTask?.submissionSource);
    choiceCheck.hidden=!choice||gradeHistoryOnly;
    updateChoiceGuide(currentTask);
    choiceCheck.disabled=busy||!loaded||Boolean(currentGrade)||dirty||reopened;
    updateChoiceBulkControls(choice);
    const save=document.getElementById("gbV4SaveDraft");
    save.textContent=activityOnly?(published?"Save correction":"Save score"):"Save draft";save.hidden=gradeHistoryOnly;
    save.disabled=activityOnly?busy||!loaded||!dirty:busy||!loaded||!evidenceReady||published||reopened||legacyScalar;
    document.getElementById("gbV4Publish").hidden=activityOnly||gradeHistoryOnly;
    document.getElementById("gbV4Publish").title=choice&&!choiceReleaseReady(currentTask)?"Close this assessment or wait for its submission window to end before releasing results.":"";
    document.getElementById("gbV4Publish").disabled=
      activityOnly||gradeHistoryOnly||busy||!loaded||dirty||published||reopened||!choiceReleaseReady(currentTask)||currentGrade?.status!=="draft"||legacyScalar||historicalScalar||Number(currentGrade?.pending||0)>0;
    document.getElementById("gbV4RequestRevision").disabled=
      busy||!loaded||published||reopened||readThrough||choice||currentTask?.submissionPolicy?.mode==="single";
    document.getElementById("gbV4RevisionPanel").hidden=published||readThrough||choice||currentTask?.submissionPolicy?.mode==="single";
    document.getElementById("gbV4Correct").disabled=busy||!loaded||!published||legacyScalar||(historicalStudio&&currentGrade?.gradeSchema==="legacy_scalar_v1")||(readThrough&&!historicalGithub&&!historicalStudio)||!evidenceReady;
    const convert=document.getElementById("gbV4ConvertLegacy");
    convert.disabled=busy||!loaded||!legacyScalar||readThrough;
    document.getElementById("gbV4LegacyGradePanel").hidden=!legacyScalar||readThrough;
    document.getElementById("gbV4CorrectionPanel").classList.toggle("hidden",activityOnly||gradeHistoryOnly||!published||legacyScalar||(historicalStudio&&currentGrade?.gradeSchema==="legacy_scalar_v1")||(readThrough&&!historicalGithub&&!historicalStudio));
    document.getElementById("gbV4Refresh").disabled=busy;

    refreshQueueNavigation();
    if(bulkPublish)bulkPublish.disabled=busy||bulkPublish.dataset.ready!=="true";
    if(document.getElementById("gbV4ConversationForm"))renderConversation();
    renderRecovery();
  }
  function setBusy(value,message=""){
    busy=value;taskSelect.disabled=value;document.getElementById("gbV4Close").disabled=value;refreshReviewControls();
    if(message)document.getElementById("gbV4ReviewStatus").textContent=message;
  }
  // Shared GitHub evidence preparation for both single and bulk grading.
  // The student-submitted frozen checkpoint, not a moving branch, controls source.
  let githubClient=null,githubClientOwner="";
  async function prepareGithubEvaluation({task,snapshot}){
    if(!["submitted","approved","reviewed"].includes(snapshot?.status)||
       (snapshot?.hasSubmission===false&&!(task?.legacyCompatibility&&snapshot?.recoveredContributionDigest))||(!snapshot?.selectedCommitShas?.length&&!snapshot?.checkpointOnly))
      throw Error("No student-submitted commits are available. Instructor discoveries do not authorize grades.");
    if(!auth.currentUser)throw Error("Sign in again before reviewing repository evidence.");
    const owner=auth.currentUser.uid;
    if(!githubClient||githubClientOwner!==owner){
      const prefs=activateConnectionOwner(owner)||{};
      githubClient=createGithubEvidenceClient({
        token:prefs.githubToken||null,maxPages:10,maxCommitFilesPages:10,retryCount:1
      });
      githubClientOwner=owner;
    }
    const historical=Boolean(task?.legacyCompatibility);
    if(snapshot.checkpointOnly){if(!historical||task.historicalRubricMode==="scalar_manual")throw Error("Checkpoint AI requires a verified original rubric.");return buildHistoricalCheckpointEvaluationSnapshot({snapshot,client:githubClient});}
    const selected=Array.isArray(snapshot.selectedCommitShas)?snapshot.selectedCommitShas:[];
    const verified=Array.isArray(snapshot.verifiedContributionCommits)?
      snapshot.verifiedContributionCommits:[];
    if(historical&&verified.some(sha=>!selected.includes(sha)))
      throw Error("Existing verified commit annotations do not match the frozen student submission.");
    const result=await buildV4RepositoryEvaluationSnapshot({snapshot,client:githubClient});
    if(historical&&result.contributionBasis!=="historical_approved_contributions"&&verified.length)
      result.limitations.push("Earlier teacher annotations are not a current approval of this frozen selection; individual attribution remains advisory.");
    if(result.analysis.substantiveChanges===0&&result.analysis.uncertainChanges===0)
      throw Error("No substantive code changes were detected in this submitted commit selection. Inspect the GitHub diff individually; no bulk grade is inferred.");
    return result;
  }

  async function evaluateApprovedContribution({task,snapshot,checkingInstructions,onProgress}){
    const input=historicalApprovedEvaluationInput({task,snapshot,checkingInstructions});
    if(!input)throw Error("Verified historical contribution evidence is required.");
    const {evaluateVerifiedEvidence}=await import("./services/adaptive-evaluation.mjs?v=20261207-ui-stability");
    const result=await evaluateVerifiedEvidence({...input,signal:AbortSignal.timeout(240000),onProgress});
    return historicalApprovedEvaluationResponse(result.parsed,input);
  }
  bulkEvaluator=createV4BulkEvaluationController({
    root:document.getElementById("gbV4BulkPanel"),
    scoped,migrationApi,assessmentApi,submissionApi,generalSubmissionApi,githubEvidenceApi,
    gradeApi,verificationApi,prepareGithubEvidence:prepareGithubEvaluation,
    buildPackage:buildGeneralExternalEvaluationPackage,
    parseResponse:parseGeneralExternalEvaluationResponse,
    generateContent:generateSchoolContent,evaluationJSON,evaluateApprovedContribution,
    setBusy,isBusy:()=>busy||dialog.open,
    onSaved:()=>loadInbox()
  });
  async function loadTasks(){
    const token=++generation,previous=taskSelect.value;
    clearTaskContext();tasks.clear();taskSelect.replaceChildren(new Option("Loading assessments…",""));taskSelect.disabled=true;
    status.textContent="Loading your verified school assessments…";
    const [result,legacyResult]=await Promise.all([
      scoped(assessmentApi,"list_teacher"),
      scoped(migrationApi,"list_legacy_deployments").catch(error=>({items:[],loadError:error?.message||"Historical assessment lookup unavailable."}))
    ]);
    if(token!==generation)return;
    const v4Items=(result.assessments||[]).filter(item=>
      ["studio","github","text","link","multiple_choice","identification","matching","multiple_answer"].includes(item.submissionSource)&&item.status==="deployed"&&(item.submissionSource!=="multiple_answer"||item.published===true));
    const legacyItems=(legacyResult.items||[]).map(item=>({
      taskId:"legacy:"+item.legacyAssessmentId+
        (item.legacyOfferingId?"@"+item.legacyOfferingId:""),
      legacyAssessmentId:item.legacyAssessmentId,
      legacyOfferingId:item.legacyOfferingId||"",
      originalSection:item.originalSection||"",
      custodyApproved:item.custodyApproved===true,
      legacyCompatibility:true,
      title:item.title,
      subject:item.subject||"Computer Programming",
      assessmentType:item.type||"Assessment",
      submissionSource:item.submissionSource||"github",
      published:item.published===true,
      status:"deployed",
      deploymentCount:item.deploymentCount||0,
      legacyDeployments:Array.isArray(item.deployments)?item.deployments:[]
    }));
    const items=[...v4Items,...legacyItems];
    tasks=new Map(items.map(item=>[item.taskId,item]));
    taskSelect.replaceChildren();
    const start=new Option(items.length?"Choose an assessment…":"No deployed V4 assessments","");
    start.disabled=true;start.selected=true;taskSelect.add(start);
    if(items.length)taskSelect.add(new Option("All assessments · all my classes",ALL_TASKS));
    for(const task of items){
      const label=(task.legacyCompatibility?"Historical · ":"")+sourceLabel(task.submissionSource)+" · "+task.title+" · "+
        assessmentClassLabel(task)+
        " · "+(task.subject||task.subjectId||"subject");
      taskSelect.add(new Option(label,task.taskId));
    }
    panel.classList.remove("hidden");
    inbox.replaceChildren();
    const legacyCount=legacyItems.length,v4Count=v4Items.length;
    status.textContent=legacyResult.loadError?
      (items.length?v4Count+" V4 assessments loaded · historical list unavailable.":"Historical assessment list unavailable."):
      items.length?
      (v4Count+" V4 deployment"+(v4Count===1?"":"s")+" · "+legacyCount+" historical deployment"+(legacyCount===1?"":"s")+" available."):
      "No deployed school assessments owned by this teacher in the active school." ;
    if(historicalLoadError){
      historicalLoadError.hidden=!legacyResult.loadError;
      historicalLoadError.textContent=legacyResult.loadError?
        "Historical sources could not be loaded. Refresh to retry or find an earlier assessment.":"";
    }
    taskSelect.disabled=busy;
    const requested=previous||pageParams.get("task");
    const preferred=initialAssessmentTask(items,requested,requestedOfferingId);
    if(preferred&&requested!==ALL_TASKS){
      if(requested&&requested!==preferred)pendingStudentDeepLink="";
      taskSelect.value=preferred;
      await loadInbox();
    }else if(items.length){
      pendingStudentDeepLink="";
      taskSelect.value=ALL_TASKS;await loadAllAssessmentQueue();
    }
  }
  async function historicalManualOptions(task,rows){
    const ids=[...new Set(rows.filter(row=>row.officialPersonId&&!row.gradeStatus).map(row=>row.officialPersonId))];
    if(!task.legacyCompatibility||task.submissionSource!=="github"||!task.legacyOfferingId||!ids.length)return new Map();
    const result=await scoped(classRecordApi,"historical_manual_score_options",{
      offeringId:task.legacyOfferingId,taskId:task.legacyAssessmentId,personIds:ids
    });
    return new Map((result.rows||[]).map(row=>[row.personId,row]));
  }
  function openManualScore(row,option,task,button,card){
    if(busy||dialog.open||!option?.canEnter||card.querySelector("form"))return;
    const form=make("form","w-full flex flex-wrap items-end gap-2 rounded-lg border border-indigo-200 p-3");
    const label=make("label","text-xs font-bold text-slate-700","Awarded points / "+option.maxPoints);
    const input=make("input","block w-32 mt-1 rounded border border-slate-300 p-2");
    input.type="number";input.inputMode="decimal";input.min="0";input.max=String(option.maxPoints);input.step="any";input.required=true;
    if(option.score!==null)input.value=String(option.score);
    label.append(input);
    const save=make("button","rounded bg-indigo-700 text-white px-4 py-2 font-bold text-sm","Save score");save.type="submit";
    const cancel=make("button","rounded border border-slate-300 px-3 py-2 text-sm","Cancel");cancel.type="button";
    const note=make("p","w-full text-xs text-slate-600","Records your evaluated score in the linked Class Record. No submission is created; a recovered original grade takes precedence.");
    const message=make("p","w-full text-xs text-rose-700");message.setAttribute("role","status");
    form.append(label,save,cancel,note,message);card.append(form);button.disabled=true;input.focus();
    cancel.addEventListener("click",()=>{form.remove();button.disabled=false;});
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      if(busy||currentTask?.taskId!==task.taskId||!form.reportValidity())return;
      const score=input.valueAsNumber;
      if(!Number.isFinite(score)||score<0||score>option.maxPoints)return;
      setBusy(true);save.disabled=cancel.disabled=input.disabled=true;
      try{
        await scoped(classRecordApi,"save_historical_manual_score",{offeringId:task.legacyOfferingId,
          taskId:task.legacyAssessmentId,personId:row.officialPersonId,score,expectedRevision:option.revision});
        setBusy(false);await loadInbox();
      }catch(error){message.textContent=error?.message||"Score could not be saved.";setBusy(false);}
      finally{save.disabled=cancel.disabled=input.disabled=false;}
    });
  }
  async function loadAllAssessmentQueue(append=false){
    const token=++generation;
    if(!append){clearTaskContext();allTasks=[...tasks.values()];allOffset=0;syncGradebookUrl(null);queueSearch.placeholder="Search learner, class or assessment";}
    const more=document.getElementById("gbV4MoreAssessments");if(more)more.remove();
    const batch=allTasks.slice(allOffset,allOffset+4);
    status.textContent="Loading assessment queue…";
    const load=async task=>{
      try{
        const github=task.submissionSource==="github",historical=task.legacyCompatibility;
        const [result,grades]=historical?[await scoped(migrationApi,github?"legacy_github_inbox":"legacy_review_inbox",{
          legacyAssessmentId:task.legacyAssessmentId,...(task.legacyOfferingId?{legacyOfferingId:task.legacyOfferingId}:{})}),null]:await Promise.all([
          scoped(sourceApi(task.submissionSource,{studio:submissionApi,general:generalSubmissionApi,github:githubEvidenceApi}),"inbox",{taskId:task.taskId}),
          scoped(gradeApi,"list_task_results",{taskId:task.taskId})]);
        const map=new Map((grades?.results||[]).map(row=>[row.studentUid,row]));
        const rows=(github?result.evidence:result.submissions)||[];
        const manual=await historicalManualOptions(task,rows).catch(()=>new Map());
        for(const row of rows){const option=manual.get(row.officialPersonId);if(option?.score!==null&&option?.score!==undefined)row.historicalManual=true;}
        return {task,rows,map};
      }catch(error){return {task,error:error?.message||"Unavailable"};}
    };
    for(let i=0;i<batch.length;i+=2){
      const results=await Promise.all(batch.slice(i,i+2).map(load));
      if(token!==generation||taskSelect.value!==ALL_TASKS)return;
      for(const {task,rows,map,error} of results){
        const group=make("section","rounded-lg border border-slate-200 p-2 space-y-1");
        const heading=make("div","flex flex-wrap items-center justify-between gap-2");
        heading.append(make("h3","font-bold text-sm break-words",(task.legacyCompatibility?"Historical · ":"")+task.title+" · "+assessmentClassLabel(task)));
        const open=make("button","text-xs font-bold text-indigo-700 underline","Open assessment");open.type="button";
        open.addEventListener("click",()=>{if(busy)return;taskSelect.value=task.taskId;pendingStudentDeepLink="";void loadInbox();});
        const actions=make("div","flex flex-wrap items-center gap-3");actions.append(open);
        if(task.submissionSource==="github"&&!error){const bulk=make("button","rounded border border-indigo-300 px-3 py-2 text-xs font-bold text-indigo-800","Bulk evaluation");bulk.type="button";bulk.addEventListener("click",()=>{if(busy)return;taskSelect.value=task.taskId;pendingStudentDeepLink="";void loadInbox({openBulk:true});});actions.append(bulk);}
        heading.append(actions);group.append(heading);
        if(error)group.append(make("p","text-xs text-amber-800",error));
        else if(!rows.length)group.append(make("p","text-xs text-slate-500","No recorded submissions"));
        else for(const row of rows){
          const grade=map.get(row.studentUid)||row,gradeStatus=grade.status==="published"||grade.gradeStatus==="published"||row.historicalManual?"published":grade.status==="draft"||grade.gradeStatus==="draft"?"draft":"ungraded";
          const attention=!!(row.rosterOnly||row.gradeException||row.evidenceException||row.gradeOnly||grade.reviewSuggested||Number(grade.pending||0));
          const card=make("button","w-full rounded border border-slate-200 px-2 py-2 text-left flex flex-wrap justify-between gap-1 text-xs");card.type="button";
          card.append(make("span","font-semibold break-words",row.studentName||"Learner"),make("span","text-slate-600",row.historicalManual?"Manual score recorded":gradeStatus==="published"?"Published":gradeStatus==="draft"?"Draft":"Ungraded"));
          if(attention)card.append(make("span","text-amber-800","Review suggested"));
          card.addEventListener("click",()=>{if(busy)return;taskSelect.value=task.taskId;pendingStudentDeepLink=row.rosterOnly?"":row.studentUid||"";void loadInbox();});
          group.append(card);queueRows.push({card,row,reviewable:false,gradeStatus,attention,search:[row.studentName,row.section,task.title,task.subject,assessmentClassLabel(task)].join(" ").toLocaleLowerCase()});
        }
        inbox.append(group);
      }
    }
    if(token!==generation)return;
    allOffset+=batch.length;queueTools.hidden=false;filterQueue();
    status.textContent=allOffset+" / "+allTasks.length+" assessments loaded";
    if(allOffset<allTasks.length){const button=make("button","rounded-lg border border-indigo-300 px-3 py-2 text-sm font-bold text-indigo-800","Load more assessments");button.id="gbV4MoreAssessments";button.type="button";button.addEventListener("click",()=>{button.disabled=true;void loadAllAssessmentQueue(true);});inbox.append(button);}
  }
  async function loadInbox({openBulk=false}={}){
    clearReflection();
    clearChoiceSummary();objectivePublication=null;
    if(taskSelect.value===ALL_TASKS){choiceCandidates=[];choiceBulk.hidden=true;choiceBulk.disabled=true;await loadAllAssessmentQueue();return;}
    queueSearch.placeholder="Search learner or section";
    const token=++generation;
    const task=tasks.get(taskSelect.value);
    if(currentTask?.taskId!==task?.taskId)resetQueue();else{queueRows=[];reviewRows=[];queueTools.hidden=true;}
    syncGradebookUrl(task||null);
    currentTask=task||null;currentClassRecordStatus=null;inbox.replaceChildren();renderClassRecordHandoff();
    choiceCandidates=[];choiceBulk.hidden=true;choiceBulk.disabled=true;
    if(bulkPublish){bulkPublish.dataset.ready="false";bulkPublish.disabled=true;bulkPublish.textContent="Publish all drafts (0)";}
    if(!task){bulkEvaluator?.reset();status.textContent="Choose an assessment to load submissions.";return;}
    status.textContent="Loading frozen "+sourceLabel(task.submissionSource).toLowerCase()+" submissions…";
    try{
      const historicalStudio=task.legacyCompatibility&&task.submissionSource==="studio";
      const historicalGithub=task.legacyCompatibility&&task.submissionSource==="github";
      const historical=historicalStudio||historicalGithub;
      const evidenceApi=sourceApi(task.submissionSource,{
        studio:submissionApi,general:generalSubmissionApi,github:githubEvidenceApi
      });
      let result,resultData=null,classRecordStatus={status:"unavailable"};
      if(historical){
        result=await scoped(migrationApi,historicalStudio?"legacy_review_inbox":"legacy_github_inbox",{
          legacyAssessmentId:task.legacyAssessmentId,
          ...(task.legacyOfferingId?{legacyOfferingId:task.legacyOfferingId}:{})
        });
        if(token!==generation)return;
        currentTask={...task,...result.task};
      }else{
        [result,resultData,classRecordStatus]=await Promise.all([
          scoped(evidenceApi,"inbox",{taskId:task.taskId}),
          scoped(gradeApi,"list_task_results",{taskId:task.taskId}),
          scoped(classRecordApi,"assessment_link_status",{offeringId:task.offeringId,taskId:task.taskId})
            .catch(error=>({status:"unavailable",error:error?.message||"Class Record status unavailable"}))
        ]);
        if(token!==generation)return;
      }
      if(token!==generation)return;
      currentClassRecordStatus=classRecordStatus;renderClassRecordHandoff();
      let rows=task.submissionSource==="github"?(result.evidence||[]):(result.submissions||[]);
      let manualOptions=new Map(),manualLoadError="";
      if(historicalGithub){try{manualOptions=await historicalManualOptions(currentTask,rows);}catch(error){manualLoadError=error?.message||"Manual score availability could not be loaded.";}}
      if(token!==generation)return;
      if(view==="results"&&!task.legacyCompatibility&&!picker.scope.current?.platformOverride&&picker.scope.current?.uid===auth.currentUser?.uid&&auth.currentUser){
        try{
          const summary=summarizeAssessmentReflection({taskId:task.taskId,source:task.submissionSource,submissionReceipt:result,gradeReceipt:resultData});
          const reflectionPanel=renderAssessmentReflection(document,summary),reflectionLease=picker.scope.lease();
          inbox.append(reflectionPanel);
          reflectionNarrative=mountReflectionNarrative({doc:document,panel:reflectionPanel,summary,isCurrent:()=>{
            try{return !busy&&!dialog.open&&token===generation&&currentTask?.taskId===task.taskId&&
              taskSelect.value===task.taskId&&picker.scope.current?.uid===auth.currentUser?.uid&&
              picker.scope.current?.platformOverride!==true&&picker.scope.assertLease(reflectionLease)===true;}
            catch{return false;}
          }});
        }catch{
          inbox.append(make("p","rounded border border-amber-200 p-2 text-xs","Reflective report preview unavailable: reconcile the assessment result and submission records first."));
        }
      }
      const gradeMap=new Map(historical?
        rows.filter(item=>item.gradeStatus).map(item=>[item.studentUid,{
          studentUid:item.studentUid,status:item.gradeStatus,awarded:item.awarded,
          total:item.maxScore??currentTask.rubric.reduce((sum,part)=>sum+Number(part.points),0),pending:Number(item.pending||0),revision:item.gradeRevision||0,reviewSuggested:item.reviewSuggested===true
        }]):
        (resultData.results||[]).map(item=>[item.studentUid,item]));
      for(const row of rows){const option=manualOptions.get(row.officialPersonId);if(option?.score!==null&&option?.score!==undefined&&!gradeMap.has(row.studentUid))gradeMap.set(row.studentUid,{studentUid:row.studentUid,status:"published",awarded:option.score,total:option.maxPoints,historicalManual:true});}
      if(view==="results")rows=[...rows].sort((a,b)=>{
        const rank=value=>value==="published"?0:value==="draft"?1:2;
        return rank(gradeMap.get(a.studentUid)?.status)-rank(gradeMap.get(b.studentUid)?.status)||
          String(a.studentName||"").localeCompare(String(b.studentName||""));
      });
      choiceCandidates=objectiveSource(currentTask.submissionSource)&&!historical?
        rows.filter(row=>["submitted","reviewed"].includes(row.status)&&Number.isInteger(row.version)&&!gradeMap.has(row.studentUid))
          .map(row=>({studentUid:row.studentUid,submissionVersion:row.version})):[];
      updateChoiceBulkControls(objectiveSource(currentTask.submissionSource));
      const published=[...gradeMap.values()].filter(item=>item.status==="published").length;
      const draftRows=[...gradeMap.values()].filter(item=>item.status==="draft");
      const drafts=draftRows.length;
      const individualCheckpointIds=new Set(rows.filter(row=>row.rosterOnly||row.activityOnly||row.gradeOnly||row.gradeException||row.evidenceException||(historicalGithub&&!row.hasSubmission&&!row.checkpointGradeable&&!row.recoveredDraftPublishable)).map(row=>row.studentUid));
      const eligibleDrafts=draftRows.filter(item=>!individualCheckpointIds.has(item.studentUid)&&typeof item.awarded==="number"&&Number.isFinite(item.awarded)&&item.awarded>=0&&Number(item.pending||0)===0);
      const objective=objectiveSource(currentTask.submissionSource)&&!historical;
      const revisionCapable=!objective||resultData?.bulkPublicationRevisionVersion===1;
      if(objective&&revisionCapable&&eligibleDrafts.every(item=>typeof item.gradeId==="string"&&Number.isInteger(item.revision)&&item.revision>0)){
        objectivePublication={taskId:currentTask.taskId,lease:picker.scope.lease(),expectedGradeRevisions:eligibleDrafts.map(item=>({gradeId:item.gradeId,revision:item.revision}))};
      }
      const publishableDrafts=objective?(objectivePublication?.expectedGradeRevisions.length||0):eligibleDrafts.length;
      const zeroDrafts=draftRows.filter(item=>Number(item.awarded)===0).length;
      if(bulkPublish){
        const releaseReady=choiceReleaseReady(currentTask);
        bulkPublish.dataset.ready=publishableDrafts&&releaseReady?"true":"false";
        bulkPublish.disabled=busy||!publishableDrafts||!releaseReady;
        bulkPublish.textContent="Publish all drafts ("+publishableDrafts+")";
        bulkPublish.title=!revisionCapable?"Refresh after the compatible grade publication service is deployed.":!releaseReady?"Close this assessment or wait until its submission window ends before publishing results.":zeroDrafts?zeroDrafts+" zero-score draft(s) — review suggested; complete valid zeros may be published.":"Publish every complete valid draft.";
      }
      if(objectiveSource(currentTask.submissionSource)){
        void loadChoiceSummary(currentTask,token);
        bulkEvaluator?.reset();document.getElementById("gbV4BulkPanel").hidden=true;
      }else bulkEvaluator?.onInbox({
        task:currentTask,rows,gradeMap,
        schoolId:picker.scope.current?.schoolId||picker.scope.lease().schoolId
      });
      renderRecovery();
      if(openBulk){const details=document.getElementById("gbV4BulkDetails");if(details){details.open=true;details.scrollIntoView({block:"nearest"});details.querySelector("summary")?.focus({preventScroll:true});}}
      if(historicalGithub&&result.coverage){
        const c=result.coverage,notice=make("details","rounded-lg border border-violet-200 bg-violet-50 p-2 text-xs text-violet-950");
        notice.append(make("summary","cursor-pointer font-bold","Historical sources · "+c.gradeCount+" grades · "+(c.originalReceiptCount||0)+" earlier receipts"),
          make("p","mt-1",c.evidenceCount+" evidence records · "+(c.activityGradeCount||0)+" activity scores · "+c.gradeOnly+" grade-only · "+(c.evidenceExceptions||0)+" evidence issues · "+(c.gradeExceptions||0)+" grade conflicts"));
        if(c.roster)notice.append(make("p","mt-1 font-semibold",c.roster.officialCount+" official students · "+c.roster.matchedCount+" matched · "+c.roster.missingCount+" without matched records · "+c.roster.unmatchedHistoricalCount+" historical rows not matched to current roster"),make("p","mt-1",c.roster.unresolvedCount+" unresolved identities · "+c.roster.outsideCustodyCount+" outside verified historical custody"));
        if(currentTask.historicalRubricMode==="scalar_manual")notice.append(make("p","mt-1","Original rubric unavailable — manual total only."));
        inbox.append(notice);
      }
      if(historicalStudio){
        const notice=make("details","rounded-lg border border-violet-200 bg-violet-50 p-2 text-xs");
        notice.append(make("summary","cursor-pointer font-bold text-violet-950","Historical Studio · migration tools"));
        const button=make("button",
          "mt-3 rounded-lg border border-violet-300 px-3 py-2 font-bold text-violet-950 focus-visible:outline-2",
          "Check migration readiness");
        button.type="button";
        const output=make("p","mt-2 text-xs text-violet-900");
        output.setAttribute("role","status");output.setAttribute("aria-live","polite");
        button.addEventListener("click",()=>void (async()=>{
          button.disabled=true;output.textContent="Verifying original student identities, class placements, and submitted source…";
          try{
            const result=await scoped(migrationApi,"preview_evidence_migration",{
              legacyAssessmentId:task.legacyAssessmentId
            });
            const counts=result.checked+" historical submission(s) checked · "+
              result.identityAndClassMatched+" identity/class match(es) · "+
              result.needsAttention+" need confirmed historical term and/or record mapping.";
            const issues=new Map();
            for(const row of result.rows||[])
              for(const reason of row.blockers||[])
                issues.set(reason,(issues.get(reason)||0)+1);
            output.textContent=counts+" "+
              ([...issues].map(([reason,count])=>count+" "+reason.replaceAll("_"," ")).join("; ")||
              "No blocking identity issues found.")+
              " This is a read-only preview; no historical record is modified.";
          }catch(error){
            output.textContent=error?.message||"Migration readiness could not be verified.";
          }finally{button.disabled=false;}
        })());
        notice.append(button,output);inbox.append(notice);
      }
      status.textContent=rows.length?
        (historical?"Historical "+(historicalStudio?"Studio":"GitHub")+" evidence · ":"")+
          (historicalGithub?rows.filter(row=>row.hasSubmission||row.receiptOnly).length+" submitted · "+
            rows.filter(row=>!row.rosterOnly&&!row.hasSubmission&&!row.receiptOnly).length+" no receipt · "+(result.coverage?.roster?result.coverage.roster.missingCount+" roster only · ":""):
            rows.length+" submitted · ")+
          published+" published · "+drafts+" draft"+(drafts===1?"":"s")+".":
        "No student evidence yet for this assessment.";
      if(manualLoadError)inbox.append(make("p","text-xs text-amber-800",manualLoadError+" Refresh to retry manual score availability."));
      if(!rows.length){
        const blank=make("div","rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600",
          historicalGithub?
            "No historical GitHub evidence receipts were found for this assessment. Older repository-only or unsubmitted work has not been inferred or converted into a V4 grade.":
            "Students will appear here after a verified assessment evidence version is submitted.");
        // No force-gather action: the learner must submit selected commits.
        inbox.append(blank);
        return;
      }
      let deepLinkRow=null;
      for(const row of rows){
        const grade=gradeMap.get(row.studentUid)||null;
        const card=make("article","rounded-lg border border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2");
        const details=make("div","min-w-0");
        details.append(
          make("h3","font-extrabold text-slate-900",row.studentName||"Student"),
          make("p","text-xs text-slate-500 mt-1",
            (row.rosterOnly?"Official roster · "+({identity_unresolved:"Historical identity unresolved",outside_custody:"Historical access not verified",no_matching_record:"No matched original record"}[row.rosterStatus]||"Original record unavailable"):row.gradeException?"Original grade requires reconciliation":row.activityOnly?"Original activity grade":row.receiptOnly?"Original submitted checkpoint":row.evidenceException?"Original evidence requires reconciliation":row.gradeOnly?"Original historical grade (no matching submission receipt)":
              "Version "+row.version+" · "+
              (historicalGithub&&row.manualCheckpointGradeable?"teacher-reviewed checkpoint · no submission receipt":historicalGithub&&row.hasSubmission===false?"no student submission (teacher discovery only)":row.status)+
              " · "+(row.updatedAt?new Date(row.updatedAt).toLocaleString():"recently")))
        );
        const resultLine=grade?
          (grade.historicalManual?"Manual Class Record score":grade.status==="published"?"Published result":"Draft")+" · "+grade.awarded+" / "+grade.total+
            (grade.pending?" · "+grade.pending+" pending":"")+(grade.status==="draft"&&grade.reviewSuggested?" · Review suggested":""):
          (row.rosterOnly?"No matched grade · not a zero":row.gradeException?"Grade conflict · excluded from evaluation":row.receiptOnly?"Submitted checkpoint · inspect original source":row.evidenceException?"Incompatible original evidence · excluded from evaluation":
          historicalGithub&&row.recoveredContributionGradeable?"Approved recovered contributions · bulk AI available":historicalGithub&&row.manualCheckpointGradeable?"Manual grading available · excluded from bulk":historicalGithub&&row.hasSubmission===false?
            "No student submission · excluded from evaluation":"Needs grading");
        details.append(make("p","text-xs font-bold mt-1 "+(grade?.status==="published"?"text-emerald-700":grade?"text-amber-700":"text-slate-600"),resultLine));
        const button=make("button","rounded-lg bg-indigo-700 text-white font-bold px-4 py-2.5 text-sm",
          view==="results"?(grade?"Open result":"Grade response"):
            task.submissionSource==="github"?"Review submitted commits":"Review response");
        button.type="button";
        if(row.checkpointGradeable||row.manualCheckpointGradeable)button.textContent="Review checkpoint";
        if(row.activityEditable)button.textContent="Edit score";
        if(row.gradeHistoryOnly)button.textContent="View grade history";
        if((row.gradeOnly&&!row.gradeHistoryOnly)||row.gradeException||(!row.activityEditable&&!row.gradeHistoryOnly&&(row.evidenceException||(row.receiptOnly&&!row.checkpointGradeable)||row.activityOnly))){
          button.textContent=row.gradeException?"Reconcile original grade":row.activityOnly?"Activity score — read only":row.receiptOnly?"Checkpoint receipt — read only":row.evidenceException?"Evidence unavailable — read only":"Original score — read only";
          button.disabled=true;button.title="No matching frozen student submission. The saved original score is preserved but cannot be edited through evidence review.";
          button.classList.add("opacity-60","cursor-not-allowed");
        }
        const manualOption=manualOptions.get(row.officialPersonId);
        // Receipt-less evidence can be inspected, but its original grade
        // writer may reject saving. The independent Class Record score is
        // available regardless of checkpoint approval when server-eligible.
        const useManual=manualOption?.canEnter&&(row.rosterOnly||!row.gradeStatus&&row.hasSubmission===false&&!row.receiptOnly&&!row.activityEditable&&!row.gradeException&&!row.evidenceException);
        if(row.rosterOnly&&!useManual){button.disabled=true;button.textContent="Manual score unavailable";button.title=manualOption?.diagnostic?"Class Record: "+manualOption.diagnostic:"Manual score availability could not be verified. Refresh the linked Class Record.";button.classList.add("opacity-60","cursor-not-allowed");}
        if(useManual&&!grade)details.append(make("p","text-xs font-bold text-indigo-700 mt-1","Manual score available"));
        if(useManual){button.disabled=false;button.textContent=manualOption.score===null?"Enter manual score":"Edit manual score";button.classList.remove("opacity-60","cursor-not-allowed");button.title="";}
        if(useManual&&!row.rosterOnly&&row.evidenceId){
          const inspect=make("button","text-xs font-bold text-indigo-700 underline","Inspect evidence");inspect.type="button";
          inspect.addEventListener("click",()=>void openReview({...row,recordId:row.evidenceId}));details.append(inspect);
        }
        const normalized=task.submissionSource==="github"?
          {...row,recordId:row.evidenceId}:{...row,recordId:row.submissionId};
        if(!button.disabled&&!useManual&&pendingStudentDeepLink&&row.studentUid===pendingStudentDeepLink)deepLinkRow=normalized;
        button.addEventListener("click",()=>useManual?openManualScore(row,manualOption,currentTask,button,card):void openReview(normalized));
        if(row.originalReceipts?.length){
          const receipts=make("details","mt-2 text-xs text-slate-700");
          receipts.append(make("summary","cursor-pointer font-bold",row.originalReceiptCount+" earlier submission receipt(s)"));
          for(const receipt of row.originalReceipts){
            const line=make("p","mt-2");
            const link=make("a","font-bold text-indigo-700 underline","Inspect checkpoint "+receipt.checkpointSha.slice(0,12));
            link.href=receipt.repository+"/tree/"+receipt.checkpointSha+
              (receipt.sourcePath?"/"+receipt.sourcePath.split("/").map(encodeURIComponent).join("/"):"");
            link.target="_blank";link.rel="noopener noreferrer";
            line.append(link,document.createTextNode(" · "+new Date(receipt.submittedAt).toLocaleString()));receipts.append(line);
          }
          details.append(receipts);
        }
        card.append(details,button);inbox.append(card);
        queueRows.push({card,row:normalized,reviewable:!button.disabled&&!useManual,gradeStatus:grade?.status||"ungraded",attention:!!(row.rosterOnly||row.gradeException||row.evidenceException||row.gradeOnly||row.activityOnly||(row.receiptOnly&&!row.checkpointGradeable)||grade?.reviewSuggested||grade?.pending),search:[row.studentName,row.section,row.studentUid].join(" ").toLocaleLowerCase()});
      }
      queueTools.hidden=false;filterQueue();
      if(deepLinkRow&&!dialog.open){
        const linked=queueRows.find(item=>item.row.studentUid===deepLinkRow.studentUid);
        if(linked?.card.hidden){queueSearch.value="";queueFilter.value="all";filterQueue();}
        pendingStudentDeepLink="";
        await openReview(deepLinkRow);
      }
    }catch(error){
      if(token!==generation)return;
      bulkEvaluator?.reset();clearRecovery();
      status.textContent=error?.message||"Submission inbox is unavailable.";
      if(task?.legacyCompatibility&&task.submissionSource==="github"&&
         /Import this original assessment blueprint/i.test(error?.message||"")){
        const help=make("div","rounded-xl border border-sky-200 bg-sky-50 p-4");
        help.append(make("p","text-sm font-semibold text-sky-950",
          "This original repository assessment needs its school-scoped review reference prepared once. No student evidence or grades will be copied."));
        const prepare=make("button",
          "mt-3 rounded-lg bg-sky-800 text-white font-bold px-3 py-2 text-sm",
          "Prepare this historical assessment for V4");
        prepare.type="button";
        const note=make("p","mt-2 text-xs text-sky-900");
        prepare.addEventListener("click",()=>void (async()=>{
          prepare.disabled=true;
          note.textContent="Importing original assessment blueprint only…";
          try{
            await scoped(migrationApi,"import_legacy",{legacyAssessmentId:task.legacyAssessmentId});
            await loadInbox();
          }catch(e){
            note.textContent=e?.message||"Could not prepare the original review. No submissions or grades were changed.";
            prepare.disabled=false;
          }
        })());
        help.append(prepare,note);inbox.append(help);
        return;
      }
      if(task?.legacyCompatibility){
        const help=make("div","rounded-xl border border-amber-200 bg-amber-50 p-4");
        help.append(make("p","text-sm text-amber-950",
          "Historical submissions could not be loaded in V4. Original student evidence and grades remain unchanged; use the original review only for recovery."));
        const link=make("a","mt-2 inline-flex rounded-lg border border-amber-500 px-3 py-2 text-sm font-bold text-amber-950",
          task.submissionSource==="studio"?"Open original Studio submissions":"Open original Repository Review");
        link.href=(task.submissionSource==="studio"?"studio-submissions.html":"repofetch.html")+
          "?assessment="+encodeURIComponent(task.legacyAssessmentId);
        help.append(link);inbox.append(help);
      }
    }
  }
  function renderFile(){
    if(!currentSnapshot)return;
    const select=document.getElementById("gbV4File");
    const file=currentSnapshot.files.find(item=>item.path===select.value)||currentSnapshot.files[0];
    document.getElementById("gbV4Code").textContent=file?.content||"";
  }
  function renderGithubEvidence(snapshot,commitMap=null){
    const host=document.getElementById("gbV4GithubCommits");host.replaceChildren();
    const repo=snapshot?.repository?.fullName||"";
    const commitSummary=document.getElementById("gbV4GithubCommitSummary");
    if(commitSummary)commitSummary.textContent="Show commits ("+
      (snapshot?.selectedCommitShas?.length||0)+")";
    const commitDetails=document.getElementById("gbV4GithubCommitDetails");
    if(commitDetails)commitDetails.open=false;
    document.getElementById("gbV4GithubMeta").textContent=
      (repo||"Repository unavailable")+" · checkpoint "+String(snapshot?.checkpointSha||"").slice(0,12)+
      " · "+(snapshot?.selectedCommitShas?.length||0)+" selected commit(s)";
    const link=document.getElementById("gbV4GithubRepoLink");
    link.href=snapshot?.repository?.url||("https://github.com/"+repo);
    link.textContent=snapshot?.checkpointOnly?"Open submitted checkpoint ↗":"Open repository ↗";
    if(snapshot?.checkpointOnly){
      link.href=snapshot.repository.url+"/tree/"+snapshot.checkpointSha+(snapshot.sourcePath?"/"+snapshot.sourcePath.split("/").map(encodeURIComponent).join("/"):"");
      document.getElementById("gbV4GithubMeta").textContent=repo+" · original checkpoint "+snapshot.checkpointSha.slice(0,12)+(snapshot.sourcePath?" · "+snapshot.sourcePath:"");
      if(commitDetails)commitDetails.hidden=true;
      document.getElementById("gbV4GithubVerify").hidden=true;
    }else if(commitDetails)commitDetails.hidden=false;
    for(const sha of snapshot?.selectedCommitShas||[]){
      const commit=commitMap?.get(sha)||null;
      const row=make("div","rounded-lg border border-slate-200 bg-white p-3");
      const top=make("div","flex flex-wrap items-center justify-between gap-2");
      top.append(make("span","font-mono text-xs font-bold text-indigo-800",sha.slice(0,12)));
      const github=make("a","text-xs font-bold text-indigo-700 underline","Inspect diff ↗");
      github.href="https://github.com/"+repo+"/commit/"+sha;github.target="_blank";github.rel="noopener noreferrer";
      top.append(github);row.append(top);
      if(commit){
        row.append(make("p","text-sm font-bold text-slate-900 mt-2",
          String(commit.commit?.message||"No commit message").split("\n")[0].slice(0,180)));
        const author=commit.commit?.author||{};
        const attribution=classifyCommitAttribution(snapshot.linkedGithubId,commit.author);
        row.append(make("p","text-xs font-bold "+(attribution==="linked_account_differs"?"text-amber-800":"text-slate-500"),
          ({linked_account_match:"Linked account matches",linked_account_differs:"Different GitHub account · review suggested",unknown:"Attribution unknown"})[attribution]));
        row.append(make("p","text-xs text-slate-500 mt-1",
          (author.name||"Unknown Git author")+" · "+(author.date?new Date(author.date).toLocaleString():"Date unavailable")));
      }
      host.append(row);
    }
    document.getElementById("gbV4GithubVerifyStatus").textContent=
      snapshot?.manualCheckpointGradeable?"Teacher-reviewed historical checkpoint. No student submission receipt; manual grading only.":snapshot?.hasSubmission===false?
      "Historical teacher discovery only: no eligible frozen evidence for grading.":
      "Student-submitted commit evidence is checked automatically against the frozen checkpoint during evaluation. Git metadata alone does not establish authorship.";

    githubVerification=null;
  }
  function renderGeneralEvidence(snapshot){
    const isLink=currentTask?.submissionSource==="link",isChoice=objectiveSource(currentTask?.submissionSource);
    const payload=snapshot?.payload||{};
    document.getElementById("gbV4GeneralHeading").textContent=currentTask?.submissionSource==="matching"?"Frozen matching answers · original teacher order":currentTask?.submissionSource==="identification"?"Frozen identification answers":currentTask?.submissionSource==="multiple_answer"?"Frozen multiple-answer selections · original teacher order":isChoice?"Frozen multiple-choice answers · original teacher order":isLink?"Frozen submission link":"Frozen written response";
    document.getElementById("gbV4GeneralMeta").textContent=
      "Version "+(snapshot?.version||"—")+" · "+(snapshot?.status||"submitted");
    const link=document.getElementById("gbV4GeneralLink");
    link.classList.toggle("hidden",!isLink);
    if(isLink)link.href=payload.url||"#";
    const body=document.getElementById("gbV4GeneralBody");
    body.textContent=isLink?(payload.url||"No submitted URL."):(payload.response||"No written response.");
    if(currentTask?.submissionSource==="identification"){
      body.replaceChildren();const selected=new Map((payload.answers||[]).map(answer=>[answer.questionId,answer.text]));
      for(const [index,question] of (currentTask.identificationQuestions||[]).entries()){
        const section=make("div","rounded-lg border border-slate-200 p-3 mb-2");const prompt=make("div","font-bold break-words",(index+1)+". ");renderAssessmentContent(prompt,question.prompt,question);const text=selected.get(question.id);section.append(prompt,make("p","mt-1 text-sm whitespace-pre-wrap break-words",text===undefined||!text.trim()?"Unanswered":text));body.append(section);
      }
    }else if(currentTask?.submissionSource==="matching"){
      body.replaceChildren();
      const selected=new Map((payload.answers||[]).map(answer=>[answer.questionId,answer.optionId]));
      const groups=currentTask.matchingGroups||[];
      if(!groups.length)body.append(make("p","text-sm text-amber-900","Frozen matching prompts are unavailable. Refresh before reviewing."));
      for(const [index,group] of groups.entries()){
        const section=make("section","rounded-lg border border-slate-200 p-3 mb-2 space-y-2 whitespace-normal min-w-0");
        section.append(make("h3","font-bold break-words","Group "+(index+1)+" · "+group.prompt));
        for(const [i,pair] of group.pairs.entries()){
          const optionId=selected.get(pair.id),option=group.options.find(o=>o.id===optionId);
          const row=make("div","border-t border-slate-100 pt-2 min-w-0");
          row.append(make("p","font-semibold text-sm break-words",(i+1)+". "+pair.prompt+" · "+pair.points+" pts"),make("p","text-sm break-words",option?"Selected: "+option.text:optionId?"Unrecognized frozen answer · review evidence":"Unanswered"));
          section.append(row);
        }
        body.append(section);
      }
    }else if(currentTask?.submissionSource==="multiple_answer"){
      body.replaceChildren();
      const questions=currentTask.multipleAnswerQuestions||[],answers=payload.answers;
      if(!Array.isArray(answers)||!questions.length)throw Error("Frozen multiple-answer evidence is unavailable. Refresh before grading.");
      const byId=new Map(questions.map(q=>[q.id,q])),selected=new Map();
      for(const row of answers){
        const question=byId.get(row.questionId);
        if(!question||selected.has(row.questionId)||!Array.isArray(row.optionIds)||new Set(row.optionIds).size!==row.optionIds.length||row.optionIds.some(id=>!question.options.some(o=>o.id===id)))throw Error("Frozen multiple-answer evidence could not be matched to the question set.");
        selected.set(row.questionId,new Set(row.optionIds));
      }
      for(const [index,question] of questions.entries()){
        const section=make("section","rounded-lg border border-slate-200 p-3 mb-2 space-y-2 min-w-0 whitespace-normal");
        section.append(make("h3","text-xs font-bold","Question "+(index+1)+" · "+question.points+" pts"));
        const prompt=make("div","font-semibold break-words");renderAssessmentContent(prompt,question.prompt,question);section.append(prompt);
        const set=selected.get(question.id),options=question.options.filter(o=>set?.has(o.id));
        section.append(make("p","text-xs font-semibold text-slate-600",options.length?options.length+" selected":"Unanswered"));
        for(const option of options){const row=make("div","rounded border border-slate-200 bg-slate-50 p-2 text-sm break-words");renderAssessmentContent(row,option.text,option);section.append(row);}
        body.append(section);
      }
    }else if(isChoice){
      body.replaceChildren();
      const selected=new Map((payload.answers||[]).map(answer=>[answer.questionId,answer.optionId]));
      for(const [index,question] of (currentTask.multipleChoiceQuestions||[]).entries()){
        const answer=question.options.find(option=>option.id===selected.get(question.id));
        const section=make("div","rounded-lg border border-slate-200 p-3 mb-2 whitespace-normal");
        const prompt=make("div","font-bold break-words",(index+1)+". ");renderAssessmentContent(prompt,question.prompt,question);
        const response=make("div","mt-1 text-sm break-words",answer?"Selected: ":"Unanswered");if(answer)renderAssessmentContent(response,answer.text,answer);section.append(prompt,response);
        body.append(section);
      }
    }
    const note=document.getElementById("gbV4GeneralNote");
    const noteText=isLink?String(payload.note||"").trim():"";
    note.classList.toggle("hidden",!noteText);
    note.textContent=noteText?"Student note:\n"+noteText:"";
  }

  async function verifyGithubEvidence(){
    if(busy||currentTask?.submissionSource!=="github"||!currentSnapshot)return;
    const verifyStatus=document.getElementById("gbV4GithubVerifyStatus");
    const verifyButton=document.getElementById("gbV4GithubVerify");
    setBusy(true);verifyButton.disabled=true;verifyStatus.textContent="Checking the frozen checkpoint and selected commit reachability…";
    try{
      const prefs=auth.currentUser?activateConnectionOwner(auth.currentUser.uid):{};
      const client=createGithubEvidenceClient({token:prefs.githubToken||null,maxPages:10,retryCount:1});
      const repo=currentSnapshot.repository.fullName,checkpoint=currentSnapshot.checkpointSha;
      const history=await client.listCommits({repository:repo,ref:checkpoint});
      const map=new Map(history.commits.map(commit=>[String(commit.sha||"").toLowerCase(),commit]));
      const selected=(currentSnapshot.selectedCommitShas||[]).map(value=>String(value).toLowerCase());
      const missing=selected.filter(value=>!map.has(value));
      renderGithubEvidence(currentSnapshot,map);
      if(missing.length){
        verifyStatus.textContent="Evidence check: "+missing.length+
          " selected commit(s) were not found in the loaded checkpoint history. Increase repository access or inspect the evidence manually.";
        githubVerification=null;return;
      }
      githubVerification={verifiedCheckpointSha:checkpoint,verifiedCommitShas:selected};
      verifyStatus.textContent="All "+selected.length+
        " frozen evidence commit(s) are reachable from the selected checkpoint. No approval is needed."
    }catch(error){
      githubVerification=null;
      verifyStatus.textContent=(error?.message||"GitHub verification failed")+
        ". Private repositories require the teacher's account-owned GitHub connection.";
    }finally{verifyButton.disabled=false;setBusy(false);}
  }
  function reviewRubric(){return currentSnapshot?.activityOnly?[{name:"Activity score",points:currentGrade?.total}]:currentTask?.rubric||[];}
  function updateScore(){
    if(!currentTask)return;
    let awarded=0,pending=0,total=0,blank=0;
    document.querySelectorAll("#gbV4Rubric [data-rubric-row]").forEach((row,index)=>{
      const max=Number(reviewRubric()[index]?.points||0);
      total+=max;
      const value=row.querySelector("[data-awarded]").value;if(value.trim()==="")blank++;
      awarded+=Number(value||0);
      pending+=Number(row.querySelector("[data-pending]").value||0);
    });
    document.getElementById("gbV4ScoreSummary").textContent=
      awarded+" / "+total+(pending?" · "+pending+" pending":"")+(blank?" · "+blank+" unscored":"");
  }
  function renderRubric(grade){
    let host=document.getElementById("gbV4Rubric");host.replaceChildren();
    const prior=Array.isArray(grade?.criteria)?grade.criteria:[];
    if(currentSnapshot?.gradeHistoryOnly){host.append(make("p","font-bold text-lg",String(grade.awarded)+" / "+grade.total));for(const item of prior)host.append(make("p","text-sm",item.name+" · "+item.awardedPoints+" / "+item.maximum));document.getElementById("gbV4Feedback").value=grade.feedback||"";document.getElementById("gbV4ScoreSummary").textContent=grade.status==="published"?"Published":"Draft";return;}
    if(currentTask?.legacyCompatibility&&grade?.status==="published"&&
       grade?.gradeSchema==="legacy_scalar_v1"&&currentTask.submissionSource!=="github"){
      host.append(make("p","rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950",
        "Original published historical grade: "+grade.awarded+" / "+grade.total+
        ". The original record did not store a criterion-by-criterion breakdown. Empty rubric rows are deliberately not presented as zero scores."));
      document.getElementById("gbV4Feedback").value=grade.feedback||"";
      document.getElementById("gbV4ScoreSummary").textContent=
        "Historical published "+grade.awarded+" / "+grade.total;
      return;
    }
    if(currentTask?.historicalRubricMode==="scalar_manual"&&!currentSnapshot?.activityOnly){
      host.append(make("p","text-sm text-slate-600 mb-2","Original rubric unavailable. Review the submission and enter the total score manually."));
    }else if(currentTask?.legacyCompatibility&&grade?.gradeSchema==="legacy_scalar_v1"){
      host.append(make("p","rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950",
        "Original "+(grade.status==="published"?"published grade":"draft")+": "+grade.awarded+" / "+grade.total+
        ". Its rubric breakdown was not recorded. Enter and review a fresh breakdown before saving any replacement draft."));
    }
    if(objectiveSource(currentTask?.submissionSource)){
      const details=make("details","rounded-lg border border-slate-200 p-3");
      details.append(make("summary","cursor-pointer text-sm font-bold text-slate-800","Item scores ("+reviewRubric().length+") · optional manual review"));
      const rows=make("div","grid gap-2 mt-2");details.append(rows);host.append(details);host=rows;
    }
    reviewRubric().forEach((criterion,index)=>{
      const saved=prior[index]||(currentTask?.historicalRubricMode==="scalar_manual"&&index===0&&grade?{awardedPoints:grade.awarded,pendingPoints:grade.pending||0}:{});
      const row=make("div","rounded-xl border border-slate-200 bg-slate-50 p-3");
      row.dataset.rubricRow=String(index);
      row.append(make("div","font-bold text-slate-900",criterion.name+" · "+criterion.points+" pts"));
      const grid=make("div","grid grid-cols-2 gap-2 mt-1");
      const awardLabel=make("label","text-xs font-bold text-slate-700","Awarded points");
      const awarded=make("input","mt-1 w-full border border-slate-300 rounded-lg p-2");
      awarded.type="number";awarded.min="0";awarded.max=String(criterion.points);awarded.step="0.5";
      awarded.dataset.awarded="1";awarded.value=String(saved.awardedPoints??"");awardLabel.append(awarded);
      const pendingLabel=make("label","text-xs font-bold text-slate-700","Pending points");
      const pending=make("input","mt-1 w-full border border-slate-300 rounded-lg p-2");
      pending.type="number";pending.min="0";pending.max=String(criterion.points);pending.step="0.5";
      pending.dataset.pending="1";pending.value=String(saved.pendingPoints??0);pendingLabel.append(pending);
      grid.append(awardLabel,pendingLabel);row.append(grid);
      if(currentSnapshot?.activityOnly){pendingLabel.hidden=true;grid.classList.remove("grid-cols-2");grid.classList.add("grid-cols-1");}
      const feedbackLabel=make("label","block text-xs font-bold text-slate-700 mt-1","Comment");
      const comment=make("textarea","mt-1 w-full border border-slate-300 rounded-lg p-2");
      comment.rows=1;comment.maxLength=1000;comment.dataset.comment="1";comment.value=saved.comment||"";
      feedbackLabel.append(comment);row.append(feedbackLabel);
      if(currentSnapshot?.activityOnly)feedbackLabel.hidden=true;
      awarded.addEventListener("input",updateScore);pending.addEventListener("input",updateScore);
      host.append(row);
    });
    document.getElementById("gbV4Feedback").value=grade?.feedback||"";
    updateScore();
  }
  async function evaluationSnapshotForCurrent(){
    if(currentTask?.historicalRubricMode==="scalar_manual")throw Error("Original rubric unavailable. Grade this historical response manually.");
    if(currentTask?.submissionSource!=="github"){
      if(currentTask?.submissionSource==="studio"&&currentTask?.personalizedTask?.enabled===true&&
         !(currentSnapshot?.personalizedTask?.variantId&&String(currentSnapshot?.personalizedTask?.prompt||"").trim()))
        throw Error("The assigned personalized scenario is unavailable for this frozen Studio submission. Reload before using AI evaluation.");
      return currentSnapshot;
    }
    const result=await prepareGithubEvaluation({task:currentTask,snapshot:currentSnapshot});
    const inspection=document.getElementById("gbV4GithubAnalysisStatus");
    if(inspection)inspection.textContent=result.checkpointOnly?
      result.analysis.pinnedFileCount+" pinned source files · "+(result.analysis.complete?"complete supported source coverage":"partial source coverage")+" · authorship unknown":
      "Repository inspection: "+result.analysis.inspectedCount+"/"+result.analysis.selectedCount+
      " selected commits · "+result.analysis.substantiveChanges+
      " substantive file changes detected · "+result.analysis.pinnedFileCount+
      " pinned source files loaded."+
      (result.analysis.complete?"":" Coverage is partial; see the evaluator limitations.")+
      " These signals do not independently establish individual authorship."+
      (result.contributionBasis==="historical_approved_contributions"?
         " Individual credit is restricted to the original approved contribution commits.":"");
    return result;
  }
  function applyEvaluationSuggestion(suggestion,label){
    if(busy||!dialog.open||!currentSnapshot)return;
    currentDraftSource=label==="Internal AI"?"internal_ai":label==="External AI"?"external_ai":"teacher";
    const rows=[...document.querySelectorAll("#gbV4Rubric [data-rubric-row]")];
    suggestion.criteria.forEach((criterion,index)=>{
      const row=rows[index];if(!row)return;
      row.querySelector("[data-awarded]").value=String(criterion.awardedPoints);
      row.querySelector("[data-pending]").value=String(criterion.pendingPoints);
      row.querySelector("[data-comment]").value=criterion.comment||"";
    });
    if(suggestion.feedback)document.getElementById("gbV4Feedback").value=suggestion.feedback;
    updateScore();refreshReviewControls();
    document.getElementById("gbV4ExternalStatus").textContent=
      label+" applied to the unsaved grade draft. Review every criterion before saving.";
  }
  function showEvaluationReview(containerId,label,suggestion){
    renderEvaluationReview(document.getElementById(containerId),{
      title:label+" rubric suggestion",sourceLabel:label,suggestion,task:currentTask,
      onApply:value=>applyEvaluationSuggestion(value,label),
      applyLabel:"Apply "+label+" to draft"
    });
  }
  function collectCriteria(){
    return [...document.querySelectorAll("#gbV4Rubric [data-rubric-row]")].map((row,index)=>{
      const rawAward=row.querySelector("[data-awarded]").value;
      if(rawAward.trim()==="")throw Error("Enter the score for criterion "+(index+1)+".");
      const awardedPoints=Number(rawAward);
      const pendingPoints=Number(row.querySelector("[data-pending]").value||0);
      const maximum=Number(reviewRubric()[index].points||0);
      if(!Number.isFinite(awardedPoints)||!Number.isFinite(pendingPoints)||
        awardedPoints<0||pendingPoints<0||awardedPoints+pendingPoints>maximum)
        throw Error("Criterion "+(index+1)+" exceeds its "+maximum+" available points.");
      return {awardedPoints,pendingPoints,comment:row.querySelector("[data-comment]").value.trim()};
    });
  }
  const gradeHistory=document.getElementById("gbV4GradeHistory"),
    historyStatus=document.getElementById("gbV4GradeHistoryStatus"),
    historyEntries=document.getElementById("gbV4GradeHistoryEntries"),
    historyRefresh=document.getElementById("gbV4GradeHistoryRefresh");
  let historyGeneration=0,historyLoaded=false;
  function resetGradeHistory(){
    historyGeneration++;historyLoaded=false;gradeHistory.open=false;
    historyEntries.replaceChildren();historyStatus.textContent="Open to load recorded revisions.";
    historyRefresh.disabled=false;
  }
  function stateLabel(value){
    if(!value)return "No prior record";
    const score=value.awarded==null?"Score not recorded":String(value.awarded)+(value.total==null?"":" / "+value.total);
    return score+(value.status?" · "+(value.status==="published"?"Published":"Draft"):"")+
      (value.pending?" · "+value.pending+" pending":"")+(value.revision!=null?" · Rev "+value.revision:"");
  }
  function appendRevisionState(host,label,value){
    if(!value)return;
    const section=make("div","min-w-0 rounded border border-slate-200 bg-white p-2");
    section.append(make("p","text-xs font-bold text-slate-500",label),
      make("p","text-sm font-semibold break-words",stateLabel(value)));
    if(value.feedback) section.append(make("p","text-xs whitespace-pre-wrap break-words mt-1",value.feedback));
    for(const criterion of value.criteria||[]){
      section.append(make("p","text-xs break-words mt-1",criterion.name+" · "+
        (criterion.awarded??"—")+" / "+(criterion.maximum??"—")+
        (criterion.pending?" · "+criterion.pending+" pending":"")+(criterion.comment?" · "+criterion.comment:"")));
    }
    host.append(section);
  }
  async function loadGradeHistory(){
    if(!dialog.open||!currentTask||!currentRow||!currentSnapshot||reviewNeedsRefresh)return;
    const id=++historyGeneration,task=currentTask,row=currentRow;
    historyRefresh.disabled=true;historyStatus.textContent="Loading revisions…";historyEntries.replaceChildren();
    try{
      const historical=task.legacyCompatibility;
      const result=historical?await scoped(migrationApi,task.submissionSource==="github"?"legacy_github_history":"legacy_review_history",{
        legacyAssessmentId:task.legacyAssessmentId,
        ...(task.legacyOfferingId?{legacyOfferingId:task.legacyOfferingId}:{}),
        ...(task.submissionSource==="github"?{legacyEvidenceId:row.recordId}:{legacySubmissionId:row.recordId})
      }):await scoped(gradeApi,"grade_history",{taskId:task.taskId,studentUid:row.studentUid});
      if(id!==historyGeneration||!dialog.open||currentRow!==row||currentTask?.taskId!==task.taskId)return;
      historyLoaded=true;
      const entries=result.entries||[];
      historyStatus.textContent=result.limitReached?"More than 200 recorded revisions. A paginated view is required.":
        entries.length?entries.length+" recorded revision(s) · newest first":"No recorded revisions found. Existing scores may predate audit logging.";
      for(const entry of entries){
        const card=make("details","rounded-lg border border-slate-200 bg-slate-50 p-2");
        const title=entry.source==="historical"?"Historical revision":
          ({teacher_draft_saved:"Draft saved",grade_corrected:"Grade corrected",grade_published:"Published"}[entry.action]||entry.action.replaceAll("_"," "));
        card.append(make("summary","cursor-pointer text-sm font-bold break-words",title+" · "+
          (entry.at?new Date(entry.at).toLocaleString():"Date unavailable")+" · "+stateLabel(entry.after)));
        const states=make("div","grid sm:grid-cols-2 gap-2 mt-2");
        appendRevisionState(states,"Before",entry.before);appendRevisionState(states,"After",entry.after);
        card.append(states);
        if(entry.evidenceVersion!=null)card.append(make("p","text-xs text-slate-500 mt-2","Evidence revision "+entry.evidenceVersion));
        if(entry.checkpointReceiptId)card.append(make("p","text-xs text-slate-500 break-all","Receipt: "+entry.checkpointReceiptId));
        if(entry.actorUid)card.append(make("p","text-xs text-slate-500 break-all","Recorded by: "+entry.actorUid));
        if(entry.note)card.append(make("p","text-xs text-slate-600 whitespace-pre-wrap break-words mt-1",entry.note));
        historyEntries.append(card);
      }
    }catch(error){
      if(id===historyGeneration){historyLoaded=false;historyStatus.textContent=error?.message||"Grade history unavailable.";}
    }finally{if(id===historyGeneration)historyRefresh.disabled=false;}
  }
  gradeHistory.addEventListener("toggle",()=>{if(gradeHistory.open&&!historyLoaded)void loadGradeHistory();});
  historyRefresh.addEventListener("click",()=>void loadGradeHistory());
  dialog.addEventListener("close",()=>{resetGradeHistory();if(objectiveSource(currentTask?.submissionSource))refreshReviewControls();});
  function formFingerprint(){return gradeFormFingerprint([...document.querySelectorAll("#gbV4Rubric input,#gbV4Rubric textarea,#gbV4Feedback")].map(el=>el.value));}
  function isGradeDirty(){return savedForm!==null&&savedForm!==formFingerprint();}
  function rememberForm(){savedForm=formFingerprint();}
  function mayLeave(){return !isGradeDirty()||confirm("Discard unsaved grade changes?");}
  function refreshQueueNavigation(){const index=reviewRows.findIndex(row=>row.studentUid===currentRow?.studentUid);document.getElementById("gbV4ReviewPosition").textContent=index>=0?(index+1)+" / "+reviewRows.length:"";document.getElementById("gbV4Previous").disabled=busy||index<=0;document.getElementById("gbV4Next").disabled=busy||index<0||index>=reviewRows.length-1;document.getElementById("gbV4NextUngraded").disabled=busy||!nextUngraded();}
  function nextUngraded(){return nextUngradedRow(reviewRows,queueRows,currentRow?.studentUid);}
  async function moveReview(row){if(!row||busy||!mayLeave())return;await openReview(row,true);}
  document.getElementById("gbV4Previous").addEventListener("click",()=>void moveReview(reviewRows[reviewRows.findIndex(row=>row.studentUid===currentRow?.studentUid)-1]));
  document.getElementById("gbV4Next").addEventListener("click",()=>void moveReview(reviewRows[reviewRows.findIndex(row=>row.studentUid===currentRow?.studentUid)+1]));
  document.getElementById("gbV4NextUngraded").addEventListener("click",()=>void moveReview(nextUngraded()));
  document.getElementById("gbV4ReloadReview").addEventListener("click",()=>void moveReview(currentRow));
  window.addEventListener("beforeunload",event=>{if(dialog.open&&isGradeDirty()||bulkEvaluator?.hasUnsaved()){event.preventDefault();event.returnValue="";}});
  dialog.addEventListener("input",event=>{if(event.target.closest("#gbV4Rubric")||event.target.id==="gbV4Feedback")refreshReviewControls();});
  async function openReview(row,replace=false){
    if(busy||!currentTask||(dialog.open&&!replace))return;
    reviewNeedsRefresh=false;savedForm=null;checkpointPackageDigest=null;resetGradeHistory();
    document.getElementById("gbV4ExternalEvaluationPanel").open=false;
    document.getElementById("gbV4CorrectionPanel").open=false;
    document.getElementById("gbV4ConversationPanel").open=false;
    document.getElementById("gbV4RevisionPanel").open=false;
    currentRow=row;currentSnapshot=null;currentGrade=null;currentPrivateConfig=null;currentConversation=null;currentDraftSource="teacher";
    document.getElementById("gbV4ReviewTitle").textContent=row.studentName||"Review student project";
    document.getElementById("gbV4ReviewMeta").textContent=
      currentTask.title+" · "+assessmentClassLabel(currentTask)+" · version "+row.version+" · "+row.status;
    document.getElementById("gbV4ReviewStatus").textContent="Loading frozen evidence, grade draft and learner conversation…";
    document.getElementById("gbV4ConversationBody").value="";
    document.getElementById("gbV4Conversation").replaceChildren(make("p","text-sm text-slate-500","Loading private messages…"));
    document.getElementById("gbV4ConversationStatus").textContent="";
    document.getElementById("gbV4Code").textContent="Loading…";
    document.getElementById("gbV4File").replaceChildren();
    document.getElementById("gbV4Rubric").replaceChildren();
    document.getElementById("gbV4Feedback").value="";
    document.getElementById("gbV4ScoreSummary").textContent="";
    document.getElementById("gbV4GithubCommits").replaceChildren();
    document.getElementById("gbV4GithubMeta").textContent="Loading…";
    document.getElementById("gbV4GithubRepoLink").removeAttribute("href");
    document.getElementById("gbV4GithubVerifyStatus").textContent="";
    document.getElementById("gbV4GeneralBody").textContent="Loading…";
    document.getElementById("gbV4GeneralNote").textContent="";
    document.getElementById("gbV4GeneralLink").removeAttribute("href");
    document.getElementById("gbV4GeneralMeta").textContent="";
    document.getElementById("gbV4Artifacts").textContent="";
    document.getElementById("gbV4PersonalizedTask").classList.add("hidden");
    document.getElementById("gbV4CorrectionReason").value="";
    document.getElementById("gbV4LegacyReason").value="";
    document.getElementById("gbV4ExternalResponse").value="";
    document.getElementById("gbV4ExternalStatus").textContent="";
    const githubAnalysis=document.getElementById("gbV4GithubAnalysisStatus");
    if(githubAnalysis)githubAnalysis.textContent="";
    clearEvaluationReview(document.getElementById("gbV4SystemReview"),"Internal AI has not been run for this submission.");
    clearEvaluationReview(document.getElementById("gbV4ExternalReview"),"No External AI review has been imported for this submission.");
    document.getElementById("gbV4ExternalEvaluationPanel").classList.remove("hidden");
    const legacyGithub=currentTask.legacyCompatibility&&currentTask.submissionSource==="github";
    document.getElementById("gbV4LegacyGithubPanel").hidden=!legacyGithub;
    document.getElementById("gbV4LegacyGithubAttribution").textContent="";
    document.getElementById("gbV4GithubVerify").hidden=currentTask.submissionSource!=="github";
    document.getElementById("gbV4LegacyGradePanel").hidden=true;
    document.getElementById("gbV4CorrectionPanel").classList.add("hidden");
    document.getElementById("gbV4StudioEvidence").classList.toggle("hidden",currentTask.submissionSource!=="studio");
    document.getElementById("gbV4PersonalizedTask").classList.add("hidden");
    document.getElementById("gbV4PersonalizedVariant").textContent="";
    document.getElementById("gbV4PersonalizedPrompt").textContent="";
    document.getElementById("gbV4PersonalizedNotes").textContent="";
    document.getElementById("gbV4GithubEvidence").classList.toggle("hidden",currentTask.submissionSource!=="github");
    document.getElementById("gbV4GeneralEvidence").classList.toggle("hidden",!["text","link","multiple_choice","identification","matching","multiple_answer"].includes(currentTask.submissionSource));
    document.getElementById("gbV4EvidenceType").textContent="Verified "+sourceLabel(currentTask.submissionSource);
    githubVerification=null;if(!dialog.open)dialog.showModal();
    document.getElementById("gbV4ReviewBody").scrollTop=0;
    document.getElementById("gbV4EvidenceColumn").scrollTop=0;
    document.getElementById("gbV4GradeColumn").scrollTop=0;setBusy(true);
    try{
      const historicalStudio=currentTask.legacyCompatibility&&currentTask.submissionSource==="studio";
      const historicalGithub=currentTask.legacyCompatibility&&currentTask.submissionSource==="github";
      const evidenceApi=sourceApi(currentTask.submissionSource,{
        studio:submissionApi,general:generalSubmissionApi,github:githubEvidenceApi
      });
      const evidenceDetails=currentTask.submissionSource==="github"?
        {taskId:currentTask.taskId,evidenceId:row.recordId}:
        {taskId:currentTask.taskId,submissionId:row.recordId};
      const result=historicalStudio?
        await scoped(migrationApi,"legacy_review_inspect",{
          legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),legacySubmissionId:row.recordId
        }):
        historicalGithub?
        await scoped(migrationApi,"legacy_github_inspect",{
          legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),legacyEvidenceId:row.recordId
        }):null;
      if(historicalStudio||historicalGithub){
        currentSnapshot=result.snapshot;
        currentGrade=result.grade;
        currentPrivateConfig={checkingInstructions:result.checkingInstructions||""};
        currentTask={...currentTask,...result.task};
        currentConversation=null;renderConversation();
      }else{
        const native=await Promise.all([
          scoped(evidenceApi,"inspect",evidenceDetails),
          scoped(gradeApi,"get_draft",{taskId:currentTask.taskId,studentUid:row.studentUid}),
          scoped(assessmentApi,"get_private",{taskId:currentTask.taskId}),
          scoped(conversationApi,"list",{taskId:currentTask.taskId,studentUid:row.studentUid}).catch(error=>({messages:[],canSend:false,error:error?.message||"Private messages unavailable"}))
        ]);
        currentSnapshot=native[0];currentGrade=native[1].grade;currentPrivateConfig=native[2]||{};currentConversation=native[3]||null;renderConversation();
      }
      currentDraftSource=currentGrade?.draftSource||"teacher";
      if(currentTask.submissionSource==="studio"&&!currentSnapshot?.automaticVerification){
        document.getElementById("gbV4ReviewStatus").textContent=
          "Frozen Studio evidence loaded. Adminerva is compiling/verifying this exact version…";
        try{
          const verified=historicalStudio?
            await scoped(verificationApi,"verify_legacy",{
              submissionId:row.recordId,revision:Number(currentSnapshot.version)
            }):
            await scoped(verificationApi,"verify_school",{
              taskId:currentTask.taskId,submissionId:row.recordId,version:Number(currentSnapshot.version)
            });
          currentSnapshot={...currentSnapshot,automaticVerification:verified?.verification||null};
        }catch(error){
          currentSnapshot={...currentSnapshot,automaticVerification:{
            verificationVersion:"studio-auto-verification-v1",status:"verification_unavailable",
            matchesSubmittedSource:true,
            limitations:[String(error?.message||"Automatic verification unavailable.")]
          }};
        }
      }
      if(currentTask.submissionSource==="studio"){
        const fileSelect=document.getElementById("gbV4File");
        for(const file of currentSnapshot.files||[])fileSelect.add(new Option(file.path,file.path));
        fileSelect.onchange=renderFile;renderFile();
        document.getElementById("gbV4Artifacts").textContent=
          JSON.stringify({
            artifacts:currentSnapshot.artifacts||{},
            automaticVerification:currentSnapshot.automaticVerification||null
          },null,2);
        if(currentSnapshot.personalizedTask){
          document.getElementById("gbV4PersonalizedTask").classList.remove("hidden");
          document.getElementById("gbV4PersonalizedVariant").textContent=
            "Variant "+currentSnapshot.personalizedTask.variantId;
          document.getElementById("gbV4PersonalizedPrompt").textContent=
            currentSnapshot.personalizedTask.prompt||"Prompt unavailable.";
          document.getElementById("gbV4PersonalizedNotes").textContent=
            currentSnapshot.personalizedTask.evaluationNotes||"No private variant notes were saved.";
        }
      }else if(currentSnapshot.gradeHistoryOnly){
        document.getElementById("gbV4GithubEvidence").classList.add("hidden");
        document.getElementById("gbV4GeneralEvidence").classList.remove("hidden");
        document.getElementById("gbV4EvidenceType").textContent="Historical grade";
        document.getElementById("gbV4GeneralHeading").textContent="Original recorded score";
        document.getElementById("gbV4GeneralMeta").textContent=currentGrade.status==="published"?"Published":"Draft";
        document.getElementById("gbV4GeneralBody").textContent="No verified submission is available. Grade history is read-only.";
        document.getElementById("gbV4GeneralLink").classList.add("hidden");document.getElementById("gbV4GeneralNote").classList.add("hidden");
      }else if(currentSnapshot.activityOnly){
        document.getElementById("gbV4GithubEvidence").classList.add("hidden");
        document.getElementById("gbV4GeneralEvidence").classList.remove("hidden");
        document.getElementById("gbV4EvidenceType").textContent="Historical activity";
        document.getElementById("gbV4GeneralHeading").textContent="Original activity score";
        document.getElementById("gbV4GeneralMeta").textContent=currentGrade.status==="published"?"Published":"Draft";
        document.getElementById("gbV4GeneralBody").textContent="Recorded activity · publication state preserved.";
        document.getElementById("gbV4GeneralLink").classList.add("hidden");
        document.getElementById("gbV4GeneralNote").classList.add("hidden");
      }else if(currentTask.submissionSource==="github"){
        renderGithubEvidence(currentSnapshot);
        if(historicalGithub){
          const approved=currentSnapshot?.status==="approved";

          document.getElementById("gbV4GithubVerifyStatus").textContent=
            currentSnapshot.checkpointOnly?"Original checkpoint · no individual commit selection.":currentSnapshot.manualCheckpointGradeable?"Review the frozen commits and enter the final score, including any late deduction. No student submission receipt will be created.":currentSnapshot.hasSubmission===false?
              "Teacher-discovered checkpoint only: no student-submitted commits, so no new grade can be created.":
              "Student-submitted commits are gradeable without additional contribution approval. Adminerva checks the frozen checkpoint and code changes during evaluation.";
          document.getElementById("gbV4LegacyGithubAttribution").textContent=
            currentSnapshot.checkpointOnly?"Original student-submitted checkpoint · individual authorship not established.":(currentSnapshot.selectedCommitShas||[]).length+" selected commit(s) · "+
            (currentSnapshot.verifiedContributionCommits?.length?
              currentSnapshot.verifiedContributionCommits.length+
              " previously teacher-annotated contribution(s) preserved as a narrower evidence scope. ":"")+
            "Commit metadata does not independently establish authorship.";
        }
      }else renderGeneralEvidence(currentSnapshot);
      renderRubric(currentGrade);rememberForm();
      const revisionDue=document.getElementById("gbV4RevisionDue");
      const revisionDueLabel=document.getElementById("gbV4RevisionDueLabel");
      const originalDeadlinePassed=Number(currentTask.dueAt||0)>0&&Date.now()>Number(currentTask.dueAt);
      // Historical reviews do not use native revision controls. The label
      // is a text-only span, so updating it never removes the date input.
      if(!currentTask.legacyCompatibility&&revisionDue&&revisionDueLabel){
        revisionDue.value="";
        revisionDue.required=originalDeadlinePassed;
        revisionDueLabel.textContent=originalDeadlinePassed?
          "Revision extension deadline (required because the original deadline passed)":
          "Extension deadline (optional before original deadline)";
      }
      const published=currentGrade?.status==="published";
      const reopened=row.status==="reopened";
      document.getElementById("gbV4ExternalEvaluationPanel").classList.toggle("hidden",objectiveSource(currentTask.submissionSource)||currentSnapshot.activityOnly===true||currentSnapshot.gradeHistoryOnly===true||currentSnapshot.manualCheckpointGradeable===true||currentTask.historicalRubricMode==="scalar_manual");
      document.getElementById("gbV4RevisionPanel").hidden=Boolean(currentTask.legacyCompatibility)||published||objectiveSource(currentTask.submissionSource)||currentTask.submissionPolicy?.mode==="single";
      document.getElementById("gbV4ConversationPanel").hidden=Boolean(currentTask.legacyCompatibility);
      refreshReviewControls();
      if(currentSnapshot.gradeHistoryOnly)gradeHistory.open=true;
      document.getElementById("gbV4ReviewStatus").textContent=currentSnapshot.gradeHistoryOnly?"Original grade · read only.":currentSnapshot.activityOnly?"Original activity score · edit without changing visibility.":published?
        (historicalStudio?
          "Original published Studio grade preserved. Use grade correction to record a new audited revision.":
          historicalGithub?
          "Original published GitHub grade preserved. Use grade correction to record a new audited revision.":
          currentGrade?.gradeSchema==="legacy_scalar_v1"?
            "This imported historical grade preserves the original total but has no saved rubric breakdown. Reconstruct the breakdown without changing the score before any correction.":
            "This grade is published. Use the correction workflow for changes."):
        reopened?"A revision is already requested. Wait for the student to resubmit.":
        currentSnapshot.manualCheckpointGradeable?"Manual grade from teacher-reviewed checkpoint. Enter the final score and save a draft.":
        currentTask.submissionSource==="github"&&
          (currentSnapshot.hasSubmission===false||
            !["submitted","approved","reviewed"].includes(currentSnapshot.status))?
          "No student-submitted GitHub commits are available. Historical teacher discovery does not count as student submission.":
        historicalGithub&&currentGrade?.gradeSchema==="legacy_scalar_v1"?
          "This unpublished historical draft has no trustworthy rubric allocation. Enter a new reviewed criterion breakdown and save a revision of the original grade; no score changes are applied until you save.":
        currentSnapshot.checkpointOnly?"Grade the submitted source.":
        currentGrade?.status==="draft"?(choiceReleaseReady(currentTask)?"Draft loaded. Review before publishing.":"Private draft saved. Close the assessment or wait for the submission window to end before publishing."):
        "No grade draft yet. Scores remain private until you save and publish.";
    }catch(error){
      currentSnapshot=null;currentGrade=null;currentPrivateConfig=null;currentConversation=null;renderConversation();
      document.getElementById("gbV4ReviewStatus").textContent=error?.message||"Review data unavailable.";
    }finally{setBusy(false);}
  }
  document.getElementById("gbV4ConversationForm").addEventListener("submit",event=>void (async()=>{
    event.preventDefault();
    if(busy||!currentTask||!currentRow||currentConversation?.canSend===false)return;
    const body=document.getElementById("gbV4ConversationBody").value.trim();
    if(!body){document.getElementById("gbV4ConversationStatus").textContent="Write a private message before sending.";return;}
    const send=document.getElementById("gbV4ConversationSend"),field=document.getElementById("gbV4ConversationBody");
    send.disabled=true;field.disabled=true;document.getElementById("gbV4ConversationStatus").textContent="Sending private message…";
    try{
      await scoped(conversationApi,"create_message",{taskId:currentTask.taskId,studentUid:currentRow.studentUid,body});
      field.value="";await reloadConversation();
    }catch(error){document.getElementById("gbV4ConversationStatus").textContent=error?.message||"Private message could not be sent.";}
    finally{field.disabled=false;send.disabled=currentConversation?.canSend===false||busy;}
  })());
  document.getElementById("gbV4GithubVerify").addEventListener("click",()=>
    void verifyGithubEvidence());
  document.getElementById("gbV4SystemCheck").addEventListener("click",()=>void (async()=>{
    const output=document.getElementById("gbV4ExternalStatus");
    const button=document.getElementById("gbV4SystemCheck");
    if(busy||!currentTask||!currentSnapshot)return;
    setBusy(true);button.disabled=true;
    output.textContent="Running Internal AI against the exact frozen submission…";
    try{
      const evaluationSnapshot=await evaluationSnapshotForCurrent();
      const context={task:currentTask,snapshot:evaluationSnapshot,checkingInstructions:currentPrivateConfig?.checkingInstructions||""};
      let parsed;
      if(evaluationSnapshot.contributionBasis==="historical_approved_contributions"){
        parsed=await evaluateApprovedContribution({...context,onProgress:progress=>{output.textContent="Verified contributions · "+progress.stage+" "+progress.completed+"/"+progress.total;}});
      }else{
        const packageText=buildGeneralExternalEvaluationPackage(context);
        const result=await generateSchoolContent({contents:[{parts:[{text:packageText}]}],generationConfig:{responseMimeType:"application/json",temperature:0.2,maxOutputTokens:8192}},{purpose:"evaluation",signal:AbortSignal.timeout(100000)});
        parsed=await evaluationJSON({ok:true,json:async()=>result});
      }
      const suggestion=parseGeneralExternalEvaluationResponse(JSON.stringify(parsed),{task:currentTask,expectedCheckpointRef:currentSnapshot.checkpointOnly?currentSnapshot.receiptDigest:""});
      showEvaluationReview("gbV4SystemReview","Internal AI",suggestion);
      output.textContent="Internal AI review is ready below. It has not changed the teacher draft.";
    }catch(error){
      clearEvaluationReview(document.getElementById("gbV4SystemReview"),"Internal AI review unavailable.");
      output.textContent=error?.message||"Internal AI evaluation could not complete.";
    }finally{button.disabled=false;setBusy(false);}
  })());

  document.getElementById("gbV4ExternalCopy").addEventListener("click",()=>void (async()=>{
    const output=document.getElementById("gbV4ExternalStatus");
    if(busy||!currentTask||!currentSnapshot)return;
    setBusy(true);
    try{
      const evaluationSnapshot=await evaluationSnapshotForCurrent();
      const packageText=buildGeneralExternalEvaluationPackage({task:currentTask,snapshot:evaluationSnapshot,checkingInstructions:currentPrivateConfig?.checkingInstructions||""});
      await navigator.clipboard.writeText(packageText);
      if(currentSnapshot.checkpointOnly)checkpointPackageDigest=currentSnapshot.receiptDigest;
      output.textContent="External AI package copied with structured identity fields omitted. Inspect submitted evidence for identifying content or secrets before sharing with an authorized evaluator. Paste the JSON below when ready.";
    }catch(error){
      output.textContent=error?.message||"Evaluation package could not be copied.";
    }finally{setBusy(false);}
  })());

  document.getElementById("gbV4ExternalApply").addEventListener("click",()=>{
    if(currentSnapshot?.checkpointOnly&&checkpointPackageDigest!==currentSnapshot.receiptDigest){document.getElementById("gbV4ExternalStatus").textContent="Copy this learner’s checkpoint package first.";return;}
    if(currentTask?.historicalRubricMode==="scalar_manual"){document.getElementById("gbV4ExternalStatus").textContent="Original rubric unavailable. Enter the total manually.";return;}
    const output=document.getElementById("gbV4ExternalStatus");
    if(busy||!currentTask||!currentSnapshot)return;
    try{
      const suggestion=parseGeneralExternalEvaluationResponse(
        document.getElementById("gbV4ExternalResponse").value,{task:currentTask,expectedCheckpointRef:currentSnapshot.checkpointOnly?currentSnapshot.receiptDigest:""}
      );
      showEvaluationReview("gbV4ExternalReview","External AI",suggestion);
      output.textContent="External AI review imported below. It has not changed the teacher draft.";
    }catch(error){
      clearEvaluationReview(document.getElementById("gbV4ExternalReview"),"External AI review was not imported.");
      output.textContent=error?.message||"External evaluation could not be imported.";
    }
  });

  document.getElementById("gbV4Close").addEventListener("click",()=>{if(!busy&&mayLeave())dialog.close();});
  dialog.addEventListener("cancel",event=>{if(busy||!mayLeave())event.preventDefault();});
  bulkPublish?.addEventListener("click",()=>void (async()=>{
    if(busy||!currentTask||bulkPublish.dataset.ready!=="true")return;
    const count=Number((bulkPublish.textContent.match(/\((\d+)\)/)||[])[1]||0);
    if(!count)return;
    const task=currentTask,lease=picker.scope.lease(),objective=objectiveSource(task.submissionSource)&&!task.legacyCompatibility;
    const selection=objective?objectivePublication:null;
    if(objective&&(!selection||selection.taskId!==task.taskId||selection.expectedGradeRevisions.length!==count)){
      status.textContent="Refresh the verified grade revisions before publishing.";return;
    }
    if(!confirm("Publish all "+count+" complete valid draft"+(count===1?"":"s")+" for "+task.title+"? This includes legitimate zero scores. Incomplete or stale grades remain drafts."))return;
    try{
      picker.scope.assertLease(lease);
      if(auth.currentUser?.uid!==lease.uid)throw Error("Your signed-in account changed.");
      if(selection)picker.scope.assertLease(selection.lease);
      setBusy(true,"Publishing all valid drafts…");
      let result;
      if(currentTask.legacyCompatibility){
        const totals={published:0,failed:0,zeroSkipped:0,unverifiedSkipped:0};
        const phases=currentTask.submissionSource==="github"?[false,true]:[false];
        for(const checkpointOnly of phases){
        let cursor="",pages=0;
        for(;;){
          const part=await scoped(migrationApi,currentTask.submissionSource==="github"
            ?"legacy_github_bulk_publish":"legacy_review_bulk_publish",{
            legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),
            ...(checkpointOnly?{checkpointOnly:true}:{}),...(cursor?{cursor}:{})
          });
          totals.published+=Number(part.published||0);
          totals.failed+=Number(part.failed||0);
          totals.zeroSkipped+=Number(part.zeroSkipped||0);
          totals.unverifiedSkipped+=Number(part.unverifiedSkipped||0);
          pages++;
          if(!part.hasMore)break;
          if(!part.nextCursor||part.nextCursor===cursor||pages>25)
            throw Error("Bulk publication paused because the next page could not be verified. Already published grades are preserved. Refresh to continue.");
          cursor=part.nextCursor;
          status.textContent="Historical bulk publication: "+totals.published+
            " published, "+totals.zeroSkipped+" zero-score drafts held by older server, "+
            totals.failed+" failed or changed, "+totals.unverifiedSkipped+
            " without verified student-submitted evidence. Preparing next page…";
        }
        }
        result=totals;
      }else{
        result=(await gradeApi({action:"publish_task_drafts",schoolId:lease.schoolId,taskId:task.taskId,
          ...(selection?{expectedGradeRevisions:selection.expectedGradeRevisions}:{})})).data;
        picker.scope.assertLease(lease);
        if(auth.currentUser?.uid!==lease.uid)throw Error("Publication acknowledgement could not be verified.");
      }
      const summary="Published "+result.published+" draft"+(result.published===1?"":"s")+
        (result.alreadyPublished?" · "+result.alreadyPublished+" already published":"")+
        (result.zeroSkipped?" · "+result.zeroSkipped+" zero-score draft"+(result.zeroSkipped===1?" remains":"s remain")+" for attention":"")+
        (result.failed?" · "+result.failed+" draft"+(result.failed===1?" was":"s were")+" skipped after validation":"")+
        (result.unverifiedSkipped?" · "+result.unverifiedSkipped+" source record"+(result.unverifiedSkipped===1?" lacked":"s lacked")+" verified student-submitted evidence":"")+".";
      await loadInbox();
      status.textContent=summary+" "+status.textContent;
    }catch(error){
      // A network failure may occur after some per-grade transactions committed.
      // Do not automatically repeat publication or leave the stale confirmation active.
      objectivePublication=null;bulkPublish.dataset.ready="false";bulkPublish.disabled=true;
      const message=(error?.message||"Bulk publication acknowledgement was interrupted.")+" Review the refreshed results before confirming again.";
      try{
        picker.scope.assertLease(lease);
        if(auth.currentUser?.uid===lease.uid&&currentTask?.taskId===task.taskId){
          await loadInbox();status.textContent=message+" "+status.textContent;
        }
      }catch{/* changed scope: do not refresh another school's results */}
    }finally{setBusy(false);}
  })());
  taskSelect.addEventListener("change",()=>{if(bulkEvaluator?.hasUnsaved()&&!confirm("Leave this assessment? Unsaved AI suggestions or packages will be cleared.")){taskSelect.value=currentTask?.taskId||ALL_TASKS;return;}void loadInbox();});
  document.getElementById("gbV4Refresh").addEventListener("click",()=>{if(busy||dialog.open)return;if(bulkEvaluator?.hasUnsaved()&&!confirm("Refresh assessments? Unsaved AI suggestions or packages will be cleared."))return;void loadTasks().catch(error=>{taskSelect.disabled=false;status.textContent=error?.message||"Assessment list could not be loaded.";});});
  document.getElementById("gbV4SaveDraft").addEventListener("click",()=>void (async()=>{
    if(busy||reviewNeedsRefresh||!currentTask||!currentRow||!currentSnapshot)return;
    let saved=false;
    try{
      const criteria=collectCriteria();
      setBusy(true,"Saving grade draft…");
      if(currentSnapshot.activityOnly){
        if(currentGrade.status==="published"&&!confirm("Correct this published activity score?")){setBusy(false);return;}
        await scoped(migrationApi,"legacy_github_activity_edit",{
          legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),legacyEvidenceId:currentRow.recordId,
          expectedActivityDigest:currentSnapshot.activityDigest,expectedGradeRevision:currentGrade.revision,
          score:criteria[0].awardedPoints,feedback:document.getElementById("gbV4Feedback").value.trim()
        });
      }else if(currentTask.legacyCompatibility&&currentTask.submissionSource==="github"){
        await scoped(migrationApi,"legacy_github_save_draft",{
          legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),
          legacyEvidenceId:currentRow.recordId,
          expectedEvidenceRevision:Number(currentSnapshot.evidenceRevision||0),
          expectedCheckpointSha:currentSnapshot.checkpointSha,
          ...(currentSnapshot.checkpointOnly?{expectedReceiptDigest:currentSnapshot.receiptDigest}:{}),
          ...(currentSnapshot.manualCheckpointGradeable?{manualCheckpointReview:true}:{}),
          expectedGradeRevision:currentGrade?.revision||0,
          criteria,
          feedback:document.getElementById("gbV4Feedback").value.trim(),
          draftSource:currentDraftSource
        });
      }else if(currentTask.legacyCompatibility){
        await scoped(migrationApi,"legacy_review_save_draft",{
          legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),
          legacySubmissionId:currentRow.recordId,criteria,
          expectedGradeRevision:currentGrade?.revision||0,expectedSubmissionVersion:currentSnapshot.version,expectedSnapshotHash:currentSnapshot.contentDigest,
          feedback:document.getElementById("gbV4Feedback").value.trim(),
          draftSource:currentDraftSource
        });
      }else{
        await scoped(gradeApi,"save_draft",{
          taskId:currentTask.taskId,studentUid:currentRow.studentUid,
          submissionVersion:currentSnapshot.version,criteria,expectedGradeRevision:currentGrade?.revision||0,
          feedback:document.getElementById("gbV4Feedback").value.trim(),
          draftSource:currentDraftSource
        });
      }
      saved=true;
      const refreshed=currentTask.legacyCompatibility?
        await scoped(migrationApi,currentTask.submissionSource==="github"?
          "legacy_github_inspect":"legacy_review_inspect",{
          legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),
          ...(currentTask.submissionSource==="github"?
            {legacyEvidenceId:currentRow.recordId}:{legacySubmissionId:currentRow.recordId})
        }):
        await scoped(gradeApi,"get_draft",{
          taskId:currentTask.taskId,studentUid:currentRow.studentUid
        });
      if(currentSnapshot.activityOnly)currentSnapshot=refreshed.snapshot;
      currentGrade=refreshed.grade;
      renderRubric(currentGrade);rememberForm();
      refreshReviewControls();
      historyLoaded=false;if(gradeHistory.open)void loadGradeHistory();
      document.getElementById("gbV4ReviewStatus").textContent=
        currentSnapshot.activityOnly?"Original activity score saved.":"Draft saved against frozen submission version "+currentSnapshot.version+".";
    }catch(error){
      if(saved){reviewNeedsRefresh=true;document.getElementById("gbV4ReviewStatus").textContent="Draft saved. Refresh the review before publishing; the saved revision could not reload.";}
      else document.getElementById("gbV4ReviewStatus").textContent=error?.message||"Draft was not saved.";
    }finally{setBusy(false);if(saved)await loadInbox();}
  })());
  document.getElementById("gbV4Publish").addEventListener("click",()=>void (async()=>{
    if(busy||reviewNeedsRefresh||!currentTask||!currentRow||currentSnapshot?.activityOnly)return;
    if(isGradeDirty()){document.getElementById("gbV4ReviewStatus").textContent="Save changes before publishing.";return;}
    if(!confirm("Publish the saved grade to this learner?"))return;
    try{
      setBusy(true,"Verifying current submission and publishing grade…");
      const result=currentTask.legacyCompatibility?
        await scoped(migrationApi,currentTask.submissionSource==="github"?
          "legacy_github_publish":"legacy_review_publish",{
          legacyAssessmentId:currentTask.legacyAssessmentId,
          ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{}),
          ...(currentTask.submissionSource==="github"?{
            legacyEvidenceId:currentRow.recordId,
            expectedEvidenceRevision:Number(currentSnapshot.evidenceRevision||0),
            expectedCheckpointSha:currentSnapshot.checkpointSha,
          ...(currentSnapshot.checkpointOnly?{expectedReceiptDigest:currentSnapshot.receiptDigest}:{}),
          ...(currentGrade?.recoveredContributionDigest?{expectedRecoveredContributionDigest:currentGrade.recoveredContributionDigest,expectedEvidenceRevisionMode:"canonical"}:currentSnapshot.manualCheckpointGradeable?{manualCheckpointReview:true}:{}),
            expectedGradeRevision:currentGrade?.revision
          }:{
            legacySubmissionId:currentRow.recordId,
            expectedGradeRevision:currentGrade?.revision
          })
        }):
        await scoped(gradeApi,"publish",{
          taskId:currentTask.taskId,studentUid:currentRow.studentUid,expectedGradeRevision:currentGrade?.revision
        });
      document.getElementById("gbV4ReviewStatus").textContent="Published "+result.awarded+" / "+result.total+" to the student.";
      currentGrade={...(currentGrade||{}),status:"published",revision:result.revision??currentGrade?.revision};
      rememberForm();
      currentRow={...currentRow,status:"reviewed"};
      if(!currentTask.legacyCompatibility)
        currentSnapshot={...(currentSnapshot||{}),status:"reviewed"};
      refreshReviewControls();
      historyLoaded=false;if(gradeHistory.open)void loadGradeHistory();
      await loadInbox();
    }catch(error){
      document.getElementById("gbV4ReviewStatus").textContent=error?.message||"Grade was not published.";
    }finally{setBusy(false);}
  })());
  document.getElementById("gbV4ConvertLegacy").addEventListener("click",()=>void (async()=>{
    if(busy||reviewNeedsRefresh||!currentTask||!currentRow||
       !["draft","published"].includes(currentGrade?.status)||
       currentGrade?.gradeSchema!=="legacy_scalar_v1")return;
    const reason=document.getElementById("gbV4LegacyReason").value.trim();
    if(reason.length<12){
      document.getElementById("gbV4ReviewStatus").textContent=
        "Explain how you reconstructed the historical rubric breakdown in at least 12 characters.";return;
    }
    let criteria;
    try{criteria=collectCriteria();}catch(error){
      document.getElementById("gbV4ReviewStatus").textContent=error.message;return;
    }
    if(criteria.some(item=>item.pendingPoints>0)){
      document.getElementById("gbV4ReviewStatus").textContent=
        "Historical rubric reconstruction cannot leave pending points.";return;
    }
    const awarded=criteria.reduce((sum,item)=>sum+item.awardedPoints,0);
    const total=(currentTask.rubric||[]).reduce((sum,item)=>sum+Number(item.points||0),0);
    if(Math.abs(awarded-Number(currentGrade.awarded))>0.000001||
       Math.abs(total-Number(currentGrade.total))>0.000001){
      document.getElementById("gbV4ReviewStatus").textContent=
        "The reconstructed rubric must total exactly "+currentGrade.awarded+" / "+currentGrade.total+
        ". Reconstruction cannot change the historical score.";return;
    }
    if(!confirm("Reconstruct the missing historical rubric breakdown while preserving the exact saved score?"))return;
    try{
      setBusy(true,"Verifying frozen evidence and reconstructing the historical rubric breakdown…");
      const result=await scoped(gradeApi,"convert_legacy_scalar",{
        taskId:currentTask.taskId,studentUid:currentRow.studentUid,
        expectedRevision:currentGrade.revision,criteria,reason
      });
      const refreshed=await scoped(gradeApi,"get_draft",{
        taskId:currentTask.taskId,studentUid:currentRow.studentUid
      });
      currentGrade=refreshed.grade;renderRubric(currentGrade);rememberForm();refreshReviewControls();
      historyLoaded=false;if(gradeHistory.open)void loadGradeHistory();
      document.getElementById("gbV4LegacyReason").value="";
      document.getElementById("gbV4ReviewStatus").textContent=
        "Historical rubric breakdown reconstructed at "+result.awarded+" / "+result.total+
        ". The original imported revision remains in audit history.";
    }catch(error){
      document.getElementById("gbV4ReviewStatus").textContent=
        error?.message||"Historical rubric reconstruction was not recorded.";
    }finally{setBusy(false);}
  })());
  document.getElementById("gbV4Correct").addEventListener("click",()=>void (async()=>{
    if(busy||reviewNeedsRefresh||!currentTask||!currentRow||currentSnapshot?.activityOnly||currentGrade?.status!=="published")return;
    const reason=document.getElementById("gbV4CorrectionReason").value.trim();

    let criteria;
    try{criteria=collectCriteria();}catch(error){
      document.getElementById("gbV4ReviewStatus").textContent=error.message;return;
    }
    if(criteria.some(item=>item.pendingPoints>0)){
      document.getElementById("gbV4ReviewStatus").textContent=
        "Resolve all pending rubric points before correcting a published grade.";return;
    }
    if(!confirm("Record a new published-grade revision? The prior published revision will remain in audit history."))return;
    try{
      setBusy(true,"Verifying the frozen submission and recording the published-grade correction…");
      const historical=currentTask.legacyCompatibility&&currentTask.submissionSource==="github";
      const historicalStudio=currentTask.legacyCompatibility&&currentTask.submissionSource==="studio";
      const historicalIds={legacyAssessmentId:currentTask.legacyAssessmentId,legacyEvidenceId:currentRow.recordId,
        ...(currentTask.legacyOfferingId?{legacyOfferingId:currentTask.legacyOfferingId}:{})};
      const feedback=document.getElementById("gbV4Feedback").value.trim();
      const result=historical?await scoped(migrationApi,"legacy_github_correct_published",{
        ...historicalIds,expectedGradeRevision:currentGrade.revision,
        expectedEvidenceRevision:Number(currentSnapshot.evidenceRevision||0),
        expectedCheckpointSha:currentSnapshot.checkpointSha,
          ...(currentSnapshot.checkpointOnly?{expectedReceiptDigest:currentSnapshot.receiptDigest}:{}),
          ...(currentSnapshot.manualCheckpointGradeable?{manualCheckpointReview:true}:{}),criteria,feedback
      }):historicalStudio?await scoped(migrationApi,"legacy_review_correct_published",{
        legacyAssessmentId:currentTask.legacyAssessmentId,legacySubmissionId:currentRow.recordId,
        expectedGradeRevision:currentGrade.revision,expectedSubmissionVersion:currentSnapshot.version,
        expectedSnapshotHash:currentSnapshot.contentDigest,criteria,feedback
      }):await scoped(gradeApi,"correct_published",{
        taskId:currentTask.taskId,studentUid:currentRow.studentUid,
        expectedRevision:currentGrade.revision,criteria,feedback,reason
      });
      const refreshed=historical?await scoped(migrationApi,"legacy_github_inspect",historicalIds):
        historicalStudio?await scoped(migrationApi,"legacy_review_inspect",{legacyAssessmentId:currentTask.legacyAssessmentId,legacySubmissionId:currentRow.recordId}):
        await scoped(gradeApi,"get_draft",{taskId:currentTask.taskId,studentUid:currentRow.studentUid});
      currentGrade=refreshed.grade;
      renderRubric(currentGrade);rememberForm();refreshReviewControls();
      historyLoaded=false;if(gradeHistory.open)void loadGradeHistory();
      document.getElementById("gbV4CorrectionReason").value="";
      document.getElementById("gbV4ReviewStatus").textContent=
        "Published grade corrected to "+result.awarded+" / "+result.total+
        ". The earlier published revision remains in history.";
    }catch(error){
      document.getElementById("gbV4ReviewStatus").textContent=
        error?.message||"Published-grade correction was not recorded.";
    }finally{setBusy(false);}
  })());
  document.getElementById("gbV4RequestRevision").addEventListener("click",()=>void (async()=>{
    if(busy||reviewNeedsRefresh||!currentTask||!currentRow)return;
    if(currentTask.submissionPolicy?.mode==="single")return;
    if(currentTask.legacyCompatibility){
      document.getElementById("gbV4ReviewStatus").textContent=
        "Historical revisions remain managed by the original Studio submission workflow. Existing source and grades are unchanged.";
      return;
    }
    if(currentTask.submissionSource==="studio"&&!Number.isInteger(currentSnapshot?.version)){
      document.getElementById("gbV4ReviewStatus").textContent="Reload the frozen submission before requesting a revision.";return;
    }
    const reason=document.getElementById("gbV4RevisionReason").value.trim();

    const dueField=document.getElementById("gbV4RevisionDue");
    if(!dueField){document.getElementById("gbV4ReviewStatus").textContent="Reload the page to restore revision controls.";return;}
    const raw=dueField.value;
    const originalDeadlinePassed=Number(currentTask.dueAt||0)>0&&Date.now()>Number(currentTask.dueAt);
    if(originalDeadlinePassed&&!raw){
      document.getElementById("gbV4ReviewStatus").textContent=
        "The original deadline passed. Choose an explicit revision extension deadline.";return;
    }
    const extensionDueAt=raw?localIso(raw):null;
    if(raw&&!extensionDueAt){
      document.getElementById("gbV4ReviewStatus").textContent="Choose a valid revision extension deadline.";return;
    }
    if(!confirm("Reopen this frozen submission for a student revision?"))return;
    try{
      setBusy(true,"Requesting a new student revision…");
      const evidenceApi=sourceApi(currentTask.submissionSource,{
        studio:submissionApi,general:generalSubmissionApi,github:githubEvidenceApi
      });
      const identity=currentTask.submissionSource==="github"?
        {evidenceId:currentRow.recordId}:{submissionId:currentRow.recordId};
      await scoped(evidenceApi,"request_revision",{
        taskId:currentTask.taskId,...identity,reason,extensionDueAt,
        ...(currentTask.submissionSource==="studio"?{expectedVersion:currentSnapshot?.version}: {})
      });
      currentRow={...currentRow,status:"reopened"};
      currentSnapshot={...(currentSnapshot||{}),status:"reopened"};
      refreshReviewControls();
      document.getElementById("gbV4ReviewStatus").textContent="Revision requested. The current submission remains preserved in history.";
      await loadInbox();
    }catch(error){
      document.getElementById("gbV4ReviewStatus").textContent=error?.message||"Revision request was not saved.";
    }finally{setBusy(false);}
  })());

  window.addEventListener("beforeunload",event=>{if(reflectionNarrative?.dirty()){event.preventDefault();event.returnValue="";}});
  window.addEventListener("pagehide",clearReflection);
  await auth.authStateReady();
  const reflectionOwner=auth.currentUser?.uid;
  auth.onAuthStateChanged(user=>{if(user?.uid!==reflectionOwner){generation++;clearReflection();}});
  if(auth.currentUser){
    picker=createTenantSchoolPicker({
      host:document.getElementById("gbV4SchoolSwitcher"),status:null,
      onReady:()=>void loadTasks().catch(error=>{taskSelect.disabled=false;panel.classList.remove("hidden");status.textContent=error?.message||"Assessment list could not be loaded."; }),
      onBeforeChange:async()=>{
        if(busy||dialog.open)throw Error("Close the current review before switching schools.");
        generation++;tasks.clear();taskSelect.replaceChildren();clearTaskContext();
      }
    });
    try{
      const state=await picker.load();
      if(state?.state==="choose_school"){
        panel.classList.remove("hidden");
        status.textContent="Choose an active school to load your Gradebook.";
      }
    }catch(error){
      console.warn("Verified school Gradebook unavailable:",error?.message||error);
    }
  }
}
