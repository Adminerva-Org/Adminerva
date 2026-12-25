import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs";
import {buildTabularXlsx} from "../core/tabular-xlsx.mjs?v=20261207-1";
import {captureSchoolDocumentExport,admissionDocumentBlob,saveSchoolDocument,schoolDocumentStatus,readAdmissionUpload,chooseAdmissionUpload} from "../core/native-document-export.mjs?v=20261207-school-bound-export1";
import {rosterReviewLabel,preparationLabel,attendanceComparisonLabel,movementLabels,appendCandidatePage,attachReverseReview,reverseReviewLabel,registerWorkingRows} from "./register-working-report.mjs?v=20261207-3";

const get=id=>document.getElementById(id);
const accountReadinessLabel=value=>({school_access_active:"Active school membership (login not verified)",school_access_inactive:"Inactive school access",person_inactive:"Inactive person record",identity_review:"Identity / membership review required",compatibility_identity_review:"Compatibility account review required",registration_required:"Official registration required",guardian_managed:"Guardian-managed; student login not required",registration_review:"Registration account policy needs review",activation_not_enabled:"Roster activation not enabled",email_review_required:"Roster email review required",verified_email_activation_pending:"Verified email activation pending",unavailable:"Account readiness unavailable"})[value]||"Account readiness unavailable";

const endTypeLabel=value=>({
  withdrawal:"Withdrawal",transfer_out:"Transfer out",
  registration_cancelled:"Registration cancelled",progression:"Progression",other:"Other"
})[value]||"";
const progressionTypeLabel=value=>({
  promotion:"Promotion",retention:"Retention",graduation:"Graduation"
})[value]||"Progression";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolEnrollment");
const populationApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
const status=get("en-status"),workspace=get("en-workspace"),form=get("en-register-form");
const requestedSchoolId=(()=>{try{return new URL(location.href).searchParams.get("schoolId")||"";}catch{return "";}})();
let requestedPersonId=(()=>{try{
  const value=new URL(location.href).searchParams.get("personId")||"";
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)?value:"";
}catch{return "";}})();
let picker=null,catalog={years:[],programs:[],terms:[],sections:[],subjects:[],offerings:[]},
  saving=false,draftDirty=false,loadedApplication=null,loadedPerson=null,registrations=[],legacyRegistrations=[],
  registrationChange=null,legacyCleanup=null,progressionChange=null,cohortPreview=null;
const requestVersions={catalog:0,applications:0,registrations:0,legacy:0,candidate:0};
let registrationCursor=null,registrationBusy=false,legacyCursor=null,legacyBusy=false,legacyScanned=false,legacyBlocked=0;
let selectedMoves=new Map(),moveBatch=null;
let refreshVersion=0,progressionPreviewRun=0,historyRun=0,cohortRun=0,cohortLoading=false;
let activeEnrollmentView="overview",overviewRun=0;
let requestedRegistrationId=(()=>{try{const value=new URL(location.href).searchParams.get("registrationId")||"";return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)?value:"";}catch{return "";}})();
let requestedTransfer=(()=>{try{return new URL(location.href).searchParams.get("intent")==="transfer_out";}catch{return false;}})();
let requestedHistory=(()=>{try{return new URL(location.href).searchParams.get("intent")==="history";}catch{return false;}})();
const enrollmentViews={overview:["en-overview"],registrations:["en-registrations","en-legacy-reconciliation-card","en-admin-tools"],applications:["en-applications"],register:["en-register"],progression:["en-progression"],activation:["en-activation"],reports:["en-reports"]};
function showEnrollmentView(view){
  if(!Object.hasOwn(enrollmentViews,view))return;
  activeEnrollmentView=view;
  for(const [key,ids] of Object.entries(enrollmentViews))for(const id of ids){
    get(id).hidden=key!==view||(id==="en-admin-tools"&&!picker?.scope.current?.roles.includes("school_admin"));
  }
  for(const control of document.querySelectorAll("[data-en-view]"))control.setAttribute("aria-pressed",String(control.dataset.enView===view));
  if(view==="overview"&&picker?.scope.current&&!saving)void loadOverview();
}
for(const control of document.querySelectorAll("[data-en-view]"))control.addEventListener("click",()=>showEnrollmentView(control.dataset.enView));

