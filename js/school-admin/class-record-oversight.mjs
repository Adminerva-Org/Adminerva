import {app} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {observedAcademicCallable} from "../core/academic-callable-diagnostics.mjs?v=20261128-academic-trace";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";

import {createGradeApprovalPanel,pickerApprovalScope} from "./grade-approval-panel.mjs?v=20261214-conduct-attendance-evidence1";
const el=id=>document.getElementById(id);
const approvalPanel=createGradeApprovalPanel(el("cro-grade-approval"),{allowPolicy:true});
const api=observedAcademicCallable("schoolClassRecordAdmin",httpsCallable(getFunctions(app,"asia-southeast1"),"schoolClassRecordAdmin"));
const list=el("cro-list"),status=el("cro-status"),search=el("cro-search"),filter=el("cro-filter");
const auditDialog=el("cro-audit-dialog"),auditList=el("cro-audit-list");
let picker=null,records=null,busy=false;
let overviewRequest=0,auditRequest=0;
const deepLinkParams=new URLSearchParams(location.search);
const deepLinkOfferingId=String(deepLinkParams.get("offeringId")||"");
const deepLinkAudit=deepLinkParams.get("audit")==="1";
const deepLinkAssessment=String(deepLinkParams.get("assessmentId")||"").slice(0,128);
const deepLinkSection=String(deepLinkParams.get("originalSection")||"").slice(0,160);
let deepLinkHandled=false;

