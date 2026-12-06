import {
  buildGeneralExternalEvaluationData,
  GENERAL_EXTERNAL_EVALUATION_REQUIRED_RULES,
  responseShape
} from "../assessment/general-external-evaluation.mjs?v=20261207-ui-stability";

/**
 * Bulk assessment review on top of the authoritative V4/historical
 * submission and grade services. Source-specific adapters load frozen evidence,
 * while one shared grading contract stages private suggestions.
 *
 * One run is bounded by evidence source: GitHub/repository evidence uses at most
 * 10 learners because its frozen commit/source evidence is substantially larger;
 * the other supported sources retain the 20-learner cap. Invalid/zero/pending
 * responses are surfaced as exceptions and never auto-published.
 */
// The request package is now V2; evaluated replies intentionally remain V1.
export const BULK_PACKAGE_FORMAT="adminerva-v4-bulk-evaluation-package-v2";
export const BULK_RESPONSE_FORMAT="adminerva-v4-bulk-evaluation-response-v1";
export const BULK_MAX_BATCH=20;
export const BULK_GITHUB_MAX_BATCH=10;
export const BULK_COMPACT_PACKAGE_FORMAT=BULK_PACKAGE_FORMAT;
export const BULK_SOURCE_TYPES=Object.freeze(["studio","github","text","link"]);
export function bulkBatchLimit(sourceOrTask){
  const source=typeof sourceOrTask==="string"?sourceOrTask:sourceOrTask?.submissionSource;
  return source==="github"?BULK_GITHUB_MAX_BATCH:BULK_MAX_BATCH;
}
// Large code/repository projects can exceed an external model's context budget.
// Refuse oversized packages explicitly rather than silently discard evidence.
export const BULK_MAX_PACKAGE_CHARACTERS=800000;