function clearOverview(){++overviewRun;get("en-overview-tasks").replaceChildren();get("en-overview-status").textContent="";get("en-overview-students").href="school-student-records.html";}
async function loadOverview(){
  if(saving||!picker?.scope.current)return;
  const run=++overviewRun,schoolId=picker.scope.current.schoolId,host=get("en-overview-tasks");
  host.replaceChildren();get("en-overview-status").textContent="Loading queues…";
  get("en-overview-students").href="school-student-records.html?schoolId="+encodeURIComponent(schoolId);
  try{
    const data=await perform("registrar_overview");
    if(run!==overviewRun||picker.scope.current?.schoolId!==schoolId)return;
    for(const [group,state,label] of [["applications","submitted","Applications to review"],["applications","needs_information","Needs information"],["applications","accepted","Accepted · enrollment pending"],["documents","requested","New document requests"],["documents","in_review","Documents in review"],["documents","ready","Documents ready"]]){
      const card=document.createElement("div");card.className="en-summary";const heading=document.createElement("strong"),count=document.createElement("p");heading.textContent=label;count.className="text-2xl font-extrabold";count.textContent=String(data[group][state]);card.append(heading,count);
      const action=document.createElement(group==="documents"?"a":"button");action.className="en-btn secondary";action.textContent="Open queue";
      if(group==="documents")action.href="school-student-records.html?schoolId="+encodeURIComponent(schoolId)+"&view=requests&status="+encodeURIComponent(state);
      else{action.type="button";action.addEventListener("click",()=>{if(saving||!discardDraft())return;get("en-application-search").value="";get("en-application-status").value=state;selectedApplications.clear();applications=[];applicationCursor=null;renderApplications();showEnrollmentView("applications");void loadApplications().catch(error=>{status.textContent=error?.message||"Queue unavailable.";});});}
      card.append(action);host.append(card);
    }
    get("en-overview-status").textContent="School-wide open queues · "+dateLabel(data.asOf);
  }catch(error){if(run===overviewRun)get("en-overview-status").textContent=error?.message||"Overview unavailable.";}
}
get("en-overview-refresh").addEventListener("click",()=>void loadOverview());
get("en-overview-new").addEventListener("click",()=>{if(!saving&&discardDraft())showEnrollmentView("register");});
get("en-overview-progression").addEventListener("click",()=>{if(!saving&&discardDraft())showEnrollmentView("progression");});
function assistMode(){
  try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?"assist":"";}catch{return "";}
}
function registrarExportScope(extra){
  const access=()=>picker?.scope.current?.roles.some(role=>["school_admin","registrar"].includes(role))&&picker?.scope.current?.platformOverride!==true;
  if(!access())throw Error("Verified Registrar or School Administrator access is required.");
  return captureSchoolDocumentExport(picker.scope,()=>auth.currentUser?.uid,()=>[access(),assistMode(),...extra()]);
}
function perform(action,details={}){
  const lease=picker.scope.lease();
  return api({schoolId:lease.schoolId,action,...details,...(assistMode()?{platformMode:"assist"}:{})})
    .then(response=>{picker.scope.assertLease(lease);return response.data;});
}
async function latest(source,action,details={}){
  const version=++requestVersions[source];
  try{
    const result=await perform(action,details);
    return version===requestVersions[source]?result:null;
  }catch(error){
    if(version!==requestVersions[source])return null;
    throw error;
  }
}
function setSaving(value){
  saving=value;
  if(value){
    ++refreshVersion;++overviewRun;clearHistoricalRoster();
    for(const source of Object.keys(requestVersions))++requestVersions[source];
    applicationBusy=false;
    if(cohortLoading)invalidateCohortPreview("Enrollment changed. Preview the cohort again.");
  }
  for(const control of form.elements)control.disabled=value;
  get("en-applicant-type").disabled=value||Boolean(loadedPerson);
  for(const control of document.querySelectorAll("#en-overview-refresh, #en-overview-new, #en-overview-tasks button, #en-application-list button, #en-application-list input, #en-registrations-more, #en-legacy-scan, #en-bulk-open, #en-bulk-clear, #en-bulk-form button, #en-bulk-form select, #en-applications-more, #en-correction-form button, #en-correction-form input, #en-correction-form select, #en-correction-form textarea, #en-documents-dialog button, #en-documents-form input, #en-documents-form select, #en-clearance-policy-open, #en-clearance-policy-form button, #en-clearance-policy-form input, #en-clearance-policy-form textarea, #en-clearance-form button, #en-clearance-form input, #en-clearance-form select, #en-clearance-form textarea, #en-template-open, #en-template-form button, #en-template-form select, #en-template-form textarea, #en-requirements-form button, #en-requirements-form input, #en-requirements-form select, #en-requirements-form textarea, #en-clear-application, #en-refresh, #en-refresh-applications, #en-registration-change-dialog button, #en-move-batch-dialog button, #en-move-batch-dialog select, #en-move-batch-dialog textarea, #en-registration-change-form textarea, #en-registration-change-form select, #en-legacy-reconciliation-dialog button, #en-legacy-reconciliation-form textarea, #en-progression-dialog button, #en-progression-form textarea, #en-progression-form select, #en-cohort-form button, #en-cohort-form textarea, #en-cohort-form select"))
    control.disabled=value;
  updateCoursePreview();resetCapacityPreview("move");
  if(!value){
    if(progressionChange){
      refreshProgressionPlacement();
      const payload=progressionFormPayload();
      get("en-progression-confirm").disabled=!progressionChange.preview?.canApply||
        progressionChange.previewSignature!==progressionSignature(payload);
    }
    refreshCohortOptions();
    const cohortReady=!cohortPreview?.attempted&&cohortPreview?.rows?.some(row=>row.preview?.canApply&&!row.applied)&&
      cohortPreview.signature===cohortSignature();
    get("en-cohort-apply").disabled=!cohortReady;
    get("en-cohort-next").disabled=!cohortPreview?.nextCursor||cohortPreview.signature!==cohortSignature();
    updateBulkControls();updateRegistrationControls();if(bulkReview)renderBulkPlan();if(moveBatch)renderMoveBatch();
  }
  syncAdmissionPicker();
}
function discardDraft(){
  return !draftDirty||confirm("Discard the unsaved enrollment details for the current student?");
}
function blank(select,label){
  select.replaceChildren();
  const option=document.createElement("option");
  option.value="";option.textContent=label;option.disabled=true;option.selected=true;
  select.append(option);
}
function options(select,items,label){
  const previous=select.value;blank(select,label);
  for(const item of items){
    const option=document.createElement("option");
    option.value=item.id;option.textContent=item.name||item.id;select.append(option);
  }
  if(items.some(item=>item.id===previous))select.value=previous;
  else if(items.length===1)select.value=items[0].id;
}
function selected(name){return String(form.elements[name].value||"");}
function gradeRequiresStudentEmail(level){
  const raw=String(level||"").trim().toLowerCase();
  return raw==="sned_jhs"||(/^\d+$/.test(raw)&&Number(raw)>=7);
}
function levelLabel(level){
  const special={nursery_prep:"Nursery / Prep",kinder_1:"Kinder 1",kinder_2:"Kinder 2",sned_elem:"SNED · Elementary",sned_jhs:"SNED · Junior High"};
  return special[level]||(/^\d+$/.test(String(level||""))?"Grade "+level:(level||"Level not specified"));
}
function progressionGradeValid(type,sourceLevel,targetLevel){
  const source=String(sourceLevel||"").trim().toLowerCase(),
    target=String(targetLevel||"").trim().toLowerCase();
  if(type==="graduation")return true;
  if(!source||!target)return false;
  if(type==="retention")return source===target;
  if(type!=="promotion"||source===target)return false;
  if(/^\d+$/.test(source)&&/^\d+$/.test(target))return Number(target)===Number(source)+1;
  return true;
}
function dateLabel(value){
  if(!Number.isFinite(Number(value))||Number(value)<=0)return "";
  try{return new Date(Number(value)).toLocaleString(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});}
  catch{return "";}
}
function registrationHistoryState(row){
  if(row.progressionType)return progressionTypeLabel(row.progressionType);
  if(row.status==="ended"&&row.endReasonType)return endTypeLabel(row.endReasonType);
  return row.status==="active"?"Active registration":"Ended registration";
}
function currentSection(){
  return catalog.sections.find(row=>row.id===selected("sectionId"))||null;
}
function updateStudentEmailPolicy(){
  const section=currentSection(),required=gradeRequiresStudentEmail(section?.gradeLevel);
  get("en-student-email-panel").hidden=!required;
  get("en-guardian-account-panel").hidden=required;
  form.elements.studentEmail.required=required;
  form.elements.studentEmailType.required=required;
  if(section&&!required){
    form.elements.studentEmail.value="";
    form.elements.studentEmailType.value="personal";
  }
  return required;
}
function refreshPlacement(){
  const yearId=selected("yearId"),programId=selected("programId");
  const terms=catalog.terms.filter(row=>
    (!yearId||row.yearId===yearId)&&(!programId||row.programId===programId)&&
    !(loadedPerson?.activeRegistrations||[]).some(reg=>reg.yearId===row.yearId&&reg.termId===row.id));
  let sections=catalog.sections.filter(row=>!programId||row.programId===programId);
  if(loadedApplication?.incomingLevel)
    sections=sections.filter(row=>String(row.gradeLevel||"")===String(loadedApplication.incomingLevel));
  options(form.elements.termId,terms,"Choose academic period");
  options(form.elements.sectionId,sections,"Choose section");
  updateCoursePreview();
}
function returningApplicationConflict(yearId){
  return Boolean(yearId&&loadedPerson?.openApplications?.some(item=>!item.yearId||item.yearId===yearId));
}
function renderReturningApplications(){
  const host=get("en-returning-applications"),list=get("en-returning-application-list");
  list.replaceChildren();host.hidden=!loadedPerson;
  if(!loadedPerson)return;
  const personId=loadedPerson.personId,rows=loadedPerson.openApplications;
  get("en-returning-application-status").textContent=!Array.isArray(rows)?"Existing application review unavailable on this server version; the server will still check for duplicates on save.":rows.length?"Review an existing application instead of creating a duplicate for its school year.":"No linked open applications found in the current bounded review.";
  for(const item of rows||[]){
    const row=document.createElement("div");row.className="en-row";
    const label=document.createElement("span");label.textContent=[item.reference,catalog.years.find(y=>y.id===item.yearId)?.name||item.yearId||"Year requires review",item.status.replaceAll("_"," ")].join(" · ");
    const action=document.createElement("button");action.type="button";action.className="en-btn secondary";action.textContent="Review application";
    action.addEventListener("click",()=>void openReturningApplication(personId,item));
    row.append(label,action);list.append(row);
  }
}
async function openReturningApplication(personId,item){
  if(saving||loadedPerson?.personId!==personId||!discardDraft())return;
  const run=++requestVersions.candidate;
  try{
    const result=await perform("list_applications",{applicationId:item.applicationId});
    if(run!==requestVersions.candidate||loadedPerson?.personId!==personId)return;
    const current=result?.items?.[0];
    if(result?.items?.length!==1||current.applicationId!==item.applicationId||current.personId!==personId)
      throw Error("The linked application could not be verified. Refresh the student record.");
    clearLoadedApplication({resetIdentity:true});
    ++requestVersions.applications;applicationBusy=false;selectedApplications.clear();
    applications=[current];applicationCursor=null;
    get("en-application-search").value=current.reference||"";
    get("en-application-status").value="all";showEnrollmentView("applications");renderApplications();
    status.textContent="Existing application opened. Review its current status before proceeding.";
  }catch(error){if(run===requestVersions.candidate)status.textContent=error?.message||"Linked application unavailable.";}
}
// On-demand advisory snapshot. No enrollment decision depends on this count.
const capacityRuns={register:0,move:0};
function capacitySelection(kind){
  if(kind==="register")return {yearId:selected("yearId"),programId:selected("programId"),termId:selected("termId"),sectionId:selected("sectionId")};
  const item=registrationChange?.mode==="move"?registrationChange.item:null;
  return item&&get("en-registration-change-dialog").open?{yearId:item.yearId,programId:item.programId,termId:item.termId,sectionId:get("en-registration-change-form").elements.sectionId.value}:null;
}
function resetCapacityPreview(kind){
  ++capacityRuns[kind];
  get("en-"+kind+"-capacity-status").textContent="Choose a placement, then check its current planning target.";
  const selection=capacitySelection(kind);
  get("en-"+kind+"-capacity-check").disabled=saving||!selection||!Object.values(selection).every(Boolean)||!picker?.scope.current||picker.scope.current.platformOverride===true;
}
function destinationCapacityText(result,selection,schoolId){
  if(result?.schoolId!==schoolId||result.yearId!==selection.yearId||result.termId!==selection.termId||result.programId!==selection.programId||result.mode!=="canonical"||!Array.isArray(result.sections))throw Error("Population context could not be verified.");
  const matches=result.sections.filter(row=>row.sectionId===selection.sectionId);
  if(matches.length!==1)throw Error("Destination section population unavailable.");
  const row=matches[0],target=row.plannedCapacity;
  if(row.capacityState==="invalid_target")return "Stored capacity target requires School Admin correction (15–120 students).";
  if(row.capacityState==="not_set"&&target===null)return "No planned capacity configured for this section.";
  if(!Number.isSafeInteger(target)||target<15||target>120)throw Error("Capacity target unavailable on this server version.");
  if(row.capacityState==="review_required")return "Planning target: "+target+" students. Placement evidence requires review; no reliable comparison is available.";
  const count=row.population;
  if(!Number.isSafeInteger(count)||count<0||row.reviewCount!==0||result.invalidRows!==0||row.verifiedPeople!==count||row.remainingPlaces!==target-count||
     row.capacityState!==(count>target?"over_target":count===target?"at_target":"below_target"))throw Error("Capacity comparison could not be verified.");
  const difference=target-count;
  return count+" / "+target+" planned · "+(difference>0?difference+" below target":difference===0?"at target":(-difference)+" above target")+". One additional placement would result in "+(count+1)+" / "+target+" (estimate only). Current snapshot; not a reserved place or enrollment restriction.";
}
async function checkDestinationCapacity(kind){
  const selection=capacitySelection(kind),current=picker?.scope.current;
  if(saving||!selection||!Object.values(selection).every(Boolean)||!current||current.platformOverride===true||!current.roles.some(role=>["school_admin","registrar"].includes(role)))return;
  const run=++capacityRuns[kind],schoolId=current.schoolId,signature=JSON.stringify(selection),button=get("en-"+kind+"-capacity-check"),out=get("en-"+kind+"-capacity-status");
  const stillCurrent=()=>run===capacityRuns[kind]&&picker.scope.current?.schoolId===schoolId&&JSON.stringify(capacitySelection(kind))===signature&&!saving;
  button.disabled=true;out.textContent="Checking current section population…";
  try{
    const lease=picker.scope.lease(),response=await populationApi({schoolId:lease.schoolId,action:"section_population",yearId:selection.yearId,termId:selection.termId});
    picker.scope.assertLease(lease);
    if(stillCurrent())out.textContent=destinationCapacityText(response.data,selection,schoolId);
  }catch(error){if(stillCurrent())out.textContent=error?.message||"Capacity preview unavailable. Retry if needed.";}
  finally{if(stillCurrent())button.disabled=false;}
}
get("en-register-capacity-check").addEventListener("click",()=>void checkDestinationCapacity("register"));
get("en-move-capacity-check").addEventListener("click",()=>void checkDestinationCapacity("move"));
function updateCoursePreview(){
  resetCapacityPreview("register");
  const yearId=selected("yearId"),programId=selected("programId"),
    termId=selected("termId"),sectionId=selected("sectionId");
  const section=currentSection(),required=updateStudentEmailPolicy();
  const matched=catalog.offerings.filter(row=>
    row.yearId===yearId&&row.programId===programId&&row.termId===termId&&row.sectionId===sectionId&&
    row.rosterMode!=="selective");
  const count=matched.length,grade=section?.gradeLevel?levelLabel(section.gradeLevel):"";
  const subjectNames=[...new Set(matched.map(row=>
    catalog.subjects.find(subject=>subject.id===row.subjectId)?.name||row.subjectId).filter(Boolean))]
    .sort((a,b)=>a.localeCompare(b));
  const subjectSummary=subjectNames.length>6
    ?subjectNames.slice(0,6).join(", ")+" +"+(subjectNames.length-6)+" more"
    :subjectNames.join(", ");
  get("en-course-preview").textContent=!yearId||!programId||!termId||!sectionId
    ?"Choose the academic placement to see exactly which active subjects will be enrolled."
    :count
      ?grade+" · "+count+" active subject"+(count===1?"":"s")+
        (subjectSummary?": "+subjectSummary:"")+" · "+
        (required?"student email required for Adminerva sign-in":"guardian-managed; student login not required")
      :"No active subject offerings match this placement. Configure the section subjects before enrolling students.";
  const existingApplication=returningApplicationConflict(yearId);
  if(existingApplication)get("en-course-preview").textContent="An existing application requires review for this academic year. Open it above instead of creating another.";
  get("en-register-button").disabled=saving||existingApplication||(loadedApplication?count===0:!yearId||!programId||!termId||!sectionId);
  get("en-register-button").textContent=loadedApplication?"Register & enroll student":"Save application";
}
async function loadCatalog(){
  const result=await latest("catalog","catalog");
  if(!result)return false;
  catalog=result;
  catalog.subjects=catalog.subjects||[];
  options(form.elements.yearId,catalog.years||[],"Choose academic year");
  options(form.elements.programId,catalog.programs||[],"Choose program / division");
  const sectionFilter=get("en-registration-section"),previousSection=sectionFilter?.value||"";
  if(sectionFilter){
    sectionFilter.replaceChildren(new Option("All sections",""));
    for(const section of (catalog.sections||[]).slice().sort((a,b)=>a.name.localeCompare(b.name)))
      sectionFilter.append(new Option(section.name,section.id));
    if((catalog.sections||[]).some(row=>row.id===previousSection))sectionFilter.value=previousSection;
  }
  refreshPlacement();
  refreshCohortOptions();refreshReportYears();
  return true;
}
function registrationLabel(row){
  const year=catalog.years.find(x=>x.id===row.yearId)?.name||row.yearId;
  const program=catalog.programs.find(x=>x.id===row.programId)?.name||row.programId;
  const term=catalog.terms.find(x=>x.id===row.termId)?.name||row.termId;
  const section=catalog.sections.find(x=>x.id===row.sectionId)?.name||row.sectionId;
  return [year,program,term,section].filter(Boolean).join(" · ");
}
function renderRegistrations(){
  const host=get("en-registration-list");
  if(!host)return;
  host.replaceChildren();
  const query=String(get("en-registration-search")?.value||"").trim().toLocaleLowerCase("en");
  const sectionId=String(get("en-registration-section")?.value||"");
  const items=registrations.filter(item=>{
    if(sectionId&&item.sectionId!==sectionId)return false;
    if(!query)return true;
    return [item.displayName,item.studentNumber,registrationLabel(item)]
      .some(value=>String(value||"").toLocaleLowerCase("en").includes(query));
  });
  updateRegistrationControls();get("en-registrations-count").textContent=items.length+" matching · "+registrations.length+" loaded"+(registrationCursor?" · more records available":"");
  if(!items.length){
    const empty=document.createElement("p");empty.className="en-muted";
    empty.textContent=registrationCursor?"No matches in loaded registrations. Load more.":registrations.length
      ?"No registrations match the current student/section filter."
      :"No standard enrollment registrations yet.";
    host.append(empty);return;
  }
  for(const item of items){
    const row=document.createElement("article");row.className="en-row";row.setAttribute("role","listitem");
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
    name.textContent=item.displayName;meta.className="en-muted";
    const identityState=accountReadinessLabel(item.accountReadiness);
    meta.textContent=registrationLabel(item)+" · "+item.courseCount+" subject"+(item.courseCount===1?"":"s")+
      (item.studentNumber?" · "+item.studentNumber:"")+" · "+identityState+" · "+(item.source==="online"?"online application":"onsite");
    info.append(name,meta);
    const actions=document.createElement("div");actions.style.cssText="display:flex;gap:.45rem;align-items:center;flex-wrap:wrap;justify-content:flex-end";
    const badge=document.createElement("span");badge.className="en-badge";badge.dataset.state=item.status||"active";
    badge.textContent=item.status==="ended"&&item.endReasonType==="progression"&&item.progressionType
      ?"ended · "+progressionTypeLabel(item.progressionType).toLowerCase()
      :item.status==="ended"&&item.endReasonType
        ?"ended · "+endTypeLabel(item.endReasonType).toLowerCase()
        :(item.status||"active");actions.append(badge);
    const identityLink=document.createElement("a");identityLink.className="en-btn secondary";identityLink.style.cssText="display:inline-flex;align-items:center;text-decoration:none";
    const schoolQuery="&schoolId="+encodeURIComponent(picker.scope.current.schoolId);
    identityLink.textContent="Identity & access";identityLink.href="people-access.html?personId="+encodeURIComponent(item.personId)+schoolQuery+"#people";
    if(picker.scope.current.roles.includes("school_admin"))actions.append(identityLink);
    else if(item.accountReadiness!=="school_access_active"){const note=document.createElement("span");note.className="en-muted";note.textContent="School Admin handles identity recovery";actions.append(note);}
    const recordsLink=document.createElement("a");recordsLink.className="en-btn secondary";recordsLink.style.cssText="display:inline-flex;align-items:center;text-decoration:none";
    recordsLink.textContent="201 file";recordsLink.href="school-student-records.html?personId="+encodeURIComponent(item.personId)+schoolQuery;actions.append(recordsLink);
    const historyButton=document.createElement("button");historyButton.type="button";historyButton.className="en-btn secondary";historyButton.textContent="History";
    historyButton.addEventListener("click",()=>void openStudentHistory(item));actions.append(historyButton);
    if(item.status==="active"){
      if(!picker.scope.current.platformOverride){
        const label=document.createElement("label"),select=document.createElement("input");select.type="checkbox";select.checked=selectedMoves.has(item.registrationId);select.disabled=saving||registrationBusy;
        select.addEventListener("change",()=>selectMove(item,select.checked));const labelText=document.createElement("span");labelText.textContent=" Select for transfer";label.append(select,labelText);actions.append(label);
      }
      const progress=document.createElement("button");progress.type="button";progress.className="en-btn";progress.textContent="Progress student";
      progress.addEventListener("click",()=>openProgression(item));actions.append(progress);
      const move=document.createElement("button");move.type="button";move.className="en-btn";move.textContent="Change section";
      move.addEventListener("click",()=>openRegistrationChange(item,"move"));actions.append(move);
      const end=document.createElement("button");end.type="button";end.className="en-btn secondary";end.textContent="End registration";
      end.addEventListener("click",()=>openRegistrationChange(item,"end"));actions.append(end);
    }else if(item.status==="ended"&&!item.progressionType&&item.endReasonType!=="section_change"){
      const restore=document.createElement("button");restore.type="button";restore.className="en-btn secondary";restore.textContent="Restore";
      restore.addEventListener("click",()=>openRegistrationChange(item,"restore"));actions.append(restore);
    }
    row.append(info,actions);host.append(row);
  }
}
function moveBatchScope(item){return {yearId:item.yearId,termId:item.termId,programId:item.programId};}
function moveSelectionCompatible(a,b){return a.yearId===b.yearId&&a.termId===b.termId&&a.programId===b.programId&&String(a.gradeLevel||"").trim().toLowerCase()===String(b.gradeLevel||"").trim().toLowerCase();}
function selectMove(item,checked){
 if(saving||registrationBusy||picker?.scope.current?.platformOverride)return;
 if(!checked)selectedMoves.delete(item.registrationId);
 else{
  const first=selectedMoves.values().next().value;
  if(item.status!=="active"||!item.gradeLevel||!Number.isSafeInteger(item.revision)||item.revision<1||!Object.values(moveBatchScope(item)).every(Boolean)||
     selectedMoves.size>=10||(first&&!moveSelectionCompatible(first,item))||[...selectedMoves.values()].some(row=>row.personId===item.personId&&row.registrationId!==item.registrationId)){
   status.textContent="Select up to 10 distinct active students in the same year, period, program and grade.";renderRegistrations();return;
  }
  selectedMoves.set(item.registrationId,item);
 }
 updateRegistrationControls();
}
function moveBatchCandidates(item){
 return bulkEligibleSections(moveBatchScope(item),item.gradeLevel,catalog.sections,catalog.offerings).filter(row=>row.id!==item.sectionId);
}
function closeMoveBatch(){
 moveBatch=null;get("en-move-batch-plan").replaceChildren();get("en-move-batch-comparison").replaceChildren();
 if(get("en-move-batch-dialog").open)get("en-move-batch-dialog").close();
}
function movePopulationProjection(capacity,moves){
 const deltas=new Map();for(const row of moves){
  if(!row.sourceSectionId||!row.sectionId||row.sourceSectionId===row.sectionId)continue;
  deltas.set(row.sourceSectionId,(deltas.get(row.sourceSectionId)||0)-1);deltas.set(row.sectionId,(deltas.get(row.sectionId)||0)+1);
 }
 return [...deltas].map(([sectionId,delta])=>{
  const c=capacity?.get(sectionId),projected=c?.comparable?c.population+delta:null;
  return {sectionId,delta,population:c?.comparable?c.population:null,plannedCapacity:c?.plannedCapacity??null,projected:projected!==null&&projected>=0?projected:null};
 });
}
function renderMoveBatch(){
 if(!moveBatch)return;
 const owner=moveBatch,host=get("en-move-batch-plan"),comparison=get("en-move-batch-comparison");
 host.replaceChildren();comparison.replaceChildren();
 const ready=[];
 for(const row of owner.rows){
  const item=row.item,line=document.createElement("div");line.className="en-row";
  const label=document.createElement("div"),name=document.createElement("strong"),detail=document.createElement("p");
  name.textContent=item.displayName;detail.className="en-muted";detail.textContent=registrationLabel(item)+(row.message?" · "+row.message:"");label.append(name,detail);
  const select=document.createElement("select");select.className="en-input";options(select,moveBatchCandidates(item),"Choose destination");select.value=row.sectionId||"";select.disabled=saving||owner.attempted;
  select.addEventListener("change",()=>{if(saving||moveBatch!==owner||owner.attempted)return;row.sectionId=select.value;invalidateMoveBatch();});
  line.append(label,select);host.append(line);
  if(row.preview?.canApply)ready.push({sourceSectionId:item.sectionId,sectionId:row.sectionId});
 }
 for(const row of movePopulationProjection(owner.capacity,ready)){
  const line=document.createElement("p");line.className="en-muted";line.textContent=(catalog.sections.find(x=>x.id===row.sectionId)?.name||row.sectionId)+" · net "+(row.delta>=0?"+":"")+row.delta+" · "+(row.projected===null?"population comparison unavailable":row.population+" → "+row.projected+" / "+row.plannedCapacity+" planned"+(row.projected>row.plannedCapacity?" (above target)":""));comparison.append(line);
 }
 get("en-move-batch-review").disabled=saving||owner.attempted||!owner.rows.every(row=>row.sectionId&&moveBatchCandidates(row.item).some(x=>x.id===row.sectionId))||get("en-move-batch-reason").value.trim().length<12;
 get("en-move-batch-apply").disabled=saving||owner.attempted||!ready.length||owner.reviewedReason!==get("en-move-batch-reason").value.trim();
 get("en-move-batch-reason").disabled=saving||owner.attempted;
}
function invalidateMoveBatch(){
 if(!moveBatch)return;
 moveBatch.reviewedReason=null;moveBatch.capacity=null;for(const row of moveBatch.rows){row.preview=null;row.message="";}
 get("en-move-batch-status").textContent="Review each destination and provide a reason. No transfer has been applied.";renderMoveBatch();
}
function openMoveBatch(){
 if(saving||registrationBusy||!selectedMoves.size||picker?.scope.current?.platformOverride)return;
 moveBatch={rows:[...selectedMoves.values()].map(item=>({item,sectionId:"",preview:null,message:""})),capacity:null,reviewedReason:null,attempted:false};
 get("en-move-batch-reason").value="";get("en-move-batch-status").textContent="Select individual destinations. Existing destination history and academic evidence require individual review.";
 get("en-move-batch-dialog").showModal();renderMoveBatch();
}
function moveReviewMatches(data,item,sectionId,targetOfferingIds,schoolId){
 return data?.schoolId===schoolId&&data.personId===item.personId&&data.registrationId===item.registrationId&&data.sourceSectionId===item.sectionId&&data.sectionId===sectionId&&data.yearId===item.yearId&&data.termId===item.termId&&data.programId===item.programId&&typeof data.canApply==="boolean"&&Array.isArray(data.blockers)&&(!data.canApply||(data.blockers.length===0&&typeof data.targetRegistrationId==="string"&&data.courseCount===targetOfferingIds.length&&/^[a-f0-9]{64}$/.test(data.moveToken||"")));
}
get("en-move-batch-open").addEventListener("click",openMoveBatch);
get("en-move-batch-clear").addEventListener("click",()=>{if(!saving){selectedMoves.clear();renderRegistrations();}});
get("en-move-batch-close").addEventListener("click",()=>{if(!saving)closeMoveBatch();});
get("en-move-batch-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeMoveBatch();});
get("en-move-batch-reason").addEventListener("input",invalidateMoveBatch);
get("en-move-batch-review").addEventListener("click",()=>void(async()=>{
 if(saving||!moveBatch||moveBatch.attempted)return;
 const owner=moveBatch,reason=get("en-move-batch-reason").value.trim(),lease=picker.scope.lease(),schoolId=lease.schoolId;
 if(reason.length<12||!owner.rows.every(row=>moveBatchCandidates(row.item).some(x=>x.id===row.sectionId)))return;
 invalidateMoveBatch();setSaving(true);renderMoveBatch();
 try{
  for(const row of owner.rows){
   if(moveBatch!==owner)break;
   try{
    picker.scope.assertLease(lease);const item=row.item,targetOfferingIds=automaticOfferings(item,row.sectionId).map(x=>x.offeringId);
    const payload={registrationId:item.registrationId,sectionId:row.sectionId,expectedRevision:item.revision,targetOfferingIds,reason};
    const data=await perform("review_section_move",payload);picker.scope.assertLease(lease);
    if(moveBatch!==owner)break;
    if(!moveReviewMatches(data,item,row.sectionId,targetOfferingIds,schoolId))throw Error("Move review scope could not be verified.");
    row.preview=data;row.payload=payload;row.message=data.canApply?"Ready after review":data.blockers.join(" · ")||"Individual review required";
   }catch(error){row.preview=null;row.message=error?.message||"Individual review required";}
   renderMoveBatch();
  }
  if(moveBatch!==owner)return;
  owner.reviewedReason=reason;
  const first=owner.rows[0].item,scope=moveBatchScope(first),eligible=catalog.sections.filter(x=>x.programId===scope.programId&&String(x.gradeLevel).trim().toLowerCase()===String(first.gradeLevel).trim().toLowerCase());
  try{
   picker.scope.assertLease(lease);const response=await populationApi({schoolId,action:"section_population",yearId:scope.yearId,termId:scope.termId});picker.scope.assertLease(lease);
   if(moveBatch===owner)owner.capacity=verifiedBulkCapacity(response.data,scope,schoolId,eligible);
  }catch{owner.capacity=null;}
  get("en-move-batch-status").textContent=owner.rows.filter(row=>row.preview?.canApply).length+" ready of "+owner.rows.length+" reviewed. Projection covers ready moves only; capacity is advisory and not reserved.";
 }finally{setSaving(false);if(moveBatch===owner)renderMoveBatch();}
})());
get("en-move-batch-apply").addEventListener("click",()=>void(async()=>{
 if(saving||!moveBatch||moveBatch.attempted||moveBatch.reviewedReason!==get("en-move-batch-reason").value.trim())return;
 const owner=moveBatch,ready=owner.rows.filter(row=>row.preview?.canApply),lease=picker.scope.lease(),schoolId=lease.schoolId;
 if(!ready.length||!ready.every(row=>selectedMoves.get(row.item.registrationId)?.revision===row.item.revision))return;
 if(!confirm("Apply "+ready.length+" reviewed transfers? "+(owner.rows.length-ready.length)+" other students will not be moved. Each transaction is independent."))return;
 owner.attempted=true;owner.capacity=null;setSaving(true);renderMoveBatch();let confirmed=0,unconfirmed=0,processed=0;
 try{
  for(const row of ready){
   if(moveBatch!==owner)break;try{picker.scope.assertLease(lease);}catch{break;}
   try{
    const receipt=await perform("apply_reviewed_section_move",{...row.payload,moveToken:row.preview.moveToken});picker.scope.assertLease(lease);
    const item=row.item;
    if(receipt?.schoolId!==schoolId||receipt.personId!==item.personId||receipt.previousRegistrationId!==item.registrationId||receipt.registrationId!==row.preview.targetRegistrationId||receipt.sourceSectionId!==item.sectionId||receipt.sectionId!==row.sectionId||receipt.yearId!==item.yearId||receipt.termId!==item.termId||receipt.programId!==item.programId||receipt.courseCount!==row.payload.targetOfferingIds.length)throw Error("Move receipt could not be verified.");
    row.message="Transfer confirmed";confirmed++;selectedMoves.delete(item.registrationId);
   }catch(error){row.message="Not confirmed: "+(error?.message||"Refresh before retrying.");unconfirmed++;}
   row.preview=null;processed++;renderMoveBatch();
  }
  if(moveBatch===owner){await Promise.allSettled([loadRegistrations(),loadApplications()]);get("en-move-batch-status").textContent=confirmed+" confirmed · "+unconfirmed+" not confirmed · "+(owner.rows.length-processed)+" not attempted. Review official enrollment dates and refresh before retrying.";}
 }finally{setSaving(false);if(moveBatch===owner)renderMoveBatch();}
})());
function legacyPlacementLabel(item){
  const sections=(item.sectionIds||[]).map(id=>catalog.sections.find(row=>row.id===id)?.name||id),
    years=(item.yearIds||[]).map(id=>catalog.years.find(row=>row.id===id)?.name||id),
    terms=(item.termIds||[]).map(id=>catalog.terms.find(row=>row.id===id)?.name||id);
  return [...new Set([...years,...terms,...sections])].filter(Boolean).join(" · ");
}
function renderLegacyRegistrations(){
  const host=get("en-legacy-registration-list");
  if(!host)return;
  host.replaceChildren();
  const query=String(get("en-registration-search")?.value||"").trim().toLocaleLowerCase("en"),
    sectionId=String(get("en-registration-section")?.value||"");
  const items=legacyRegistrations.filter(item=>{
    if(sectionId&&!(item.sectionIds||[]).includes(sectionId))return false;
    if(!query)return true;
    return [item.displayName,item.studentNumber,legacyPlacementLabel(item)]
      .some(value=>String(value||"").toLocaleLowerCase("en").includes(query));
  });
  if(!items.length){
    const empty=document.createElement("p");empty.className="en-muted";
    empty.textContent=legacyRegistrations.length
      ?"No pre-canonical enrollment records match the current student/section filter."
      :!legacyScanned?"Scan legacy records when reconciliation is needed.":legacyCursor?"No candidates in scanned records. Continue scan.":legacyBlocked?"Some histories require manual review.":"No candidates found in completed scan.";
    host.append(empty);return;
  }
  for(const item of items){
    const row=document.createElement("article");row.className="en-row";row.setAttribute("role","listitem");
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
    name.textContent=item.displayName;meta.className="en-muted";
    meta.textContent=(legacyPlacementLabel(item)||"Older class placement")+" · "+item.courseCount+
      " active legacy class enrollment"+(item.courseCount===1?"":"s")+
      (item.studentNumber?" · "+item.studentNumber:"");
    info.append(name,meta);
    if(item.hasRegistrationLinkedEnrollment){
      const warning=document.createElement("p");warning.className="en-muted";
      warning.textContent="Some active class records reference registration history and require manual review.";
      info.append(warning);
    }
    const actions=document.createElement("div");actions.style.cssText="display:flex;gap:.45rem;align-items:center;flex-wrap:wrap;justify-content:flex-end";
    const badge=document.createElement("span");badge.className="en-badge";badge.dataset.state="ended";
    badge.textContent="pre-canonical";actions.append(badge);
    const button=document.createElement("button");button.type="button";button.className="en-btn secondary";
    button.textContent="Reconcile";
    button.disabled=item.personStatus!=="active"||item.hasRegistrationLinkedEnrollment||item.manualReview===true||item.courseCount>80;
    button.addEventListener("click",()=>openLegacyReconciliation(item));
    actions.append(button);
    row.append(info,actions);host.append(row);
  }
}
function updateRegistrationControls(){
  get("en-registrations-more").hidden=!registrationCursor;get("en-registrations-more").disabled=saving||registrationBusy;
  get("en-move-batch-open").disabled=saving||registrationBusy||!selectedMoves.size||picker?.scope.current?.platformOverride===true;
  get("en-move-batch-open").textContent="Review transfers ("+selectedMoves.size+")";
  get("en-move-batch-clear").disabled=saving||!selectedMoves.size;
  get("en-legacy-scan").disabled=saving||legacyBusy;get("en-legacy-scan").textContent=legacyCursor?"Continue scan":legacyScanned?"Rescan legacy records":"Scan legacy records";
}
async function scanLegacy(){
  if(saving||legacyBusy)return;
  const cursor=legacyCursor;if(!cursor){legacyRegistrations=[];legacyBlocked=0;}legacyBusy=true;updateRegistrationControls();
  try{
    const result=await latest("legacy","list_legacy_candidates",cursor?{cursor}:{});if(!result)return;
    if(result.schoolId!==picker.scope.current?.schoolId||!Array.isArray(result.items))throw Error("Legacy scan scope could not be verified.");
    const rows=new Map(legacyRegistrations.map(item=>[item.personId,item]));for(const item of result.items||[])rows.set(item.personId,item);
    legacyRegistrations=[...rows.values()].sort((a,b)=>a.displayName.localeCompare(b.displayName));legacyCursor=result.nextCursor||null;legacyScanned=true;legacyBlocked+=result.blockedCount||0;
    get("en-legacy-scan-status").textContent=legacyRegistrations.length+" candidates"+(legacyCursor?" · scan incomplete":" · scan complete")+(legacyBlocked?" · some histories require manual review":"");renderLegacyRegistrations();
  }catch(error){get("en-legacy-scan-status").textContent=error?.message||"Legacy scan failed.";}finally{legacyBusy=false;updateRegistrationControls();}
}
get("en-legacy-scan").addEventListener("click",()=>void scanLegacy());
get("en-registrations-more").addEventListener("click",()=>void loadRegistrations({more:true}).catch(error=>{status.textContent=error?.message||"Could not load more registrations.";}));
async function loadRegistrations({more=false,preserveCohort=false}={}){
  if(more&&(!registrationCursor||registrationBusy||saving))return;
  const cursor=more?registrationCursor:null;registrationBusy=true;updateRegistrationControls();
  try{
    const result=await latest("registrations","list_registrations",cursor?{cursor}:{});if(!result)return;
    if(result.schoolId!==picker.scope.current?.schoolId||!Array.isArray(result.items))throw Error("Registration scope could not be verified. Refresh to retry.");
    const rows=new Map((more?registrations:[]).map(item=>[item.registrationId,item]));for(const item of result.items||[])rows.set(item.registrationId,item);
    registrations=[...rows.values()].sort((a,b)=>registrationLabel(a).localeCompare(registrationLabel(b))||a.displayName.localeCompare(b.displayName));registrationCursor=result.nextCursor||null;
    for(const [id,old] of selectedMoves){const row=rows.get(id);if(!row||row.status!=="active"||row.revision!==old.revision||row.personId!==old.personId||row.sectionId!==old.sectionId)selectedMoves.delete(id);}
    if(!more){++requestVersions.legacy;legacyRegistrations=[];legacyCursor=null;legacyScanned=false;legacyBlocked=0;get("en-legacy-scan-status").textContent="";}
  }finally{registrationBusy=false;renderRegistrations();renderLegacyRegistrations();}
  if(!preserveCohort&&(cohortPreview||cohortLoading))
    invalidateCohortPreview("Registration data changed. Preview the cohort again before applying year-end progression.");
}
function historyEventLabel(action){
  return {
    student_registered_and_enrolled:"Registered and enrolled",
    student_registration_section_changed:"Section placement changed",
    student_registration_ended:"Registration ended",
    student_registration_restored:"Registration restored",
    student_registration_progressed:"Academic progression recorded"
  }[action]||String(action||"Registration change").replaceAll("_"," ");
}

let historyDateRun=0,historyDateSaving=false;
function clearHistoryDateEditor(){
  ++historyDateRun;get("en-history-date-editor").replaceChildren();get("en-history-date-editor").hidden=true;
}
async function openHistoryDateEditor(item,record){
  if(saving||historyDateSaving)return;
  const run=++historyDateRun,host=get("en-history-date-editor");
  host.replaceChildren();host.hidden=false;host.scrollIntoView({block:"start",behavior:"smooth"});
  const message=document.createElement("p");message.className="en-notice";message.setAttribute("role","status");message.textContent="Loading official date review…";host.append(message);
  const payload={personId:item.personId,yearId:record.yearId,termId:record.termId};
  try{
    const review=await perform("preview_effective_placement_dates",payload);
    if(run!==historyDateRun||!get("en-history-dialog").open)return;
    if(review.schoolId!==picker.scope.current?.schoolId||review.personId!==payload.personId||review.yearId!==payload.yearId||review.termId!==payload.termId)
      throw Error("Official date review scope could not be verified.");
    message.textContent=(review.current?"Current attestation exists. Review or correct it.":"Official dates require review.")+" Academic period: "+review.startDate+" to "+review.endDate+". Enter first and last enrolled dates inclusive, based on official evidence. Leave no last date only for an open recorded interval. These are not daily attendance marks.";
    const form=document.createElement("form");form.className="en-list mt-3";
    const controls=[];
    const field=(label,type,value,required=true)=>{
      const wrapper=document.createElement("label"),caption=document.createElement("span"),input=document.createElement("input");
      wrapper.className="block en-muted";caption.textContent=label;input.type=type;input.value=value||"";input.required=required;input.className="en-input w-full";wrapper.append(caption,input);return {wrapper,input};
    };
    for(const row of review.records){
      const group=document.createElement("fieldset"),legend=document.createElement("legend");
      group.className="en-summary";legend.textContent=registrationLabel({...record,sectionId:row.sectionId,programId:row.programId,gradeLevel:row.gradeLevel})+" · "+row.status;group.append(legend);
      const intervals=row.intervals.map((interval,index)=>{
        const note=document.createElement("p");note.className="en-muted";note.textContent="Recorded interval "+(index+1)+": "+dateLabel(interval.recordedFrom)+" → "+(interval.recordedUntil?dateLabel(interval.recordedUntil):"open");group.append(note);
        const prior=row.prior?.lifecycleRevision===row.revision?row.prior.intervals?.[index]:null;
        const first=field("First enrolled date","date",prior?.firstDate),last=interval.recordedUntil===null?null:field("Last enrolled date (inclusive)","date",prior?.lastDate);
        for(const f of [first,last].filter(Boolean)){f.input.min=review.startDate;f.input.max=review.endDate<review.today?review.endDate:review.today;group.append(f.wrapper);}
        return {first:first.input,last:last?.input||null};
      });controls.push({registrationId:row.registrationId,intervals});form.append(group);
    }
    const reference=field("Official evidence reference (record identifier, not document contents)","text",review.current?review.records[0].prior.evidenceReference:"");
    reference.input.maxLength=160;reference.input.minLength=3;
    const reason=field("Reason for attestation or correction","text","");reason.input.maxLength=500;reason.input.minLength=8;
    const save=document.createElement("button"),cancel=document.createElement("button"),actions=document.createElement("div");
    save.type="submit";save.className="en-btn";save.textContent="Attest reviewed dates";
    cancel.type="button";cancel.className="en-btn secondary";cancel.textContent="Cancel";cancel.addEventListener("click",()=>{if(!historyDateSaving)clearHistoryDateEditor();});
    actions.className="flex flex-wrap gap-2";actions.append(save,cancel);form.append(reference.wrapper,reason.wrapper,actions);host.append(form);
    form.addEventListener("submit",event=>{
      event.preventDefault();if(saving||historyDateSaving||run!==historyDateRun||!form.reportValidity())return;
      const entries=controls.map(row=>({registrationId:row.registrationId,intervals:row.intervals.map(i=>({firstDate:i.first.value,lastDate:i.last?i.last.value:null}))}));
      if(!confirm("Attest these dates for every reviewed placement in this academic period? Prior evidence will be retained."))return;
      void (async()=>{
        historyDateSaving=true;clearHistoricalRoster();save.disabled=true;cancel.disabled=true;message.textContent="Saving reviewed official dates…";
        for(const control of form.querySelectorAll("input"))control.disabled=true;
        try{
          const result=await perform("save_effective_placement_dates",{...payload,token:review.token,entries,evidenceReference:reference.input.value.trim(),reason:reason.input.value.trim()});
          if(result.schoolId!==review.schoolId||result.personId!==review.personId||result.yearId!==review.yearId||result.termId!==review.termId)throw Error("Review receipt scope could not be verified. Reload before retrying.");
          if(run===historyDateRun){host.replaceChildren();const receipt=document.createElement("p");receipt.className="en-notice";receipt.textContent="Official dates attested for "+result.registrationCount+" registration(s). Reopen the review to inspect or correct them.";host.append(receipt);}
        }catch(error){if(run===historyDateRun)message.textContent=error?.message||"Date review could not be saved. Reload before retrying.";}
        finally{historyDateSaving=false;save.disabled=false;cancel.disabled=false;for(const control of form.querySelectorAll("input"))control.disabled=false;}
      })();
    });
  }catch(error){if(run===historyDateRun)message.textContent=error?.message||"Official date review unavailable.";}
}

async function openStudentHistory(item){
  if(saving||historyDateSaving)return;
  clearHistoryDateEditor();
  const run=++historyRun,dialog=get("en-history-dialog"),host=get("en-history-list"),
    eventsHost=get("en-history-events"),message=get("en-history-status");
  host.replaceChildren();eventsHost.replaceChildren();
  get("en-history-target").textContent=item.displayName+(item.studentNumber?" · "+item.studentNumber:"");
  message.textContent="Loading canonical registration and placement history…";dialog.showModal();
  try{
    const result=await perform("student_history",{personId:item.personId});
    if(run!==historyRun||!dialog.open)return;
    if(result.schoolId!==picker.scope.current?.schoolId||result.person?.personId!==item.personId)throw Error("Student history scope could not be verified.");
    const review=result.placementReview,reviewById=new Map((review?.registrations||[]).map(row=>[row.registrationId,row]));
    message.textContent=result.registrations.length+" registration record"+(result.registrations.length===1?"":"s")+
      " · "+result.activeRegistrationCount+" active official placement"+(result.activeRegistrationCount===1?"":"s")+(result.complete===false?" in loaded records. History is incomplete; further review is required.":".");
    if(review)message.textContent+=" "+review.consistentCount+" audit-consistent · "+review.reviewCount+" require review. Recorded dates are not verified official effective dates.";
    const periods=new Set();
    for(const record of result.registrations){
      const card=document.createElement("article");card.className="en-row";card.setAttribute("role","listitem");
      const info=document.createElement("div"),title=document.createElement("strong"),meta=document.createElement("p");
      title.textContent=registrationLabel(record);meta.className="en-muted";
      const dates=[
        record.createdAt?"created "+dateLabel(record.createdAt):"",
        record.progressedAt?"progressed "+dateLabel(record.progressedAt):"",
        record.endedAt?"ended "+dateLabel(record.endedAt):"",
        record.restoredAt?"restored "+dateLabel(record.restoredAt):""
      ].filter(Boolean);
      meta.textContent=[levelLabel(record.gradeLevel),registrationHistoryState(record),
        record.courseCount+" subject"+(record.courseCount===1?"":"s"),...dates].filter(Boolean).join(" · ");
      info.append(title,meta);
      if(record.previousRegistrationId||record.progressedToRegistrationId){
        const chain=document.createElement("p");chain.className="en-muted";
        chain.textContent=(record.previousRegistrationId?"Continues prior registration":"")+
          (record.previousRegistrationId&&record.progressedToRegistrationId?" · ":"")+
          (record.progressedToRegistrationId?"Progressed to a later registration":"");
        info.append(chain);
      }
      const placement=reviewById.get(record.registrationId);
      if(placement){
        const summary=document.createElement("p");summary.className="en-muted";summary.textContent=placement.state==="audit_consistent"?"Recorded lifecycle consistent":"Placement history requires review";info.append(summary);
        for(const issue of placement.issues||[]){const note=document.createElement("p");note.className="en-muted";note.textContent=issue;info.append(note);}
        for(const interval of placement.intervals||[]){const note=document.createElement("p");note.className="en-muted";note.textContent="Recorded active: "+dateLabel(interval.recordedFrom)+" → "+(interval.recordedUntil?dateLabel(interval.recordedUntil):"currently open");info.append(note);}
      }
      const periodKey=JSON.stringify([record.yearId,record.termId]);
      if(result.complete&&placement?.state==="audit_consistent"&&!periods.has(periodKey)&&!picker.scope.current.platformOverride){
        periods.add(periodKey);
        const dates=document.createElement("button");dates.type="button";dates.className="en-btn secondary";dates.textContent="Review official dates for period";
        dates.addEventListener("click",()=>void openHistoryDateEditor(item,record));info.append(dates);
      }
      card.append(info);host.append(card);
    }
    if(!result.registrations.length){
      const empty=document.createElement("p");empty.className="en-muted";empty.textContent="No registration history found.";host.append(empty);
    }
    for(const event of result.events||[]){
      const card=document.createElement("article");card.className="en-row";
      const info=document.createElement("div"),title=document.createElement("strong"),meta=document.createElement("p");
      title.textContent=historyEventLabel(event.action);meta.className="en-muted";
      meta.textContent=[event.progressionType?progressionTypeLabel(event.progressionType):"",event.gradeEvidenceState==="captured"?`${event.gradeEvidenceCount} grade evidence references captured at decision (not revalidated)`:event.gradeEvidenceState==="not_captured"?"Historical decision: grade evidence references not captured":"",
        event.endReasonType?endTypeLabel(event.endReasonType):"",dateLabel(event.createdAt)].filter(Boolean).join(" · ");
      info.append(title,meta);
      if(event.reason){const reason=document.createElement("p");reason.className="en-muted";reason.textContent=event.reason;info.append(reason);}
      card.append(info);eventsHost.append(card);
    }
    if(!(result.events||[]).length){
      const empty=document.createElement("p");empty.className="en-muted";empty.textContent="No registrar lifecycle audit events for these registrations.";eventsHost.append(empty);
    }
  }catch(error){
    if(run!==historyRun||!dialog.open)return;
    message.textContent=error?.message||"Student placement history could not be loaded.";
  }
}
function closeStudentHistory(){
  if(historyDateSaving)return;
  clearHistoryDateEditor();++historyRun;if(get("en-history-dialog").open)get("en-history-dialog").close();
}
get("en-history-close").addEventListener("click",closeStudentHistory);
get("en-history-dialog").addEventListener("cancel",event=>{if(historyDateSaving){event.preventDefault();return;}clearHistoryDateEditor();++historyRun;});

function cohortForm(){return get("en-cohort-form");}
function cohortRows(){
  const form=cohortForm(),yearId=String(form.elements.sourceYearId.value||""),
    termId=String(form.elements.sourceTermId.value||""),
    sectionId=String(form.elements.sourceSectionId.value||"");
  return registrations.filter(row=>row.status==="active"&&row.yearId===yearId&&
    row.termId===termId&&row.sectionId===sectionId);
}
function cohortSelection(){
  const form=cohortForm(),type=String(form.elements.progressionType.value||"");
  return {
    sourceYearId:String(form.elements.sourceYearId.value||""),
    sourceTermId:String(form.elements.sourceTermId.value||""),
    sourceSectionId:String(form.elements.sourceSectionId.value||""),
    progressionType:type,
    ...(type&&type!=="graduation"?{
      targetYearId:String(form.elements.targetYearId.value||""),
      targetProgramId:String(form.elements.targetProgramId.value||""),
      targetTermId:String(form.elements.targetTermId.value||""),
      targetSectionId:String(form.elements.targetSectionId.value||"")
    }:{})
  };
}
function cohortSignature(selection=cohortSelection()){
  return JSON.stringify(selection);
}
function invalidateCohortPreview(message="Selection changed. Preview the cohort again."){
  ++cohortRun;cohortPreview=null;cohortLoading=false;get("en-cohort-apply").disabled=true;
  get("en-cohort-next").disabled=true;get("en-cohort-next").hidden=true;
  get("en-cohort-results").replaceChildren();
  if(message)get("en-cohort-status").textContent=message;
}
function refreshCohortOptions(){
  const form=cohortForm();
  if(!form?.elements?.sourceYearId)return;
  const sourceYear=form.elements.sourceYearId,sourceTerm=form.elements.sourceTermId,
    sourceSection=form.elements.sourceSectionId,type=String(form.elements.progressionType.value||""),
    priorSource={year:sourceYear.value,term:sourceTerm.value,section:sourceSection.value};
  options(sourceYear,catalog.years||[],"Choose source academic year");
  if((catalog.years||[]).some(row=>row.id===priorSource.year))sourceYear.value=priorSource.year;
  const sourceTerms=(catalog.terms||[]).filter(row=>!sourceYear.value||row.yearId===sourceYear.value);
  options(sourceTerm,sourceTerms,"Choose source academic period");
  if(sourceTerms.some(row=>row.id===priorSource.term))sourceTerm.value=priorSource.term;
  const sourceProgram=sourceTerms.find(row=>row.id===sourceTerm.value)?.programId;
  const sourceSections=(catalog.sections||[]).filter(row=>!sourceProgram||row.programId===sourceProgram);
  options(sourceSection,sourceSections,"Choose source section");
  if(sourceSections.some(row=>row.id===priorSource.section))sourceSection.value=priorSource.section;

  const targetMode=type==="promotion"||type==="retention",targetBox=get("en-cohort-target");
  targetBox.hidden=!targetMode;
  for(const name of ["targetYearId","targetProgramId","targetTermId","targetSectionId"]){
    form.elements[name].required=targetMode;form.elements[name].disabled=!targetMode;
  }
  if(!targetMode){
    for(const name of ["targetYearId","targetProgramId","targetTermId","targetSectionId"])form.elements[name].value="";
    return;
  }
  const sourceSectionRow=(catalog.sections||[]).find(row=>row.id===sourceSection.value)||null,
    targetYear=form.elements.targetYearId,targetProgram=form.elements.targetProgramId,
    targetTerm=form.elements.targetTermId,targetSection=form.elements.targetSectionId,
    prior={year:targetYear.value,program:targetProgram.value,term:targetTerm.value,section:targetSection.value},
    years=(catalog.years||[]).filter(row=>row.id!==sourceYear.value);
  options(targetYear,years,"Choose target academic year");
  if(years.some(row=>row.id===prior.year))targetYear.value=prior.year;
  options(targetProgram,catalog.programs||[],"Choose target program / division");
  if((catalog.programs||[]).some(row=>row.id===prior.program))targetProgram.value=prior.program;
  else if(sourceSectionRow&&(catalog.programs||[]).some(row=>row.id===sourceSectionRow.programId))
    targetProgram.value=sourceSectionRow.programId;
  const targetTerms=(catalog.terms||[]).filter(row=>
    (!targetYear.value||row.yearId===targetYear.value)&&(!targetProgram.value||row.programId===targetProgram.value));
  options(targetTerm,targetTerms,"Choose target academic period");
  if(targetTerms.some(row=>row.id===prior.term))targetTerm.value=prior.term;
  const targetSections=(catalog.sections||[]).filter(row=>
    (!targetProgram.value||row.programId===targetProgram.value)&&
    progressionGradeValid(type,sourceSectionRow?.gradeLevel,row.gradeLevel));
  options(targetSection,targetSections,"Choose target section");
  if(targetSections.some(row=>row.id===prior.section))targetSection.value=prior.section;
}
async function mapLimit(items,limit,worker){
  const results=new Array(items.length);let cursor=0;
  async function run(){
    while(cursor<items.length){
      const index=cursor++;results[index]=await worker(items[index],index);
    }
  }
  await Promise.all(Array.from({length:Math.min(limit,items.length)},()=>run()));
  return results;
}
function renderCohortResults(rows){
  const host=get("en-cohort-results");host.replaceChildren();
  for(const row of rows){
    const card=document.createElement("article");card.className="en-row";card.setAttribute("role","listitem");
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
    name.textContent=row.item.displayName;meta.className="en-muted";
    const state=row.applied?"Applied":row.applyError?"Failed or unconfirmed":row.preview?.canApply?"Ready":"Blocked";
    meta.textContent=[levelLabel(row.item.gradeLevel),state,
      row.preview?.completion?.length?row.preview.completion.filter(item=>item.ready).length+"/"+row.preview.completion.length+" Final Grades ready":"",row.preview?.admissionApplication?"Returning "+row.preview.admissionApplication.reference:""]
      .filter(Boolean).join(" · ");
    info.append(name,meta);
    const issues=row.preview?.blockers||[];
    if(issues.length){
      const detail=document.createElement("p");detail.className="en-muted";
      detail.textContent=issues.slice(0,3).map(issue=>{
        const subject=issue.subjectId?catalog.subjects.find(item=>item.id===issue.subjectId)?.name:"";
        return (subject?subject+": ":"")+(issue.message||"Requires review");
      }).join(" • ")+(issues.length>3?" • +"+(issues.length-3)+" more":"");
      info.append(detail);
    }
    if(row.applyError){const error=document.createElement("p");error.className="en-muted";error.textContent=row.applyError;info.append(error);}
    card.append(info);
    if(!row.applied&&(!row.preview?.canApply||row.applyError)){
      const link=document.createElement("a");link.className="en-btn secondary";link.textContent="Review student file";
      link.href="school-student-records.html?"+new URLSearchParams({schoolId:picker.scope.current.schoolId,personId:row.item.personId});
      card.append(link);
    }
    host.append(card);
  }
}
async function previewCohort({cursor=null,pageNumber=1}={}){
  if(saving)return;
  const form=cohortForm(),selection=cohortSelection(),message=get("en-cohort-status");
  if(!selection.sourceYearId||!selection.sourceTermId||!selection.sourceSectionId){
    message.textContent="Choose the complete source cohort before previewing.";return;
  }
  if(!selection.progressionType){message.textContent="Choose Promotion, Retention or Graduation.";return;}
  if(selection.progressionType!=="graduation"&&
    (!selection.targetYearId||!selection.targetProgramId||!selection.targetTermId||!selection.targetSectionId)){
    message.textContent="Choose the complete target placement before previewing the cohort.";return;
  }
  const run=++cohortRun,signature=cohortSignature(selection);let candidates,nextCursor;
  cohortPreview=null;cohortLoading=true;get("en-cohort-apply").disabled=true;get("en-cohort-next").disabled=true;get("en-cohort-next").hidden=true;get("en-cohort-results").replaceChildren();
  message.textContent="Loading cohort page "+pageNumber+"…";
  try{
    const result=await perform("list_progression_cohort",{yearId:selection.sourceYearId,termId:selection.sourceTermId,sectionId:selection.sourceSectionId,paginated:true,...(cursor?{cursor}:{})});
    if(run!==cohortRun)return;
    if(result?.schoolId!==picker.scope.current?.schoolId||result.paginated!==true||
      result.yearId!==selection.sourceYearId||result.termId!==selection.sourceTermId||result.sectionId!==selection.sourceSectionId||
      !Array.isArray(result.items)||result.items.length>30||
      (result.nextCursor!==null&&(typeof result.nextCursor!=="string"||!result.items.length||result.nextCursor!==result.items.at(-1).registrationId||result.nextCursor===cursor))||
      result.items.some(item=>item.yearId!==selection.sourceYearId||item.termId!==selection.sourceTermId||item.sectionId!==selection.sourceSectionId||item.status!=="active")||
      new Set(result.items.map(item=>item.registrationId)).size!==result.items.length)
      throw Error("Cohort page could not be verified. Refresh the workspace and start again.");
    candidates=result.items;nextCursor=result.nextCursor;
  }catch(error){if(run===cohortRun)invalidateCohortPreview(error?.message||"Cohort page could not be loaded.");return;}
  if(!candidates.length){invalidateCohortPreview(cursor?"No further active registrations after this cursor. Start from the first page to check remaining or changed records.":"No active registrations match the selected source cohort.");return;}
  message.textContent="Checking "+candidates.length+" learner"+(candidates.length===1?"":"s")+" against released Final Grades and target placement…";
  const rows=await mapLimit(candidates,4,async item=>{
    const payload={
      registrationId:item.registrationId,expectedRevision:Number(item.revision)||1,
      progressionType:selection.progressionType,
      ...(selection.progressionType!=="graduation"?{
        targetYearId:selection.targetYearId,targetProgramId:selection.targetProgramId,
        targetTermId:selection.targetTermId,targetSectionId:selection.targetSectionId
      }:{})
    };
    try{
      if(run!==cohortRun)return {item,payload,preview:{canApply:false,blockers:[]}};
      const preview=await perform("preview_progression",payload);
      if(preview?.registrationId!==item.registrationId||preview.progressionType!==selection.progressionType||
         preview.source?.yearId!==selection.sourceYearId||preview.source?.termId!==selection.sourceTermId||preview.source?.sectionId!==selection.sourceSectionId||
         (preview.canApply&&(!preview.evidenceToken||(selection.progressionType!=="graduation"&&
           (preview.target?.yearId!==selection.targetYearId||preview.target?.programId!==selection.targetProgramId||preview.target?.termId!==selection.targetTermId||preview.target?.sectionId!==selection.targetSectionId)))))
        throw Error("Progression preview scope could not be verified.");
      return {item,payload:{...payload,expectedAdmissionApplicationId:preview.admissionApplication?.applicationId||null,expectedAdmissionRevision:preview.admissionApplication?.revision||null,expectedEvidenceToken:preview.evidenceToken},preview};
    }
    catch(error){return {item,payload,preview:{canApply:false,blockers:[{message:error?.message||"Readiness check failed."}]}};}
  });
  if(run!==cohortRun)return;
  const ready=rows.filter(row=>row.preview?.canApply).length;
  cohortLoading=false;cohortPreview={signature,rows,nextCursor,pageNumber,attempted:false};renderCohortResults(rows);
  get("en-cohort-apply").disabled=ready===0;
  get("en-cohort-next").hidden=!nextCursor;get("en-cohort-next").disabled=!nextCursor;
  message.textContent="Page "+pageNumber+" · "+ready+" ready · "+(rows.length-ready)+" blocked · "+rows.length+" reviewed on this page. "+(nextCursor?"More active registrations are available.":"No further page at review time. Restart review to check remaining or changed records.");
}
get("en-cohort-preview").addEventListener("click",()=>void previewCohort());
get("en-cohort-next").addEventListener("click",()=>{
  const page=cohortPreview;
  if(saving||cohortLoading||!page?.nextCursor||page.signature!==cohortSignature())return;
  if(!page.attempted&&page.rows.some(row=>row.preview?.canApply)&&!confirm("Continue without applying the ready students on this page? They remain unchanged."))return;
  void previewCohort({cursor:page.nextCursor,pageNumber:page.pageNumber+1});
});
for(const name of ["sourceYearId","sourceTermId","sourceSectionId","progressionType","targetYearId","targetProgramId","targetTermId","targetSectionId"]){
  cohortForm().elements[name].addEventListener("change",()=>{
    if(["sourceYearId","sourceTermId","sourceSectionId","progressionType","targetYearId","targetProgramId"].includes(name))
      refreshCohortOptions();
    invalidateCohortPreview();
  });
}
get("en-cohort-apply").addEventListener("click",()=>{
  if(saving||cohortLoading||!cohortPreview||cohortPreview.attempted)return;
  const form=cohortForm(),selection=cohortSelection(),reason=String(new FormData(form).get("reason")||"").trim();
  if(!form.reportValidity())return;
  if(cohortPreview.signature!==cohortSignature(selection)){
    invalidateCohortPreview("The cohort selection changed. Preview again before applying progression.");return;
  }
  const ready=cohortPreview.rows.filter(row=>row.preview?.canApply&&!row.applied);
  if(!ready.length)return;
  if(!confirm("Apply "+progressionTypeLabel(selection.progressionType).toLowerCase()+" to "+ready.length+
    " ready learner"+(ready.length===1?"":"s")+"? Each registration will be committed and audited independently; blocked learners will remain unchanged."))return;
  void (async()=>{
    const page=cohortPreview,lease=picker.scope.lease();
    cohortPreview.attempted=true;setSaving(true);const message=get("en-cohort-status");let applied=0,failed=0;
    try{
      for(let index=0;index<ready.length;index++){
        picker.scope.assertLease(lease);
        if(cohortPreview!==page)throw Error("Review context changed. Restart review before making further changes.");
        const row=ready[index];
        message.textContent="Applying "+(index+1)+" of "+ready.length+" · "+row.item.displayName+"…";
        try{
          const receipt=await perform("progress_registration",{...row.payload,reason});
          if(receipt?.registrationId!==row.item.registrationId||receipt.progressionType!==selection.progressionType||
             receipt.targetRegistrationId!==(row.preview.target?.registrationId||null)||
             receipt.revision!==row.payload.expectedRevision+1)
            throw Error("Progression outcome could not be confirmed. Refresh before retrying.");
          row.applied=true;applied++;
        }catch(error){row.applyError=error?.message||"Progression outcome unconfirmed.";failed++;}
        picker.scope.assertLease(lease);
        if(cohortPreview!==page)throw Error("Review context changed. Restart review before making further changes.");
        renderCohortResults(page.rows);
      }
      await Promise.allSettled([loadRegistrations({preserveCohort:true}),loadApplications()]);
      get("en-cohort-apply").disabled=true;
      picker.scope.assertLease(lease);
      if(cohortPreview!==page)throw Error("Review context changed. Restart review before making further changes.");
      message.textContent="Page "+page.pageNumber+" · "+applied+" confirmed applied · "+failed+
        " failed or unconfirmed · blocked learners were unchanged. Restart review to reconcile remaining or uncertain outcomes; do not replay old previews.";
    }catch(error){
      if(cohortPreview===page)invalidateCohortPreview("Progression stopped because the review context or connection changed. Restart review to reconcile confirmed and uncertain outcomes.");
    }finally{setSaving(false);get("en-cohort-apply").disabled=true;}
  })();
});
function automaticOfferings(item,sectionId){
  return catalog.offerings.filter(row=>row.yearId===item.yearId&&row.programId===item.programId&&
    row.termId===item.termId&&row.sectionId===sectionId&&row.rosterMode!=="selective");
}
function progressionFormPayload(){
  if(!progressionChange)return null;
  const pform=get("en-progression-form"),type=String(pform.elements.progressionType.value||"");
  return {
    registrationId:progressionChange.item.registrationId,
    expectedRevision:Number(progressionChange.item.revision)||1,
    progressionType:type,
    ...(type&&type!=="graduation"?{
      targetYearId:String(pform.elements.targetYearId.value||""),
      targetProgramId:String(pform.elements.targetProgramId.value||""),
      targetTermId:String(pform.elements.targetTermId.value||""),
      targetSectionId:String(pform.elements.targetSectionId.value||"")
    }:{})
  };
}
function progressionSignature(payload=progressionFormPayload()){
  return payload?JSON.stringify(payload):"";
}
function refreshProgressionPlacement(){
  if(!progressionChange)return;
  const pform=get("en-progression-form"),type=String(pform.elements.progressionType.value||""),
    placement=get("en-progression-placement"),source=progressionChange.item,
    targetMode=type==="promotion"||type==="retention";
  placement.hidden=!targetMode;
  for(const name of ["targetYearId","targetProgramId","targetTermId","targetSectionId"]){
    pform.elements[name].required=targetMode;
    pform.elements[name].disabled=!targetMode;
  }
  if(!targetMode){
    for(const name of ["targetYearId","targetProgramId","targetTermId","targetSectionId"])pform.elements[name].value="";
    return;
  }
  const year=pform.elements.targetYearId,program=pform.elements.targetProgramId,
    term=pform.elements.targetTermId,section=pform.elements.targetSectionId,
    prior={year:year.value,program:program.value,term:term.value,section:section.value},
    years=(catalog.years||[]).filter(row=>row.id!==source.yearId);
  options(year,years,"Choose target academic year");
  if(years.some(row=>row.id===prior.year))year.value=prior.year;
  options(program,catalog.programs||[],"Choose target program / division");
  if((catalog.programs||[]).some(row=>row.id===prior.program))program.value=prior.program;
  else if((catalog.programs||[]).some(row=>row.id===source.programId))program.value=source.programId;
  const terms=(catalog.terms||[]).filter(row=>
    (!year.value||row.yearId===year.value)&&(!program.value||row.programId===program.value));
  options(term,terms,"Choose target academic period");
  if(terms.some(row=>row.id===prior.term))term.value=prior.term;
  const sections=(catalog.sections||[]).filter(row=>
    (!program.value||row.programId===program.value)&&
    progressionGradeValid(type,source.gradeLevel,row.gradeLevel));
  options(section,sections,"Choose target section");
  if(sections.some(row=>row.id===prior.section))section.value=prior.section;
}
async function updateProgressionPreview(){
  if(!progressionChange)return;
  const run=++progressionPreviewRun,payload=progressionFormPayload(),
    preview=get("en-progression-preview"),blockers=get("en-progression-blockers"),
    confirm=get("en-progression-confirm");
  progressionChange.preview=null;progressionChange.previewSignature="";
  blockers.replaceChildren();confirm.disabled=true;
  if(!payload?.progressionType){
    preview.textContent="Choose a progression decision to check released Final Grades and target placement.";return;
  }
  if(payload.progressionType!=="graduation"&&
    (!payload.targetYearId||!payload.targetProgramId||!payload.targetTermId||!payload.targetSectionId)){
    preview.textContent="Choose the complete target placement to run progression readiness.";return;
  }
  preview.textContent="Checking released Final Grades and official placement dependencies…";
  try{
    const result=await perform("preview_progression",payload);
    if(run!==progressionPreviewRun||!progressionChange)return;
    progressionChange.preview=result;progressionChange.previewSignature=progressionSignature(payload);
    for(const issue of result.blockers||[]){
      const row=document.createElement("p");row.className="en-muted";
      const subject=issue.subjectId?catalog.subjects.find(item=>item.id===issue.subjectId)?.name:"";
      row.textContent="• "+(subject?subject+": ":"")+(issue.message||"Progression requires review.");
      blockers.append(row);
    }
    if(result.canApply){
      const destination=result.progressionType==="graduation"
        ?"student academic completion / graduation"
        :registrationLabel({...result.target,displayName:""});
      preview.textContent="Ready · "+result.completion.filter(item=>item.ready).length+
        " released Final Grade"+(result.completion.length===1?"":"s")+" verified · "+destination+(result.admissionApplication?" · Returning "+result.admissionApplication.reference:"")+".";
      confirm.disabled=false;
    }else{
      preview.textContent=(result.blockers||[]).length+
        " progression blocker"+((result.blockers||[]).length===1?"":"s")+" must be resolved before this decision can be applied.";
    }
  }catch(error){
    if(run!==progressionPreviewRun||!progressionChange)return;
    preview.textContent=error?.message||"Progression readiness could not be checked.";
  }
}
function openProgression(item){
  if(saving)return;
  progressionChange={item,preview:null,previewSignature:""};++progressionPreviewRun;
  const dialog=get("en-progression-dialog"),pform=get("en-progression-form");
  pform.reset();get("en-progression-blockers").replaceChildren();
  get("en-progression-target").textContent=item.displayName+" · "+registrationLabel(item)+" · "+levelLabel(item.gradeLevel);
  get("en-progression-preview").textContent="Choose a progression decision to check released Final Grades and target placement.";
  get("en-progression-confirm").disabled=true;
  for(const select of [pform.elements.targetYearId,pform.elements.targetProgramId,pform.elements.targetTermId,pform.elements.targetSectionId])
    blank(select,"Choose after selecting a decision");
  refreshProgressionPlacement();dialog.showModal();
}
function closeProgression(){
  if(saving)return;
  ++progressionPreviewRun;progressionChange=null;
  get("en-progression-dialog").close();
}
function updateRegistrationChangePreview(){
  resetCapacityPreview("move");
  if(!registrationChange||registrationChange.mode!=="move")return;
  const select=get("en-registration-change-form").elements.sectionId,
    sectionId=String(select.value||""),preview=get("en-registration-change-preview"),
    confirm=get("en-registration-change-confirm");
  if(!sectionId){
    preview.textContent="Choose a new section to preview its automatic class roster.";
    confirm.disabled=true;return;
  }
  const offerings=automaticOfferings(registrationChange.item,sectionId),
    subjectNames=[...new Set(offerings.map(row=>
      catalog.subjects.find(subject=>subject.id===row.subjectId)?.name||row.subjectId).filter(Boolean))]
      .sort((a,b)=>a.localeCompare(b));
  preview.textContent=offerings.length
    ?offerings.length+" automatic class"+(offerings.length===1?"":"es")+" will become the student's official section roster"+
      (subjectNames.length?": "+subjectNames.join(", "):"")+
      ". Selective/elective enrollments are left unchanged."
    :"This section has no active automatic-roster classes for the student's current academic period.";
  confirm.disabled=offerings.length===0;
}
function openRegistrationChange(item,mode){
  if(saving)return;
  registrationChange={item,mode};
  const dialog=get("en-registration-change-dialog"),changeForm=get("en-registration-change-form"),
    placement=get("en-registration-change-placement"),endTypeSection=get("en-registration-end-type"),
    sectionSelect=changeForm.elements.sectionId,endTypeSelect=changeForm.elements.endReasonType,
    confirmButton=get("en-registration-change-confirm");
  changeForm.reset();get("en-registration-change-error").textContent="";resetSectionReturnReview();
  placement.hidden=mode!=="move";
  endTypeSection.hidden=mode!=="end";
  sectionSelect.required=mode==="move";
  sectionSelect.disabled=mode!=="move";
  endTypeSelect.required=mode==="end";
  endTypeSelect.disabled=mode!=="end";
  confirmButton.disabled=false;
  get("en-registration-change-title").textContent=mode==="restore"?"Restore registration":
    mode==="move"?"Change official section":"End registration";
  get("en-registration-change-target").textContent=item.displayName+" · "+registrationLabel(item);
  get("en-registration-change-help").textContent=mode==="restore"
    ?"Restore only the subject enrollments that were ended with this registration. Restoration is blocked if another active official placement exists or required course offerings are no longer active."
    :mode==="move"
      ?"Move this active registration to another section in the same grade level and academic period. Adminerva ends the superseded official section enrollment, creates a new registration, moves only automatic section classes, and preserves the old registration, submissions, grades and audit history."
      :"End this official registration and its active registration-owned subject enrollments without deleting the student identity or historical academic records. Classify the institutional reason so withdrawal, transfer-out and cancellation remain distinguishable later.";
  if(mode==="move"){
    sectionSelect.replaceChildren(new Option("Choose new section",""));
    const candidates=(catalog.sections||[]).filter(section=>section.id!==item.sectionId&&
      section.programId===item.programId&&
      (item.gradeLevel&&section.gradeLevel&&String(section.gradeLevel).trim().toLowerCase()===String(item.gradeLevel).trim().toLowerCase())&&
      automaticOfferings(item,section.id).length>0)
      .sort((a,b)=>a.name.localeCompare(b.name));
    for(const section of candidates)sectionSelect.append(new Option(section.name,section.id));
    if(!candidates.length){
      sectionSelect.replaceChildren(new Option("No eligible section with automatic classes",""));
      confirmButton.disabled=true;
    }
    updateRegistrationChangePreview();
  }
  confirmButton.textContent=mode==="restore"?"Restore registration":mode==="move"?"Change section":"End registration";
  confirmButton.style.background=mode==="restore"?"#166534":mode==="move"?"#1d4ed8":"#9a3412";
  confirmButton.style.borderColor=mode==="restore"?"#166534":mode==="move"?"#1d4ed8":"#9a3412";
  dialog.showModal();resetCapacityPreview("move");
}
function closeRegistrationChange(){
  if(saving)return;
  registrationChange=null;
  get("en-registration-change-dialog").close();resetCapacityPreview("move");
}
get("en-registration-change-close").addEventListener("click",closeRegistrationChange);
get("en-registration-change-cancel").addEventListener("click",closeRegistrationChange);
get("en-registration-change-dialog").addEventListener("cancel",event=>{if(saving)event.preventDefault();else{registrationChange=null;resetCapacityPreview("move");}});
function resetSectionReturnReview(){
  if(registrationChange)registrationChange.returnReview=null;
  get("en-section-return-status").textContent="";get("en-section-return-apply").hidden=true;
}
get("en-registration-change-form").elements.sectionId.addEventListener("change",()=>{resetSectionReturnReview();updateRegistrationChangePreview();});
get("en-registration-change-form").elements.reason.addEventListener("input",resetSectionReturnReview);
get("en-section-return-review").addEventListener("click",()=>void(async()=>{
  if(saving||registrationChange?.mode!=="move")return;
  const owner=registrationChange,item=owner.item,form=get("en-registration-change-form"),sectionId=form.elements.sectionId.value,
    schoolId=picker.scope.current?.schoolId,reason=String(form.elements.reason.value||"").trim(),out=get("en-section-return-status");
  const targetOfferingIds=automaticOfferings(item,sectionId).map(row=>row.offeringId);
  if(!sectionId||!targetOfferingIds.length){out.textContent="Choose a destination section first.";return;}
  resetSectionReturnReview();
  // Review is non-mutating; a separate confirmed action must revalidate the token.
  if(reason.length<12){out.textContent="Enter the institutional review reason first (at least 12 characters).";return;}
  setSaving(true);out.textContent="Checking previous section history…";
  try{
    const data=await perform("review_section_return",{registrationId:item.registrationId,expectedRevision:Number(item.revision)||1,sectionId,targetOfferingIds,reason});
    if(registrationChange!==owner||picker.scope.current?.schoolId!==schoolId||form.elements.sectionId.value!==sectionId)return;
    if(data?.schoolId!==schoolId||data.personId!==item.personId||data.registrationId!==item.registrationId||data.sectionId!==sectionId||typeof data.canApply!=="boolean"||!["basis_verified","review_required"].includes(data.state)||!Array.isArray(data.blockers)||
       (data.canApply&&(data.state!=="basis_verified"||data.blockers.length||typeof data.targetRegistrationId!=="string"||!/^[a-f0-9]{64}$/.test(data.returnToken||""))))throw Error("Return review response could not be verified.");
    if(data.canApply){
      owner.returnReview={schoolId,sectionId,reason,targetOfferingIds,targetRegistrationId:data.targetRegistrationId,returnToken:data.returnToken};
      get("en-section-return-apply").hidden=false;
      out.textContent="Previous move and enrollment history verified. No affected academic evidence detected by the bounded review. Return requires explicit confirmation; official dates must be reviewed again.";
    }else out.textContent=(data.blockers.join(" · ")||"Section return is unavailable.")+" No record was changed.";
  }catch(error){if(registrationChange===owner)out.textContent=error?.message||"Previous section review unavailable.";}
  finally{setSaving(false);}
})());
get("en-section-return-apply").addEventListener("click",()=>void(async()=>{
  if(saving||registrationChange?.mode!=="move"||!registrationChange.returnReview)return;
  const owner=registrationChange,item=owner.item,review=owner.returnReview,form=get("en-registration-change-form"),out=get("en-section-return-status");
  if(picker.scope.current?.schoolId!==review.schoolId||form.elements.sectionId.value!==review.sectionId||
     String(form.elements.reason.value||"").trim()!==review.reason){resetSectionReturnReview();out.textContent="Review changed. Check the return again.";return;}
  if(!confirm("Return this student to the previous official section? The current enrollment ends, the exact previous enrollment is restored, and official dates require renewed review."))return;
  setSaving(true);out.textContent="Revalidating and applying reviewed section return…";
  try{
    const data=await perform("apply_section_return",{registrationId:item.registrationId,expectedRevision:Number(item.revision)||1,
      sectionId:review.sectionId,targetOfferingIds:review.targetOfferingIds,reason:review.reason,returnToken:review.returnToken});
    if(registrationChange!==owner||picker.scope.current?.schoolId!==review.schoolId)return;
    if(data?.schoolId!==review.schoolId||data.personId!==item.personId||data.registrationId!==review.targetRegistrationId||
       data.previousRegistrationId!==item.registrationId||data.sectionId!==review.sectionId||data.returnedToPreviousSection!==true||
       data.restoredCourses!==review.targetOfferingIds.length)throw Error("Return receipt could not be verified. Refresh before retrying.");
    registrationChange=null;get("en-registration-change-dialog").close();resetSectionReturnReview();
    await loadRegistrations();status.textContent="Section return recorded. Original enrollment IDs retained; review official enrollment dates.";
  }catch(error){if(registrationChange===owner){resetSectionReturnReview();out.textContent=(error?.message||"Section return was not confirmed.")+" Refresh and review again before attempting any further change.";}}
  finally{setSaving(false);}
})());
get("en-progression-close").addEventListener("click",closeProgression);
get("en-progression-cancel").addEventListener("click",closeProgression);
get("en-progression-dialog").addEventListener("cancel",event=>{
  if(saving)event.preventDefault();else{++progressionPreviewRun;progressionChange=null;}
});
for(const name of ["progressionType","targetYearId","targetProgramId","targetTermId","targetSectionId"]){
  get("en-progression-form").elements[name].addEventListener("change",()=>{
    if(["progressionType","targetYearId","targetProgramId"].includes(name))refreshProgressionPlacement();
    void updateProgressionPreview();
  });
}
get("en-progression-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(saving||!progressionChange||!event.currentTarget.reportValidity())return;
  const payload=progressionFormPayload(),signature=progressionSignature(payload),
    reason=String(new FormData(event.currentTarget).get("reason")||"").trim(),
    preview=progressionChange.preview;
  if(!preview?.canApply||progressionChange.previewSignature!==signature){
    get("en-progression-preview").textContent="The progression selection changed. Run the readiness check again before applying.";
    get("en-progression-confirm").disabled=true;return;
  }
  const item=progressionChange.item;
  void (async()=>{
    setSaving(true);status.textContent="Applying "+progressionTypeLabel(payload.progressionType).toLowerCase()+" and preserving completed registration history…";
    try{
      const result=await perform("progress_registration",{...payload,reason,expectedAdmissionApplicationId:preview.admissionApplication?.applicationId||null,expectedAdmissionRevision:preview.admissionApplication?.revision||null,expectedEvidenceToken:preview.evidenceToken});
      progressionChange=null;get("en-progression-dialog").close();
      await Promise.allSettled([loadRegistrations(),loadApplications()]);
      status.textContent=result.progressionType==="graduation"
        ?item.displayName+" graduated · "+result.completedCourseCount+" released class result"+(result.completedCourseCount===1?"":"s")+" preserved."
        :item.displayName+" · "+progressionTypeLabel(result.progressionType)+" completed · "+
          result.createdCourseCount+" target class enrollment"+(result.createdCourseCount===1?"":"s")+" created; prior registration preserved.";
    }catch(error){
      get("en-progression-preview").textContent=error?.message||"The progression decision was not applied.";
    }finally{setSaving(false);}
  })();
});