function node(tag,className,text){
  const item=document.createElement(tag);
  if(className)item.className=className;
  if(text!==undefined)item.textContent=String(text);
  return item;
}
function scoped(action,details={}){
  if(!picker?.scope.current)return Promise.reject(new Error("Choose a verified school first."));
  const lease=picker.scope.lease();
  return api({schoolId:lease.schoolId,action,...details}).then(response=>{
    picker.scope.assertLease(lease);
    return response.data;
  });
}
function when(value){
  const date=Number(value);
  if(!Number.isFinite(date)||date<=0)return "Time unavailable";
  return new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"}).format(new Date(date));
}
function scoreText(value){return value===null||value===undefined?"blank":String(value)}
function finalizationLabel(record){
  if(!record.finalization)return "Not finalized";
  const parts=["Finalized rev "+record.finalization.revision];
  if(record.finalization.releasedRevision)parts.push("Final Grade released rev "+record.finalization.releasedRevision);
  if(record.finalization.layoutChangedSinceFinalization)parts.push("layout changed afterward");
  return parts.join(" · ");
}
function visible(record){
  const terms=search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack=[
    record.subjectName,record.sectionName,record.termName,record.yearName,record.programName,
    ...(record.teacherNames||[])
  ].join(" ").toLowerCase();
  if(!terms.every(term=>haystack.includes(term)))return false;
  if(filter.value==="not_finalized")return !record.finalization;
  if(filter.value==="finalized")return Boolean(record.finalization);
  if(filter.value==="released")return Boolean(record.finalization?.releasedRevision);
  if(filter.value==="layout_changed")return Boolean(record.finalization?.layoutChangedSinceFinalization);
  if(filter.value==="policy_issue")return ["missing","ambiguous"].includes(record.gradingPolicy?.state);
  return true;
}
function renderSummary(){
  if(records===null){
    for(const id of ["cro-total","cro-finalized","cro-released","cro-changed","cro-policy-issues"])el(id).textContent="—";
    return;
  }
  el("cro-total").textContent=records.length;
  el("cro-finalized").textContent=records.filter(row=>row.finalization).length;
  el("cro-released").textContent=records.filter(row=>row.finalization?.releasedRevision).length;
  el("cro-changed").textContent=records.filter(row=>row.finalization?.layoutChangedSinceFinalization).length;
  el("cro-policy-issues").textContent=records.filter(row=>["missing","ambiguous"].includes(row.gradingPolicy?.state)).length;
}
function chip(text,kind=""){
  const c=node("span","cro-chip "+(kind==="released"?"border-emerald-200 bg-emerald-50 text-emerald-800":
    kind==="warning"?"border-amber-200 bg-amber-50 text-amber-900":""),text);
  return c;
}
function renderRecords(){
  renderSummary();list.replaceChildren();
  if(records===null)return;
  const rows=records.filter(visible);
  if(!rows.length){
    list.append(node("p","text-sm text-slate-600 py-8 text-center md:col-span-2",
      records.length?"No Class Records match the current filters.":"No Class Records have been created for this school yet."));
    return;
  }
  for(const record of rows){
    const card=node("article","cro-card");
    const top=node("div","flex items-start justify-between gap-3");
    const info=node("div","min-w-0");
    info.append(node("h3","font-extrabold text-slate-900",record.subjectName+" · "+record.sectionName));
    info.append(node("p","text-sm text-slate-600 mt-1",[record.termName,record.yearName,record.programName].filter(Boolean).join(" · ")));
    info.append(node("p","text-xs text-slate-500 mt-2",
      (record.teacherNames?.length?record.teacherNames.join(", "):"No active assigned teacher")+" · sheet rev "+record.sheetRevision));
    top.append(info);
    if(record.finalization?.releasedRevision)top.append(chip("Released","released"));
    else if(record.finalization)top.append(chip("Finalized"));
    else top.append(chip("Working"));
    card.append(top);

    const metrics=node("div","flex flex-wrap gap-1.5 mt-3");
    metrics.append(
      chip(record.activeColumnCount+" active"),
      chip(record.releasedColumnCount+" student-visible",record.releasedColumnCount?"released":""),
      chip(record.manualColumnCount+" manual"),
      chip(record.assessmentColumnCount+" linked"),
      chip(record.archivedColumnCount+" archived")
    );
    const policy=record.gradingPolicy||{state:"missing",label:"No grading policy"};
    metrics.append(chip(policy.state==="resolved"?"Policy · "+policy.label:
      policy.state==="ambiguous"?"Grading policy conflict":"No grading policy",
      policy.state==="resolved"?"released":"warning"));
    card.append(metrics);
    const final=node("p","text-sm font-semibold mt-3 "+(record.finalization?.layoutChangedSinceFinalization?"text-amber-800":"text-slate-700"),
      finalizationLabel(record));
    card.append(final);
    if(record.updatedAt)card.append(node("p","text-xs text-slate-500 mt-1","Class Record updated "+when(record.updatedAt)));
    const actions=node("div","flex flex-wrap gap-2 mt-4");
    const audit=node("button","cro-btn primary","View audit history");audit.type="button";
    audit.addEventListener("click",()=>void openAudit(record));actions.append(audit);
    if(["missing","ambiguous"].includes(record.gradingPolicy?.state)){
      const policyLink=node("a","cro-btn","Fix grading policy");
      policyLink.href="school-grading-schemes.html";
      policyLink.textContent=record.gradingPolicy.state==="ambiguous"?"Resolve policy conflict":"Add matching policy";
      actions.append(policyLink);
    }
    card.append(actions);list.append(card);
  }
}
function setBusy(value,message=""){
  busy=value;el("cro-refresh").disabled=value||!picker?.scope.current?.roles.includes("school_admin");
  if(message)status.textContent=message;
}
function layoutChangeText(change){
  if(change.type==="added")return change.columnLabel+" added"+
    (change.after?.studentVisibility==="released"?" and released to students":".");
  const pieces=[];
  const before=change.before||{},after=change.after||{};
  if(before.label!==after.label)pieces.push("label: "+(before.label||"—")+" → "+(after.label||"—"));
  if(before.category!==after.category)pieces.push("category: "+(before.category||"—")+" → "+(after.category||"—"));
  if(Boolean(before.archived)!==Boolean(after.archived))pieces.push(after.archived?"archived":"restored");
  if(before.studentVisibility!==after.studentVisibility)pieces.push(
    "student visibility: "+(before.studentVisibility||"hidden")+" → "+(after.studentVisibility||"hidden"));
  return change.columnLabel+(pieces.length?" · "+pieces.join(" · "):" updated");
}
function eventDetails(event){
  const host=node("div","mt-3 text-sm text-slate-700");
  if(event.action==="class_record_manual_scores_saved"){
    const details=node("details","rounded-lg border border-slate-200 bg-slate-50 p-3");
    const summary=node("summary","cursor-pointer font-bold",event.changes.length+" score change"+(event.changes.length===1?"":"s"));
    details.append(summary);
    const rows=node("div","grid gap-1.5 mt-2");
    for(const change of event.changes){
      rows.append(node("p","text-sm",change.personName+": "+scoreText(change.before)+" → "+scoreText(change.after)));
    }
    details.append(rows);host.append(details);
  }else if(event.action==="class_record_cell_status_saved"){
    host.append(node("p","",[
      event.personName||"Student",event.columnLabel||"Class Record column",
      (event.beforeStatus||"normal")+" → "+(event.afterStatus||"normal")
    ].join(" · ")));
  }else if(event.action==="class_record_layout_saved"){
    if(event.columnChanges?.length){
      const details=node("details","rounded-lg border border-slate-200 bg-slate-50 p-3");
      details.open=event.columnChanges.length<=4;
      details.append(node("summary","cursor-pointer font-bold",event.columnChanges.length+" field-level column change"+(event.columnChanges.length===1?"":"s")));
      const rows=node("div","grid gap-1.5 mt-2");
      for(const change of event.columnChanges)rows.append(node("p","text-sm",layoutChangeText(change)));
      details.append(rows);host.append(details);
    }else{
      host.append(node("p","text-slate-600",
        "Historical layout event · field-level differences were not stored for this older revision."));
    }
    const meta=node("div","flex flex-wrap gap-1.5 mt-2");
    if(event.activeColumnCount!==null)meta.append(chip(event.activeColumnCount+" active"));
    meta.append(chip(event.releasedColumnCount+" student-visible"),chip(event.archivedColumnCount+" archived"));
    host.append(meta);
    if(event.categoryWeights?.length){
      host.append(node("p","text-xs text-slate-500 mt-2",
        "Weights: "+event.categoryWeights.map(row=>row.category+" "+row.weight+"%").join(" · ")));
    }
  }else if(event.action==="class_record_period_finalized"){
    host.append(node("p","",("Frozen revision "+(event.revision||"—"))+
      (event.studentCount?" · "+event.studentCount+" students":"")+
      (event.sheetRevision?" · sheet rev "+event.sheetRevision:"")));
  }else if(event.action==="class_record_final_grade_released"){
    host.append(node("p","","Frozen Final Grade revision "+(event.revision||"—")+" released to students."));
  }else if(event.action==="class_record_final_grade_withdrawn"){
    host.append(node("p","","Student visibility withdrawn for frozen Final Grade revision "+(event.revision||"—")+"."));
  }else{
    host.append(node("p","text-slate-600","No additional structured details were stored for this event."));
  }
  return host;
}
function renderAudit(result){
  auditList.replaceChildren();
  el("cro-audit-context").textContent=[
    result.offering?.subjectName,result.offering?.sectionName,result.offering?.termName,result.offering?.yearName
  ].filter(Boolean).join(" · ");
  const events=result.events||[];
  if(!events.length){
    auditList.append(node("p","text-sm text-slate-600 py-8 text-center","No Class Record audit events have been recorded for this offering."));
    return;
  }
  for(const event of events){
    const card=node("article","cro-event");
    const top=node("div","flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2");
    const info=node("div");
    info.append(node("h3","font-extrabold text-slate-900",event.actionLabel));
    info.append(node("p","text-xs text-slate-500 mt-1",event.actorName+" · "+when(event.createdAt)));
    top.append(info);
    if(event.revision)top.append(chip("Revision "+event.revision));
    card.append(top,eventDetails(event));auditList.append(card);
  }
}
async function openAudit(record){
  if(busy||!records?.includes(record))return;
  const request=++auditRequest;
  auditList.replaceChildren(node("p","text-sm text-slate-600 py-8 text-center","Loading Class Record audit history…"));
  el("cro-audit-status").textContent="";
  el("cro-audit-context").textContent=record.subjectName+" · "+record.sectionName;
  auditDialog.showModal();
  try{
    const result=await scoped("audit",{offeringId:record.offeringId});
    if(request!==auditRequest||!auditDialog.open)return;
    renderAudit(result);
    el("cro-audit-status").textContent=(result.events||[]).length+" audit event"+((result.events||[]).length===1?"":"s")+" loaded.";
  }catch(error){
    if(request!==auditRequest||!auditDialog.open)return;
    auditList.replaceChildren(node("p","text-sm text-rose-700 py-6",error?.message||"Audit history could not be loaded."));
  }
}
async function load(){
  if(!picker?.scope.current?.roles.includes("school_admin"))return;
  const request=++overviewRequest;
  setBusy(true,"Loading school Class Record oversight…");
  let deepLinkRecord=null;
  try{
    const result=await scoped("overview");
    if(request!==overviewRequest)return;
    records=result.records||[];
    el("cro-legacy-heading").closest("section").hidden=result.historicalRecoveryAllowed!==true;
    showCustodyOfferings();
    if(deepLinkAssessment&&!el("cro-legacy-id").value){
      el("cro-legacy-id").value=deepLinkAssessment;
      originalSearch.value=deepLinkAssessment;
      el("cro-legacy-section").value=deepLinkSection;
      if(records.some(row=>row.offeringId===deepLinkOfferingId))
        custodyOffering.value=deepLinkOfferingId;
    }
    renderRecords();
    status.textContent=records.length+" Class Record"+(records.length===1?"":"s")+" loaded. Oversight is read-only.";
    if(!deepLinkHandled&&deepLinkOfferingId){
      deepLinkRecord=records.find(record=>record.offeringId===deepLinkOfferingId)||null;
      deepLinkHandled=true;
      if(!deepLinkRecord)status.textContent="The requested Class Record is not available in this verified school.";
    }
  }catch(error){
    if(request!==overviewRequest)return;
    records=null;renderRecords();status.textContent=error?.message||"Class Record oversight could not be loaded.";
  }finally{if(request===overviewRequest)setBusy(false);}
  if(request===overviewRequest&&deepLinkRecord){
    search.value=[deepLinkRecord.subjectName,deepLinkRecord.sectionName].filter(Boolean).join(" ");
    renderRecords();
    if(deepLinkAudit)void openAudit(deepLinkRecord);
  }
}