export function assertBulkEvidence(source,evidence,{personalized=false}={}){
  if(!BULK_SOURCE_TYPES.includes(source))throw Error("No V4 evidence adapter exists for "+source+".");
  if(!evidence||!Number.isInteger(evidence.version)||evidence.version<1)
    throw Error("A learner has no complete frozen submission version.");
  if(personalized&&(!evidence.personalizedTask||
     !String(evidence.personalizedTask.prompt||"").trim()))
    throw Error("One personalized learner is missing the exact assigned task.");
  if(source==="studio"){
    if(evidence.type!=="adminerva_studio_snapshot"||!evidence.contentDigest||
       !Array.isArray(evidence.files)||!evidence.files.length)
      throw Error("A student has no complete frozen Studio source to evaluate.");

  }else if(source==="github"){
    if(evidence.type==="github_historical_checkpoint_source"){
      if(evidence.checkpointOnly!==true||!/^([a-f0-9]{64})$/i.test(evidence.checkpointRef||"")||!/^([a-f0-9]{40})$/i.test(evidence.checkpointSha||"")||
         !Array.isArray(evidence.selectedCommitShas)||evidence.selectedCommitShas.length||!Array.isArray(evidence.commits)||evidence.commits.length||
         !Array.isArray(evidence.pinnedSource)||!evidence.pinnedSource.length||!evidence.pinnedSource.every(file=>file.checkpointSha===evidence.checkpointSha&&typeof file.content==="string")||
         !evidence.pinnedSource.some(file=>file.content.trim()))throw Error("Original checkpoint source or receipt reference is missing.");
      return true;
    }
    if(evidence.type!=="github_frozen_commit_evidence"||
       !/^[a-f0-9]{40}$/i.test(String(evidence.checkpointSha||""))||
       !Array.isArray(evidence.commits)||!evidence.commits.length||
       !Array.isArray(evidence.selectedCommitShas)||!evidence.selectedCommitShas.length||
       evidence.commits.some(commit=>!/^[a-f0-9]{40}$/i.test(String(commit.sha||""))))
      throw Error("An approved GitHub checkpoint and inspected individual commits are required.");
    if(!evidence.commits.some(commit=>commit.files?.some(file=>file.patch&&!file.mergeContext))&&
       !evidence.pinnedSource?.length)
      throw Error("The approved repository has no accessible individual source evidence. Review manually.");
  }else if(source==="text"){
    if(evidence.type!=="written_response"||!String(evidence.response||"").trim())
      throw Error("The frozen essay or written response is unavailable.");
  }else if(source==="link"){
    if(evidence.type!=="submission_link"||
       !/^https:\/\//i.test(String(evidence.url||"")))
      throw Error("The learner's frozen submission link is unavailable.");
  }
  return true;
}


/**
 * V2 transport keeps each immutable submission distinct but hoists published
 * assessment, rubric, checking guidance and evaluator rules out of each item.
 * The existing V1 response format and ref-to-student binding do not change.
 */
export function buildCompactBulkExternalEvaluationPackage({batchId,entries,task}={}){
  if(typeof batchId!=="string"||!batchId.trim()||!Array.isArray(entries)||
     !entries.length||entries.length>BULK_MAX_BATCH)
    throw Error("Expected a valid batch ID and 1–"+BULK_MAX_BATCH+" verified submissions.");
  const first=entries[0]?.evaluationData;
  if(!first||first.format!=="adminerva-general-external-evaluation-v1"||
     !BULK_SOURCE_TYPES.includes(first.assessment?.submissionSource)||
     !Array.isArray(first.assessment?.rubric)||!first.assessment.rubric.length)
    throw Error("The canonical shared assessment and rubric are unavailable.");
  const packageLimit=bulkBatchLimit(first.assessment.submissionSource);
  if(entries.length>packageLimit)
    throw Error("Expected 1–"+packageLimit+" verified submissions for "+
      first.assessment.submissionSource+" evidence.");
  const originalAssessment=JSON.stringify(first.assessment);
  const originalRules=JSON.stringify(first.gradingRules);
  const checking=entries.every(entry=>
    entry.evaluationData?.teacherCheckingInstructions===first.teacherCheckingInstructions)
      ?first.teacherCheckingInstructions:null;
  const seen=new Set();
  const items=entries.map(entry=>{
    const ref=entry?.ref,data=entry?.evaluationData;
    if(typeof ref!=="string"||!ref||seen.has(ref))
      throw Error("The bulk package contains a missing or duplicate anonymous reference.");
    seen.add(ref);
    if(!data||data.format!==first.format||
       JSON.stringify(data.assessment)!==originalAssessment||
       JSON.stringify(data.gradingRules)!==originalRules)
      throw Error("The batch mixes different assessment instructions or grading rules. Export separately.");
    const evidence=data.evidence;
    assertBulkEvidence(first.assessment.submissionSource,evidence,{
      personalized:first.assessment.personalized
    });
    const {personalizedTask,...frozenEvidence}=evidence;
    // This interpretation is a fixed instruction, not student evidence;
    // it is already present in shared requiredRules/evidenceBoundary.
    if(frozenEvidence.executionEvidence?.interpretation){
      const {interpretation,...studentRunEvidence}=frozenEvidence.executionEvidence;
      frozenEvidence.executionEvidence=studentRunEvidence;
    }
    return {
      ref,
      personalizedTask:personalizedTask||null,
      frozenEvidence,
      ...(checking===null?{
        teacherCheckingInstructions:data.teacherCheckingInstructions||""
      }:{})
    };
  });
  const packageData={
    format:BULK_COMPACT_PACKAGE_FORMAT,
    batchId,
    purpose:"Evaluate each frozen submission independently against the shared assessment. Return only the specified batch JSON.",
    privacy:"Anonymous references contain no student names or account IDs. Source files may still contain identifying text; inspect before sharing externally.",
    shared:{
      assessment:first.assessment,
      teacherCheckingInstructions:checking||"",
      gradingRules:first.gradingRules,
      requiredRules:GENERAL_EXTERNAL_EVALUATION_REQUIRED_RULES,
      evaluationInstructions:[
        "Apply the shared published rubric, instructions and evaluator rules to every item.",
        "For each item, apply only its own personalizedTask and frozenEvidence. Never mix source files, scenarios, runtime proof or feedback across references.",
        "For Studio projects, treat matching platform automaticVerification as authoritative for the submitted source; unmatched runs are not proof of compilation or execution.",
        "For GitHub, inspect each evidence type independently. Checkpoint-only source is not proof of individual commits. For each checkpoint-only result, copy its frozenEvidence.checkpointRef into response.checkpointRef exactly. Preserve incomplete-coverage and attribution uncertainty.",
        "For essays, cite the submitted response. For external links, do not invent linked content or claim to have opened it; use pending points or teacher confirmation if the actual artifact is unavailable.",
        "For objectively scorable questions, honor the official answer key and deterministic scoring when a verified objective-response adapter is available; never guess missing answers or invent a rubric.",
        "Keep each assessment independent; return one result per ref in exactly the expected batch JSON format. No Markdown.",
        "All scores are teacher-private suggestions, never automatically published."
      ]
    },
    expectedResponse:{
      format:BULK_RESPONSE_FORMAT,
      batchId,
      results:[{
        ref:"One exact anonymous ref from items",
        response:responseShape(task)
      }]
    },
    items
  };
  const characters=JSON.stringify(packageData).length;
  if(characters>BULK_MAX_PACKAGE_CHARACTERS)
    throw Error("This "+items.length+"-learner package contains "+characters.toLocaleString()+
      " characters, above the safe external AI context budget ("+
      BULK_MAX_PACKAGE_CHARACTERS.toLocaleString()+
      "). Select fewer learners or inspect smaller source sets; no frozen evidence was dropped.");
  return packageData;
}


/**
 * Greedy, evidence-complete export packing. Verify the *formatted* JSON that
 * teachers actually copy, including whitespace and the shared-once guidance.
 * A learner either contributes every frozen evidence field or is deferred.
 * No anonymous mapping is committed until an importable package exists.
 */
export function fitCompactBulkExternalEvaluationPackage({batchId,entries,task}={}){
  const included=[],deferred=[],oversized=[];
  let packageData=null,serialized="";
  for(const entry of entries||[]){
    const trial=[...included,entry];
    try{
      const candidate=buildCompactBulkExternalEvaluationPackage({batchId,entries:trial,task});
      const candidateText=JSON.stringify(candidate,null,2);
      if(candidateText.length>BULK_MAX_PACKAGE_CHARACTERS){
        (included.length?deferred:oversized).push(entry);
        continue;
      }
      included.push(entry);
      packageData=candidate;
      serialized=candidateText;
    }catch(error){
      // A genuine malformed or mixed assessment must fail, not be disguised
      // as a size-related omission.
      if(!String(error?.message||"").includes("above the safe external AI context budget"))
        throw error;
      (included.length?deferred:oversized).push(entry);
    }
  }
  return {included,deferred,oversized,packageData,serialized};
}


function summarizeBulkReview({criteria,feedback,teacherConfirmationCriteria=[],teacherResolvedCriteria=[]}){
  const awarded=criteria.reduce((sum,row)=>sum+Number(row.awardedPoints||0),0);
  const pending=criteria.reduce((sum,row)=>sum+Number(row.pendingPoints||0),0);
  const confirmations=[...new Set((teacherConfirmationCriteria||[])
    .filter(index=>Number.isInteger(index)&&index>=0&&index<criteria.length))];
  const resolved=[...new Set((teacherResolvedCriteria||[])
    .filter(index=>Number.isInteger(index)&&index>=0&&index<criteria.length))];
  const teacherConfirmation=confirmations.length>0;
  return {criteria,feedback,awarded,pending,teacherConfirmation,
    teacherConfirmationCriteria:confirmations,teacherResolvedCriteria:resolved,
    saveEligible:true,reviewSuggested:awarded===0||pending>0||teacherConfirmation,
    reason:awarded<=0?"Zero-score result; needs individual attention":
      pending>0?"Unresolved points; enter final criterion scores":
      teacherConfirmation?"Review suggested":""};
}

export function bulkSuggestionState(suggestion,task){
  const rubric=Array.isArray(task?.rubric)?task.rubric:[];
  if(!rubric.length||!Array.isArray(suggestion?.criteria)||suggestion.criteria.length!==rubric.length)
    throw Error("The evaluation does not match this assessment's rubric.");
  const teacherConfirmationCriteria=[];
  const criteria=suggestion.criteria.map((row,i)=>{
    const max=Number(rubric[i]?.points);
    const score=row?.awardedPoints,hold=row?.pendingPoints??0;
    if(!Number.isFinite(max)||max<=0||typeof score!=="number"||typeof hold!=="number"||!Number.isFinite(score)||!Number.isFinite(hold)||
      score<0||hold<0||score+hold>max+0.000001)
      throw Error("Invalid evaluation score for rubric criterion "+(i+1)+".");
    if(row.confidence==="teacher_confirmation")teacherConfirmationCriteria.push(i);
    const comment=String(row.comment||"").trim();
    const rationale=String(row.rationale||"").trim();
    return {awardedPoints:score,pendingPoints:hold,
      comment:(comment+(rationale?"\nEvidence: "+rationale:"")).slice(0,1000)};
  });
  const feedback=String(suggestion.feedback||"").trim().slice(0,5000);
  if(feedback.length<20)throw Error("Evaluation feedback must contain at least 20 characters.");
  return summarizeBulkReview({criteria,feedback,teacherConfirmationCriteria});
}

export function resolveBulkPendingCriterion(review,task,criterionIndex,finalPoints){
  const rubric=Array.isArray(task?.rubric)?task.rubric:[];
  const index=Number(criterionIndex),raw=String(finalPoints??"").trim();
  if(!Number.isInteger(index)||index<0||index>=rubric.length||!Array.isArray(review?.criteria)||
     review.criteria.length!==rubric.length)
    throw Error("The pending criterion is no longer available.");
  const maximum=Number(rubric[index]?.points),score=raw===""?NaN:Number(raw);
  if(!Number.isFinite(maximum)||maximum<=0||!Number.isFinite(score)||score<0||score>maximum)
    throw Error("Enter final points from 0 to "+maximum+".");
  const criteria=review.criteria.map(row=>({...row}));
  const resolved=new Set(Array.isArray(review.teacherResolvedCriteria)?review.teacherResolvedCriteria:[]);
  const target=criteria[index];
  if(!(Number(target.pendingPoints)>0||resolved.has(index)))
    throw Error("This criterion has no pending points to resolve.");
  target.awardedPoints=score;target.pendingPoints=0;resolved.add(index);
  const confirmations=new Set(Array.isArray(review.teacherConfirmationCriteria)?
    review.teacherConfirmationCriteria:[]);
  confirmations.delete(index);
  return summarizeBulkReview({
    criteria,feedback:String(review.feedback||""),
    teacherConfirmationCriteria:[...confirmations],
    teacherResolvedCriteria:[...resolved]
  });
}

// A score edit should close a learner only on the transition from outstanding
// final scores to fully resolved. Subsequent edits and ordinary renders retain
// the learner's disclosure state, including explicit teacher reopening.
export function collapseAfterFinalCriterion(before,after){
  const outstanding=review=>Array.isArray(review?.criteria)&&review.criteria.some(row=>Number(row.pendingPoints)>0);
  return outstanding(before)&&!outstanding(after);
}

export function readBulkExternalResponse(raw,{batchId,allowedRefs,task,parseResponse}){
  let parsed;
  try{parsed=typeof raw==="string"?JSON.parse(raw):raw;}
  catch{throw Error("External batch response is not valid JSON.");}
  if(!parsed||parsed.format!==BULK_RESPONSE_FORMAT||parsed.batchId!==batchId||
     !Array.isArray(parsed.results)||!parsed.results.length)
    throw Error("External batch format or request ID does not match the current batch.");
  if(parsed.results.length>allowedRefs.size)
    throw Error("External batch contains more results than requested.");
  const found=new Set(),validated=[];
  for(const row of parsed.results){
    const key=String(row?.ref||"");
    if(!allowedRefs.has(key)||found.has(key))
      throw Error("External response contains an unknown or duplicated anonymous reference.");
    found.add(key);
    const suggestion=parseResponse(
      typeof row.response==="string"?row.response:JSON.stringify(row.response),{task,expectedCheckpointRef:allowedRefs.get(key)?.receiptDigest||""}
    );
    validated.push({ref:key,suggestion,review:bulkSuggestionState(suggestion,task)});
  }
  return validated;
}

function matchesDraftRevision(row,item){
  return !!row&&(item.expectedDraftRevision!=null?
    row.gradeStatus==="draft"&&Number(row.gradeRevision)===item.expectedDraftRevision:!row.gradeStatus);
}
export function bulkSaveableStages({staged,saveSelection,rows}){
  // Evaluation selection and private-draft selection are independent.
  // A valid imported result stays saveable even after the teacher clears the
  // original selection used to prepare the external package.
  const byId=new Map((rows||[]).map(row=>
    [String(row.submissionId||row.evidenceId||row.recordId||""),row]));
  return [...staged.values()].filter(item=>{
    const row=byId.get(item.key);
    return saveSelection.has(item.key)&&item.review?.saveEligible===true&&
      matchesDraftRevision(row,item)&&row.bulkReady!==false&&
      !["reopened","revision_requested"].includes(row.status)&&
      Number(row.version)===Number(item.version);
  });
}

// The roster, selection and empty-state UI use the same evidence eligibility.
export function bulkRowBlocker(task,row){
  if(!row||!String(row.submissionId||row.evidenceId||row.recordId||""))return "No original evidence";
  if(task?.historicalRubricMode==="scalar_manual")return "Original rubric unavailable · manual score only";
  if(row.gradeException)return "Original grade conflict";
  if(row.evidenceException)return "Original evidence conflict";
  if(row.rosterOnly||row.activityOnly||row.gradeOnly)return "No qualifying frozen submission";
  if(["reopened","revision_requested"].includes(row.status))return "Revision requested";
  if(task?.submissionSource==="github"){
    if(task.legacyCompatibility&&(row.checkpointGradeable===true||row.recoveredContributionGradeable===true&&!row.receiptOnly))return "";
    if(task.legacyCompatibility&&row.hasSubmission!==true){
      if(row.manualCheckpointGradeable===true)return "Approved teacher-gathered checkpoint · individual grading available";
      if(row.discoveryOnly===true)return "Teacher-gathered evidence · verification required";
      return "No student submission · recover or review evidence";
    }
    if(!["submitted","approved","reviewed"].includes(row.status)||!(Number(row.selectedCount)>0))return "No qualifying submitted commits";
  }else if(!["submitted","reviewed"].includes(row.status))return "No qualifying frozen submission";
  return "";
}

export function nextBulkSelection(rows,{excluded=new Set(),limit=BULK_MAX_BATCH,reevaluate=false}={}){
  const ids=[],maximum=Math.min(BULK_MAX_BATCH,Math.max(0,Math.floor(limit)));
  if(!maximum)return ids;
  for(const row of rows||[]){
    const id=String(row?.submissionId||row?.evidenceId||row?.recordId||"");
    if(!id||ids.includes(id)||excluded.has(id)||(reevaluate?row.gradeStatus!=="draft"||!(Number(row.gradeRevision)>0):!!row.gradeStatus)||row.bulkReady===false||
      ["reopened","revision_requested"].includes(row.status))continue;
    ids.push(id);
    if(ids.length>=maximum)break;
  }
  return ids;
}

export function canClearCompletedBulkExchange({referenceMap,staged,rows,savedIds}){
  if(staged.size)return false;
  return ![...referenceMap.values()].some(original=>{
    const current=(rows||[]).find(row=>
      String(row?.submissionId||row?.evidenceId||row?.recordId||"")===original.key);
    return !current||(!original.savedInExchange&&!savedIds.has(original.key)&&(!current.gradeStatus||original.expectedDraftRevision!=null));
  });
}

// Presentation-only exchange state; canonical draft eligibility and save
// transactions remain unchanged. Partial responses must still be importable.
export function bulkExchangeAction({hasExchange=false,stagedCount=0,savedCount=0,awaitingCount=0,saving=false,busy=false}={}){
  const review=stagedCount>0,active=hasExchange||review||savedCount>0||saving;
  return {
    visible:active,
    label:saving?"Saving drafts…":review?(savedCount>0?"Review remaining evaluations":"Open evaluated batch"):hasExchange?"Import evaluated batch":"Batch completed",
    action:review?"review":hasExchange?"import":"none",
    disabled:busy||saving||(!review&&!hasExchange),
    importRemaining:hasExchange&&review&&awaitingCount>0
  };
}

export function createV4BulkEvaluationController({
  root,scoped,migrationApi,assessmentApi,submissionApi,generalSubmissionApi,
  githubEvidenceApi,gradeApi,verificationApi,prepareGithubEvidence,
  buildPackage,parseResponse,generateContent,evaluationJSON,evaluateApprovedContribution,
  setBusy,isBusy,onSaved
}){
  if(!root)return {onInbox(){},reset(){}};
  const el=id=>root.querySelector("#"+id);
  const checkboxList=el("gbV4BulkRoster"),status=el("gbV4BulkStatus"),
    errors=el("gbV4BulkExceptions"),stagedList=el("gbV4BulkStaged"),
    payload=el("gbV4BulkPayload");
  const btn=id=>el(id);
  const reviewDialog=el("gbV4BulkReviewDialog"),reviewBody=el("gbV4BulkReviewBody");
  let task=null,rows=[],selection=new Set(),saveSelection=new Set(),staged=new Map(),
    exceptions=new Map(),batchId="",referenceMap=new Map(),stopped=false,
    running=false,schoolSignature="",scopeGeneration=0,autoSelectNext=true,reevaluate=false,
    verifiedEvidence=new Set(),evidenceNotes=new Map(),savedInBatch=new Set(),saving=false;
  const supported=t=>BULK_SOURCE_TYPES.includes(t?.submissionSource);
  const batchLimit=()=>bulkBatchLimit(task);
  const historicalGithub=()=>Boolean(task?.legacyCompatibility&&task.submissionSource==="github");
  // Submission eligibility is a frozen student receipt, not an approval toggle.
  // Only external links still need a separate human artifact inspection.
  const requiresArtifactReview=()=>task?.submissionSource==="link";
  const key=row=>String(row.submissionId||row.evidenceId||row.recordId||"");
  const eligibleStatus=row=>!!row&&(reevaluate?row.gradeStatus==="draft"&&Number(row.gradeRevision)>0:!row.gradeStatus);
  const selectedEligible=()=>rows.filter(row=>selection.has(key(row))&&
    eligibleStatus(row)&&row.bulkReady!==false&&
    !["reopened","revision_requested"].includes(row.status));
  const candidates=()=>selectedEligible().filter(row=>
    !staged.has(key(row))&&!exceptions.has(key(row))&&
    ![...referenceMap.values()].some(item=>item.key===key(row)&&!item.savedInExchange));
  const saveable=()=>bulkSaveableStages({staged,saveSelection,rows}).filter(item=>
    !requiresArtifactReview()||(verifiedEvidence.has(item.key)&&
      String(evidenceNotes.get(item.key)||"").trim().length>=15));
  const appendStatus=(message)=>{status.textContent=message;el("gbV4BulkReviewStatus").textContent=message;};
  function openStagedReview(){
    if(!staged.size||running||isBusy()||reviewDialog.open||root.hidden)return;
    reviewDialog.showModal();
    el("gbV4BulkReviewTitle").focus({preventScroll:true});
  }
  function updateSaveControls(){
    const ready=saveable(),disabled=running||isBusy()||!ready.length;
    for(const id of ["gbV4BulkSave","gbV4BulkReviewSave"]){
      btn(id).disabled=disabled;
      btn(id).textContent="Save "+ready.length+" eligible draft"+(ready.length===1?"":"s");
    }
  }
  function closeStagedReview(){if(reviewDialog.open)reviewDialog.close();}
  function awaitingResponses(){return [...referenceMap.values()].filter(item=>!item.savedInExchange&&!staged.has(item.key)).length;}
  function exchangeAction(){return bulkExchangeAction({hasExchange:Boolean(batchId),stagedCount:staged.size,savedCount:savedInBatch.size,awaitingCount:awaitingResponses(),saving,busy:running||isBusy()});}

  const taskKey=t=>t?(t.legacyCompatibility?"legacy:":"native:")+
    String(t.legacyAssessmentId||t.taskId)+":"+String(t.legacyOfferingId||""):"";
  function render(){
    const ready=selectedEligible(),remaining=candidates(),saveReady=saveable();
    root.hidden=!supported(task);
    if(root.hidden){closeStagedReview();return;}
    const maximum=batchLimit();
    const ungraded=rows.filter(row=>!row.gradeStatus&&row.bulkReady).length;
    const drafts=rows.filter(row=>row.gradeStatus==="draft"&&row.bulkReady&&row.gradeRevision>0).length;
    const excluded=rows.filter(row=>!row.bulkReady&&!row.gradeStatus).length;
    el("gbV4BulkSummary").textContent="Bulk evaluation · "+ungraded+" ungraded"+(drafts?" · "+drafts+" drafts":"");
    const recovered=rows.filter(row=>!row.gradeStatus&&row.manualCheckpointGradeable===true&&row.recoveredContributionGradeable!==true&&!row.gradeException&&!row.evidenceException).length;
    const discovered=rows.filter(row=>!row.gradeStatus&&row.discoveryOnly===true&&row.manualCheckpointGradeable!==true&&!row.gradeException&&!row.evidenceException).length;
    const recoveryNote=[recovered?recovered+" approved teacher-gathered checkpoints can be graded individually.":"",discovered?discovered+" teacher-gathered records need evidence review.":""].filter(Boolean).join(" ");
    el("gbV4BulkAvailability").textContent=[task?.historicalRubricMode==="scalar_manual"?"Original rubric unavailable. Use manual scoring.":ungraded||drafts?(excluded?excluded+" ungraded rows require individual review.":""):"No eligible submissions or drafts for bulk evaluation. Inspect the roster for reasons.",recoveryNote].filter(Boolean).join(" ");
    el("gbV4BulkCounts").textContent=selection.size+"/"+maximum+
      " selected for this batch · "+ready.length+(reevaluate?" drafts · ":" ungraded · ")+
      staged.size+" suggestions staged · "+saveReady.length+
      " ready to save · "+exceptions.size+" exceptions";
    btn("gbV4BulkRun").disabled=running||isBusy()||remaining.length===0;
    btn("gbV4BulkExport").disabled=running||isBusy()||remaining.length===0||Boolean(batchId);
    btn("gbV4BulkDiscard").hidden=!batchId;
    btn("gbV4BulkDiscard").disabled=running||isBusy();
    const action=exchangeAction();
    btn("gbV4BulkImport").textContent=action.label;
    btn("gbV4BulkImport").disabled=action.disabled;
    btn("gbV4BulkImportRemaining").hidden=!action.importRemaining;
    btn("gbV4BulkImportRemaining").disabled=running||isBusy();
    updateSaveControls();
    const pendingLearners=[...staged.values()].filter(item=>item.review.criteria.some(row=>Number(row.pendingPoints)>0)).length;
    const pendingCriteria=[...staged.values()].reduce((sum,item)=>sum+item.review.criteria.filter(row=>Number(row.pendingPoints)>0).length,0);
    const awaiting=awaitingResponses();
    const summary=(staged.size+savedInBatch.size)+" evaluated · "+pendingLearners+" need final scores ("+pendingCriteria+" criteria) · "+saveReady.length+" selected to save · "+savedInBatch.size+" saved"+(awaiting?" · "+awaiting+" awaiting response":"");
    el("gbV4BulkReviewBar").hidden=!action.visible;
    el("gbV4BulkReviewSummary").textContent=summary;
    el("gbV4BulkReviewProgress").textContent=summary;
    el("gbV4BulkReviewTask").textContent=task?.title||"";
    btn("gbV4BulkReviewClose").disabled=running||isBusy();
    if(!staged.size&&!running)closeStagedReview();
    btn("gbV4BulkSelect").disabled=running||isBusy();
    btn("gbV4BulkSelect").textContent="Select next "+maximum+" ungraded";
    btn("gbV4BulkReevaluate").disabled=running||isBusy()||!rows.some(row=>row.gradeStatus==="draft"&&Number(row.gradeRevision)>0&&row.bulkReady!==false);
    btn("gbV4BulkReevaluate").textContent="Re-evaluate drafts"+(reevaluate?" (selected mode)":"");
    btn("gbV4BulkRun").textContent="Run Internal AI (up to "+maximum+")";
    btn("gbV4BulkExport").textContent="Prepare External AI batch (up to "+maximum+")";
    btn("gbV4BulkClear").disabled=running||isBusy();
    btn("gbV4BulkRetry").disabled=running||isBusy()||exceptions.size===0;
    btn("gbV4BulkStop").hidden=!running;
    checkboxList.replaceChildren();
    for(const row of rows){
      const id=key(row);
      const line=document.createElement("label");
      line.className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
      const input=document.createElement("input");input.type="checkbox";
      input.className="mt-1";input.checked=selection.has(id);
      input.disabled=running||isBusy()||!eligibleStatus(row)||row.bulkReady===false||
        ["reopened","revision_requested"].includes(row.status)||
        (!selection.has(id)&&selection.size>=maximum);
      input.addEventListener("change",()=>{
        if(input.checked){
          if(selection.size>=maximum){
            appendStatus("A batch can contain at most "+maximum+
              " learners. Deselect one before adding another.");
            input.checked=false;
            return;
          }
          selection.add(id);
        }else selection.delete(id);
        autoSelectNext=false;
        render();
      });
      const text=document.createElement("span");text.className="min-w-0";
      text.textContent=String(row.studentName||"Learner")+" · version "+row.version+
        (row.gradeStatus==="published"?" · Published (protected)":row.gradeStatus==="draft"?" · Draft":
          row.status==="reopened"?" · revision requested":
          row.bulkReady===false?" · "+row.bulkBlocker:
          staged.has(id)?" · suggestion staged":" · needs evaluation");
      line.append(input,text);checkboxList.append(line);
    }
    // Keep disclosure state and scroll position across grade, selection and
    // save renders. The staged Map remains the single source of draft data.
    const expanded=new Map([...stagedList.children].map(line=>[line.dataset.reviewKey,line.open]));
    const reviewScroll=reviewBody.scrollTop;
    stagedList.replaceChildren();
    for(const data of staged.values()){
      const line=document.createElement("details");
      line.dataset.reviewKey=data.key;
      line.open=expanded.get(data.key)===true;
      line.className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4 text-sm";
      const summary=document.createElement("summary");
      summary.className="cursor-pointer font-bold text-slate-900 py-1 break-words";
      const student=rows.find(row=>key(row)===data.key);
      summary.textContent=(student?.studentName||"Learner")+
        " · "+data.source+" · "+data.review.awarded+" pts"+
        (data.review.pending?" · "+data.review.pending+" pending":"")+
        (data.review.reason?" · "+data.review.reason:" · eligible draft");
      line.append(summary);
      // External artifacts remain available for actual teacher inspection.
      // Never replace an exact pinned GitHub SHA with a moving branch URL.
      const links=data.reviewLinks||{};
      const addEvidenceLink=(title,url)=>{
        if(typeof url!=="string"||!url.startsWith("https://"))return;
        const anchor=document.createElement("a");
        anchor.textContent=title;
        anchor.href=url;anchor.target="_blank";anchor.rel="noopener noreferrer";
        anchor.className="mt-2 mr-3 inline-block font-bold text-indigo-700 underline";
        line.append(anchor);
      };
      if(links.repository&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(links.repository)&&
         /^[a-f0-9]{40}$/i.test(links.checkpointSha||"")){
        addEvidenceLink("Open submitted checkpoint ↗",
          "https://github.com/"+links.repository+"/tree/"+links.checkpointSha+(links.sourcePath?"/"+links.sourcePath.split("/").map(encodeURIComponent).join("/"):""));
        const commits=(links.commits||[]).filter(sha=>/^[a-f0-9]{40}$/i.test(sha));
        if(commits.length){
          const details=document.createElement("details");
          details.className="mt-2 rounded-lg border border-slate-200 p-2";
          const summary=document.createElement("summary");
          summary.className="cursor-pointer font-semibold text-indigo-800";
          summary.textContent="Show commits ("+commits.length+")";
          details.append(summary);
          for(const sha of commits){
            const anchor=document.createElement("a");
            anchor.textContent="Commit "+sha.slice(0,12)+" ↗";
            anchor.href="https://github.com/"+links.repository+"/commit/"+sha;
            anchor.target="_blank";anchor.rel="noopener noreferrer";
            anchor.className="mt-2 mr-3 inline-block font-bold text-indigo-700 underline";
            details.append(anchor);
          }
          line.append(details);
        }
      }
      if(links.submissionUrl)addEvidenceLink("Open submitted artifact ↗",links.submissionUrl);
      const submitted=rows.find(row=>key(row)===data.key);
      const stillGradeable=Boolean(matchesDraftRevision(submitted,data)&&
        !["reopened","revision_requested"].includes(submitted.status)&&
        Number(submitted.version)===Number(data.version));
      if(requiresArtifactReview()&&data.review.saveEligible){
        const label=document.createElement("label");
        label.className="mt-2 flex items-start gap-2 text-xs font-semibold text-amber-950";
        const check=document.createElement("input");check.type="checkbox";
        check.className="mt-0.5";check.checked=verifiedEvidence.has(data.key);
        check.disabled=running||isBusy();
        check.addEventListener("change",()=>{
          if(check.checked)verifiedEvidence.add(data.key);
          else verifiedEvidence.delete(data.key);
          render();
        });
        label.append(check,document.createTextNode(
          historicalGithub()?
            "I inspected the approved checkpoint, individual contribution evidence and attribution limits.":
            "I opened this student's external submission and verified its actual contents against the rubric."));
        const noteLabel=document.createElement("label");
        noteLabel.className="mt-2 block text-xs font-bold text-amber-950";
        noteLabel.textContent="Individual teacher review note (at least 15 characters)";
        const note=document.createElement("textarea");
        note.rows=2;note.maxLength=3000;note.className="mt-1 w-full border border-amber-300 rounded-lg p-2";
        note.value=evidenceNotes.get(data.key)||"";
        note.placeholder=historicalGithub()?
          "Describe inspected commits and attribution limitations.":
          "Describe the inspected linked artifact and evidence used for grading.";
        note.disabled=running||isBusy();
        note.addEventListener("input",()=>{
          evidenceNotes.set(data.key,note.value);
          updateSaveControls();
        });
        noteLabel.append(note);
        line.append(label,noteLabel);
      }
      if(data.review.saveEligible){
        const include=document.createElement("label");
        include.className="mt-2 flex items-center gap-2 text-xs font-semibold text-indigo-900";
        const input=document.createElement("input");input.type="checkbox";
        input.checked=saveSelection.has(data.key)&&stillGradeable;
        input.disabled=!stillGradeable||running||isBusy();
        input.addEventListener("change",()=>{
          if(input.checked)saveSelection.add(data.key);
          else saveSelection.delete(data.key);
          render();
        });
        include.append(input,document.createTextNode(stillGradeable?
          "Include this result when saving drafts":
          "Already graded, reopened, or changed version — cannot save from this batch"));
        line.append(include);
      }
      const feedback=document.createElement("p");
      feedback.className="mt-3 rounded-lg bg-slate-50 p-3 whitespace-pre-wrap break-words leading-relaxed text-slate-700";
      feedback.textContent=data.review.feedback;
      line.append(feedback);
      (data.review.criteria||[]).forEach((row,index)=>{
        const rubric=task?.rubric?.[index]||{},maximum=Number(rubric.points||0);
        const entry=document.createElement("div");
        entry.className="mt-3 rounded-lg border p-3 sm:p-4 break-words text-slate-700 "+(row.pendingPoints?"border-amber-300 bg-amber-50/60":"border-slate-200 bg-white");
        const heading=document.createElement("h4");
        heading.className="font-bold text-slate-900";
        heading.textContent=String(rubric.name||"Criterion "+(index+1))+" · "+row.awardedPoints+" / "+maximum+(row.pendingPoints?" · "+row.pendingPoints+" pending":"");
        const text=document.createElement("p");text.className="mt-2 whitespace-pre-wrap leading-relaxed";
        text.textContent=row.comment;
        entry.append(heading,text);
        const resolved=new Set(data.review.teacherResolvedCriteria||[]);
        if(Number(row.pendingPoints)>0||resolved.has(index)){
          const resolution=document.createElement("label");
          resolution.className="mt-2 flex flex-wrap items-center gap-2 font-bold text-indigo-950";
          resolution.append(document.createTextNode("Final points"));
          const input=document.createElement("input");
          input.type="number";input.min="0";input.max=String(maximum);
          input.step="0.01";input.inputMode="decimal";
          input.className="w-28 min-h-11 rounded-md border border-indigo-300 bg-white px-3 py-2 text-base";
          input.dataset.finalCriterion=String(index);
          input.dataset.pendingScore=Number(row.pendingPoints)>0?"true":"false";
          input.setAttribute("aria-label","Final points for "+String(rubric.name||"criterion "+(index+1)));
          if(resolved.has(index)&&Number(row.pendingPoints)===0)input.value=String(row.awardedPoints);
          else input.placeholder="0–"+maximum;
          input.disabled=!stillGradeable||running||isBusy();
          input.addEventListener("change",()=>{
            try{
              const previous=data.review;
              data.review=resolveBulkPendingCriterion(previous,task,index,input.value);
              if(collapseAfterFinalCriterion(previous,data.review))line.open=false;
              if(data.review.saveEligible&&stillGradeable)saveSelection.add(data.key);
              else saveSelection.delete(data.key);
              appendStatus((student?.studentName||"Learner")+" · "+
                String(rubric.name||"criterion "+(index+1))+" resolved. "+
                data.review.pending+" pending point"+(data.review.pending===1?"":"s")+" remain.");
              render();
              const current=[...stagedList.children].find(item=>item.dataset.reviewKey===data.key);
              if(current){
                const next=current.open?current.querySelector('input[data-pending-score="true"]'):current.querySelector("summary");
                if(next&&reviewDialog.open){next.focus({preventScroll:true});next.scrollIntoView({block:"nearest"});}
              }
            }catch(error){
              const message=error?.message||"Enter a valid final criterion score.";
              input.setCustomValidity(message);input.reportValidity();appendStatus(message);
            }
          });
          input.addEventListener("input",()=>input.setCustomValidity(""));
          resolution.append(input,document.createTextNode("/ "+maximum));
          entry.append(resolution);
        }
        line.append(entry);
      });
      stagedList.append(line);
    }
    reviewBody.scrollTop=reviewScroll;
    errors.replaceChildren();
    for(const [id,message] of exceptions){
      const row=rows.find(item=>key(item)===id);
      const line=document.createElement("p");line.className="text-xs text-rose-800";
      line.textContent=(row?.studentName||"Submission")+" · "+String(message).slice(0,300);
      errors.append(line);
    }
  }
  function reset(){
    scopeGeneration++;stopped=true;
    task=null;rows=[];selection.clear();saveSelection.clear();staged.clear();exceptions.clear();
    verifiedEvidence.clear();evidenceNotes.clear();
    referenceMap.clear();batchId="";payload.value="";savedInBatch.clear();saving=false;
    el("gbV4BulkResponse").value="";
    stopped=false;running=false;autoSelectNext=true;reevaluate=false;
    schoolSignature="";appendStatus("");closeStagedReview();stagedList.replaceChildren();reviewBody.scrollTop=0;render();
  }
  function onInbox({task:next,rows:nextRows,gradeMap,schoolId}){
    const signature=String(schoolId||"")+":"+taskKey(next);
    if(signature!==schoolSignature){
      scopeGeneration++;stopped=true;
      closeStagedReview();stagedList.replaceChildren();reviewBody.scrollTop=0;appendStatus("");
      selection.clear();saveSelection.clear();staged.clear();exceptions.clear();referenceMap.clear();
      verifiedEvidence.clear();evidenceNotes.clear();
      batchId="";payload.value="";el("gbV4BulkResponse").value="";savedInBatch.clear();saving=false;
      autoSelectNext=true;reevaluate=false;schoolSignature=signature;
    }
    task=next;rows=(nextRows||[]).map(row=>{
      const gradeStatus=gradeMap?.get(row.studentUid)?.status||row.gradeStatus||null;
      const gradeRevision=Number(gradeMap?.get(row.studentUid)?.revision||row.gradeRevision||0);
      const bulkBlocker=bulkRowBlocker(next,row);
      return {...row,gradeStatus,gradeRevision,bulkBlocker,bulkReady:!bulkBlocker};
    });
    const available=new Set(rows.map(key));
    for(const id of selection)if(!available.has(id)||
      !eligibleStatus(rows.find(row=>key(row)===id))||rows.find(row=>key(row)===id)?.bulkReady===false)selection.delete(id);
    for(const id of staged)if(!available.has(id)){
      staged.delete(id);saveSelection.delete(id);
    }
    if(autoSelectNext){
      selection=new Set(nextBulkSelection(rows,{
        excluded:new Set([...staged.keys(),...exceptions.keys()]),
        limit:batchLimit()
      }));
      autoSelectNext=false;
    }
    if(selection.size>batchLimit())
      selection=new Set([...selection].slice(0,batchLimit()));
    render();
  }
  /**
   * One grading pipeline, different evidence transports. Every inspect call
   * re-reads the canonical source and current grade; save_draft does it again
   * transactionally. Historical sources remain in their original collections.
   */
  async function inspect(row,{forExternal=false}={}){
    if(!task||!supported(task))throw Error("Choose a supported deployed assessment.");
    const id=key(row),source=task.submissionSource;
    if(!id)throw Error("No submitted version was selected.");
    let result;
    if(task.legacyCompatibility){
      result=await scoped(migrationApi,source==="github"?
        "legacy_github_inspect":"legacy_review_inspect",{
        legacyAssessmentId:task.legacyAssessmentId,
        ...(task.legacyOfferingId?{legacyOfferingId:task.legacyOfferingId}:{}),
        ...(source==="github"?{legacyEvidenceId:id}:{legacySubmissionId:id})
      });
    }else{
      const api=source==="studio"?submissionApi:
        source==="github"?githubEvidenceApi:generalSubmissionApi;
      if(!api)throw Error("This source does not yet have a V4 evidence adapter.");
      const [snapshot,grade,privateConfig]=await Promise.all([
        scoped(api,"inspect",{taskId:task.taskId,
          ...(source==="github"?{evidenceId:id}:{submissionId:id})}),
        scoped(gradeApi,"get_draft",{taskId:task.taskId,studentUid:row.studentUid}),
        scoped(assessmentApi,"get_private",{taskId:task.taskId})
      ]);
      result={snapshot,grade:grade.grade,
        checkingInstructions:privateConfig?.checkingInstructions||""};
    }
    const expectedDraftRevision=reevaluate?Number(row.gradeRevision):null;
    if(reevaluate?result.grade?.status!=="draft"||Number(result.grade.revision)!==expectedDraftRevision:!!result.grade||!!row.gradeStatus)
      throw Error("Grade status or revision changed; refresh before evaluation. Published grades are protected.");
    let snapshot=result.snapshot;
    if(!snapshot||Number(snapshot.version)!==Number(row.version))
      throw Error("The frozen submission version changed; refresh submissions.");
    const gradeable=source==="github"?
      (["submitted","approved","reviewed"].includes(snapshot.status)&&
        (snapshot.hasSubmission!==false&&(snapshot.selectedCommitShas?.length>0||snapshot.checkpointOnly===true&&task.legacyCompatibility&&row.checkpointGradeable===true)||task.legacyCompatibility&&row.recoveredContributionGradeable===true&&!row.receiptOnly&&snapshot.hasSubmission===false&&/^[a-f0-9]{64}$/i.test(snapshot.recoveredContributionDigest||""))):
      ["submitted","reviewed"].includes(snapshot.status);
    if(!gradeable)
      throw Error("No student-submitted GitHub commits or other gradeable frozen evidence were found.");
    if(source==="studio"){
      if(!snapshot.contentDigest||!Array.isArray(snapshot.files)||!snapshot.files.length)
        throw Error("Frozen Studio source or checksum changed; refresh submissions.");
      if(!snapshot.automaticVerification&&verificationApi){
        try{
          const verified=task.legacyCompatibility?
            await scoped(verificationApi,"verify_legacy",{
              submissionId:id,revision:Number(snapshot.version)
            }):
            await scoped(verificationApi,"verify_school",{
              taskId:task.taskId,submissionId:id,version:Number(snapshot.version)
            });
          snapshot={...snapshot,automaticVerification:verified?.verification||null};
        }catch(error){
          snapshot={...snapshot,automaticVerification:{
            status:"verification_unavailable",matchesSubmittedSource:false,
            limitations:[String(error?.message||"Runtime verification could not be established.")]
          }};
        }
      }
    }else if(source==="github"){
      if(typeof prepareGithubEvidence!=="function")
        throw Error("The approved GitHub source inspector is unavailable.");
      snapshot=await prepareGithubEvidence({task,snapshot});
    }else if(source==="text"){
      if(!snapshot.submissionDigest||!String(snapshot.payload?.response||"").trim())
        throw Error("The frozen essay or written response is incomplete.");
    }else if(source==="link"){
      if(!snapshot.submissionDigest||!String(snapshot.payload?.url||"").startsWith("https://"))
        throw Error("The frozen submission link is unavailable.");
    }
    const digest=snapshot.contentDigest||snapshot.submissionDigest||
      snapshot.evidenceDigest||(
        source==="github"?snapshot.checkpointSha+":"+
          String(snapshot.evidenceRevision??snapshot.version):"");
    const reviewLinks=source==="github"?{
      repository:snapshot.repository,sourcePath:snapshot.sourcePath||"",
      checkpointSha:snapshot.checkpointSha,
      commits:(snapshot.selectedCommitShas||[]).slice(0,20)
    }:source==="link"?{submissionUrl:snapshot.payload.url}:{};
    const context={
      task,snapshot,checkingInstructions:result.checkingInstructions||""
    };
    return {key:id,row,expectedDraftRevision,version:snapshot.version,digest,reviewLinks,
      evidenceRevision:Number(snapshot.evidenceRevision??snapshot.version),
      checkpointSha:snapshot.checkpointSha||"",receiptDigest:snapshot.checkpointOnly?snapshot.evidenceDigest:null,
      recoveredContributionDigest:snapshot.teacherRecovered===true?snapshot.recoveredContributionDigest:null,
      sourceLanguage:snapshot.sourceLanguage||"",
      ...(forExternal?{evaluationData:buildGeneralExternalEvaluationData(context)}:
        {packageText:buildPackage(context),...(typeof evaluateApprovedContribution==="function"&&snapshot.contributionBasis==="historical_approved_contributions"?{approvedEvaluationContext:context}:{})})
    };
  }
  async function execute(title,work){
    if(running||isBusy()||!task)return;
    running=true;stopped=false;setBusy(true);render();
    try{await work();}
    catch(error){appendStatus(title+" stopped: "+(error?.message||error));}
    finally{running=false;setBusy(false);render();}
  }
  async function processBatch(){
    const session=scopeGeneration;
    const work=candidates().slice(0,batchLimit());
    if(!work.length){appendStatus("No selected submissions remain.");return;}
    await execute("Bulk evaluation",async()=>{
      if(!batchId&&!staged.size)savedInBatch.clear();
      let done=0;
      for(const row of work){
        if(stopped)break;
        const id=key(row);
        appendStatus("Evaluating "+(done+1)+" of "+work.length+
          " in this batch · "+(row.studentName||"Learner")+".");
        try{
          const frozen=await inspect(row);
          if(session!==scopeGeneration)break;
          const {approvedEvaluationContext,...stage}=frozen;
          let parsed;
          if(approvedEvaluationContext){
            parsed=await evaluateApprovedContribution({...approvedEvaluationContext,onProgress:progress=>{
              if(session===scopeGeneration)appendStatus("Verified contributions · "+progress.stage+" "+progress.completed+"/"+progress.total+" · "+(row.studentName||"Learner"));
            }});
          }else{
            const result=await generateContent({contents:[{parts:[{text:frozen.packageText}]}],generationConfig:{responseMimeType:"application/json",temperature:0.2,maxOutputTokens:8192}},{purpose:"evaluation",signal:AbortSignal.timeout(100000)});
            parsed=await evaluationJSON({ok:true,json:async()=>result});
          }
          if(session!==scopeGeneration)break;
          const suggestion=parseResponse(JSON.stringify(parsed),{task,expectedCheckpointRef:frozen.receiptDigest||""});
          const review=bulkSuggestionState(suggestion,task);
          staged.set(id,{...stage,source:"internal_ai",suggestion,review});
          if(review.saveEligible)saveSelection.add(id);
          else saveSelection.delete(id);
          exceptions.delete(id);
        }catch(error){
          if(session!==scopeGeneration)break;
          exceptions.set(id,error?.message||"Evaluation failed");
        }
        if(session!==scopeGeneration)break;
        done++;render();
      }
      appendStatus(done+" evaluation(s) processed · "+
        staged.size+" staged · "+exceptions.size+
        " exceptions. No grades saved or published. Run again for the next batch.");
    });
    if(session===scopeGeneration&&staged.size)openStagedReview();
  }
  async function exportBatch(){
    if(batchId){appendStatus("Finish or discard the existing external exchange before preparing another.");return;}
    const session=scopeGeneration;
    const work=candidates().slice(0,batchLimit());
    if(!work.length){appendStatus("No ungraded submissions selected.");return;}
    await execute("External package",async()=>{
      const nextBatchId=crypto.randomUUID();
      const refs=new Map(),included=[],deferred=[],oversized=[];
      let nextPayload="";
      for(const row of work){
        if(stopped)break;
        const id=key(row);
        try{
          const frozen=await inspect(row,{forExternal:true});
          if(session!==scopeGeneration)break;
          const ref=crypto.randomUUID(),entry={ref,evaluationData:frozen.evaluationData};
          const fitted=fitCompactBulkExternalEvaluationPackage({
            batchId:nextBatchId,entries:[...included,entry],task
          });
          if(fitted.included.length===included.length){
            if(included.length)deferred.push(id);
            else{
              oversized.push(id);
              exceptions.set(id,"This learner's complete frozen evidence exceeds the "+
                BULK_MAX_PACKAGE_CHARACTERS.toLocaleString()+
                "-character External AI budget even alone. Review individually.");
            }
          }else{
            included.push(entry);
            refs.set(ref,frozen);
            nextPayload=fitted.serialized;
            exceptions.delete(id);
          }
        }catch(error){
          if(session!==scopeGeneration)break;
          exceptions.set(id,error?.message||"Could not export frozen source");
        }
        if(session!==scopeGeneration)break;
        appendStatus(included.length+" learner(s) fit within "+
          BULK_MAX_PACKAGE_CHARACTERS.toLocaleString()+" characters · "+
          deferred.length+" deferred · "+oversized.length+" too large individually.");
      }
      if(session!==scopeGeneration)return;
      if(!included.length)throw Error("No complete frozen submissions fit the "+
        BULK_MAX_PACKAGE_CHARACTERS.toLocaleString()+
        "-character budget. Individually oversized learners need separate review.");
      // Only included refs are valid for import; deferred students retain their
      // original submissions and grades and remain available for later batches.
      if(!staged.size)savedInBatch.clear();
      batchId=nextBatchId;referenceMap=refs;payload.value=nextPayload;
      el("gbV4BulkResponse").value="";
      selection=new Set(included.map(item=>refs.get(item.ref).key));
      autoSelectNext=false;
      const exchange=payload.closest("details");
      if(exchange)exchange.open=true;
      payload.scrollIntoView({block:"nearest"});
      appendStatus(included.length+" of "+work.length+" selected learners packaged ("+
        nextPayload.length.toLocaleString()+"/"+
        BULK_MAX_PACKAGE_CHARACTERS.toLocaleString()+" characters); "+
        deferred.length+" deferred to a later batch; "+oversized.length+
        " require individual review. Only packaged learners remain selected. "+
        "Copy this JSON and keep its batch references unchanged. No grades saved.");
      render();
    });
  }
  async function importBatch(){
    if(running||isBusy())return;
    if(!batchId||!referenceMap.size){appendStatus("Prepare a batch package before importing.");return;}
    let incoming;
    try{
      incoming=readBulkExternalResponse(el("gbV4BulkResponse").value,{
        batchId,allowedRefs:referenceMap,task,parseResponse
      });
    }catch(error){appendStatus(error?.message||"External batch invalid.");return;}
    let imported=0,skipped=0;
    for(const row of incoming){
      const frozen=referenceMap.get(row.ref),current=rows.find(item=>key(item)===frozen?.key);
      if(!frozen||frozen.savedInExchange||staged.has(frozen.key)||!matchesDraftRevision(current,frozen)||current.bulkReady===false||Number(current.version)!==Number(frozen.version)){skipped++;continue;}
      imported++;
      staged.set(frozen.key,{...frozen,source:"external_ai",
        suggestion:row.suggestion,review:row.review});
      // The teacher explicitly exported this submission for assessment.
      // Its result is selected for saving independently of the bulk roster.
      if(row.review.saveEligible)saveSelection.add(frozen.key);
      else saveSelection.delete(frozen.key);
      exceptions.delete(frozen.key);
    }
    appendStatus(imported+" external suggestion(s) staged"+(skipped?" · "+skipped+" already staged, saved or changed":"")+". "+
      "Zero/pending scores remain flagged. Review the summary, then Save eligible drafts.");
    if(imported){const exchange=el("gbV4BulkExchange");if(exchange)exchange.open=false;}
    render();if(imported)openStagedReview();
  }
  async function saveDrafts(){
    const session=scopeGeneration;
    const eligible=saveable();
    if(!eligible.length){appendStatus("No eligible evaluations selected.");return;}
    if(!confirm("Save "+eligible.length+" evaluation(s) as drafts? Selected re-evaluations replace only the verified draft revision. Published grades remain protected; pending points must be completed before publication."))return;
    saving=true;
    try{await execute("Bulk save",async()=>{
      let saved=0,skipped=0;
      const savedIds=new Set();
      for(const item of eligible){
        if(stopped||session!==scopeGeneration)break;
        appendStatus("Saving verified draft "+(saved+skipped+1)+"/"+eligible.length+"…");
        try{
          const details={
            criteria:item.review.criteria,feedback:item.review.feedback,
            draftSource:item.source,reviewSuggested:item.review.reviewSuggested===true,
            ...(item.expectedDraftRevision!=null?{expectedDraftRevision:item.expectedDraftRevision}:{onlyIfUngraded:true}),
            ...(task.submissionSource==="link"?{
              externalArtifactVerified:verifiedEvidence.has(item.key),
              artifactReviewNote:String(evidenceNotes.get(item.key)||"").trim()
            }:{})
          };
          if(task.legacyCompatibility&&task.submissionSource==="github"){
            await scoped(migrationApi,"legacy_github_save_draft",{
              legacyAssessmentId:task.legacyAssessmentId,
              ...(task.legacyOfferingId?{legacyOfferingId:task.legacyOfferingId}:{}),
              legacyEvidenceId:item.key,
              expectedEvidenceRevision:item.evidenceRevision,
              expectedEvidenceRevisionMode:"canonical",
              expectedCheckpointSha:item.checkpointSha,
              ...(item.receiptDigest?{expectedReceiptDigest:item.receiptDigest}:{}),
              ...(item.recoveredContributionDigest?{expectedRecoveredContributionDigest:item.recoveredContributionDigest}:{}),
              expectedGradeRevision:item.expectedDraftRevision??0,
              ...details
            });
          }else if(task.legacyCompatibility){
            await scoped(migrationApi,"legacy_review_save_draft",{
              legacyAssessmentId:task.legacyAssessmentId,
              ...(task.legacyOfferingId?{legacyOfferingId:task.legacyOfferingId}:{}),
              legacySubmissionId:item.key,
              expectedSubmissionVersion:item.version,
              expectedSnapshotHash:item.digest,
              ...details
            });
          }else{
            await scoped(gradeApi,"save_draft",{
              taskId:task.taskId,studentUid:item.row.studentUid,
              submissionVersion:item.version,...details
            });
          }
          if(session!==scopeGeneration)break;
          staged.delete(item.key);saveSelection.delete(item.key);
          verifiedEvidence.delete(item.key);evidenceNotes.delete(item.key);
          exceptions.delete(item.key);selection.delete(item.key);
          savedIds.add(item.key);savedInBatch.add(item.key);
          saved++;
        }catch(error){
          if(session!==scopeGeneration)break;
          exceptions.set(item.key,error?.message||"Could not save grade draft");skipped++;
        }
        if(session!==scopeGeneration)break;
        render();
      }
      if(saved&&session===scopeGeneration){
        // Do not throw away a partial external response or an unsaved staged
        // evaluation. Only retire the package after every export reference has
        // been saved (or already appears graded in the current inbox).
        for(const [ref,entry] of referenceMap)if(savedIds.has(entry.key))referenceMap.set(ref,{...entry,savedInExchange:true});
        const clearedExchange=canClearCompletedBulkExchange({
          referenceMap,staged,rows,savedIds
        });
        if(clearedExchange){
          batchId="";referenceMap.clear();payload.value="";
          el("gbV4BulkResponse").value="";
          const exchange=payload.closest("details");
          if(exchange)exchange.open=false;
        }
        // The actual saved records are reloaded from the server; only then
        // select the next 20 still-ungraded learners. This avoids retrying
        // already-saved students and leaves failed evaluations visible.
        selection.clear();reevaluate=false;autoSelectNext=true;
        await onSaved();
        if(session===scopeGeneration){
          appendStatus(saved+" draft(s) saved; "+skipped+
            " failed or changed. Nothing was published. "+
            selection.size+" next ungraded learner(s) selected."+
            (clearedExchange?" The completed JSON exchange was cleared.":
              " Unfinished evaluation data was retained for recovery."));
          render();
        }
      }else{
        appendStatus(saved+" draft(s) saved; "+skipped+
          " failed or changed. Nothing was published.");
      }
    });}finally{saving=false;render();}
  }
  btn("gbV4BulkRun").addEventListener("click",()=>void processBatch());
  btn("gbV4BulkExport").addEventListener("click",()=>void exportBatch());
  btn("gbV4BulkImport").addEventListener("click",()=>{const action=exchangeAction();if(action.disabled)return;if(action.action==="review")openStagedReview();else if(action.action==="import"){const exchange=el("gbV4BulkExchange");if(!exchange.open){exchange.open=true;el("gbV4BulkResponse").focus();return;}void importBatch();}});
  btn("gbV4BulkImportRemaining").addEventListener("click",()=>void importBatch());
  btn("gbV4BulkSave").addEventListener("click",()=>void saveDrafts());
  btn("gbV4BulkReviewSave").addEventListener("click",()=>void saveDrafts());
  btn("gbV4BulkReviewClose").addEventListener("click",closeStagedReview);
  reviewDialog.addEventListener("cancel",event=>{if(running||isBusy())event.preventDefault();});
  btn("gbV4BulkStop").addEventListener("click",()=>{
    stopped=true;appendStatus("Stop requested. Finishing the current evaluation before stopping.");
  });
  btn("gbV4BulkReevaluate").addEventListener("click",()=>{
    reevaluate=true;autoSelectNext=false;
    selection=new Set(nextBulkSelection(rows,{reevaluate:true,excluded:new Set([...staged.keys(),...exceptions.keys()]),limit:batchLimit()}));
    appendStatus(selection.size+" existing draft(s) selected. Published grades remain protected.");render();
  });
  btn("gbV4BulkSelect").addEventListener("click",()=>{
    reevaluate=false;
    selection=new Set(nextBulkSelection(rows,{
      excluded:new Set([...staged.keys(),...exceptions.keys()]),
      limit:batchLimit()
    }));
    autoSelectNext=false;
    appendStatus(selection.size?selection.size+" ungraded learners selected (maximum "+
      batchLimit()+").":"No additional ungraded learners are available.");
    render();
  });
  btn("gbV4BulkClear").addEventListener("click",()=>{
    selection.clear();autoSelectNext=false;render();
  });
  btn("gbV4BulkRetry").addEventListener("click",()=>{
    exceptions.clear();
    appendStatus("Exceptions cleared. Failed submissions may now be retried.");
    render();
  });
  btn("gbV4BulkDiscard").addEventListener("click",()=>{
    if(running||isBusy()||!batchId||!confirm("Discard the current external JSON exchange? Staged suggestions and saved grades are retained."))return;
    batchId="";referenceMap.clear();payload.value="";el("gbV4BulkResponse").value="";
    appendStatus("External exchange discarded. Staged suggestions and saved grades are unchanged.");render();
  });
  btn("gbV4BulkCopy").addEventListener("click",async()=>{
    if(!payload.value)return;
    try{
      await navigator.clipboard.writeText(payload.value);
      appendStatus("External batch package copied. Keep its anonymous references intact.");
    }catch{
      payload.focus();payload.select();
      appendStatus("Clipboard permission unavailable. The package is selected: copy it manually.");
    }
  });
  render();
  return {onInbox,reset,hasUnsaved:()=>staged.size>0||referenceMap.size>0};
}