get("en-registration-change-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(saving||!registrationChange||!event.currentTarget.reportValidity())return;
  const {item,mode}=registrationChange,values=new FormData(event.currentTarget),
    reason=String(values.get("reason")||"").trim(),
    sectionId=String(values.get("sectionId")||""),
    endReasonType=String(values.get("endReasonType")||""),
    action=mode==="restore"?"restore_registration":mode==="move"?"change_registration_section":"end_registration";
  if(mode==="move"&&!automaticOfferings(item,sectionId).length){
    get("en-registration-change-preview").textContent="Choose a section with at least one active automatic-roster class.";return;
  }
  void (async()=>{
    setSaving(true);
    status.textContent=mode==="restore"?"Restoring official registration…":
      mode==="move"?"Changing official section and synchronizing automatic class rosters…":
      "Ending official registration and subject enrollments…";
    try{
      const result=await perform(action,{
        registrationId:item.registrationId,reason,
        expectedRevision:Number(item.revision)||1,
        ...(mode==="move"?{sectionId,targetOfferingIds:automaticOfferings(item,sectionId).map(row=>row.offeringId)}: {}),
        ...(mode==="end"?{endReasonType}: {})
      });
      const targetName=catalog.sections.find(row=>row.id===sectionId)?.name||sectionId;
      const message=mode==="restore"
        ?item.displayName+" restored · "+result.courseCount+" subject enrollment"+(result.courseCount===1?"":"s")+" reactivated."
        :mode==="move"
          ?item.displayName+" moved to "+targetName+" · "+result.courseCount+" automatic class"+(result.courseCount===1?"":"es")+
            " active · "+result.endedCourses+" prior official class enrollment"+(result.endedCourses===1?"":"s")+" ended. Historical records were preserved."
          :item.displayName+" ended · "+endTypeLabel(result.endReasonType)+
            " · "+result.courseCount+" active official subject enrollment"+(result.courseCount===1?"":"s")+" ended.";
      registrationChange=null;get("en-registration-change-dialog").close();
      await loadRegistrations();
      status.textContent=message;
    }catch(error){
      const message=error?.message||"The registration change was not confirmed.";
      status.textContent=message;
      get("en-registration-change-error").textContent=message+" Close this dialog and refresh the registration before trying again.";
      registrationChange=null;
    }
    finally{setSaving(false);if(!registrationChange)get("en-registration-change-confirm").disabled=true;}
  })();
});