const custodyForm=el("cro-legacy-form"),custodyOffering=el("cro-legacy-offering");
const custodyStatus=el("cro-legacy-result"),custodyApproval=el("cro-legacy-approval");
let verifiedCustody=null,custodyBusy=false,multiRecovery=null;
const custodyMatches=el("cro-legacy-matches");
let custodyGeneration=0;
const originalSearch=el("cro-legacy-search-title");
const originalSearchButton=el("cro-legacy-search-button");
const originalSearchResults=el("cro-legacy-search-results");
const originalSearchStatus=el("cro-legacy-search-status");
function resetCustody(){
  ++custodyGeneration;verifiedCustody=null;multiRecovery=null;custodyApproval.hidden=true;custodyStatus.textContent="";
  custodyMatches.replaceChildren();custodyMatches.hidden=true;
  el("cro-legacy-approve").hidden=false;
  el("cro-legacy-revoke-details").open=false;
  el("cro-legacy-reason").value="";
}
function showCustodyOfferings(){
  const previous=custodyOffering.value;
  custodyOffering.replaceChildren(new Option("Choose an offering…",""));
  const shown=new Set();
  for(const row of records||[]){
    if(!row.offeringId||shown.has(row.offeringId))continue;
    shown.add(row.offeringId);
    custodyOffering.add(new Option([row.subjectName,row.sectionName,row.termName,row.yearName]
      .filter(Boolean).join(" · "),row.offeringId));
  }
  custodyOffering.value=shown.has(previous)?previous:"";
}
function custodyFields(){
  return {assessmentId:el("cro-legacy-id").value.trim(),
    offeringId:custodyOffering.value,originalSection:el("cro-legacy-section").value.trim()};
}
function setCustodyBusy(value){
  custodyBusy=value;
  for(const id of ["cro-legacy-id","cro-legacy-offering","cro-legacy-section","cro-legacy-reason","cro-legacy-find-classes","cro-legacy-preview","cro-legacy-approve","cro-legacy-revoke","cro-legacy-search-title","cro-legacy-search-button"])
    el(id).disabled=value;
  for(const button of custodyMatches.querySelectorAll("button[data-custody-approve]"))button.disabled=value;
  if(!value&&verifiedCustody)el("cro-legacy-approve").disabled=!verifiedCustody.eligible||
    verifiedCustody.approvalAllowed===false;
}
function recoveryStatus(row){
  if(row.eligible&&row.approvalAllowed===false)return "Source verification requires additional review";
  return ({already_approved:"Already recovered",existing_custody_review_required:"Existing custody requires review",overlapping_class_rosters:"Overlapping student identities",
    original_section_review_required:"Confirm the original section",maximum_reconciliation_required:"Original maximum score needs review",
    identity_reconciliation_required:"Student identities do not sufficiently match",original_submission_or_grade_not_found:"No matching original submissions or grades",
    historical_issuance_not_verified:"Saved grades do not verify enough students",
    self_approval_grade_evidence_required:"Original student grades need verification",
    self_approval_source_evidence_required:"Not enough original submissions or grades match these students",
    verification_required:row.message||"Verification required",ready_for_school_admin_approval:"Ready to recover",
    active:"Recovered",failed:row.message||"Approval failed"})[row.status]||row.status||"Review required";
}
async function approveMatchedClass(row,source){
  if(custodyBusy||!row.eligible||row.approvalAllowed===false)return;
  const generation=custodyGeneration,lease=picker.scope.lease();
  setCustodyBusy(true);
  custodyStatus.textContent="Linking verified original assessment to "+row.sectionName+"…";
  try{
    await scoped("approve_legacy_custody",{assessmentId:source.assessmentId,
      offeringId:row.offeringId,originalSection:row.originalSection});
    if(generation!==custodyGeneration)return;
    picker.scope.assertLease(lease);
    row.status="active";row.eligible=false;
    custodyStatus.textContent="Access approved for "+row.sectionName+
      ". Original scores and evidence were preserved. Open Review & Grade or Class Record.";
    renderRecoveryClasses(source);
  }catch(error){
    if(generation!==custodyGeneration)return;
    row.status="failed";row.message=error?.message||"Access approval failed.";
    custodyStatus.textContent=row.message;
    renderRecoveryClasses(source);
  }finally{setCustodyBusy(false);}
}
function renderRecoveryClasses(result){
  custodyMatches.replaceChildren();custodyMatches.hidden=false;
  for(const row of result.candidates){
    const item=node("div","rounded-lg border border-slate-200 p-3 flex flex-wrap items-center gap-3");
    if(row.eligible&&row.approvalAllowed!==false){
      const approve=node("button","cro-btn primary","Approve class access");
      approve.type="button";
      approve.dataset.custodyApprove="true";
      approve.addEventListener("click",()=>void approveMatchedClass(row,result));
      item.append(approve);
    }
    const details=node("div","min-w-0 flex-1");
    details.append(node("p","font-bold",row.sectionName),
      node("p","text-sm text-slate-600",recoveryStatus(row)+
        (row.rosterCount!=null?" · "+row.verifiedStudentCount+"/"+row.rosterCount+" matched · "+row.originalSourceRecordCount+" source identities":"")));
    item.append(details);
    if(row.status==="active"||row.status==="already_approved"){
      const link=node("a","cro-btn","Class Record");
      link.href="class-record.html?"+new URLSearchParams({offering:row.offeringId}).toString();item.append(link);
      const review=node("a","cro-btn","Review & Grade");
      review.href="school-gradebook.html?"+new URLSearchParams({view:"review",task:"legacy:"+result.assessmentId+"@"+row.offeringId,offeringId:row.offeringId}).toString();item.append(review);
    }else if(row.status==="original_section_review_required"){
      const button=node("button","cro-btn","Verify manually");button.type="button";
      button.addEventListener("click",()=>{
        if(![...custodyOffering.options].some(option=>option.value===row.offeringId))
          custodyOffering.add(new Option(row.sectionName,row.offeringId));
        custodyOffering.value=row.offeringId;resetCustody();el("cro-legacy-section").focus();
      });item.append(button);
    }
    custodyMatches.append(item);
  }
}
function renderExactOriginal(result){
  originalSearchResults.replaceChildren();
  el("cro-legacy-id").value=result.assessmentId;
  const card=node("article","rounded-lg border border-indigo-200 bg-white p-3");
  card.append(node("strong","text-sm",result.title||"Original assessment"),
    node("p","text-xs text-slate-600 mt-1","Original ID: "+result.assessmentId),
    node("p","text-xs text-slate-600",
      "Original owner UID: "+(result.originalOwnerUid||"Not recorded")+
      " · source field: "+result.ownerField),
    node("p","text-xs text-slate-600",
      "Saved grades: "+result.gradeCount+" ("+result.publishedCount+
      " published, "+result.unpublishedCount+" unpublished) · evidence: "+result.evidenceCount+
      (result.countsTruncated?" · partial counts":"")));
  if(result.ownerMatchesSignedInAdmin)
    card.append(node("p","text-xs text-indigo-800 mt-1",
      "The original owner UID matches this login. You may use the original-owner historical assessment import; no custody reassignment is required."));
  if(result.originalOwnerNeedsReconciliation)
    card.append(node("p","text-xs text-amber-800 mt-1",
      "This issued historical source has a different recorded owner. A school-verified class/roster and independent approval are required to link its grades."));
  const verify=node("button","cro-btn mt-2","Match to official classes");
  verify.type="button";
  verify.addEventListener("click",()=>{
    if(custodyBusy)return;
    if(!custodyOffering.value){
      originalSearchStatus.textContent="Select a destination class to verify student identities; the original source has already been found.";
      custodyOffering.focus();return;
    }
    el("cro-legacy-section").value=result.originalSections?.length===1?result.originalSections[0]:"";
    el("cro-legacy-find-classes").click();
  });
  card.append(verify);
  originalSearchResults.append(card);
}
function renderOriginalSources(result){
  originalSearchResults.replaceChildren();
  for(const source of result.candidates||[]){
    const card=node("article","rounded-lg border border-slate-200 bg-white p-3");
    card.append(node("strong","text-sm",source.title),
      node("p","text-xs text-slate-600",
        source.verifiedPeople+" verified class learners · original ID "+source.assessmentId+
        (source.originalSections?.length?" · "+source.originalSections.join(", "):" · no original section field")));
    const select=node("button","cro-btn mt-2","Verify this original");
    select.type="button";
    select.addEventListener("click",()=>{
      if(custodyBusy)return;
      resetCustody();
      el("cro-legacy-id").value=source.assessmentId;
      el("cro-legacy-section").value=source.originalSections?.length===1?source.originalSections[0]:"";
      custodyStatus.textContent="Checking original source against matching classes…";
      el("cro-legacy-find-classes").click();
    });
    card.append(select);originalSearchResults.append(card);
  }
  if(!result.candidates?.length)
    originalSearchResults.append(node("p","text-sm text-slate-600",
      result.message||"No source has sufficient original grade evidence for this class."));
}
originalSearchButton.addEventListener("click",()=>void(async()=>{
  if(custodyBusy)return;
  const query=originalSearch.value.trim();
  if(query.length<2){
    originalSearchStatus.textContent="Enter the assessment title or exact Firestore ID.";originalSearch.focus();return;
  }
  const exactId=/^id:\\s*([A-Za-z0-9_-]{1,128})$/i.exec(query)?.[1]||
    (/^[A-Za-z0-9]{20}$/.test(query)?query:"");
  if(!exactId&&!custodyOffering.value){
    originalSearchStatus.textContent="Select a destination class for title search, or enter the exact assessment ID to inspect without a class.";
    custodyOffering.focus();return;
  }
  resetCustody();const generation=custodyGeneration;setCustodyBusy(true);
  originalSearchResults.replaceChildren();originalSearchStatus.textContent="Matching original grade evidence…";
  let resolvedOriginal=null;
  try{
    if(exactId){
      const result=await scoped("inspect_legacy_custody_source",{assessmentId:exactId});
      if(generation!==custodyGeneration)return;
      renderExactOriginal(result);
      originalSearchStatus.textContent="Original assessment verified. Its saved grades and evidence remain unchanged.";
      resolvedOriginal=result;
    }else{
      const result=await scoped("find_legacy_custody_sources",{offeringId:custodyOffering.value,query});
      if(generation!==custodyGeneration)return;
      renderOriginalSources(result);
      originalSearchStatus.textContent=(result.candidates||[]).length+
        " original source candidate(s). Linking still requires verified class identity and custody.";
    }
  }catch(error){
    if(generation===custodyGeneration)originalSearchStatus.textContent=error?.message||"Original grade-backed source search unavailable.";
  }finally{setCustodyBusy(false);}
  if(resolvedOriginal&&generation===custodyGeneration&&custodyOffering.value){
    // Continue only after re-enabling the matching action; disabled buttons
    // cannot dispatch a click while the exact-ID lookup is still busy.
    el("cro-legacy-section").value=resolvedOriginal.originalSections?.length===1?
      resolvedOriginal.originalSections[0]:"";
    el("cro-legacy-find-classes").click();
  }
})());
originalSearch.addEventListener("keydown",event=>{
  if(event.key==="Enter"){event.preventDefault();originalSearchButton.click();}
});
el("cro-legacy-find-classes").addEventListener("click",()=>void(async()=>{
  if(custodyBusy)return;
  if(!custodyForm.reportValidity())return;
  resetCustody();const generation=custodyGeneration;setCustodyBusy(true);
  custodyStatus.textContent="Matching original records to classes…";
  try{
    const result=await scoped("discover_legacy_custody_classes",custodyFields());
    if(generation!==custodyGeneration)return;
    multiRecovery=result;
    const ready=result.candidates.filter(row=>row.eligible&&row.approvalAllowed!==false).length;
    const unsupported=result.candidates.some(row=>row.status==="self_approval_grade_evidence_required");
    custodyStatus.textContent=(result.originalTitle||"Historical assessment")+" · "+
      (ready?ready+" class(es) ready for your School Administrator approval.":
        unsupported?"More original grade evidence is required to approve access to your own class.":
        "No class ready to link. Check the verification status below; no grades have been modified.");
    renderRecoveryClasses(result);
    // Each verified class has one direct approval action beside its evidence.
    // No secondary title/reason form or duplicate class selection.
    custodyApproval.hidden=true;
  }catch(error){if(generation===custodyGeneration)custodyStatus.textContent=error?.message||"Matching classes could not be loaded.";}
  finally{setCustodyBusy(false);}
})());
custodyForm.addEventListener("submit",event=>void (async()=>{
  event.preventDefault();
  if(custodyBusy)return;
  resetCustody();setCustodyBusy(true);
  custodyStatus.textContent="Verifying original assessment, Primary Teacher assignment and preserved student identities…";
  try{
    const result=await scoped("preview_legacy_custody",custodyFields());
    verifiedCustody=result;custodyApproval.hidden=false;
    el("cro-legacy-approve").hidden=!result.eligible||result.approvalAllowed===false;
    const evidenceSummary=(result.verifiedOriginalSourceStudentCount??0)+" unique student(s) with original submissions or grades; "+
      (result.verifiedOriginalGradeStudentCount??0)+" with saved numeric grades (minimum "+result.requiredStudentCount+"). ";
    const blockedBy=({
      maximum_reconciliation_required:"Original maximum score is missing or inconsistent.",
      identity_reconciliation_required:"Not enough official learners match the selected original section.",
      original_submission_or_grade_not_found:"No original submitted evidence or saved grades match this class.",
      historical_issuance_not_verified:"Original numeric grades need verification for delegated access.",
      self_approval_source_evidence_required:"Not enough issued-assessment submissions or grades match this class."
    })[result.status]||"Review the selected original section and student identities.";
    custodyStatus.textContent=(result.originalTitle||"Historical assessment")+" · "+
      (result.originalSection||"Original section resolved from student IDs")+" · "+
      result.verifiedStudentCount+" / "+result.rosterCount+" student identities matched. "+
      evidenceSummary+
      (result.originalMaxScore!=null?"Maximum "+result.originalMaxScore+". ":"Maximum unresolved. ")+
      (result.eligible?"Verified. You can approve access for this class.":blockedBy);
    el("cro-legacy-approve").disabled=!result.eligible||result.approvalAllowed===false;
  }catch(error){custodyStatus.textContent=error?.message||"Historical source could not be verified.";}
  finally{setCustodyBusy(false);if(verifiedCustody&&!verifiedCustody.eligible)
    el("cro-legacy-approve").disabled=true;}
})());
el("cro-legacy-approve").addEventListener("click",()=>void (async()=>{
  if(custodyBusy||!verifiedCustody?.eligible)return;
  if(verifiedCustody.approvalAllowed===false)return;
  setCustodyBusy(true);
  try{
    await scoped("approve_legacy_custody",custodyFields());
    custodyStatus.textContent="Approved for the verified Primary Teacher. Open V4 Review & Grade or Class Record for this offering. Original scores and evidence were not copied.";
    verifiedCustody=null;custodyApproval.hidden=true;
  }catch(error){custodyStatus.textContent=error?.message||"Custody approval failed.";}
  finally{setCustodyBusy(false);}
})());
el("cro-legacy-revoke").addEventListener("click",()=>void (async()=>{
  if(custodyBusy||!verifiedCustody)return;
  const reason=el("cro-legacy-reason").value.trim();
  if(reason.length<20){custodyStatus.textContent="Explain why this existing custody link must be revoked (at least 20 characters).";return;}
  setCustodyBusy(true);
  try{
    await scoped("revoke_legacy_custody",{...custodyFields(),reason});
    custodyStatus.textContent="Legacy custody revoked. The original assessment and student scores remain unchanged.";
    verifiedCustody=null;custodyApproval.hidden=true;
  }catch(error){custodyStatus.textContent=error?.message||"Custody revocation failed.";}
  finally{setCustodyBusy(false);}
})());
el("cro-legacy-id").addEventListener("input",resetCustody);
el("cro-legacy-section").addEventListener("input",resetCustody);
custodyOffering.addEventListener("change",resetCustody);