function openLegacyReconciliation(item){
  if(saving)return;
  legacyCleanup=item;
  const dialog=get("en-legacy-reconciliation-dialog"),form=get("en-legacy-reconciliation-form");
  form.reset();
  get("en-legacy-reconciliation-target").textContent=item.displayName+" · "+item.courseCount+
    " active pre-canonical class enrollment"+(item.courseCount===1?"":"s")+
    (legacyPlacementLabel(item)?" · "+legacyPlacementLabel(item):"");
  dialog.showModal();
}
function closeLegacyReconciliation(){
  if(saving)return;
  legacyCleanup=null;
  get("en-legacy-reconciliation-dialog").close();
}
get("en-legacy-reconciliation-close").addEventListener("click",closeLegacyReconciliation);
get("en-legacy-reconciliation-cancel").addEventListener("click",closeLegacyReconciliation);
get("en-legacy-reconciliation-dialog").addEventListener("cancel",event=>{
  if(saving)event.preventDefault();else legacyCleanup=null;
});
get("en-legacy-reconciliation-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(saving||!legacyCleanup||!event.currentTarget.reportValidity())return;
  const item=legacyCleanup,reason=String(new FormData(event.currentTarget).get("reason")||"").trim();
  if(!confirm("End "+item.courseCount+" reviewed pre-canonical class enrollment"+(item.courseCount===1?"":"s")+
    " for "+item.displayName+"? Historical records will be preserved."))return;
  void (async()=>{
    setSaving(true);status.textContent="Reconciling older class enrollment records for "+item.displayName+"…";
    try{
      const result=await perform("end_orphan_enrollments",{
        personId:item.personId,reason,
        enrollments:(item.enrollments||[]).map(row=>({
          enrollmentId:row.enrollmentId,expectedRevision:Number(row.expectedRevision)||1
        }))
      });
      legacyCleanup=null;get("en-legacy-reconciliation-dialog").close();
      await loadRegistrations();
      status.textContent=item.displayName+" · "+result.courseCount+
        " pre-canonical class enrollment"+(result.courseCount===1?"":"s")+" ended; history preserved.";
    }catch(error){
      status.textContent=error?.message||"The pre-canonical enrollment reconciliation was not saved.";
    }finally{setSaving(false);}
  })();
});

function applicationMeta(item){
  const year=catalog.years.find(x=>x.id===item.yearId)?.name||item.yearId;
  const program=catalog.programs.find(x=>x.id===item.preferredProgramId)?.name||"No program preference";
  return [item.reference,year,levelLabel(item.incomingLevel),program].filter(Boolean).join(" · ");
}
function loadApplicationIntoForm(item){
  if(saving||item.status!=="accepted"||!item.requirementsReady||item.clearanceReady===false||!discardDraft())return;
  ++requestVersions.candidate;
  if(loadedApplication?.applicationId===item.applicationId&&loadedApplication.revision===item.revision){showEnrollmentView("register");return;}
  loadedPerson=null;renderReturningApplications();form.elements.personId.value=item.personId||"";
  get("en-applicant-type-row").hidden=true;get("en-find-existing").hidden=true;
  for(const name of ["displayName","birthDate","guardianName","guardianRelationship","guardianEmail","guardianMobile","studentEmail","studentEmailType"]) {
    form.elements[name].readOnly=true;
    if(["guardianRelationship","studentEmailType"].includes(name))form.elements[name].style.pointerEvents="none";
  }
  loadedApplication=item;
  form.elements.applicationId.value=item.applicationId;
  form.elements.displayName.value=item.displayName||"";
  form.elements.birthDate.value=item.birthDate||"";
  form.elements.studentNumber.value=item.studentNumber||"";
  form.elements.studentNumber.readOnly=Boolean(item.studentNumber);
  form.elements.guardianName.value=item.guardianName||"";
  form.elements.guardianRelationship.value=item.guardianRelationship||"";
  form.elements.guardianEmail.value=item.guardianEmail||"";
  form.elements.guardianMobile.value=item.guardianMobile||"";
  form.elements.studentEmail.value=item.studentEmail||"";
  form.elements.studentEmailType.value=item.studentEmailType||"personal";
  form.elements.yearId.value=(catalog.years||[]).some(row=>row.id===item.yearId)?item.yearId:"";
  form.elements.programId.value=(catalog.programs||[]).some(row=>row.id===item.preferredProgramId)?item.preferredProgramId:"";
  form.elements.termId.value="";form.elements.sectionId.value="";
  get("en-register-title").textContent="Enroll accepted applicant";
  get("en-register-help").textContent=item.reference+" · "+levelLabel(item.incomingLevel)+
    ". Confirm official program, period and section before enrollment.";
  get("en-clear-application").hidden=false;
  refreshPlacement();
  if(item.preferredTermId&&(catalog.terms||[]).some(row=>row.id===item.preferredTermId))form.elements.termId.value=item.preferredTermId;
  if(item.preferredSectionId&&(catalog.sections||[]).some(row=>row.id===item.preferredSectionId))form.elements.sectionId.value=item.preferredSectionId;
  updateCoursePreview();
  draftDirty=false;
  showEnrollmentView("register");
  form.scrollIntoView({behavior:"smooth",block:"start"});
  form.elements.displayName.focus();
}
function clearLoadedApplication({resetIdentity=false}={}){
  ++requestVersions.candidate;
  const hadLoadedPerson=Boolean(loadedPerson);
  loadedApplication=null;loadedPerson=null;renderReturningApplications();
  form.elements.applicationId.value="";form.elements.personId.value="";
  for(const name of ["displayName","birthDate","studentNumber","guardianName","guardianRelationship","guardianEmail","guardianMobile","studentEmail","studentEmailType"]){form.elements[name].readOnly=false;form.elements[name].style.pointerEvents="";}
  get("en-applicant-type-row").hidden=false;get("en-applicant-type").value="new";get("en-applicant-type").disabled=false;get("en-find-existing").hidden=false;
  if(hadLoadedPerson){
    try{
      const url=new URL(location.href);url.searchParams.delete("personId");
      history.replaceState({},"",url);
    }catch{}
  }
  get("en-register-title").textContent="Onsite application";
  get("en-register-help").textContent="";
  get("en-clear-application").hidden=true;
  get("en-clear-application").textContent="Clear loaded student";
  if(resetIdentity){
    for(const name of ["displayName","birthDate","studentNumber","guardianName","guardianRelationship","guardianEmail","guardianMobile","studentEmail"])
      form.elements[name].value="";
    form.elements.studentEmailType.value="personal";
  }
  refreshPlacement();
  draftDirty=false;
}
async function loadStudentCandidate(personId,{scroll=true}={}){
  if(saving||!personId)return false;
  status.textContent="Loading the reviewed student directory record…";
  try{
    const result=await latest("candidate","student_candidate",{personId});
    if(!result)return false;
    const person=result.person;
    if(result.schoolId!==picker.scope.current?.schoolId||person?.personId!==personId)throw Error("Student scope could not be verified.");
    const activeRegistrations=result.activeRegistrations||[];
    const unresolvedLegacy=(result.activeLegacyEnrollments||[]).filter(row=>!activeRegistrations.some(reg=>(row.registrationId===reg.registrationId&&row.yearId===reg.yearId&&row.termId===reg.termId&&row.sectionId===reg.sectionId)||(!row.registrationId&&row.yearId===reg.yearId&&row.termId===reg.termId)));
    if(unresolvedLegacy.length){
      const legacyItem={
        personId:person.personId,displayName:person.displayName||"Student",
        studentNumber:person.studentNumber||"",personStatus:"active",
        courseCount:unresolvedLegacy.length,
        sectionIds:[...new Set(unresolvedLegacy.map(row=>row.sectionId).filter(Boolean))],
        yearIds:[...new Set(unresolvedLegacy.map(row=>row.yearId).filter(Boolean))],
        termIds:[...new Set(unresolvedLegacy.map(row=>row.termId).filter(Boolean))],
        hasRegistrationLinkedEnrollment:unresolvedLegacy.some(row=>Boolean(row.registrationId)),
        enrollments:unresolvedLegacy
      };
      const existingIndex=legacyRegistrations.findIndex(row=>row.personId===person.personId);
      if(existingIndex>=0)legacyRegistrations.splice(existingIndex,1,legacyItem);
      else legacyRegistrations.unshift(legacyItem);
      get("en-registration-search").value=person.displayName||person.studentNumber||"";
      renderRegistrations();renderLegacyRegistrations();
      status.textContent=legacyItem.hasRegistrationLinkedEnrollment
        ?person.displayName+" has active older class enrollments tied to registration history. Review is required before account recovery."
        :person.displayName+" has "+legacyItem.courseCount+" active pre-canonical class enrollment"+
          (legacyItem.courseCount===1?"":"s")+". Reconcile them below before account recovery.";
      showEnrollmentView("registrations");
      if(scroll)get("en-legacy-reconciliation-card").scrollIntoView({behavior:"smooth",block:"start"});
      return false;
    }
    if(draftDirty&&!discardDraft())return false;
    const openApplications=result.openApplications;
    if(openApplications!==undefined&&(!Array.isArray(openApplications)||openApplications.some(item=>!item||typeof item.applicationId!=="string"||typeof item.status!=="string")||new Set(openApplications.map(item=>item.applicationId)).size!==openApplications.length))
      throw Error("Existing application review could not be verified.");
    clearLoadedApplication();loadedApplication=null;loadedPerson={...person,activeRegistrations,openApplications};
    renderReturningApplications();
    get("en-applicant-type").value="returning";get("en-applicant-type").disabled=true;get("en-find-existing").hidden=true;
    form.elements.applicationId.value="";form.elements.personId.value=person.personId;
    form.elements.displayName.value=person.displayName||"";
    form.elements.displayName.readOnly=true;
    form.elements.birthDate.value=person.birthDate||"";
    form.elements.studentNumber.value=person.studentNumber||"";
    form.elements.guardianName.value=person.guardianName||"";
    form.elements.guardianRelationship.value=person.guardianRelationship||"";
    form.elements.guardianEmail.value=person.guardianEmail||"";
    form.elements.guardianMobile.value=person.guardianMobile||"";
    form.elements.studentEmail.value="";
    form.elements.studentEmailType.value=person.studentEmailType||"personal";
    form.elements.yearId.value="";form.elements.programId.value="";
    form.elements.termId.value="";form.elements.sectionId.value="";
    get("en-register-title").textContent="Returning student application";
    get("en-register-help").textContent="Existing student · "+(person.studentNumber||person.displayName)+(activeRegistrations.length?" · Choose a future academic period. Year-end progression remains required.":"")+" · "+accountReadinessLabel(person.accountReadiness);
    get("en-clear-application").hidden=false;
    get("en-clear-application").textContent="Clear loaded student";
    refreshPlacement();draftDirty=false;
    status.textContent=person.activationReady
      ?person.displayName+" loaded from the school directory. Their sign-in identity is already protected; confirm the student email only if the selected grade requires it."
      :person.displayName+" loaded from the school directory. Complete the required contact and placement fields.";
    showEnrollmentView("register");
    if(scroll){
      form.scrollIntoView({behavior:"smooth",block:"start"});
      (form.elements.birthDate.value?form.elements.yearId:form.elements.birthDate).focus();
    }
    return true;
  }catch(error){
    status.textContent=error?.message||"The reviewed student directory record could not be loaded.";
    return false;
  }
}