search.addEventListener("input",renderRecords);
filter.addEventListener("change",renderRecords);
el("cro-refresh").addEventListener("click",()=>void load());
el("cro-audit-close").addEventListener("click",()=>{++auditRequest;auditDialog.close();});

picker=createTenantSchoolPicker({
  host:el("cro-school-switcher"),
  status,
  onBeforeChange:async()=>{
    if(approvalPanel.isBusy())throw Error("Finish the grade approval operation before switching schools.");
    approvalPanel.clear();
    ++overviewRequest;++auditRequest;
    setBusy(true);
    records=null;deepLinkHandled=false;search.value="";filter.value="all";renderRecords();auditList.replaceChildren();
    resetCustody();custodyOffering.replaceChildren(new Option("Choose an offering…",""));
    originalSearch.value="";originalSearchResults.replaceChildren();originalSearchStatus.textContent="";
    el("cro-audit-context").textContent="";el("cro-audit-status").textContent="";
    if(auditDialog.open)auditDialog.close();
  },
  onReady:scope=>{
    if(!scope.current?.roles.includes("school_admin")){
      records=null;renderRecords();setBusy(false);
      status.textContent="School administrator access is required for Class Record oversight.";
      return;
    }
    approvalPanel.setScope(pickerApprovalScope(scope));
    void load();
  }
});
picker.load().catch(error=>{status.textContent=error?.message||"Verified school access is unavailable.";});