let clearancePolicy=null,clearancePolicyRun=0,clearanceReview=null;
function closeClearancePolicy(){++clearancePolicyRun;clearancePolicy=null;get("en-clearance-policy-form").reset();get("en-clearance-policy-save").disabled=true;get("en-clearance-policy-dialog").close();}
function closeClearance(){clearanceReview=null;get("en-clearance-form").reset();get("en-clearance-dialog").close();}
get("en-clearance-policy-open").addEventListener("click",()=>void (async()=>{
  if(saving)return;const run=++clearancePolicyRun;clearancePolicy=null;const form=get("en-clearance-policy-form");form.reset();
  get("en-clearance-policy-save").disabled=true;get("en-clearance-policy-status").textContent="Loading…";get("en-clearance-policy-dialog").showModal();
  try{const result=await perform("get_enrollment_clearance_policy");if(run!==clearancePolicyRun)return;clearancePolicy=result;
    for(const control of form.querySelectorAll('input[name="requiredTypes"]'))control.checked=result.requiredTypes.includes(control.value);
    get("en-clearance-policy-save").disabled=false;get("en-clearance-policy-status").textContent=result.revision?"Policy revision "+result.revision:"No clearance required.";
  }catch(error){if(run===clearancePolicyRun)get("en-clearance-policy-status").textContent=error?.message||"Policy unavailable.";}
})());
get("en-clearance-policy-close").addEventListener("click",()=>{if(!saving)closeClearancePolicy();});
get("en-clearance-policy-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeClearancePolicy();});
get("en-clearance-policy-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!clearancePolicy||!event.currentTarget.reportValidity())return;
  const data=new FormData(event.currentTarget),expectedRevision=clearancePolicy.revision,requiredTypes=data.getAll("requiredTypes"),reason=String(data.get("reason")||"").trim();
  void (async()=>{setSaving(true);try{await perform("save_enrollment_clearance_policy",{expectedRevision,requiredTypes,reason});closeClearancePolicy();selectedApplications.clear();await loadApplications();status.textContent="Clearance policy saved.";}catch(error){get("en-clearance-policy-status").textContent=error?.message||"Policy save failed.";}finally{setSaving(false);}})();
});
function openClearance(item){
  if(saving||item.status!=="accepted"||!item.clearanceRequired||get("en-clearance-policy-open").hidden)return;
  clearanceReview=item;const form=get("en-clearance-form");form.reset();get("en-clearance-target").textContent=item.displayName+" · "+item.reference;get("en-clearance-status").textContent="";get("en-clearance-dialog").showModal();
}
get("en-clearance-close").addEventListener("click",()=>{if(!saving)closeClearance();});
get("en-clearance-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeClearance();});
get("en-clearance-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!clearanceReview||!event.currentTarget.reportValidity())return;
  const item=clearanceReview,data=new FormData(event.currentTarget),state=String(data.get("state")||""),reference=String(data.get("reference")||"").trim(),reason=String(data.get("reason")||"").trim(),confirmSourceReviewed=data.get("confirmSourceReviewed")!==null;
  void (async()=>{setSaving(true);try{await perform("record_enrollment_clearance",{applicationId:item.applicationId,expectedRevision:item.revision,expectedPolicyRevision:item.clearancePolicyRevision,state,reference,reason,confirmSourceReviewed});closeClearance();await loadApplications({refreshItem:item.applicationId});status.textContent="Enrollment clearance saved.";}catch(error){get("en-clearance-status").textContent=error?.message||"Clearance save failed.";}finally{setSaving(false);}})();
});
let requirementsReview=null,templateReview=null,templateLoadRun=0,correctionReview=null;
function closeCorrection(){
  correctionReview=null;for(const key of ["guardian","relationship","mobile","email","reason"])get("en-correction-"+key).value="";
  get("en-correction-dialog").close();
}
function openCorrection(item){
  if(saving||!["submitted","needs_information"].includes(item.status))return;
  correctionReview=item;get("en-correction-target").textContent=item.displayName+" · "+item.reference;
  for(const [key,value] of Object.entries({guardian:item.guardianName,relationship:item.guardianRelationship,mobile:item.guardianMobile,email:item.studentEmail,"email-type":item.studentEmailType||"personal",reason:""}))get("en-correction-"+key).value=value||"";
  options(get("en-correction-program"),catalog.programs||[],"No preference");get("en-correction-program").value=item.preferredProgramId||"";
  const required=gradeRequiresStudentEmail(item.incomingLevel);get("en-correction-email-label").hidden=!required;get("en-correction-email-type-label").hidden=!required;get("en-correction-email").required=required;
  get("en-correction-status").textContent="";get("en-correction-dialog").showModal();
}
get("en-correction-close").addEventListener("click",()=>{if(!saving)closeCorrection();});
get("en-correction-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeCorrection();});
get("en-correction-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!correctionReview)return;
  const item=correctionReview,value=key=>get("en-correction-"+key).value.trim();
  void (async()=>{
    setSaving(true);get("en-correction-status").textContent="Saving…";
    try{
      await perform("correct_application",{applicationId:item.applicationId,expectedRevision:item.revision,guardianName:value("guardian"),guardianRelationship:value("relationship"),guardianMobile:value("mobile"),studentEmail:value("email"),studentEmailType:value("email-type"),preferredProgramId:value("program"),reason:value("reason")});
      closeCorrection();status.textContent="Correction saved. Review requirements again.";
      try{await loadApplications({refreshItem:item.applicationId});}catch{status.textContent="Correction saved. Refresh Admissions.";}
    }catch(error){get("en-correction-status").textContent=error?.message||"Correction failed.";}
    finally{setSaving(false);}
  })();
});
let documentReview=null,documentRun=0,selectedAdmission=null,admissionPickRun=0,admissionPicking=false;
const nativeAdmission=()=>["android","ios"].includes(window.adminervaClient?.kind);
function clearAdmissionSelection(){
  ++admissionPickRun;admissionPicking=false;selectedAdmission=null;
  get("en-documents-file").value="";
  get("en-documents-native-summary").textContent="No file selected.";
}
function syncAdmissionPicker(){
  const native=nativeAdmission(),ready=Boolean(documentReview&&get("en-documents-requirement").value);
  get("en-documents-browser-file").hidden=native;
  get("en-documents-file").required=!native;
  get("en-documents-native-field").hidden=!native;
  get("en-documents-native-select").disabled=saving||admissionPicking||!ready;
  get("en-documents-upload").disabled=saving||admissionPicking||(native&&(!selectedAdmission||!selectedAdmission.receipt.stillCurrent()));
}
function admissionSelectionScope(){
  return registrarExportScope(()=>[documentReview,documentReview?.applicationId,documentReview?.revision,documentRun,
    get("en-documents-dialog").open,get("en-documents-requirement").value,admissionPickRun]);
}
function closeDocuments(){
  ++documentRun;documentReview=null;clearAdmissionSelection();get("en-documents-list").replaceChildren();get("en-documents-dialog").close();syncAdmissionPicker();
}
async function openDocuments(item){
  if(saving)return;
  const run=++documentRun;documentReview=item;
  get("en-documents-target").textContent=item.displayName+" · "+item.reference;
  get("en-documents-list").replaceChildren();get("en-documents-status").textContent="Loading…";
  clearAdmissionSelection();
  const select=get("en-documents-requirement");select.replaceChildren(new Option("Choose requirement",""));
  for(const requirement of item.requirements||[])select.append(new Option(requirement.label,requirement.label));
  const editable=["submitted","needs_information"].includes(item.status);
  get("en-documents-form").hidden=!editable||!(item.requirements||[]).length;
  if(!get("en-documents-dialog").open)get("en-documents-dialog").showModal();
  syncAdmissionPicker();
  try{
    const result=await perform("list_admission_documents",{applicationId:item.applicationId});
    if(run!==documentRun)return;
    const host=get("en-documents-list");
    for(const row of result.items||[]){
      const line=document.createElement("div");line.className="en-row";
      const name=document.createElement("span");name.textContent=row.label+" · "+Math.ceil(row.size/1024)+" KB"+(row.state==="pending"?" · Upload pending":"");line.append(name);
      const action=document.createElement("button");action.type="button";action.className="en-btn secondary";
      action.textContent=row.state==="stored"?"Download":"Cancel pending";
      if(row.state==="stored"||editable){
        action.addEventListener("click",()=>void (async()=>{
          if(saving||documentReview!==item||run!==documentRun)return;
          let receipt;
          setSaving(true);get("en-documents-status").textContent="Working…";
          try{
            if(row.state==="stored"){
              receipt=registrarExportScope(()=>[documentReview,documentRun,get("en-documents-dialog").open,line.isConnected]);
              const result=await perform("download_admission_document",{applicationId:item.applicationId,documentId:row.documentId});
              if(!receipt.stillCurrent())return;
              const {blob,format}=admissionDocumentBlob(result,row);
              const outcome=await saveSchoolDocument(blob,"admission-document."+format,format,receipt);
              if(receipt.stillCurrent())get("en-documents-status").textContent=schoolDocumentStatus(outcome);
            }
            else{await perform("cancel_admission_document",{applicationId:item.applicationId,documentId:row.documentId,expectedRevision:item.revision});closeDocuments();await loadApplications({refreshItem:item.applicationId});status.textContent="Pending upload cancelled.";}
          }catch(error){if(!receipt||receipt.stillCurrent())get("en-documents-status").textContent=error?.message||"Document action failed.";}
          finally{setSaving(false);}
        })());line.append(action);
      }
      host.append(line);
    }
    get("en-documents-status").textContent=result.items?.length?"":editable&&!item.requirements?.length?"Save the requirements checklist first.":"No documents stored.";
  }catch(error){if(run===documentRun)get("en-documents-status").textContent=error?.message||"Documents unavailable.";}
}
get("en-documents-close").addEventListener("click",()=>{if(!saving)closeDocuments();});
get("en-documents-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeDocuments();});
get("en-documents-requirement").addEventListener("change",()=>{
  clearAdmissionSelection();syncAdmissionPicker();
  get("en-documents-status").textContent="";
});
window.addEventListener("pagehide",clearAdmissionSelection);
get("en-documents-native-select").addEventListener("click",async()=>{
  if(saving||admissionPicking||!documentReview||!get("en-documents-requirement").value)return;
  clearAdmissionSelection();const run=admissionPickRun;
  let receipt;
  try{
    receipt=admissionSelectionScope();admissionPicking=true;syncAdmissionPicker();
    get("en-documents-status").textContent="Choose a document…";
    const payload=await chooseAdmissionUpload(receipt);
    if(!receipt.stillCurrent())return;
    if(!payload){get("en-documents-status").textContent="Selection canceled.";return;}
    selectedAdmission={receipt,payload};
    const type=({"application/pdf":"PDF","image/jpeg":"JPEG","image/png":"PNG"})[payload.contentType];
    get("en-documents-native-summary").textContent=type+" · "+Math.ceil(payload.size/1024)+" KB · Ready to upload";
    get("en-documents-status").textContent="File selected. Upload to store it in the school's admission record.";
  }catch(error){if(!receipt||receipt.stillCurrent())get("en-documents-status").textContent=error?.message||"File selection failed.";}
  finally{if(run===admissionPickRun){admissionPicking=false;syncAdmissionPicker();}}
});
get("en-documents-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(saving||admissionPicking||!documentReview)return;
  const item=documentReview,label=get("en-documents-requirement").value;
  const native=nativeAdmission(),selection=selectedAdmission,file=get("en-documents-file").files?.[0];
  if(!label||(native?!selection?.receipt.stillCurrent():!file||file.size>2*1024*1024)){
    get("en-documents-status").textContent="Choose a requirement and a supported file up to 2 MB.";return;
  }
  void (async()=>{
    let receipt;
    try{
      receipt=native?selection.receipt:admissionSelectionScope();
      setSaving(true);get("en-documents-status").textContent="Uploading…";
      const payload=native?selection.payload:await readAdmissionUpload(file,receipt);
      if(!payload||!receipt.stillCurrent())return;
      await perform("save_admission_document",{applicationId:item.applicationId,expectedRevision:item.revision,label,contentType:payload.contentType,base64:payload.base64});
      if(!receipt.stillCurrent())return;
      closeDocuments();await loadApplications({refreshItem:item.applicationId});status.textContent="Document stored. Verify the requirement.";
    }catch(error){if(!receipt||receipt.stillCurrent())get("en-documents-status").textContent=(error?.message||"Upload failed.")+" Close and refresh before retrying the same file.";}
    finally{clearAdmissionSelection();setSaving(false);}
  })();
});
function renderTemplateEditor(){
  const type=get("en-template-type").value||"new",template=templateReview?.templates.find(row=>row.type===type);
  get("en-template-labels").value=template?template.labels.join("\n"):"";
  get("en-template-reason").value="";
  get("en-template-save").disabled=!template||saving;
  get("en-template-status").textContent=template?(template.revision?"":"Not configured yet."):"Loading templates…";
}
function closeTemplateEditor(){
  ++templateLoadRun;templateReview=null;
  get("en-template-labels").value="";get("en-template-reason").value="";
  get("en-template-dialog").close();
}
async function openTemplateEditor(){
  if(saving||!picker.scope.current?.roles.includes("school_admin")||picker.scope.current.platformOverride)return;
  const run=++templateLoadRun;templateReview=null;
  get("en-template-type").value="new";renderTemplateEditor();
  get("en-template-dialog").showModal();
  try{
    const result=await perform("get_admission_templates");
    if(run!==templateLoadRun)return;
    templateReview={templates:result.templates||[]};renderTemplateEditor();
  }catch(error){if(run===templateLoadRun)get("en-template-status").textContent=error?.message||"Templates unavailable.";}
}
get("en-template-open").addEventListener("click",()=>void openTemplateEditor());
get("en-template-close").addEventListener("click",()=>{if(!saving)closeTemplateEditor();});
get("en-template-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeTemplateEditor();});
get("en-template-type").addEventListener("change",()=>{if(!saving)renderTemplateEditor();});
get("en-template-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(saving||!templateReview)return;
  const type=get("en-template-type").value,template=templateReview.templates.find(row=>row.type===type);
  if(!template)return;
  const labels=get("en-template-labels").value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean),
    reason=get("en-template-reason").value.trim();
  void (async()=>{
    setSaving(true);get("en-template-status").textContent="Saving…";
    try{
      const saved=await perform("save_admission_template",{type,labels,reason,expectedRevision:template.revision});
      templateReview.templates=templateReview.templates.map(row=>row.type===type?saved:row);
      renderTemplateEditor();get("en-template-status").textContent="Template saved.";
      try{await loadApplications();}catch{status.textContent="Template saved. Refresh applications.";}
    }catch(error){get("en-template-status").textContent=error?.message||"Template save failed.";}
    finally{setSaving(false);get("en-template-save").disabled=!templateReview;}
  })();
});
function renderRequirementRows(){
  const host=get("en-requirements-list");host.replaceChildren();
  if(!requirementsReview)return;
  const rows=requirementsReview.rows;
  get("en-requirements-add").disabled=rows.length>=24;
  if(rows.length)get("en-requirements-none").checked=false;
  get("en-requirements-none").disabled=rows.length>0;
  rows.forEach((item,index)=>{
    const row=document.createElement("div");row.className="en-requirement-row";
    const nameLabel=document.createElement("label");nameLabel.className="text-sm font-bold";nameLabel.textContent="Requirement";
    const name=document.createElement("input");name.className="en-input";name.type="text";name.maxLength=100;name.required=true;name.value=item.label;name.readOnly=Boolean(item.mandatory);
    name.addEventListener("input",()=>{item.label=name.value;});nameLabel.append(name);
    const statusLabel=document.createElement("label");statusLabel.className="text-sm font-bold";statusLabel.textContent="Status";
    const select=document.createElement("select");select.className="en-input";
    for(const [value,label] of [["missing","Missing"],["received","Received"],["verified","Verified"]]){
      const option=document.createElement("option");option.value=value;option.textContent=label;select.append(option);
    }
    select.value=item.status;select.addEventListener("change",()=>{item.status=select.value;});statusLabel.append(select);
    const remove=document.createElement("button");remove.type="button";remove.className="en-btn secondary";remove.textContent="Remove";
    remove.disabled=Boolean(item.mandatory);
    remove.addEventListener("click",()=>{if(!item.mandatory){rows.splice(index,1);renderRequirementRows();}});
    row.append(nameLabel,statusLabel,remove);host.append(row);
  });
}
function openRequirements(item){
  if(saving||!["submitted","needs_information"].includes(item.status))return;
  const normalize=value=>String(value||"").trim().toLowerCase();
  const mandatory=new Set((item.templateLabels||[]).map(normalize));
  const rows=(item.requirements||[]).map(row=>({label:row.label,status:row.status,mandatory:mandatory.has(normalize(row.label))}));
  for(const label of item.templateLabels||[])if(!rows.some(row=>normalize(row.label)===normalize(label)))rows.push({label,status:"missing",mandatory:true});
  requirementsReview={item,rows};
  get("en-requirements-target").textContent=item.displayName+" · "+item.reference;
  get("en-requirements-none").checked=item.noRequirements===true;
  get("en-requirements-reason").value="";
  get("en-requirements-status").textContent="";
  renderRequirementRows();get("en-requirements-dialog").showModal();
}
function closeRequirements(){
  requirementsReview=null;get("en-requirements-list").replaceChildren();get("en-requirements-reason").value="";
  get("en-requirements-none").checked=false;get("en-requirements-dialog").close();
}
get("en-requirements-close").addEventListener("click",()=>{if(!saving)closeRequirements();});
get("en-requirements-dialog").addEventListener("cancel",event=>{
  event.preventDefault();if(!saving)closeRequirements();
});
get("en-requirements-add").addEventListener("click",()=>{
  if(saving||!requirementsReview||requirementsReview.rows.length>=24)return;
  requirementsReview.rows.push({label:"",status:"missing"});renderRequirementRows();
});
get("en-requirements-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(saving||!requirementsReview)return;
  const {item,rows}=requirementsReview,
    reason=get("en-requirements-reason").value.trim(),
    noRequirements=get("en-requirements-none").checked===true;
  if(!rows.length&&!noRequirements){get("en-requirements-status").textContent="Add requirements or confirm that none apply.";return;}
  void (async()=>{
    setSaving(true);get("en-requirements-status").textContent="Saving…";
    try{
      await perform("save_application_requirements",{applicationId:item.applicationId,
        expectedRevision:Number(item.revision)||1,expectedTemplateRevision:Number(item.templateRevision)||0,requirements:rows.map(row=>({label:row.label.trim(),status:row.status})),noRequirements,reason});
      closeRequirements();status.textContent="Requirements review saved.";
      try{await loadApplications({refreshItem:item.applicationId});}catch{status.textContent="Requirements saved. Refresh applications.";}
    }catch(error){get("en-requirements-status").textContent=error?.message||"Requirements review failed.";}
    finally{setSaving(false);if(requirementsReview)renderRequirementRows();}
  })();
});
async function linkReturningApplication(item){
  if(saving)return;
  const studentNumber=prompt("Enter the student's existing school student number:");
  if(!studentNumber?.trim())return;
  setSaving(true);status.textContent="Linking student…";
  try{
    await perform("bind_returning_application",{applicationId:item.applicationId,expectedRevision:item.revision,studentNumber:studentNumber.trim()});
    await loadApplications({refreshItem:item.applicationId});status.textContent="Existing student linked. Review requirements.";
  }catch(error){status.textContent=error?.message||"Student link failed.";}
  finally{setSaving(false);}
}
async function reviewApplication(item,nextStatus){
  if(saving)return;
  if(nextStatus==="accepted"&&!item.requirementsReady){status.textContent="Verify admission requirements before accepting.";return;}
  const label=({rejected:"rejection",needs_information:"request for more information",accepted:"acceptance after requirements review",submitted:"reopening for review"})[nextStatus];
  if(!label)return;
  const reason=prompt("Reason for "+label+":");
  if(!reason)return;
  setSaving(true);
  status.textContent="Saving enrollment review…";
  try{
    await perform("review_application",{applicationId:item.applicationId,status:nextStatus,
      expectedRevision:Number(item.revision)||1,reason});
    if(loadedApplication?.applicationId===item.applicationId)clearLoadedApplication({resetIdentity:true});
    const message=({rejected:"Application rejected.",needs_information:"Information requested.",accepted:"Application accepted. Ready for enrollment.",submitted:"Application reopened for review."})[nextStatus];
    status.textContent=message;
    try{await loadApplications({refreshItem:item.applicationId});}catch{status.textContent=message+" The list could not refresh. Use Refresh applications.";}
  }catch(error){status.textContent=error?.message||"Application review was not saved.";}
  finally{setSaving(false);}
}
let reportData=null,reportRun=0;
let historicalRosterRun=0,historicalRosterCursor=null,historicalRosterBusy=false,historicalRosterScope=null,historicalReport=null;
let populationSeen=new Set(),populationCounts={},populationInvalid=0,populationExceptions=0;
function clearHistoricalRoster(){
  ++historicalRosterRun;historicalRosterCursor=null;historicalRosterScope=null;historicalRosterBusy=false;historicalReport=null;populationSeen=new Set();populationCounts={};populationInvalid=0;populationExceptions=0;
  get("en-historical-roster-xlsx").disabled=true;get("en-historical-roster-print").disabled=true;get("en-register-print-report").replaceChildren();
  get("en-historical-roster-results").replaceChildren();get("en-historical-roster-status").textContent="";get("en-saved-roster-review").hidden=true;get("en-saved-roster-results").replaceChildren();get("en-saved-roster-status").textContent="";
  get("en-historical-roster-more").hidden=true;get("en-historical-roster-load").disabled=false;
}
function refreshHistoricalRosterSections(){
  clearHistoricalRoster();
  const term=(catalog.terms||[]).find(row=>row.id===get("en-report-term").value);
  options(get("en-historical-roster-section"),term?(catalog.sections||[]).filter(row=>row.programId===term.programId):[],"Choose section");
  get("en-historical-section-label").hidden=!term;get("en-population-filter-label").hidden=Boolean(term);
  get("en-historical-roster-xlsx").hidden=!term;get("en-historical-roster-print").hidden=!term;
  get("en-historical-mode-description").textContent=term?"Review a section on a date: placement evidence, current SF1 core fields, saved attendance membership and movement. Working copies are internal only.":"Review distinct canonical student records across all periods on a date. Missing or conflicting evidence remains unresolved. Results are diagnostic, not a certified school population.";
}
function renderSavedRosterReview(report){
  const panel=get("en-saved-roster-review"),host=get("en-saved-roster-results");
  panel.hidden=false;host.replaceChildren();get("en-saved-roster-status").textContent=reverseReviewLabel(report);
  for(const item of report.reverseReview?.items||[]){
    const row=document.createElement("article");row.className="en-row";
    const info=document.createElement("div"),name=document.createElement("strong"),detail=document.createElement("p");
    name.textContent=item.displayName+(item.studentNumber?" · "+item.studentNumber:"");
    detail.className="en-muted";detail.textContent="Saved attendance row without a selected-period registration candidate. Review the student's complete registration history.";
    info.append(name,detail);
    const link=document.createElement("a");link.className="en-btn secondary";link.textContent="Student records";
    link.href="school-student-records.html?"+new URLSearchParams({schoolId:report.scope.schoolId,personId:item.personId});
    row.append(info,link);host.append(row);
  }
}
const populationLabels={eligible:"Verified enrollment among stored records",not_enrolled_on_date:"Not enrolled in reviewed periods on date",no_year_records:"No canonical registration in year",no_period_records:"No stored period covering date",review_required:"Evidence review required",overlap:"Overlapping eligible placements",unavailable:"Evidence unavailable"};
const populationCoverageLabels={history_incomplete:"Registration history incomplete",limit:"Class enrollment history exceeds review limit",scope_conflict:"Class enrollment ownership conflict",unavailable:"Class enrollment coverage unavailable"};
function populationCoverageText(coverage){
  if(!coverage||!["reviewed","review_required"].includes(coverage.state))return populationCoverageLabels[coverage?.state]||"Class enrollment coverage unavailable";
  if(coverage.state==="reviewed")return "No class-enrollment reference exceptions in scanned records.";
  return [coverage.unlinked?coverage.unlinked+" unlinked class enrollment(s)":"",coverage.conflicting?coverage.conflicting+" conflicting registration reference(s)":"",coverage.unknownYear?coverage.unknownYear+" class enrollment(s) without a year":""].filter(Boolean).join(" · ")+". Review references; unlinked classes may be intentional.";
}
function applyPopulationFilter(){
  const only=get("en-population-exceptions-only").checked;
  for(const row of get("en-historical-roster-results").querySelectorAll("[data-population-exception]"))row.hidden=only&&row.dataset.populationException!=="true";
}
get("en-population-exceptions-only").addEventListener("change",applyPopulationFilter);
async function loadSchoolPopulation(more,scope){
  if(!scope.yearId||!scope.date){get("en-historical-roster-status").textContent="Choose a year and date.";return;}
  if(more&&(!historicalRosterCursor||JSON.stringify(scope)!==historicalRosterScope))return;
  if(!more)clearHistoricalRoster();
  const run=++historicalRosterRun,schoolId=picker.scope.current?.schoolId,notice=get("en-historical-roster-status"),host=get("en-historical-roster-results");
  historicalRosterBusy=true;get("en-historical-roster-load").disabled=true;get("en-historical-roster-more").disabled=true;
  notice.textContent="Reviewing student records across academic periods…";
  try{
    const result=await perform("historical_school_population_review",{yearId:scope.yearId,date:scope.date,cursor:more?historicalRosterCursor:null});
    if(run!==historicalRosterRun)return;
    if(picker.scope.current?.schoolId!==schoolId||result.schoolId!==schoolId||result.yearId!==scope.yearId||result.date!==scope.date||result.officialPopulationVerified!==false||result.basis!=="canonical_student_directory_candidates")throw Error("Population scope could not be verified.");
    if(!Array.isArray(result.items)||result.items.some(item=>!item.personId||populationSeen.has(item.personId)||!Object.hasOwn(populationLabels,item.state))||new Set(result.items.map(item=>item.personId)).size!==result.items.length||!Number.isSafeInteger(result.invalidPeople)||result.invalidPeople<0||(result.nextCursor&&result.nextCursor===historicalRosterCursor))throw Error("Population page changed or is invalid. Restart review.");
    for(const item of result.items){
      populationSeen.add(item.personId);populationCounts[item.state]=(populationCounts[item.state]||0)+1;
      const row=document.createElement("article");row.className="en-row";
      const info=document.createElement("div"),name=document.createElement("strong"),detail=document.createElement("p");
      name.textContent=item.displayName+(item.studentNumber?" · "+item.studentNumber:"");detail.className="en-muted";detail.textContent=populationLabels[item.state];info.append(name,detail);
      const coverage=document.createElement("p");coverage.className="en-muted";coverage.textContent=populationCoverageText(item.enrollmentCoverage);info.append(coverage);
      const exception=!["eligible","not_enrolled_on_date","no_year_records","no_period_records"].includes(item.state)||item.enrollmentCoverage?.state!=="reviewed";
      row.dataset.populationException=String(exception);if(exception)populationExceptions++;
      const link=document.createElement("a");link.className="en-btn secondary";link.textContent="Student records";link.href="school-student-records.html?"+new URLSearchParams({schoolId,personId:item.personId});
      row.append(info,link);host.append(row);
    }
    applyPopulationFilter();populationInvalid+=result.invalidPeople;
    historicalRosterCursor=result.nextCursor||null;historicalRosterScope=JSON.stringify(scope);
    get("en-historical-roster-more").hidden=!historicalRosterCursor;
    notice.textContent=populationSeen.size+" distinct reviewed student records · "+Object.entries(populationCounts).map(([state,count])=>populationLabels[state]+": "+count).join(" · ")+" · "+populationExceptions+" student records requiring review · "+populationInvalid+" invalid or unreadable candidates. "+(historicalRosterCursor?"More directory records available.":"Last directory page reached.")+" Not a certified population; pages are separate snapshots and directory-missing learners and external legacy records may not be represented. Class reference checks are not historical enrollment evidence.";
  }catch(error){if(run===historicalRosterRun)notice.textContent=(error?.message||"Population review unavailable.")+" Earlier results, if any, remain partial.";}
  finally{if(run===historicalRosterRun){historicalRosterBusy=false;get("en-historical-roster-load").disabled=false;get("en-historical-roster-more").disabled=false;}}
}
async function loadHistoricalRoster(more=false){
  if(saving||historicalRosterBusy)return;
  const scope={yearId:get("en-report-year").value,termId:get("en-report-term").value,
    sectionId:get("en-historical-roster-section").value,date:get("en-historical-roster-date").value};
  if(!scope.termId)return loadSchoolPopulation(more,scope);
  if(!scope.yearId||!scope.termId||!scope.sectionId||!scope.date){get("en-historical-roster-status").textContent="Choose a year, period, section and date.";return;}
  if(more&&(!historicalRosterCursor||JSON.stringify(scope)!==historicalRosterScope))return;
  if(!more)clearHistoricalRoster();
  const run=++historicalRosterRun,host=get("en-historical-roster-results"),notice=get("en-historical-roster-status"),
    schoolId=picker.scope.current?.schoolId;
  historicalRosterBusy=true;get("en-historical-roster-load").disabled=true;get("en-historical-roster-more").disabled=true;get("en-historical-roster-xlsx").disabled=true;get("en-historical-roster-print").disabled=true;
  notice.textContent="Reviewing recorded candidates and official date evidence…";
  try{
    const [result,reverse]=await Promise.all([
      perform("historical_section_roster_review",{...scope,cursor:more?historicalRosterCursor:null}),
      more?Promise.resolve(null):perform("historical_saved_roster_review",scope).catch(()=>null)
    ]);
    if(run!==historicalRosterRun)return;
    if(result.schoolId!==schoolId||Object.keys(scope).some(key=>result[key]!==scope[key])||result.officialRosterVerified!==false)
      throw Error("Historical roster review scope could not be verified.");
    const reportScope={schoolId,...scope};
    historicalReport=appendCandidatePage(more?historicalReport:null,result,reportScope);
    if(reverse&&reverse.attendanceRevision===result.attendanceComparison?.revision){try{historicalReport=attachReverseReview(historicalReport,reverse);}catch{/* Keep the forward report, without unverified reverse detail. */}}
    renderSavedRosterReview(historicalReport);
    if(!more)host.replaceChildren();
    for(const item of result.items||[]){
      const row=document.createElement("article");row.className="en-row";
      const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
      name.textContent=item.displayName+(item.studentNumber?" · "+item.studentNumber:"");meta.className="en-muted";meta.textContent=rosterReviewLabel(item.state);info.append(name,meta);
      const link=document.createElement("a");link.className="en-btn secondary";link.textContent="Placement history";
      link.href="school-enrollment.html?"+new URLSearchParams({schoolId,personId:item.personId,registrationId:item.registrationId,intent:"history"});
      const preparation=item.registerPreparation;
      const detail=document.createElement("p");detail.className="en-muted";
      detail.textContent=preparationLabel(preparation);
      const attendance=document.createElement("p");attendance.className="en-muted";attendance.textContent=attendanceComparisonLabel(item.attendanceComparison);info.append(attendance);
      info.append(detail);
      const movement=document.createElement("details"),summary=document.createElement("summary");summary.textContent="Learner movement evidence";summary.className="font-bold text-sm";movement.append(summary);
      for(const text of movementLabels(item.movement)){const line=document.createElement("p");line.className="en-muted";line.textContent=text;movement.append(line);}
      info.append(movement);
      const records=document.createElement("a");records.className="en-btn secondary";records.textContent="Student records";
      records.href="school-student-records.html?"+new URLSearchParams({schoolId,personId:item.personId});
      const actions=document.createElement("div");actions.className="flex flex-wrap gap-2";actions.append(link,records);
      row.append(info,actions);host.append(row);
    }
    if(result.invalidRecords){const warning=document.createElement("p");warning.className="en-notice";warning.textContent=result.invalidRecords+" invalid registration candidate(s) in this page; school data review required.";host.append(warning);}
    historicalRosterCursor=result.nextCursor||null;historicalRosterScope=JSON.stringify(scope);
    get("en-historical-roster-more").hidden=!historicalRosterCursor;
    get("en-historical-roster-xlsx").disabled=false;get("en-historical-roster-print").disabled=false;
    notice.textContent=historicalReport.records.length+" reviewed candidate rows · "+(historicalRosterCursor?"More candidate records are available.":"Candidate scan reached the last page.")+" Results are not an official roster, attendance denominator or proof that all learners are recorded. SF1 checks use current profile fields, not historical address or guardian snapshots.";
    if(!result.items?.length&&!result.invalidRecords){const empty=document.createElement("p");empty.className="en-muted";empty.textContent="No canonical registration candidates in this page.";host.append(empty);}
  }catch(error){if(run===historicalRosterRun){notice.textContent=error?.message||"Historical candidate review unavailable.";if(historicalReport)notice.textContent+=" Earlier reviewed rows remain partial; reload to obtain fresh results.";}}
  finally{if(run===historicalRosterRun){historicalRosterBusy=false;get("en-historical-roster-load").disabled=false;get("en-historical-roster-more").disabled=false;get("en-historical-roster-xlsx").disabled=!historicalReport;get("en-historical-roster-print").disabled=!historicalReport;}}
}
get("en-historical-roster-load").addEventListener("click",()=>void loadHistoricalRoster());
get("en-historical-roster-more").addEventListener("click",()=>void loadHistoricalRoster(true));
get("en-historical-roster-section").addEventListener("change",clearHistoricalRoster);
get("en-historical-roster-date").addEventListener("change",clearHistoricalRoster);
function currentWorkingRegisterRows(){
  if(saving||historyDateSaving||historicalRosterBusy||!historicalReport)return null;
  const scope=historicalReport.scope,current=picker.scope.current;
  if(current?.schoolId!==scope.schoolId||current.platformOverride===true||!current.roles.some(role=>["school_admin","registrar"].includes(role)))return null;
  const selection={yearId:get("en-report-year").value,termId:get("en-report-term").value,sectionId:get("en-historical-roster-section").value,date:get("en-historical-roster-date").value};
  if(Object.keys(selection).some(key=>scope[key]!==selection[key]))return null;
  const find=(rows,id)=>rows.find(row=>row.id===id)?.name||id;
  return registerWorkingRows(historicalReport,{school:current.name,year:find(catalog.years,scope.yearId),term:find(catalog.terms,scope.termId),section:find(catalog.sections,scope.sectionId)});
}
get("en-historical-roster-xlsx").addEventListener("click",async()=>{
  let receipt;
  try{
    const rows=currentWorkingRegisterRows();if(!rows)return;
    receipt=registrarExportScope(()=>[historicalReport,historicalRosterRun,get("en-report-year").value,get("en-report-term").value,get("en-historical-roster-section").value,get("en-historical-roster-date").value]);
    const date=historicalReport.scope.date;
    const blob=new Blob([buildTabularXlsx(rows,{sheetName:"Internal review",headerRow:8,freezeColumns:2,widths:[20,32,30,35,50,44,15,72,26]})],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
    const outcome=await saveSchoolDocument(blob,"internal-register-review-"+date+".xlsx","xlsx",receipt);
    if(receipt.stillCurrent())get("en-historical-roster-status").textContent=schoolDocumentStatus(outcome)+" Internal working copy only — not an official roster or attendance denominator.";
  }catch(error){if(!receipt||receipt.stillCurrent())get("en-historical-roster-status").textContent=error?.message||"Excel export failed.";}
});
get("en-historical-roster-print").addEventListener("click",()=>{
  const report=get("en-register-print-report");
  try{
    const rows=currentWorkingRegisterRows();if(!rows)return;
    report.replaceChildren();
    const title=document.createElement("h1");title.textContent=rows[0][0];report.append(title);
    for(const row of rows.slice(1,7)){const line=document.createElement("p");line.textContent=row.join(" · ");report.append(line);}
    const table=document.createElement("table"),head=document.createElement("thead"),body=document.createElement("tbody");
    const tr=document.createElement("tr");for(const value of rows[7]){const cell=document.createElement("th");cell.textContent=value;tr.append(cell);}head.append(tr);
    for(const row of rows.slice(8)){const line=document.createElement("tr");for(const value of row){const cell=document.createElement("td");cell.textContent=value;line.append(cell);}body.append(line);}
    table.append(head,body);report.append(table);
    document.body.classList.add("en-register-printing");
    window.print();
  }catch(error){get("en-historical-roster-status").textContent=error?.message||"Print/PDF unavailable.";}
  finally{document.body.classList.remove("en-register-printing");report.replaceChildren();}
});


function clearReport(){
  ++reportRun;reportData=null;get("en-report-results").replaceChildren();get("en-report-headcount").replaceChildren();get("en-report-headcount").hidden=true;get("en-report-annual").replaceChildren();get("en-report-annual").hidden=true;get("en-report-export").disabled=true;get("en-report-status").textContent="";
}
function refreshReportTerms(){
  const yearId=get("en-report-year").value,term=get("en-report-term");term.replaceChildren(new Option("All periods",""));
  for(const row of (catalog.terms||[]).filter(row=>row.yearId===yearId))term.append(new Option(row.name||row.id,row.id));
  term.value="";clearReport();refreshHistoricalRosterSections();
}
function refreshReportYears(){
  options(get("en-report-year"),catalog.years||[],"Choose academic year");refreshReportTerms();
}
get("en-report-year").addEventListener("change",refreshReportTerms);
get("en-report-term").addEventListener("change",()=>{clearReport();refreshHistoricalRosterSections();});
const reportGroups=[["applications","Admissions · academic year"],["registrations","Registration records · selected period"],["documentRequests","Document requests · all years"]];
function reportLabel(value){return value.replaceAll("_"," ");}
const directoryReferenceLabels={records:"Stored records scanned",matched:"References to school-owned student identities",missingPerson:"Missing student directory record",invalidPersonReference:"Invalid person reference",wrongPersonKind:"Reference to non-student directory record",scopeConflict:"School or year ownership conflict"};
function renderDirectoryReferenceCoverage(host,review){
  const panel=document.createElement("details");panel.className="en-summary";
  const heading=document.createElement("summary");heading.className="font-bold";heading.textContent="Reverse identity coverage · registration and class records";panel.append(heading);
  const note=document.createElement("p");note.className="en-muted";
  note.textContent=review?.state==="reviewed"?"Counts are stored records, not distinct learners. Checks directory ownership and student kind only. Missing-year records and external legacy stores are not included.":review?.state==="directory_limit"?"Directory exceeds 5,000 records; reverse identity totals withheld.":"Reverse identity coverage unavailable. Refresh to retry.";
  panel.append(note);
  let issues=false;
  if(review?.state==="reviewed"){
    for(const [key,label,limit] of [["registrations","Official registrations",5000],["enrollments","Class enrollments",10000]]){
      const title=document.createElement("p");title.className="font-bold";title.textContent=label;panel.append(title);
      const counts=review[key];
      if(!counts){const p=document.createElement("p");p.className="en-notice";p.textContent="Scan exceeds "+limit+" records. No totals for this group.";panel.append(p);issues=true;continue;}
      for(const [field,description] of Object.entries(directoryReferenceLabels)){
        const p=document.createElement("p");p.className="en-muted";p.textContent=description+" · "+counts[field];panel.append(p);
      }
      if(counts.records!==counts.matched)issues=true;
    }
  }else issues=true;
  panel.open=issues;host.append(panel);
}
function renderAnnualCoverage(data){
  const host=get("en-report-annual");host.replaceChildren();host.hidden=Boolean(data.termId);
  if(data.termId)return;
  const title=document.createElement("h3");title.className="font-bold";title.textContent="School-wide academic-year registration coverage";host.append(title);
  renderDirectoryReferenceCoverage(host,data.directoryReferenceCoverage);
  const annual=data.annualCoverage;
  if(annual?.state!=="reviewed"||!annual.coverage){
    const notice=document.createElement("p");notice.className="en-notice";
    notice.textContent=annual?.state==="limit"?"Annual scan exceeds the supported 5,000 registration / 500 configuration record limit. No annual distinct total is reported.":annual?.state==="configuration_conflict"?"School configuration ownership requires review. Annual totals are withheld.":"Annual coverage unavailable. Refresh the report to retry.";
    host.append(notice);return;
  }
  const c=annual.coverage;
  const summary=document.createElement("div");summary.className="en-summary";
  const metric=document.createElement("strong");metric.textContent=c.distinctPersonIds+" distinct student person IDs with stored registrations this year";summary.append(metric);
  const description=document.createElement("p");description.className="en-muted";description.textContent=c.distinctWithActiveRecord+" with active records · "+c.distinctWithEndedRecord+" with ended records · "+c.distinctWithBoth+" with both. These are not current or historical enrollment headcounts.";summary.append(description);host.append(summary);
  const warning=document.createElement("p");warning.className="en-muted";warning.textContent=c.invalidRecords+" invalid records · "+c.unresolvedPlacementRecords+" unresolved placement records · "+c.duplicateActivePersonPeriods+" duplicate active learner-period combinations. Identity ownership is not independently verified; program, grade, period and section totals overlap and must not be summed.";host.append(warning);
  for(const [heading,rows,label] of [
    ["Programs",c.byProgram,r=>r.name],["Grades",c.byGrade,r=>levelLabel(r.gradeLevel)],["Periods",c.byPeriod,r=>r.programName+" · "+r.name],["Sections",c.bySection,r=>levelLabel(r.gradeLevel)+" · "+r.name]
  ]){
    const details=document.createElement("details");details.className="en-summary";const h=document.createElement("summary");h.className="font-bold";h.textContent=heading;details.append(h);
    for(const row of rows){const p=document.createElement("p");p.className="en-muted";p.textContent=label(row)+" · "+row.distinctPersonIds+" distinct IDs";details.append(p);}
    if(!rows.length){const p=document.createElement("p");p.className="en-muted";p.textContent="No resolved records in this group.";details.append(p);}host.append(details);
  }
  const endings=document.createElement("details");endings.className="en-summary";const heading=document.createElement("summary");heading.className="font-bold";heading.textContent="Stored ending reasons (records, not movement event totals)";endings.append(heading);
  for(const [state,count] of Object.entries(c.endings)){const p=document.createElement("p");p.className="en-muted";p.textContent=reportLabel(state)+" · "+count;endings.append(p);}host.append(endings);
  const progression=document.createElement("details");progression.className="en-summary";
  const ph=document.createElement("summary");ph.className="font-bold";ph.textContent="Progression decisions · captured evidence coverage";progression.append(ph);
  const pc=annual.progressionCoverage;
  const note=document.createElement("p");note.className="en-muted";
  note.textContent=pc?.state==="reviewed"?"Registration-side decision records, not distinct graduates or an official SF5. Captured references are not a revalidation of current grades or destination placement.":pc?.state==="limit"?"Progression audit scan exceeds 5,000 records. Decision evidence totals withheld.":pc?.state==="scope_conflict"?"Audit ownership requires review. Decision evidence totals withheld.":"Progression evidence coverage unavailable. Refresh after the backend update.";
  progression.append(note);
  if(pc?.state==="reviewed"){
    for(const [type,counts] of Object.entries(pc.outcomes)){
      const p=document.createElement("p");p.className="en-muted";
      p.textContent=reportLabel(type)+" · "+counts.stored+" stored · "+counts.captured+" references captured · "+counts.legacy+" legacy without references · "+counts.conflict+" review required";progression.append(p);
    }
    const p=document.createElement("p");p.className="en-muted";p.textContent=pc.unmatchedAuditRecords+" unmatched audit records · "+pc.unclassifiedRecords+" unclassified progression records";progression.append(p);
  }
  host.append(progression);
}
function renderReport(data){
  const host=get("en-report-results");host.replaceChildren();
  for(const [key,label] of reportGroups){
    const card=document.createElement("section");card.className="en-summary";
    const title=document.createElement("h3");title.className="font-bold";title.textContent=label;card.append(title);
    const total=document.createElement("p");total.className="text-xl font-extrabold";total.textContent=String(data[key].total);card.append(total);
    for(const [state,count] of Object.entries(data[key].statuses)){
      const row=document.createElement("p");row.className="en-muted";row.textContent=reportLabel(state)+" · "+count;card.append(row);
    }
    host.append(card);
  }
  const head=get("en-report-headcount");head.replaceChildren();head.hidden=!data.headcount;
  if(data.headcount){
    const counts=data.headcount,title=document.createElement("h3");title.className="font-bold";title.textContent="Active learners · selected registration period";head.append(title);
    const summary=document.createElement("div");summary.className="en-summary";const metric=document.createElement("strong");metric.textContent=counts.uniqueLearners+" distinct registered learners";summary.append(metric);
    const detail=document.createElement("p");detail.className="en-muted";detail.textContent=counts.assignedLearners+" with a single resolved placement · "+counts.duplicateLearners+" duplicate placements · "+counts.unresolvedLearners+" unresolved placements · "+counts.invalidRecords+" invalid records";summary.append(detail);head.append(summary);
    if(counts.duplicateLearners||counts.unresolvedLearners||counts.invalidRecords){const warning=document.createElement("p");warning.className="en-notice";warning.textContent="Resolve placement conflicts before using section or grade totals. Conflicted learners are excluded from the breakdown.";head.append(warning);}
    for(const row of counts.byGrade){const line=document.createElement("p");line.className="en-muted";line.textContent=levelLabel(row.gradeLevel)+" · "+row.learnerCount+" learners";head.append(line);}
    for(const row of counts.bySection){const line=document.createElement("div");line.className="en-row";const name=document.createElement("strong"),total=document.createElement("span");name.textContent=row.sectionName+" · "+levelLabel(row.gradeLevel);total.textContent=String(row.learnerCount);line.append(name,total);head.append(line);}
  }
  renderAnnualCoverage(data);
  get("en-report-status").textContent="Generated "+dateLabel(data.asOf)+(data.headcount?" · Active registration records as currently stored; headcount is distinct person IDs for the selected period.":" · Annual stored registration coverage, not an as-of-date headcount. Choose a period for the active placement summary.");
  get("en-report-export").disabled=false;
}
get("en-report-load").addEventListener("click",()=>void (async()=>{
  if(saving)return;const yearId=get("en-report-year").value,termId=get("en-report-term").value;
  if(!yearId){get("en-report-status").textContent="Choose an academic year.";return;}
  clearReport();const run=reportRun;get("en-report-status").textContent="Generating…";
  try{
    const schoolId=picker.scope.current?.schoolId;
    const [result,annual,identity]=await Promise.all([perform("registrar_summary",{yearId,termId}),
      termId?Promise.resolve(null):perform("annual_registration_coverage",{yearId}).catch(()=>null),
      termId?Promise.resolve(null):perform("annual_directory_reference_coverage",{yearId}).catch(()=>null)]);
    if(run!==reportRun)return;
    if(picker.scope.current?.schoolId!==schoolId||result.yearId!==yearId||(result.termId||"")!==termId)throw Error("Report scope could not be verified.");
    reportData={...result,schoolId,annualCoverage:annual?.schoolId===schoolId&&annual.yearId===yearId&&annual.officialHistoricalHeadcount===false?annual:null,directoryReferenceCoverage:identity?.schoolId===schoolId&&identity.yearId===yearId&&identity.officialPopulationVerified===false&&identity.basis==="stored_year_record_references"?identity:null};
    renderReport(reportData);
  }
  catch(error){if(run===reportRun)get("en-report-status").textContent=error?.message||"Summary unavailable.";}
})());
get("en-report-export").addEventListener("click",async()=>{
  if(!reportData||saving||picker.scope.current?.schoolId!==reportData.schoolId)return;
  const rows=[["year_id","term_id","scope","status","record_count","generated_at"],...reportGroups.flatMap(([key])=>[["total",reportData[key].total],...Object.entries(reportData[key].statuses)].map(([state,count])=>[key==="documentRequests"?"all":reportData.yearId,key==="registrations"?reportData.termId||"all":"all",key,state,count,new Date(reportData.asOf).toISOString()]))];
  const counts=reportData.headcount;
  if(counts){
    for(const key of ["activeRegistrationCount","uniqueLearners","assignedLearners","duplicateLearners","unresolvedLearners","invalidRecords"])rows.push([reportData.yearId,reportData.termId,"headcount",key,counts[key],new Date(reportData.asOf).toISOString()]);
    for(const row of counts.byGrade)rows.push([reportData.yearId,reportData.termId,"headcount_grade",row.gradeLevel,row.learnerCount,new Date(reportData.asOf).toISOString()]);
    for(const row of counts.bySection)rows.push([reportData.yearId,reportData.termId,"headcount_section",row.sectionName+" ("+row.sectionId+")",row.learnerCount,new Date(reportData.asOf).toISOString()]);
  }
  const annual=reportData.annualCoverage;
  if(!reportData.termId){
    const stamp=annual?.asOf?new Date(annual.asOf).toISOString():new Date(reportData.asOf).toISOString();
    const add=(group,label,count)=>rows.push([reportData.yearId,"all",group,label,count,stamp]);
    add("annual_coverage","internal working summary; stored records; not official historical headcount; identity ownership not independently verified",annual?.state||"unavailable");
    const identity=reportData.directoryReferenceCoverage;
    const identityAdd=(group,label,value)=>rows.push([reportData.yearId,"all",group,label,value,new Date(identity?.asOf||reportData.asOf).toISOString()]);
    identityAdd("reverse_identity_coverage","stored record references only; excludes missing-year and external legacy records",identity?.state||"unavailable");
    if(identity?.state==="reviewed")for(const group of ["registrations","enrollments"]){
      const counts=identity[group];
      if(!counts){identityAdd("reverse_identity_"+group,"scan_state","limit");continue;}
      for(const field of Object.keys(directoryReferenceLabels))identityAdd("reverse_identity_"+group,field,counts[field]);
    }
    if(annual?.state==="reviewed"&&annual.coverage){
      const c=annual.coverage;
      for(const key of ["recordCount","validRecordCount","distinctPersonIds","activeRecordCount","endedRecordCount","distinctWithActiveRecord","distinctWithEndedRecord","distinctWithBoth","duplicateActivePersonPeriods","invalidRecords","unresolvedPlacementRecords"])add("annual_coverage",key,c[key]);
      for(const [key,count] of Object.entries(c.endings))add("stored_ending_records_not_movement_events",key,count);
      const pc=annual.progressionCoverage;
      add("progression_evidence_coverage","stored decision records; not official SF5 or current grade verification",pc?.state||"unavailable");
      if(pc?.state==="reviewed"){
        for(const [type,counts] of Object.entries(pc.outcomes))for(const [state,count] of Object.entries(counts))add("progression_"+type,state,count);
        add("progression_evidence_coverage","unmatchedAuditRecords",pc.unmatchedAuditRecords);
        add("progression_evidence_coverage","unclassifiedRecords",pc.unclassifiedRecords);
      }
      for(const [group,items,label] of [["program",c.byProgram,r=>r.name+" ("+r.programId+")"],["grade",c.byGrade,r=>r.gradeLevel],["period",c.byPeriod,r=>r.programName+" · "+r.name+" ("+r.termId+")"],["section",c.bySection,r=>r.name+" ("+r.sectionId+")"]]){
        for(const item of items)add("annual_"+group+"_distinct_ids_nonadditive",label(item),item.distinctPersonIds);
      }
    }
  }
  const csv=rows.map(row=>row.map(value=>{let cell=String(value??"");if(/^[\s]*[=+@-]/.test(cell)||/^[\t\r\n]/.test(cell))cell="'"+cell;return '"'+cell.replaceAll('"','""')+'"';}).join(",")).join("\r\n");
  let receipt;
  try{
    receipt=registrarExportScope(()=>[reportData,reportRun,get("en-report-year").value,get("en-report-term").value]);
    const outcome=await saveSchoolDocument(new Blob([csv],{type:"text/csv;charset=utf-8"}),"registrar-summary.csv","csv",receipt);
    if(receipt.stillCurrent())get("en-report-status").textContent=schoolDocumentStatus(outcome);
  }catch(error){if(!receipt||receipt.stillCurrent())get("en-report-status").textContent=error?.message||"Summary export failed.";}
});
let applications=[],applicationCursor=null,applicationBusy=false;
let selectedApplications=new Map(),bulkReview=null;
function updateBulkControls(){
  get("en-bulk-open").disabled=saving||!selectedApplications.size;
  get("en-bulk-open").textContent="Enroll selected ("+selectedApplications.size+")";
  get("en-bulk-clear").hidden=!selectedApplications.size;
  get("en-bulk-clear").disabled=saving;
  get("en-applications-more").disabled=saving||applicationBusy;
}
function selectBulkApplication(item,checked){
  if(saving)return;
  if(checked&&(item.status!=="accepted"||!item.requirementsReady||item.clearanceReady===false)){status.textContent="Only accepted applicants with complete requirements and clearance can be enrolled.";renderApplications();return;}
  if(!checked)selectedApplications.delete(item.applicationId);
  else{
    const first=selectedApplications.values().next().value;
    if(selectedApplications.size>=20){status.textContent="Select up to 20 accepted applicants.";renderApplications();return;}
    if(first&&(first.yearId!==item.yearId||first.incomingLevel!==item.incomingLevel)){status.textContent="Select applicants for the same school year and incoming grade.";renderApplications();return;}
    selectedApplications.set(item.applicationId,item);
  }
  updateBulkControls();
}
let bulkPlanRun=0;
function closeBulk(){++bulkPlanRun;bulkReview=null;get("en-bulk-results").replaceChildren();get("en-bulk-plan").replaceChildren();get("en-bulk-comparison").replaceChildren();get("en-bulk-dialog").close();}
function bulkScope(){
  return bulkReview?{yearId:bulkReview.yearId,programId:get("en-bulk-program").value,termId:get("en-bulk-term").value}:null;
}
function bulkEligibleSections(scope,level,sections,offerings){
  if(!scope||!Object.values(scope).every(Boolean))return [];
  return sections.filter(row=>row.programId===scope.programId&&String(row.gradeLevel).toLowerCase()===String(level).toLowerCase()&&
    offerings.some(course=>course.yearId===scope.yearId&&course.termId===scope.termId&&course.programId===scope.programId&&course.sectionId===row.id&&course.rosterMode!=="selective"));
}
function verifiedBulkCapacity(result,scope,schoolId,eligible){
  if(result?.schoolId!==schoolId||result.yearId!==scope.yearId||result.termId!==scope.termId||result.programId!==scope.programId||result.mode!=="canonical"||!Array.isArray(result.sections))throw Error("Capacity comparison scope could not be verified.");
  const ids=new Set(eligible.map(row=>row.id)),rows=new Map();
  for(const row of result.sections){
    if(!ids.has(row.sectionId))continue;
    if(rows.has(row.sectionId))throw Error("Duplicate section comparison.");
    const target=row.plannedCapacity,count=row.population;
    const comparable=result.invalidRows===0&&row.reviewCount===0&&Number.isSafeInteger(count)&&count>=0&&row.verifiedPeople===count&&
      Number.isSafeInteger(target)&&target>=15&&target<=120&&row.remainingPlaces===target-count&&row.capacityState===(count>target?"over_target":count===target?"at_target":"below_target");
    rows.set(row.sectionId,{population:comparable?count:null,plannedCapacity:Number.isSafeInteger(target)&&target>=15&&target<=120?target:null,comparable});
  }
  return rows;
}
function suggestBulkDistribution(rows,eligible,capacity){
  const available=eligible.flatMap(section=>{
    const c=capacity.get(section.id);
    return c?.comparable&&c.population<c.plannedCapacity?[{id:section.id,used:c.population,target:c.plannedCapacity}]:[];
  });
  const assignments=new Map();
  for(const item of rows){
    available.sort((a,b)=>a.used/a.target-b.used/b.target||a.used-b.used||a.id.localeCompare(b.id));
    const best=available.find(row=>row.used<row.target);
    if(!best)break;
    assignments.set(item.applicationId,best.id);best.used++;
  }
  return assignments;
}
function renderBulkPlan(){
  if(!bulkReview)return;
  const scope=bulkScope(),eligible=bulkEligibleSections(scope,bulkReview.incomingLevel,catalog.sections,catalog.offerings),ids=new Set(eligible.map(row=>row.id));
  const host=get("en-bulk-plan"),comparison=get("en-bulk-comparison");host.replaceChildren();comparison.replaceChildren();
  const assigned=new Map();
  for(const item of bulkReview.rows){
    const sectionId=bulkReview.assignments.get(item.applicationId);
    if(sectionId&&ids.has(sectionId))assigned.set(sectionId,(assigned.get(sectionId)||0)+1);
    const line=document.createElement("label");line.className="en-row";
    const name=document.createElement("span");name.textContent=item.displayName;
    const select=document.createElement("select");select.className="en-input";options(select,eligible,"Choose section");select.value=ids.has(sectionId)?sectionId:"";select.disabled=saving||bulkReview.attempted;
    select.addEventListener("change",()=>{if(saving||!bulkReview||bulkReview.attempted)return;bulkReview.assignments.set(item.applicationId,select.value);renderBulkPlan();});
    line.append(name,select);host.append(line);
  }
  for(const section of eligible){
    const line=document.createElement("p");line.className="en-muted";
    const c=bulkReview.capacity?.get(section.id),n=assigned.get(section.id)||0;
    line.textContent=(section.name||section.id)+" · "+n+" assigned in plan · "+(c?.comparable?c.population+" / "+c.plannedCapacity+" current → "+(c.population+n)+" / "+c.plannedCapacity+" estimated"+(c.population+n>c.plannedCapacity?" (above target)":""):c?.plannedCapacity?"Target "+c.plannedCapacity+"; comparison requires review":"Capacity not verified or not configured");
    comparison.append(line);
  }
  const complete=bulkReview.rows.every(item=>ids.has(bulkReview.assignments.get(item.applicationId)));
  get("en-bulk-apply").disabled=saving||bulkReview.attempted||!complete;
  get("en-bulk-fill").disabled=saving||bulkReview.attempted||!ids.has(get("en-bulk-section").value);
  get("en-bulk-capacity").disabled=saving||bulkReview.attempted||bulkReview.loading||!eligible.length||picker?.scope.current?.platformOverride===true;
  get("en-bulk-suggest").disabled=saving||bulkReview.attempted||!bulkReview.capacity||bulkReview.loading;
}
function invalidateBulkPlan(){
  ++bulkPlanRun;if(!bulkReview)return;
  bulkReview.assignments=new Map();bulkReview.capacity=null;bulkReview.loading=false;
  get("en-bulk-status").textContent="Choose individual destinations, or fill all using the section above. Capacity is advisory.";renderBulkPlan();
}
function refreshBulkPlacement(){
  if(!bulkReview)return;
  const program=get("en-bulk-program").value;
  options(get("en-bulk-term"),catalog.terms.filter(row=>row.yearId===bulkReview.yearId&&row.programId===program),"Choose academic period");
  refreshBulkSections();
}
function refreshBulkSections(){
  if(!bulkReview)return;
  options(get("en-bulk-section"),bulkEligibleSections(bulkScope(),bulkReview.incomingLevel,catalog.sections,catalog.offerings),"Choose section for all");
  invalidateBulkPlan();
}
function openBulk(){
  if(saving||!selectedApplications.size)return;
  const rows=[...selectedApplications.values()],first=rows[0];bulkReview={rows,yearId:first.yearId,incomingLevel:first.incomingLevel,assignments:new Map(),capacity:null,loading:false,attempted:false};
  get("en-bulk-target").textContent=rows.length+" applicants · "+levelLabel(first.incomingLevel)+" · "+(catalog.years.find(row=>row.id===first.yearId)?.name||first.yearId);
  get("en-bulk-results").replaceChildren();get("en-bulk-apply").hidden=false;
  get("en-bulk-program").value="";get("en-bulk-term").value="";get("en-bulk-section").value="";
  options(get("en-bulk-program"),catalog.programs.filter(row=>catalog.sections.some(section=>section.programId===row.id&&String(section.gradeLevel)===String(first.incomingLevel))),"Choose program");
  refreshBulkPlacement();get("en-bulk-dialog").showModal();
}
get("en-bulk-open").addEventListener("click",openBulk);
get("en-bulk-clear").addEventListener("click",()=>{if(!saving){selectedApplications.clear();renderApplications();}});
get("en-bulk-close").addEventListener("click",()=>{if(!saving)closeBulk();});
get("en-bulk-dialog").addEventListener("cancel",event=>{event.preventDefault();if(!saving)closeBulk();});
get("en-bulk-program").addEventListener("change",refreshBulkPlacement);
get("en-bulk-term").addEventListener("change",refreshBulkSections);
get("en-bulk-section").addEventListener("change",renderBulkPlan);
get("en-bulk-fill").addEventListener("click",()=>{
 if(saving||!bulkReview||bulkReview.attempted)return;
 const sectionId=get("en-bulk-section").value;
 if(!bulkEligibleSections(bulkScope(),bulkReview.incomingLevel,catalog.sections,catalog.offerings).some(row=>row.id===sectionId))return;
 bulkReview.assignments=new Map(bulkReview.rows.map(item=>[item.applicationId,sectionId]));renderBulkPlan();
});
get("en-bulk-capacity").addEventListener("click",()=>void(async()=>{
 if(saving||!bulkReview||bulkReview.attempted||bulkReview.loading||picker.scope.current?.platformOverride)return;
 const owner=bulkReview,scope=bulkScope(),schoolId=picker.scope.current?.schoolId,signature=JSON.stringify(scope),run=++bulkPlanRun;
 const eligible=bulkEligibleSections(scope,owner.incomingLevel,catalog.sections,catalog.offerings);
 if(!eligible.length)return;
 owner.capacity=null;owner.loading=true;renderBulkPlan();get("en-bulk-status").textContent="Checking current section populations…";
 const current=()=>bulkReview===owner&&run===bulkPlanRun&&picker.scope.current?.schoolId===schoolId&&JSON.stringify(bulkScope())===signature&&!saving;
 try{
  const lease=picker.scope.lease(),response=await populationApi({schoolId:lease.schoolId,action:"section_population",yearId:scope.yearId,termId:scope.termId});
  picker.scope.assertLease(lease);if(!current())return;
  owner.capacity=verifiedBulkCapacity(response.data,scope,schoolId,eligible);
  get("en-bulk-status").textContent="Current snapshot only. Estimated assignments are not reserved places; refresh before relying on counts.";
 }catch(error){if(current())get("en-bulk-status").textContent=error?.message||"Capacity comparison unavailable.";}
 finally{if(current()){owner.loading=false;renderBulkPlan();}}
})());
get("en-bulk-suggest").addEventListener("click",()=>{
 if(saving||!bulkReview||bulkReview.attempted||!bulkReview.capacity)return;
 if(bulkReview.assignments.size&&!confirm("Replace the current draft assignments with a new capacity-based suggestion?"))return;
 const eligible=bulkEligibleSections(bulkScope(),bulkReview.incomingLevel,catalog.sections,catalog.offerings);
 bulkReview.assignments=suggestBulkDistribution(bulkReview.rows,eligible,bulkReview.capacity);
 get("en-bulk-status").textContent="Suggested "+bulkReview.assignments.size+" of "+bulkReview.rows.length+" destinations using comparable targets; review every assignment. Unassigned applicants need manual placement.";
 renderBulkPlan();
});
function bulkRegistrationPayload(item,placement){
  return {...placement,applicationId:item.applicationId,applicationRevision:item.revision,personId:item.personId||"",
    displayName:item.displayName,birthDate:item.birthDate,studentNumber:item.studentNumber||"",guardianName:item.guardianName,
    guardianRelationship:item.guardianRelationship,guardianEmail:item.guardianEmail,guardianMobile:item.guardianMobile||"",studentEmail:item.studentEmail||"",studentEmailType:item.studentEmailType||""};
}
get("en-bulk-form").addEventListener("submit",event=>{
  event.preventDefault();if(saving||!bulkReview||bulkReview.attempted)return;
  const owner=bulkReview,scope=bulkScope(),eligible=bulkEligibleSections(scope,owner.incomingLevel,catalog.sections,catalog.offerings),ids=new Set(eligible.map(row=>row.id));
  const plan=owner.rows.map(item=>({item,placement:{...scope,sectionId:owner.assignments.get(item.applicationId)}}));
  if(!plan.every(({item,placement})=>ids.has(placement.sectionId)&&selectedApplications.get(item.applicationId)?.revision===item.revision)){get("en-bulk-status").textContent="Assignments or accepted application revisions changed. Reopen selection.";return;}
  const distribution=new Map();for(const {placement} of plan)distribution.set(placement.sectionId,(distribution.get(placement.sectionId)||0)+1);
  const summary=[...distribution].map(([id,count])=>(eligible.find(row=>row.id===id)?.name||id)+": "+count).join("; ");
  if(!confirm("Enroll "+plan.length+" accepted applicants? "+summary+". Each is validated and committed independently. Capacity targets are advisory."))return;
  void (async()=>{
    const lease=picker.scope.lease(),schoolId=lease.schoolId;
    owner.attempted=true;owner.capacity=null;++bulkPlanRun;setSaving(true);renderBulkPlan();
    let succeeded=0,unconfirmed=0,processed=0;const host=get("en-bulk-results");host.replaceChildren();
    try{
      for(const {item,placement} of plan){
        if(bulkReview!==owner)break;
        try{picker.scope.assertLease(lease);}catch{break;}
        get("en-bulk-status").textContent="Processing "+(processed+1)+" / "+plan.length;
        const line=document.createElement("p");line.className="en-muted";
        try{
          const receipt=await perform("register_student",bulkRegistrationPayload(item,placement));picker.scope.assertLease(lease);
          if(receipt?.schoolId!==schoolId||receipt.applicationId!==item.applicationId||receipt.sectionId!==placement.sectionId||
             receipt.yearId!==placement.yearId||receipt.termId!==placement.termId||receipt.programId!==placement.programId||
             typeof receipt.registrationId!=="string"||typeof receipt.personId!=="string"||(item.personId&&receipt.personId!==item.personId))throw Error("Enrollment receipt not verified.");
          succeeded++;line.textContent=item.displayName+" · Enrolled";selectedApplications.delete(item.applicationId);
        }catch(error){unconfirmed++;line.textContent=item.displayName+" · Not confirmed: "+(error?.message||"Refresh the application.");}
        processed++;host.append(line);
      }
      if(bulkReview===owner&&picker.scope.current?.schoolId===schoolId){
        await Promise.allSettled([loadRegistrations(),loadApplications()]);
        get("en-bulk-status").textContent=succeeded+" confirmed · "+unconfirmed+" not confirmed · "+(plan.length-processed)+" not attempted. Refresh and review application records before retrying.";
        get("en-bulk-apply").hidden=true;
      }
    }finally{setSaving(false);renderApplications();if(bulkReview===owner)renderBulkPlan();}
  })();
});
function renderApplications(){
  const host=get("en-application-list");host.replaceChildren();
  const query=String(get("en-application-search").value||"").trim().toLowerCase();
  const filter=get("en-application-status").value||"pending";
  const items=applications.filter(item=>{
    const matchesStatus=filter==="all"||(filter==="pending"?["submitted","needs_information","accepted"].includes(item.status):item.status===filter);
    return matchesStatus&&(!query||[item.displayName,item.reference,item.applicationType].some(v=>String(v||"").toLowerCase().includes(query)));
  });
  updateBulkControls();
  get("en-applications-more").hidden=!applicationCursor;
  get("en-applications-more").disabled=saving||applicationBusy;
  get("en-applications-count").textContent=items.length+" matching · "+applications.length+" scanned"+(applicationCursor?" · more records available":"");
  if(!items.length){
    const empty=document.createElement("p");empty.className="en-muted";
    empty.textContent=applicationCursor?"No matches in loaded records. Load more to continue searching.":applications.length?"No applications match these filters.":"No applications loaded.";host.append(empty);return;
  }
  for(const item of items){
    const row=document.createElement("article");row.className="en-row";row.setAttribute("role","listitem");
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p"),
      contacts=document.createElement("p");
    name.textContent=item.displayName;meta.className="en-muted";contacts.className="en-muted";
    meta.textContent=applicationMeta(item)+" · "+(item.applicationType||"new")+" · "+(item.source==="onsite"?"Onsite":"Online");
    contacts.textContent=item.guardianName+" · "+item.guardianEmail+
      (item.studentEmail?" · student: "+item.studentEmail:" · guardian-managed learner");
    info.append(name,meta,contacts);
    if(item.status==="accepted"&&item.requirementsReady&&item.clearanceReady!==false){
      const selectLabel=document.createElement("label");selectLabel.className="en-muted";
      const checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.checked=selectedApplications.has(item.applicationId);checkbox.disabled=saving;
      checkbox.addEventListener("change",()=>selectBulkApplication(item,checkbox.checked));const selectText=document.createElement("span");selectText.textContent=" Select for bulk enrollment";selectLabel.append(checkbox,selectText);info.append(selectLabel);
    }
    if(["submitted","needs_information","accepted"].includes(item.status)){
      const requirements=document.createElement("p");requirements.className="en-muted";
      const total=item.requirements?.length||0,verified=(item.requirements||[]).filter(row=>row.status==="verified").length;
      requirements.textContent=item.requirementsReady?"Requirements verified":item.requirementsReviewed?verified+" / "+total+" verified":"Requirements review pending";
      info.append(requirements);
    }
    if(item.reviewReason){
      const note=document.createElement("p");note.className="en-muted";note.textContent="Review note: "+item.reviewReason;info.append(note);
    }
    const actions=document.createElement("div");actions.style.cssText="display:flex;gap:.4rem;flex-wrap:wrap;justify-content:flex-end";
    const badge=document.createElement("span");badge.className="en-badge";badge.textContent=item.status.replaceAll("_"," ");
    actions.append(badge);
    const addAction=(label,callback,primary=false)=>{
      const control=document.createElement("button");control.type="button";control.className="en-btn"+(primary?"":" secondary");
      control.textContent=label;control.addEventListener("click",callback);actions.append(control);
    };
    addAction("Documents",()=>void openDocuments(item));
    if(item.status==="accepted"&&item.clearanceRequired){const state=document.createElement("p");state.className="en-muted";state.textContent=item.clearanceReady?"Clearance recorded":"Clearance "+(item.clearanceState==="held"?"on hold":"pending");info.append(state);if(!get("en-clearance-policy-open").hidden)addAction("Clearance",()=>openClearance(item),!item.clearanceReady);}
    if(item.status==="accepted"&&item.requirementsReady&&item.clearanceReady!==false)addAction("Enroll",()=>loadApplicationIntoForm(item),true);
    if(["submitted","needs_information"].includes(item.status)){
      if(item.applicationType==="returning"&&!item.personId)addAction("Link student",()=>void linkReturningApplication(item),true);
      addAction("Correct",()=>openCorrection(item));
      addAction("Requirements",()=>openRequirements(item),!item.requirementsReady);
      if(item.requirementsReady&&(item.applicationType!=="returning"||item.personId))addAction("Accept",()=>void reviewApplication(item,"accepted"),true);
    }
    if(["submitted","accepted"].includes(item.status))addAction("Needs info",()=>void reviewApplication(item,"needs_information"));
    if(item.status==="needs_information")addAction("Reopen review",()=>void reviewApplication(item,"submitted"));
    if(["submitted","needs_information","accepted"].includes(item.status))addAction("Reject",()=>void reviewApplication(item,"rejected"));
    row.append(info,actions);host.append(row);
  }
  if(saving)for(const button of host.querySelectorAll("button"))button.disabled=true;
}
async function loadApplications({more=false,refreshItem=null}={}){
  if(more&&(!applicationCursor||applicationBusy||saving))return;
  const cursor=more?applicationCursor:null,run=requestVersions.applications+1;applicationBusy=true;
  try{
    const filter=get("en-application-status").value||"pending";
    const result=await latest("applications","list_applications",refreshItem?{applicationId:refreshItem}:{status:filter,...(cursor?{cursor}:{})});
    if(!result)return;
    if(!refreshItem&&filter!==(get("en-application-status").value||"pending"))return;
    const rows=new Map((more||refreshItem?applications:[]).map(item=>[item.applicationId,item]));
    for(const item of result.items||[])rows.set(item.applicationId,item);
    applications=[...rows.values()].sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));if(!refreshItem)applicationCursor=result.nextCursor||null;
    for(const [id,old] of selectedApplications){const current=rows.get(id);if(!current||current.revision!==old.revision||current.status!=="accepted"||!current.requirementsReady||current.clearanceReady===false)selectedApplications.delete(id);}
  }finally{if(run===requestVersions.applications){applicationBusy=false;renderApplications();}}
}
get("en-applications-more").addEventListener("click",()=>void loadApplications({more:true}).catch(error=>{status.textContent=error?.message||"More applications could not be loaded.";}));
get("en-application-search").addEventListener("input",renderApplications);
get("en-application-status").addEventListener("change",()=>{selectedApplications.clear();applications=[];applicationCursor=null;renderApplications();void loadApplications().catch(error=>{status.textContent=error?.message||"Queue unavailable.";});});
async function refreshAll(){
  const version=++refreshVersion;
  status.textContent="Loading enrollment configuration…";
  if(!await loadCatalog()||version!==refreshVersion)return;
  const outcomes=await Promise.allSettled([loadApplications(),loadRegistrations()]);
  if(version!==refreshVersion)return;
  const unavailable=["Online applications","Current registrations"].filter((_,index)=>outcomes[index].status==="rejected");
  status.textContent=unavailable.length?unavailable.join(" and ")+" could not refresh. Available results remain usable; use Refresh to retry.":"";
  if(requestedPersonId&&!loadedApplication&&!loadedPerson&&version===refreshVersion){
    const personId=requestedPersonId;requestedPersonId="";
    if(requestedSchoolId&&requestedSchoolId!==picker.scope.current.schoolId){
      status.textContent="The linked student belongs to a different school. Select the intended school.";return;
    }
    if(requestedRegistrationId){
      const registrationId=requestedRegistrationId,transfer=requestedTransfer,history=requestedHistory;requestedRegistrationId="";requestedTransfer=false;requestedHistory=false;
      try{const result=await perform("list_registrations",{personId,registrationId});if(version!==refreshVersion)return;const item=result.items?.[0];if(result.schoolId!==picker.scope.current?.schoolId||item?.personId!==personId||item?.registrationId!==registrationId)throw new Error("Registration scope could not be verified.");registrations=[item,...registrations.filter(row=>row.registrationId!==item.registrationId)];get("en-registration-search").value=item.displayName;showEnrollmentView("registrations");renderRegistrations();if(transfer&&item.status==="active"){openRegistrationChange(item,"end");get("en-registration-change-form").elements.endReasonType.value="transfer_out";}else if(transfer)status.textContent="This registration is no longer active.";else if(history)void openStudentHistory(item);}catch(error){status.textContent=error?.message||"Linked registration unavailable.";}
    }else await loadStudentCandidate(personId);
  }
}
let activation="";
function renderActivation(schoolId){
  const input=get("en-activation-link"),open=get("en-open-activation");
  if(!schoolId){
    activation="";input.value="";open.removeAttribute?.("href");open.href="";return;
  }
  const url=new URL("join-school.html",location.href);
  url.searchParams.set("schoolId",schoolId);
  url.searchParams.set("mode","roster");
  activation=url.href;input.value=activation;open.href=activation;
}
get("en-copy-activation").addEventListener("click",async()=>{
  if(!activation){
    get("en-activation-status").textContent="Choose an eligible school before copying its activation link.";return;
  }
  try{
    await navigator.clipboard.writeText(activation);
    get("en-activation-status").textContent="Activation link copied. Grade 7+ students still need an exact verified enrollment email match.";
  }catch{
    get("en-activation-link").focus();get("en-activation-link").select();
    get("en-activation-status").textContent="Clipboard access was blocked. The activation link is selected for manual copying.";
  }
});
form.elements.yearId.addEventListener("change",refreshPlacement);
form.elements.programId.addEventListener("change",refreshPlacement);
form.elements.termId.addEventListener("change",updateCoursePreview);
form.elements.sectionId.addEventListener("change",updateCoursePreview);
get("en-registration-search")?.addEventListener("input",()=>{renderRegistrations();renderLegacyRegistrations();});
get("en-registration-section")?.addEventListener("change",()=>{renderRegistrations();renderLegacyRegistrations();});
form.addEventListener("input",()=>{draftDirty=true;});
form.addEventListener("change",()=>{draftDirty=true;});
get("en-clear-application").addEventListener("click",()=>{if(!saving&&discardDraft())clearLoadedApplication({resetIdentity:true});});
get("en-refresh-applications").addEventListener("click",()=>void loadApplications().catch(error=>{
  status.textContent=error?.message||"Online applications could not be refreshed.";
}));

form.addEventListener("submit",event=>{
  event.preventDefault();updateStudentEmailPolicy();
  if(saving||!form.reportValidity())return;
  if(returningApplicationConflict(selected("yearId"))){status.textContent="Review the existing application for this academic year before creating another.";return;}
  const data=new FormData(form);
  const applicationType=loadedPerson?"returning":get("en-applicant-type").value||"new";
  if(!loadedApplication&&applicationType==="returning"&&!loadedPerson){status.textContent="Find the existing student in Student Records first.";return;}
  const studentEmail=String(data.get("studentEmail")||"").trim().toLowerCase();
  const guardianEmail=String(data.get("guardianEmail")||"").trim().toLowerCase();
  if(studentEmail&&studentEmail===guardianEmail){
    status.textContent="Student and parent/guardian email must be different.";
    form.elements.studentEmail.focus();return;
  }
  void (async()=>{
    setSaving(true);
    status.textContent=loadedApplication
      ?"Creating official enrollment from the reviewed application…"
      :loadedPerson
        ?"Saving returning student application…"
        :"Saving onsite application…";
    try{
      const result=await perform(loadedApplication?"register_student":"create_onsite_application",{
        applicationType,
        applicationId:String(data.get("applicationId")||""),
        applicationRevision:loadedApplication?Number(loadedApplication.revision)||1:null,
        personId:String(data.get("personId")||""),
        displayName:String(data.get("displayName")||"").trim(),
        birthDate:String(data.get("birthDate")||""),
        studentNumber:String(data.get("studentNumber")||"").trim(),
        guardianName:String(data.get("guardianName")||"").trim(),
        guardianRelationship:String(data.get("guardianRelationship")||"").trim(),
        guardianEmail,guardianMobile:String(data.get("guardianMobile")||"").trim(),
        studentEmail,studentEmailType:studentEmail?String(data.get("studentEmailType")||"personal"):"",
        yearId:String(data.get("yearId")||""),programId:String(data.get("programId")||""),
        termId:String(data.get("termId")||""),sectionId:String(data.get("sectionId")||"")
      });
      if(!loadedApplication){
        clearLoadedApplication({resetIdentity:true});get("en-application-search").value=result.reference||"";get("en-application-status").value="pending";
        showEnrollmentView("applications");status.textContent="Application saved. Review requirements and accept before enrollment.";
        try{await loadApplications({refreshItem:result.applicationId});}catch{status.textContent="Application saved. Refresh Admissions to continue review.";}return;
      }
      status.textContent=result.displayName+" enrolled · "+result.courseCount+
        " active subject enrollment"+(result.courseCount===1?"":"s")+" · "+
        (result.accountResponsibility==="guardian"
          ?"guardian-managed learner; no student account required yet."
          :(result.accountLinked?"student account already linked.":"student account ready for email activation."));
      clearLoadedApplication({resetIdentity:true});
      form.elements.studentNumber.value="";
      showEnrollmentView("registrations");
      const message=status.textContent;
      const refreshes=await Promise.allSettled([loadApplications(),loadRegistrations()]);
      if(refreshes.some(item=>item.status==="rejected"))status.textContent=message+" Some lists could not refresh; use Refresh.";
    }catch(error){status.textContent=error?.message||"Student enrollment was not saved.";}
    finally{setSaving(false);}
  })();
});
get("en-refresh").addEventListener("click",()=>void refreshAll().catch(error=>{
  status.textContent=error?.message||"Enrollment data could not be refreshed.";
}));

picker=createTenantSchoolPicker({
  host:get("en-school-picker"),status,
  onBeforeChange:async()=>{
    if(saving||historyDateSaving)throw new Error("Finish the current enrollment or date review before switching schools.");
    if(!discardDraft())throw new Error("Keep the current school open to finish the unsaved enrollment.");
    if(requirementsReview&&!confirm("Discard the open requirements review?"))throw new Error("Finish the requirements review before switching schools.");
    if(requirementsReview)closeRequirements();
    if(correctionReview&&!confirm("Discard the open correction?"))throw new Error("Finish the correction before switching schools.");
    if(correctionReview)closeCorrection();
    if(documentReview)closeDocuments();
    if(bulkReview)closeBulk();selectedApplications.clear();clearReport();get("en-report-year").replaceChildren();get("en-report-term").replaceChildren();clearHistoricalRoster();get("en-historical-roster-section").replaceChildren();get("en-historical-roster-date").value="";
    if(get("en-template-dialog").open&&!confirm("Discard the open template editor?"))throw new Error("Finish the template edit before switching schools.");
    closeTemplateEditor();get("en-template-open").hidden=true;closeClearance();closeClearancePolicy();get("en-clearance-policy-open").hidden=true;
    ++refreshVersion;requestedPersonId="";requestedRegistrationId="";requestedTransfer=false;requestedHistory=false;activeEnrollmentView="overview";clearOverview();
    for(const source of Object.keys(requestVersions))++requestVersions[source];
    closeMoveBatch();selectedMoves.clear();
    loadedApplication=null;loadedPerson=null;registrationChange=null;progressionChange=null;cohortPreview=null;draftDirty=false;registrations=[];legacyRegistrations=[];
    resetCapacityPreview("register");resetCapacityPreview("move");
    renderReturningApplications();
    ++progressionPreviewRun;++historyRun;++cohortRun;cohortLoading=false;get("en-cohort-next").hidden=true;get("en-cohort-next").disabled=true;
    form.elements.displayName.readOnly=false;
    catalog={years:[],programs:[],terms:[],sections:[],subjects:[],offerings:[]};
    if(get("en-registration-change-dialog").open)get("en-registration-change-dialog").close();
    if(get("en-progression-dialog").open)get("en-progression-dialog").close();
    closeStudentHistory();get("en-history-list").replaceChildren();get("en-history-events").replaceChildren();get("en-history-target").textContent="";get("en-history-status").textContent="";
    form.reset();cohortForm().reset();clearLoadedApplication({resetIdentity:true});
    registrations=[];registrationCursor=null;registrationBusy=false;legacyRegistrations=[];legacyCursor=null;legacyScanned=false;legacyBusy=false;legacyBlocked=0;get("en-legacy-scan-status").textContent="";get("en-registrations-count").textContent="";
    applications=[];applicationCursor=null;applicationBusy=false;get("en-applications-more").hidden=true;get("en-applications-count").textContent="";get("en-application-search").value="";get("en-application-status").value="pending";
    get("en-application-list").replaceChildren();get("en-registration-list").replaceChildren();
    get("en-cohort-results").replaceChildren();get("en-cohort-status").textContent="Choose a source cohort and decision.";
    renderActivation("");get("en-admin-tools").hidden=true;workspace.hidden=true;
  },
  onReady:scope=>{
    const current=scope.current;
    if(!current?.roles.some(role=>["school_admin","registrar"].includes(role))){
      workspace.hidden=true;status.textContent="School Administrator or Registrar access is required for Enrollment.";return;
    }
    if(current.enrollmentMode!=="canonical"){
      workspace.hidden=true;
      status.textContent=current.roles.includes("school_admin")
        ?"Compatibility enrollment: use People & Access for existing class relationships."
        :"Compatibility enrollment: contact your School Administrator for placement.";
      return;
    }
    get("en-template-open").hidden=!current.roles.includes("school_admin")||current.platformOverride===true;get("en-clearance-policy-open").hidden=get("en-template-open").hidden;get("en-historical-roster-review").hidden=current.platformOverride===true;
    get("en-find-existing").href="school-student-records.html?schoolId="+encodeURIComponent(current.schoolId);
    showEnrollmentView(activeEnrollmentView);
    renderActivation(current.schoolId);workspace.hidden=false;
    void refreshAll().catch(error=>{status.textContent=error?.message||"Enrollment data could not be loaded.";});
  }
});
try{
  await picker.load();
  if(!auth.currentUser)status.textContent="Sign in to use school enrollment.";
}catch(error){status.textContent=error?.message||"Enrollment access could not be verified.";}