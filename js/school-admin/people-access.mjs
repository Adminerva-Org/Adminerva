import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {sendPasswordResetEmail} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs";
import {staffOnboardingReadiness} from "./staff-onboarding-readiness.mjs?v=20261218";
import {STAFF_BATCH_LIMIT,normalizeStaffBatch,prepareStaffBatch,staffAliases,staffInvitationReview,isMissingStaffLogin,normalizeUnifiedStaffInvites,prepareUnifiedStaffInvites} from "./staff-invitation-batch.mjs?v=20261229-unified";
import {renderDemoStaffPreparation} from "../core/demo-staff-preparation-view.mjs?v=20261229-shared";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"peopleDirectory");
const platformUserApi=httpsCallable(getFunctions(app,"asia-southeast1"),"platformUsers");
const platformSchoolApi=httpsCallable(getFunctions(app,"asia-southeast1"),"platformSchools");
const rosterSourceApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolRosterSource");
const get=id=>document.getElementById(id);
const academicsApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
let schoolPrograms=[],schoolTerms=[],schoolSections=[],schoolOfferings=[];
let workload=null,workloadRun=0,workloadLimit=12,rosterRun=0,inviteRun=0,staffSearchRun=0,detailRun=0,academicRun=0,membershipRun=0,recoverySearchRun=0;
const status=get("school-status"),workspace=get("pa-workspace"),list=get("pa-person-list");
let after=null,loadingPeople=false,pendingWrite=false,peopleReloadQueued=false,peopleRun=0;
let accessChange=null,personChange=null,lifecycleChange=null,invitationChange=null,currentDetailPerson=null,
  currentRosterOfferingId=null,peopleSearchTimer=null,recoverySearchTimer=null,recoveryPreview=null,recoveryCanonicalPersonId=null,
  legacyIdentityCandidate=null,legacyPlacementReview=null,importRows=[],importDigest=null,importPreview=null,importCommitted=false,linkedStaffById=new Map();
function say(message){status.textContent=message;}
const tabNames=new Set(["overview","people","import","invites","classes","access"]);
const TAB_STATE_KEY="Adminerva_people_access_active_tab";
const directoryParams=new URL(location.href).searchParams;
const requestedPersonId=String(directoryParams.get("personId")||"");
const requestedKind=["student","staff"].includes(directoryParams.get("kind"))?directoryParams.get("kind"):"";
let requestedPersonSchoolId=null;
let schoolReady=false,canonicalClassMode=false,standardEnrollmentMode=false,reconciliationRun=0,overviewRun=0;
let staffBatchPeople=[],staffBatchLease=null,staffBatchActor=null,staffBatchLoadRun=0;
let staffBatchConfirmation=null,demoStaffRun=0,inviteSchoolState=null,onboardingRun=0,onboardingCursor=null;
function resetOnboardingList(){
  ++onboardingRun;onboardingCursor=null;
  get("pa-onboarding-items").replaceChildren();get("pa-onboarding-status").textContent="";get("pa-onboarding-more").hidden=true;
  get("pa-onboarding-refresh").disabled=false;
}
function resetInlineDemoStaff(){
  ++demoStaffRun;inviteSchoolState=null;resetOnboardingList();
  get("pa-unified-bulk-form").reset();get("pa-unified-bulk-results").replaceChildren();get("pa-unified-bulk-status").textContent="";
  get("pa-demo-staff").hidden=true;get("pa-demo-staff-result").replaceChildren();get("pa-demo-staff-load").disabled=false;
}
function rememberedTab(){
  const hash=location.hash.slice(1);
  if(tabNames.has(hash))return hash;
  if(tabNames.has(directoryParams.get("view")))return directoryParams.get("view");
  if(requestedKind||requestedPersonId)return "people";
  try{
    const saved=sessionStorage.getItem(TAB_STATE_KEY);
    if(tabNames.has(saved))return saved;
  }catch{}
  return "overview";
}
function rememberTab(name){
  try{sessionStorage.setItem(TAB_STATE_KEY,name);}catch{}
}
function activeTab(){return document.querySelector("[data-tab][aria-selected='true']")?.dataset.tab||rememberedTab();}
async function loadSelectedTab(name){
  if(!schoolReady||workspace.hidden)return;
  const task=name==="overview"?loadOverview:
    name==="people"?()=>loadPeople(false):
    name==="import"?()=>Promise.all([loadAcademics(),loadRosterSourceStatus()]):
    name==="invites"?()=>Promise.all([loadInvitePeople(),loadOnboardingInvitations(false)]):
    name==="classes"?()=>Promise.all([loadAcademics(),loadWorkload()]):
    name==="access"?loadMemberships:null;
  if(!task)return;
  const active=document.querySelector("[data-tab='"+name+"']");
  active?.setAttribute("aria-busy","true");
  try{await task();}catch(error){say(error.message||"This section is temporarily unavailable.");}
  finally{active?.removeAttribute("aria-busy");}
}
function setTab(name,{remember=true}={}) {
  if(name==="classes"&&canonicalClassMode){
    if(get("pa-person-detail-dialog")?.open)get("pa-person-detail-dialog").close();
    location.href="school-classes.html";return;
  }
  const target=tabNames.has(name)?name:"overview";
  // Close person modal before hiding a tab or navigating to another workspace.
  const detail=get("pa-person-detail-dialog");
  if(detail?.open&&target!==activeTab()){
    if(pendingWrite){say("Finish the current person operation before leaving.");return;}
    ++detailRun;detail.close();
  }
  if(target!=="invites"&&staffBatchConfirmation)settleStaffBatchConfirmation(false);
  for(const button of document.querySelectorAll("[data-tab]")){
    const active=button.dataset.tab===target;
    button.setAttribute("aria-selected",String(active));
    button.setAttribute("aria-controls","pa-"+button.dataset.tab);
    button.tabIndex=active?0:-1;
    get("pa-"+button.dataset.tab).hidden=!active;
  }
  if(remember)rememberTab(target);
  if(schoolReady)void loadSelectedTab(target);
}
const directoryTabs=[...document.querySelectorAll(".pa-tabs [data-tab]")];
directoryTabs.forEach(button=>{
  button.addEventListener("click",()=>setTab(button.dataset.tab));
  button.addEventListener("keydown",event=>{
    const index=directoryTabs.indexOf(button);
    const next=event.key==="ArrowRight"?(index+1)%directoryTabs.length:
      event.key==="ArrowLeft"?(index+directoryTabs.length-1)%directoryTabs.length:
      event.key==="Home"?0:event.key==="End"?directoryTabs.length-1:-1;
    if(next<0)return;
    event.preventDefault();
    setTab(directoryTabs[next].dataset.tab);
    directoryTabs[next].focus();
  });
});
document.querySelectorAll("[data-pa-open-tab]").forEach(button=>{
  button.addEventListener("click",()=>{
    const tab=button.dataset.paOpenTab;
    const detail=get("pa-person-detail-dialog");
    if(detail?.open&&detail.contains(button)){
      if(pendingWrite){say("Finish the current person operation before leaving.");return;}
      ++detailRun;detail.close();
    }
    setTab(tab);
    const target=button.dataset.paFocus?get(button.dataset.paFocus):null;
    requestAnimationFrame(()=>{
      const focusable=target?.matches?.("input,select,button,textarea")?target:
        target?.querySelector?.("input,select,button,textarea");
      focusable?.focus?.();
    });
  });
});
// Use the URL hash only as an initial deep-link hint. Internal tab changes stay
// entirely in-page so the Adminerva shell/navigation never remounts.
if(requestedKind){get("pa-person-search").elements.kind.value=requestedKind;get("pa-add-person").elements.kind.value=requestedKind;}
setTab(rememberedTab(),{remember:false});
const picker=createTenantSchoolPicker({
  host:get("school-picker-host"),status,
  onBeforeChange:async()=>{
    if(pendingWrite)throw new Error("Finish saving before switching schools.");
    resetStaffBatch();resetInlineDemoStaff();
    schoolReady=false;++reconciliationRun;++overviewRun;++peopleRun;for(const id of ["pa-people-count","pa-enroll-count","pa-staff-count","pa-invite-count"]){get(id).textContent="—";}get("pa-reconcile-coverage").textContent="";peopleReloadQueued=false;clearTimeout(peopleSearchTimer);clearTimeout(recoverySearchTimer);++recoverySearchRun;recoveryPreview=null;recoveryCanonicalPersonId=null;++workloadRun;++rosterRun;++inviteRun;++staffSearchRun;++detailRun;++academicRun;++membershipRun;workload=null;resetWorkload();
    linkedStaffById=new Map();legacyPlacementReview=null;directoryPlacementCatalog=null;workspace.hidden=true;list.replaceChildren();get("pa-invitation-result").replaceChildren();get("pa-class-roster").replaceChildren();get("pa-membership-list").replaceChildren();get("pa-invite-person").replaceChildren();get("pa-suspension-dialog").close?.();get("pa-person-dialog").close?.();get("pa-person-detail-dialog").close?.();get("pa-academic-lifecycle-dialog").close?.();accessChange=null;personChange=null;lifecycleChange=null;currentRosterOfferingId=null;after=null;importRows=[];importDigest=null;importPreview=null;importCommitted=false;schoolPrograms=[];schoolTerms=[];schoolSections=[];schoolOfferings=[];get("pa-import-results").replaceChildren();get("pa-import-summary").textContent="No file previewed.";get("pa-import-status").textContent="Choose a CSV with up to 200 people.";get("pa-import-file").value="";get("pa-import-preview").disabled=true;get("pa-import-commit").disabled=true;resetImportCourseMapping();
    get("pa-reconcile-results")?.replaceChildren();for(const id of ["pa-reconcile-integrity","pa-reconcile-attention","pa-reconcile-review","pa-reconcile-total"]){if(get(id))get(id).textContent="—";}if(get("pa-reconcile-status"))get("pa-reconcile-status").textContent="Loading school relationship checks…";
    get("pa-more").hidden=true;
  },
  onReady:scope=>{
    if(!scope.current?.roles.includes("school_admin")){
      workspace.hidden=true;say("This school has not granted you directory administration access.");
      return;
    }
    canonicalClassMode=scope.current.compatibilityMode==="v4_only";
    standardEnrollmentMode=scope.current.enrollmentMode==="canonical";
    const classTab=get("pa-tab-classes"),classPanel=get("pa-classes");
    if(classTab)classTab.hidden=canonicalClassMode;
    if(classPanel&&canonicalClassMode)classPanel.hidden=true;
    if(canonicalClassMode&&activeTab()==="classes"){
      location.replace("school-classes.html");return;
    }
    const studentInvite=get("pa-invite-role-student"),inviteForm=get("pa-create-invite");
    inviteForm.reset();get("pa-invite-provision").checked=false;
    if(studentInvite){
      studentInvite.hidden=standardEnrollmentMode;studentInvite.disabled=standardEnrollmentMode;
      inviteForm.elements.role.value="teacher";
    }
    updateProvisionOption();
    resetStaffBatch();resetInlineDemoStaff();updateStaffBatchAuthority();
    if(get("pa-invite-title"))get("pa-invite-title").textContent=
      standardEnrollmentMode?"Invite staff":"Invite staff or students";
    if(get("pa-invite-help"))get("pa-invite-help").textContent=standardEnrollmentMode
      ?"Enter the recipient's email and name or choose an existing staff profile. Students activate through Enrollment & Registration."
      :"Enter the recipient's email, role and profile. A verified recipient can accept an invitation when the school is open.";
    for(const id of ["pa-student-enrollment-card","pa-bulk-enrollment-card","pa-section-enrollment-card"])
      if(get(id))get(id).hidden=standardEnrollmentMode;
    if(get("pa-classes-help"))get("pa-classes-help").innerHTML=standardEnrollmentMode
      ?'Student enrollment is owned by <a href="school-enrollment.html" style="font-weight:800;text-decoration:underline">Enrollment &amp; Registration</a> for this canonical school. Teaching assignments, teacher load, schedules and roster review are managed in <a href="school-classes.html" style="font-weight:800;text-decoration:underline">Classes &amp; Scheduling</a>.'
      :"Legacy class-relationship tools for compatibility schools. Changes preserve earlier grades and term history.";
    const enrollmentSummary=get("pa-enrollment-summary-link");
    if(enrollmentSummary)enrollmentSummary.href=standardEnrollmentMode?"school-enrollment.html":"people-access.html#classes";
    if(get("pa-enrollment-summary-action"))get("pa-enrollment-summary-action").textContent=standardEnrollmentMode
      ?"Open Enrollment & Registration →":"Manage enrollment relationships →";
    if(get("pa-legacy-requests-help"))get("pa-legacy-requests-help").innerHTML=standardEnrollmentMode
      ?'Pending requests from the older Adminerva directory are reviewed here during consolidation. Approval creates school-wide person and membership records only; student registration continues in <a href="school-enrollment.html" style="font-weight:800;text-decoration:underline">Enrollment &amp; Registration</a>, while teaching assignments are managed in <a href="school-classes.html" style="font-weight:800;text-decoration:underline">Classes &amp; Scheduling</a>.'
      :"Pending requests from the older Adminerva directory are reviewed here during consolidation. Approval creates school-wide person and membership records only; enrollment and teaching relationships remain in this compatibility workflow.";
    if(get("pa-import-course-help"))get("pa-import-course-help").innerHTML=standardEnrollmentMode
      ?'For this canonical school, roster import prepares identity records only. Complete official academic placement in <a href="school-enrollment.html" style="font-weight:800;text-decoration:underline">Enrollment &amp; Registration</a>.'
      :"Section values from the roster are hints only. After the people import is committed, review each matched section, choose the exact active course offering, and explicitly enroll the listed students.";
    workspace.hidden=false;schoolReady=true;
    if(requestedPersonId&&requestedPersonSchoolId===null&&(!directoryParams.get("schoolId")||directoryParams.get("schoolId")===scope.current.schoolId)){
      requestedPersonSchoolId=scope.current.schoolId;
      setTab("people",{remember:false});
      void openPersonDetail({personId:requestedPersonId,displayName:"Student record"});
      return;
    }
    void loadSelectedTab(activeTab());
  }
});
function assistMode(){
  try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?"assist":"";}catch{return "";}
}
async function performRosterSource(action,details={}){
  const lease=picker.scope.lease();
  const result=(await rosterSourceApi({schoolId:lease.schoolId,action,...details,
    ...(assistMode()?{platformMode:"assist"}:{})})).data;
  picker.scope.assertLease(lease);return result;
}
async function loadRosterSourceStatus(){
  const result=await performRosterSource("status");
  const form=get("pa-sheet-source-form");
  form.elements.url.value=result.url||"";
  get("pa-sheet-preview").disabled=!result.configured;
  get("pa-sheet-clear").disabled=!result.configured;
  get("pa-sheet-status").textContent=result.configured?
    "Configured Google Sheets roster source"+(result.gid?" · tab "+result.gid:"")+".":
    "No Google Sheets roster source configured for this school.";
  return result;
}
async function previewImportRows(rows,sourceLabel){
  importRows=rows;importDigest=null;importPreview=null;importCommitted=false;
  get("pa-import-commit").disabled=true;resetImportCourseMapping("Validating section hints after the roster preview…");
  get("pa-import-status").textContent="Validating "+sourceLabel+" against the active school directory…";
  const preview=await perform("preview_import_people",{rows:importRows});
  importPreview=preview;importDigest=preview.digest;renderImportPreview(preview);renderImportCourseMapping();
  const invalid=Number(preview.summary?.invalid||0);
  get("pa-import-commit").disabled=invalid>0||!importDigest;
  get("pa-import-status").textContent=invalid?
    "Resolve invalid or duplicate rows at the source, then preview again.":
    "Preview ready. Committing creates people only; no access or enrollment will be granted.";
  return preview;
}
async function perform(action,details={}) {
  const lease=picker.scope.lease();
  const result=await api({schoolId:lease.schoolId,action,...details,
    ...(assistMode()?{platformMode:"assist"}:{})});
  picker.scope.assertLease(lease);
  return result.data;
}
async function loadInvitePeople(){
  const form=get("pa-create-invite"),role=String(form.elements.role.value||"student");
  const run=++inviteRun,select=get("pa-invite-person"),previous=select.value;
  const submit=form.querySelector('button[type="submit"]');submit.disabled=true;
  const active=()=>run===inviteRun&&schoolReady&&String(form.elements.role.value||"student")===role;
  select.replaceChildren();
  const loading=document.createElement("option");loading.value="";loading.disabled=true;loading.selected=true;
  loading.textContent="Loading active unlinked "+(role==="student"?"students":"staff")+"…";select.append(loading);
  try{
    const result=await perform("list_invitable_people",{role});
    if(!active())return;
    inviteSchoolState=result.schoolId===picker.scope.current?.schoolId?result.schoolState:null;
    get("pa-demo-staff").hidden=!(result.schoolId===picker.scope.current?.schoolId&&result.demoStaffPreparation===true&&batchProvisionAllowed());
    select.replaceChildren();
    const blank=document.createElement("option");blank.value="";blank.disabled=true;blank.selected=true;
    blank.textContent=result.people?.length?"Choose an active unlinked person":"No matching unlinked person records";
    select.append(blank);
    const staff=["teacher","registrar"].includes(role);
    if(staff){
      const add=document.createElement("option");add.value="__new_staff__";add.textContent="New staff member";select.append(add);
    }
    for(const person of result.people||[]){
      const option=document.createElement("option");option.value=person.personId;option.textContent=person.displayName;
      option.dataset.revision=String(person.revision||"");select.append(option);
    }
    if((result.people||[]).some(person=>person.personId===previous))select.value=previous;
    else if(staff)select.value="__new_staff__";
    updateInviteProfile();
    form.querySelector('button[type="submit"]').disabled=!staff&&!(result.people||[]).length;
  }catch(error){
    if(!active())return;
    select.replaceChildren();
    const unavailable=document.createElement("option");unavailable.value="";unavailable.disabled=true;unavailable.selected=true;
    unavailable.textContent="Person records unavailable";select.append(unavailable);
    form.querySelector('button[type="submit"]').disabled=true;updateInviteProfile();
    throw error;
  }
}
function updateInviteProfile(){
  const form=get("pa-create-invite"),isNew=["teacher","registrar"].includes(form.elements.role.value)&&form.elements.personId.value==="__new_staff__";
  const name=get("pa-invite-name");get("pa-invite-name-wrap").hidden=!isNew;
  name.disabled=!isNew;name.required=isNew;
  if(!isNew)name.value="";
}
get("pa-invite-person").addEventListener("change",updateInviteProfile);
function updateProvisionOption(){
  const staff=["teacher","registrar"].includes(get("pa-create-invite").elements.role.value);
  const allowed=staff&&picker.scope.current?.platformOverride===true&&assistMode()==="assist";
  get("pa-invite-provision-wrap").hidden=!allowed;
  get("pa-invite-provision").disabled=!allowed;
  if(!allowed)get("pa-invite-provision").checked=false;
}
get("pa-create-invite").elements.role.addEventListener("change",()=>{
  updateProvisionOption();updateInviteProfile();void loadInvitePeople().catch(error=>say(error.message||"Invitation person list unavailable."));
});


function resetStaffBatch(){
  settleStaffBatchConfirmation(false);
  get("pa-batch-staff-outcome").textContent="";
  ++staffBatchLoadRun;staffBatchPeople=[];staffBatchLease=null;staffBatchActor=null;
  get("pa-batch-staff-rows").replaceChildren();get("pa-batch-staff-results").replaceChildren();get("pa-batch-staff-picker").replaceChildren();get("pa-batch-alias-base").value="";get("pa-batch-alias-prefix").value="t";get("pa-batch-alias-start").value="1";
  get("pa-batch-staff-form").hidden=true;get("pa-batch-staff-provision").checked=false;
  get("pa-batch-staff-load").disabled=false;
  get("pa-batch-staff-status").textContent="Load existing unlinked staff profiles to begin.";
  get("pa-batch-staff-authority").textContent="";get("pa-batch-staff-assist").hidden=true;get("pa-batch-staff-registry").hidden=true;
}
function batchProvisionAllowed(){return picker.scope.current?.platformOverride===true&&assistMode()==="assist";}
function updateStaffBatchAuthority(){
  const platform=picker.scope.current?.platformOverride===true,allowed=batchProvisionAllowed(),link=get("pa-batch-staff-assist");
  get("pa-batch-staff-authority").textContent=allowed?"System Admin Assist: account creation is available.":platform?"Enter System Admin Assist to prepare staff and create new logins.":"Invitation-only mode. Ask a Platform Administrator to create missing global logins through System Admin Assist.";
  link.hidden=!platform||allowed;
  const registry=get("pa-batch-staff-registry");registry.hidden=true;
  if(platform){const url=new URL("owner-schools.html",location.href);url.searchParams.set("schoolId",picker.scope.lease().schoolId);link.href=url.href;registry.href=url.href;}
}
function assertStaffBatchContext(){
  if(!schoolReady||!staffBatchLease||!staffBatchActor||auth.currentUser?.uid!==staffBatchActor)
    throw Error("School or account context changed.");
  picker.scope.assertLease(staffBatchLease);
  if(picker.scope.current?.platformOverride===true&&assistMode()!=="assist")throw Error("Enter System Admin Assist before preparing staff.");
}
function syncStaffBatchSelection(){
  const host=get("pa-batch-staff-rows"),selected=new Set([...host.children].map(row=>row.dataset.personId));
  for(const input of get("pa-batch-staff-picker").querySelectorAll("input")){
    input.checked=selected.has(input.value);
    input.disabled=!input.checked&&selected.size>=STAFF_BATCH_LIMIT;
  }
  get("pa-batch-staff-add").disabled=selected.size>=STAFF_BATCH_LIMIT||selected.size===staffBatchPeople.length;
  get("pa-batch-staff-selection").textContent=selected.size+" selected (maximum "+STAFF_BATCH_LIMIT+")";
}
function appendStaffBatchRow(person){
  const host=get("pa-batch-staff-rows");
  if(!person||host.children.length>=STAFF_BATCH_LIMIT||[...host.children].some(row=>row.dataset.personId===person.personId))return;
  const row=document.createElement("fieldset");row.dataset.personId=person.personId;row.style.cssText="display:grid;gap:.4rem;padding:.6rem;border:1px solid #cbd5e1;border-radius:.5rem;min-width:0";
  const legend=document.createElement("legend");legend.textContent=person.displayName;
  const make=(label,field)=>{const node=document.createElement("label");node.textContent=label;node.append(field);return node;};
  const select=document.createElement("input");select.type="hidden";select.name="personId";select.value=person.personId;
  const email=document.createElement("input");email.name="email";email.type="email";email.required=true;email.maxLength=254;email.autocomplete="off";email.className="pa-field";
  const role=document.createElement("select");role.name="role";role.className="pa-field";role.append(new Option("Teacher","teacher"),new Option("Registrar","registrar"));
  const remove=document.createElement("button");remove.type="button";remove.className="pa-action";remove.textContent="Remove";remove.style.background="#475569";
  remove.addEventListener("click",()=>{if(!pendingWrite){row.remove();syncStaffBatchSelection();}});
  row.append(legend,select,make("Exact account email",email),make("Requested role",role),remove);host.append(row);syncStaffBatchSelection();
}
function renderStaffBatchPicker(){
  const pickerHost=get("pa-batch-staff-picker");pickerHost.replaceChildren();
  for(const person of staffBatchPeople){
    const label=document.createElement("label"),box=document.createElement("input");box.type="checkbox";box.value=person.personId;
    label.append(box,document.createTextNode(" "+person.displayName));pickerHost.append(label);
    box.addEventListener("change",()=>{
      if(pendingWrite)return;
      if(box.checked)appendStaffBatchRow(person);
      else [...get("pa-batch-staff-rows").children].find(row=>row.dataset.personId===person.personId)?.remove();
      syncStaffBatchSelection();
    });
  }
  syncStaffBatchSelection();
}
get("pa-batch-staff-load").addEventListener("click",async()=>{
  if(pendingWrite||!schoolReady)return;
  updateStaffBatchAuthority();
  if(picker.scope.current?.platformOverride===true&&assistMode()!=="assist"){get("pa-batch-staff-status").textContent="Enter System Admin Assist to prepare staff.";return;}
  resetStaffBatch();const run=staffBatchLoadRun,lease=picker.scope.lease(),actor=auth.currentUser?.uid;
  const button=get("pa-batch-staff-load"),status=get("pa-batch-staff-status");button.disabled=true;status.textContent="Loading unlinked staff…";
  try{
    const result=await perform("list_invitable_people",{role:"teacher"});
    if(run!==staffBatchLoadRun)return;
    picker.scope.assertLease(lease);if(!actor||auth.currentUser?.uid!==actor)throw Error("Account changed.");
    staffBatchPeople=(result.people||[]).slice().sort((a,b)=>a.displayName.localeCompare(b.displayName,undefined,{numeric:true}));staffBatchLease=lease;staffBatchActor=actor;
    if(!staffBatchPeople.length){status.textContent="No active unlinked staff profiles were returned.";return;}
    get("pa-batch-staff-provision-wrap").hidden=!batchProvisionAllowed();
    get("pa-batch-staff-provision").disabled=!batchProvisionAllowed();
    get("pa-batch-staff-form").hidden=false;get("pa-batch-staff-fields").disabled=false;
    renderStaffBatchPicker();
    updateStaffBatchAuthority();
    status.textContent="Select up to 12 staff profiles. Enter or generate exact emails; review all rows before any write.";
  }catch(error){if(run===staffBatchLoadRun)status.textContent=error?.message||"Staff list unavailable.";}
  finally{if(run===staffBatchLoadRun)button.disabled=false;}
});
get("pa-batch-staff-add").addEventListener("click",()=>{
  if(pendingWrite)return;
  for(const person of staffBatchPeople)appendStaffBatchRow(person);
});
get("pa-batch-alias-fill").addEventListener("click",()=>{
  if(pendingWrite)return;
  try{
    assertStaffBatchContext();
    const rows=[...get("pa-batch-staff-rows").children];
    const addresses=staffAliases(get("pa-batch-alias-base").value,get("pa-batch-alias-prefix").value,Number(get("pa-batch-alias-start").value),rows.length);
    const ordered=rows.slice().sort((a,b)=>staffBatchPeople.findIndex(p=>p.personId===a.dataset.personId)-staffBatchPeople.findIndex(p=>p.personId===b.dataset.personId));
    ordered.forEach((row,index)=>{const email=row.querySelector('[name="email"]');if(!email.value)email.value=addresses[index];});
    get("pa-batch-staff-status").textContent="Filled empty emails in profile-name order. Review the exact addresses before submitting; existing entries were kept.";
  }catch(error){get("pa-batch-staff-status").textContent=error.message;}
});
async function reviewStaffBatchRow(row,provision,checkScope){
  const record=await perform("get_person",{personId:row.personId});checkScope();
  if(record.schoolId!==staffBatchLease.schoolId)throw Error("School changed.");
  const key=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(row.role+"\0"+row.email));checkScope();
  const invitationId=[...new Uint8Array(key)].map(value=>value.toString(16).padStart(2,"0")).join("").slice(0,48);
  const review=staffInvitationReview(row,record,invitationId);
  if(review.blocked||!provision)return review;
  let account;
  try{account=(await platformUserApi({action:"lookup",query:row.email})).data?.account;}
  catch(error){checkScope();if(isMissingStaffLogin(error))return {...review,login:"No login found (exact account lookup)"};throw error;}
  checkScope();
  if(!account?.uid||account.email?.toLowerCase()!==row.email)throw Error("Exact account lookup not confirmed.");
  if(account.disabled===true)return {...review,blocked:"Existing login is disabled. Review account recovery; no changes made."};
  return {...review,existingLogin:true,login:account.emailVerified===true?"Existing verified login; no reset":"Existing login; email verification/recovery required"};
}
function renderStaffBatchResults(results){
  const host=get("pa-batch-staff-results");host.replaceChildren();
  for(const item of results){
    const line=document.createElement("p"),name=document.createElement("strong");name.textContent=item.row.displayName+" · ";
    const labels={review_complete:"Existing preparation checked — no writes performed",review_cancelled:"Review cancelled — no writes started",reviewed:"Preflight reviewed — no writes yet",review_blocked:"Blocked before any write",review_unavailable:"Read-only review unavailable — no writes started",existing_login:"Invitation confirmed; existing login retained without reset",not_started:"Not started",invitation_unconfirmed:"Invitation outcome unconfirmed — inspect existing invitation before retry",login_unconfirmed:"Login creation unconfirmed — inspect System Users before retry",email_unconfirmed:"Password-setup email request unconfirmed — use account recovery, do not recreate",prepared:"Preparation confirmed; no school access granted"};
    line.append(name,document.createTextNode((labels[item.state]||"Review required")+" · "+item.row.email+" · "+(item.state==="review_complete"?"Read-only evidence; email delivery not checked":(item.invitationConfirmed?"Invitation confirmed":"Invitation not confirmed")+" · "+(item.loginConfirmed?"Login created":"New login not confirmed")+" · "+(item.emailRequestConfirmed?"Email request accepted (delivery not verified)":"Email request not confirmed"))));
    for(const message of [item.review?.invitation,item.review?.login,item.review?.blocked,item.error])if(message){const detail=document.createElement("span");detail.style.display="block";detail.textContent=message;line.append(detail);}
    if(item.state==="review_blocked"||item.state==="invitation_unconfirmed"||item.state==="review_unavailable"){
      const link=document.createElement("button");link.type="button";link.className="pa-action";link.style.marginTop=".4rem";link.textContent="Inspect staff record";
      link.addEventListener("click",()=>{if(!pendingWrite){try{assertStaffBatchContext();void openPersonDetail(item.row).catch(()=>staffBatchRunStatus("Person record could not open. Refresh and review before retrying."));}catch{staffBatchRunStatus("School context changed. Reload staff before inspecting a record.");}}});line.append(link);
    }
    host.append(line);
  }
}
function staffBatchRunStatus(message){
  get("pa-batch-staff-status").textContent=message;
  get("pa-batch-staff-outcome").textContent=message;
}
function settleStaffBatchConfirmation(approved){
  const pending=staffBatchConfirmation;staffBatchConfirmation=null;
  const panel=get("pa-batch-staff-confirm-panel");panel.hidden=true;
  get("pa-batch-staff-confirm-list").replaceChildren();
  if(pending)pending(Boolean(approved));
}
function confirmStaffBatchInPage(reviewed,{provision,schoolId}){
  const eligible=reviewed.filter(item=>!item.review?.blocked);
  if(!eligible.length||activeTab()!=="invites")return Promise.resolve(false);
  if(staffBatchConfirmation)throw Error("A staff confirmation is already pending.");
  const panel=get("pa-batch-staff-confirm-panel"),list=get("pa-batch-staff-confirm-list");
  get("pa-batch-staff-confirm-summary").textContent="Prepare "+eligible.length+" of "+reviewed.length+" staff accounts for "+schoolId+"?";
  get("pa-batch-staff-confirm-help").textContent=(provision?"Create missing logins only and request password setup emails. Existing accounts will not be reset.":"Record invitations only; no logins will be created.")+" Blocked rows will be skipped. Only the exact reviewed revoked invitation may be reissued for the same person and role; prior audit history stays intact. No school access will be granted.";
  list.replaceChildren();
  for(const item of eligible){const li=document.createElement("li");li.textContent=item.row.displayName+" · "+item.row.email+(item.review?.reviewedRevocations?" · reissue after reviewed revocation":"");list.append(li);}
  get("pa-batch-staff-confirm-accept").textContent="Prepare "+eligible.length+" eligible staff";
  staffBatchRunStatus("Review finished. Confirm the selected accounts below to start preparation.");
  return new Promise(resolve=>{
    staffBatchConfirmation=resolve;panel.hidden=false;
    panel.scrollIntoView({block:"nearest"});get("pa-batch-staff-confirm-cancel").focus({preventScroll:true});
  });
}
get("pa-batch-staff-confirm-accept").addEventListener("click",()=>settleStaffBatchConfirmation(activeTab()==="invites"));
get("pa-batch-staff-confirm-cancel").addEventListener("click",()=>settleStaffBatchConfirmation(false));
get("pa-batch-staff-confirm-panel").addEventListener("keydown",event=>{if(event.key==="Escape"){event.preventDefault();settleStaffBatchConfirmation(false);}});
get("pa-batch-staff-form").addEventListener("submit",event=>{event.preventDefault();void runStaffBatch(false);});
get("pa-batch-staff-review-existing").addEventListener("click",()=>void runStaffBatch(true));
async function runStaffBatch(reviewOnly){
  if(pendingWrite||!get("pa-batch-staff-form").reportValidity())return;
  const status=get("pa-batch-staff-status"),fields=get("pa-batch-staff-fields"),load=get("pa-batch-staff-load");
  let rows,provision;
  try{
    assertStaffBatchContext();
    rows=normalizeStaffBatch([...get("pa-batch-staff-rows").children].map(row=>({personId:row.querySelector('[name="personId"]').value,email:row.querySelector('[name="email"]').value,role:row.querySelector('[name="role"]').value})),staffBatchPeople);
    provision=reviewOnly?batchProvisionAllowed():get("pa-batch-staff-provision").checked;
    if(provision&&!batchProvisionAllowed())throw Error("Global login creation requires System Admin Assist.");
  }catch(error){status.textContent=error.message;return;}
  const run=staffBatchLoadRun;
  const checkScope=()=>{if(run!==staffBatchLoadRun)throw Error("Staff batch changed.");assertStaffBatchContext();if(provision&&!batchProvisionAllowed())throw Error("Authority changed.");};
  pendingWrite=true;fields.disabled=true;load.disabled=true;staffBatchRunStatus("Checking existing invitations and exact login accounts before any writes…");
  try{
    const results=await prepareStaffBatch(rows,{checkScope,provision,reviewOnly,
      review:row=>reviewStaffBatchRow(row,provision,checkScope),
      confirmReview:async reviewed=>{
        const ok=await confirmStaffBatchInPage(reviewed,{provision,schoolId:staffBatchLease.schoolId});
        if(ok){checkScope();staffBatchRunStatus("Confirmation accepted. Preparing eligible staff sequentially…");}
        return ok;
      },
      invite:(row,review)=>perform("invite",{personId:row.personId,email:row.email,role:row.role,expectedPersonRevision:row.expectedPersonRevision,batchPreparation:true,...(review?.reviewedRevocations?{reviewedRevocations:review.reviewedRevocations}:{})}),
      createLogin:async row=>(await platformUserApi({action:"create",email:row.email,displayName:row.displayName,reason:"Prepare explicitly invited "+row.role+" login for school "+staffBatchLease.schoolId+"."})).data?.account,
      sendSetup:row=>sendPasswordResetEmail(auth,row.email),
      onChange:results=>{
        if(run!==staffBatchLoadRun)return;
        renderStaffBatchResults(results);
        const active=results.find(item=>["invitation_unconfirmed","login_unconfirmed","email_unconfirmed"].includes(item.state)&&!item.error);
        if(active){
          const steps={invitation_unconfirmed:"Recording invitation",login_unconfirmed:"Creating missing login",email_unconfirmed:"Requesting password setup email"};
          staffBatchRunStatus(steps[active.state]+" for "+active.row.displayName+"…");
        }
      }
    });
    if(run===staffBatchLoadRun){
      const count=results.filter(row=>["prepared","existing_login"].includes(row.state)).length;
      const uncertain=results.some(row=>["invitation_unconfirmed","login_unconfirmed","email_unconfirmed"].includes(row.state));
      const reviewedOnly=results.every(row=>["reviewed","review_complete","review_blocked","review_unavailable","review_cancelled","not_started"].includes(row.state));
      const cancelled=results.some(row=>row.state==="review_cancelled");
      const failed=results.find(row=>row.error);
      staffBatchRunStatus(reviewedOnly?(reviewOnly&&!failed?"Existing preparation checked. Review matching invitations and exact login evidence below. No writes performed; email delivery is not verified.":cancelled?"Preparation cancelled. No writes started; entries retained.":failed?"Review stopped before writes: "+failed.error:"No eligible staff to prepare. Review blocked rows; no writes started."):uncertain?"Stopped after "+count+" confirmed row(s). "+(failed?failed.row.displayName+": "+failed.error+" ":"")+"Inspect the uncertain operation before another batch.":"Preparation finished: "+count+" confirmed; "+(rows.length-count)+" require review. No school memberships were granted.");
      if(reviewedOnly)fields.disabled=false;
    }
    if(!reviewOnly)await Promise.allSettled([loadOverview(),loadInvitePeople(),loadOnboardingInvitations(false)]);
  }catch(error){if(run===staffBatchLoadRun)staffBatchRunStatus("Batch outcome requires review. Do not automatically retry.");}
  finally{pendingWrite=false;if(run===staffBatchLoadRun){load.disabled=false;settleStaffBatchConfirmation(false);}}
}


function inviteLeaseCheck(lease,actor){
  picker.scope.assertLease(lease);
  if(!schoolReady||auth.currentUser?.uid!==actor||!actor)throw Error("School or account changed.");
  if(picker.scope.current?.platformOverride===true&&assistMode()!=="assist")throw Error("Enter System Admin Assist for school changes.");
}
async function loadInlineDemoStaff(){
  if(pendingWrite||get("pa-demo-staff").hidden||!batchProvisionAllowed())return;
  const lease=picker.scope.lease(),actor=auth.currentUser?.uid,run=++demoStaffRun;
  const host=get("pa-demo-staff-result"),button=get("pa-demo-staff-load");
  const checkScope=()=>{inviteLeaseCheck(lease,actor);if(run!==demoStaffRun||!batchProvisionAllowed()||get("pa-demo-staff").hidden)throw Error("Demo preparation context changed.");};
  const current=()=>{try{checkScope();return true;}catch{return false;}};
  const execute=async(action,details)=>{checkScope();const result=(await platformSchoolApi({action,...details,schoolId:lease.schoolId})).data;checkScope();return result;};
  button.disabled=true;host.textContent="Checking pending staff invitations…";
  try{
    const result=await execute("list_demo_staff_candidates",{});
    if(result?.schoolId!==lease.schoolId||!Number.isSafeInteger(result.schoolRevision)||result.accessEnabled!==false||!Array.isArray(result.candidates))throw Error("Demo preparation could not be verified.");
    if(!current())return;
    renderDemoStaffPreparation({host,button,result,schoolId:lease.schoolId,schoolRevision:result.schoolRevision,actor,current,checkScope,execute,buttonClass:"pa-action",
      isBusy:()=>pendingWrite,
      begin:()=>{if(pendingWrite||!current())return false;pendingWrite=true;return true;},
      finish:()=>{pendingWrite=false;if(current())void Promise.allSettled([loadOnboardingInvitations(false),loadOverview()]);}});
  }catch(error){if(current())host.textContent=error?.message||"Demo preparation unavailable.";}
  finally{if(current())button.disabled=false;}
}
get("pa-demo-staff-load").addEventListener("click",()=>void loadInlineDemoStaff());

function renderUnifiedInviteResults(results,lease,actor,draft){
  const host=get("pa-unified-bulk-results");host.replaceChildren();
  for(const item of results){
    const line=document.createElement("p"),label=document.createElement("strong");
    label.textContent=item.row.displayName+" · "+item.row.email+" — ";
    line.append(label,document.createTextNode(({invited:"Invited · email not sent",attention:"Action required",saving:"Saving…",not_started:"Not started"})[item.state]||"Action required"));
    if(item.error)line.append(document.createTextNode(" · "+item.error));
    if(item.state==="invited"){
      const url=new URL("join-school.html",location.href);url.searchParams.set("schoolId",lease.schoolId);url.searchParams.set("invitationId",item.invitationId);
      const share=document.createElement("a"),name=picker.scope.current?.name||lease.schoolId;
      const subject="Your Adminerva invitation — "+name;
      const body="You have been invited to "+name+" as "+item.row.role+".\n\n"+(draft?"Keep this invitation until school access is ready.":"Sign in with your invited email and accept the invitation.")+"\n\n"+url.href;
      share.href="mailto:"+encodeURIComponent(item.row.email)+"?subject="+encodeURIComponent(subject)+"&body="+encodeURIComponent(body);
      share.textContent="Open email draft";share.style.cssText="display:block;text-decoration:underline;overflow-wrap:anywhere";
      share.addEventListener("click",event=>{try{inviteLeaseCheck(lease,actor);}catch{event.preventDefault();}});
      line.append(share);
    }
    host.append(line);
  }
}
get("pa-unified-bulk-form").addEventListener("submit",async event=>{
  event.preventDefault();const form=event.currentTarget;if(pendingWrite||!form.reportValidity())return;
  const status=get("pa-unified-bulk-status"),fields=get("pa-unified-bulk-fields");
  let rows,lease,actor;
  try{
    lease=picker.scope.lease();actor=auth.currentUser?.uid;inviteLeaseCheck(lease,actor);
    const text=form.elements.rows.value.trim();
    const matrix=text.includes("\t")?text.split(/\r?\n/).filter(line=>line.trim()).map(line=>line.split("\t")):parseCsv(text);
    rows=normalizeUnifiedStaffInvites(matrix,form.elements.role.value);
  }catch(error){status.textContent=error?.message||"Review the staff rows.";return;}
  const checkScope=()=>inviteLeaseCheck(lease,actor),draft=inviteSchoolState!=="active"&&inviteSchoolState!=="pilot";
  pendingWrite=true;fields.disabled=true;status.textContent="Saving "+rows.length+" invitations…";
  try{
    const out=await prepareUnifiedStaffInvites(rows,{schoolId:lease.schoolId,checkScope,
      invite:row=>perform("invite",{...row,unifiedStaff:true,createStaffProfile:true}),
      onChange:results=>{try{checkScope();renderUnifiedInviteResults(results,lease,actor,draft);}catch{}}
    });
    checkScope();const count=out.results.filter(item=>item.state==="invited").length;
    status.textContent=count+" invitations ready. "+(out.stopped?"Stopped at an unconfirmed or rejected row; check the listed result before continuing.":"Open the individual email drafts to send. No email has been sent automatically.");
    await Promise.allSettled([loadOverview(),loadInvitePeople(),loadOnboardingInvitations(false)]);
  }catch(error){try{checkScope();status.textContent="Outcome requires review before another submission.";}catch{}}
  finally{pendingWrite=false;fields.disabled=false;}
});

function onboardingEmailDraft(item,schoolId,schoolName,schoolState){
  const url=new URL("join-school.html",location.href);url.searchParams.set("schoolId",schoolId);url.searchParams.set("invitationId",item.invitationId);
  const subject="Your Adminerva invitation — "+schoolName;
  const body="You have been invited to "+schoolName+" as "+item.role+".\n\n"+(["active","pilot"].includes(schoolState)?"Sign in with your invited email and accept the invitation.":"Keep this invitation until your school confirms access is ready.")+"\n\n"+url.href;
  return "mailto:"+encodeURIComponent(item.email)+"?subject="+encodeURIComponent(subject)+"&body="+encodeURIComponent(body);
}
function renderOnboardingRow(item,lease,actor,schoolState){
  const row=document.createElement("section"),title=document.createElement("strong"),meta=document.createElement("p"),detail=document.createElement("p"),actions=document.createElement("div");
  row.style.cssText="border:1px solid #cbd5e1;border-radius:.5rem;padding:.7rem;display:grid;gap:.4rem;overflow-wrap:anywhere;min-width:0";
  title.textContent=item.displayName+" · "+({invited:"Invited",active:"Active",attention:"Action required",suspended:"Suspended"})[item.state];
  meta.className="pa-muted";meta.textContent=item.role+(item.email?" · "+item.email:"");
  detail.textContent=item.detail;actions.style.cssText="display:flex;flex-wrap:wrap;gap:.4rem;align-items:center";
  const check=()=>inviteLeaseCheck(lease,actor);
  if(item.canShare){
    const link=document.createElement("a");link.className="pa-action";link.textContent="Open email draft";
    link.href=onboardingEmailDraft(item,lease.schoolId,picker.scope.current?.name||lease.schoolId,schoolState);
    link.addEventListener("click",event=>{try{check();}catch{event.preventDefault();}});actions.append(link);
  }
  if(item.canRenew||item.canReissue){
    const button=document.createElement("button");button.type="button";button.className="pa-action";button.textContent=item.canReissue?"Reissue revoked demo invitation":"Renew expired invitation";
    button.addEventListener("click",async()=>{
      if(pendingWrite)return;
      try{check();}catch{return;}
      pendingWrite=true;button.disabled=true;detail.textContent="Saving the existing invitation…";
      try{
        const result=await perform("invite",{email:item.email,role:item.role,personId:item.personId,unifiedStaff:true,
          expectedPersonRevision:item.personRevision,expectedInvitationRevision:item.revision,
          ...(item.canReissue?{reviewedRevocations:[{invitationId:item.invitationId,revision:item.revision}]}:{})});
        check();
        if(result?.schoolId!==lease.schoolId||result.personId!==item.personId||result.invitationId!==item.invitationId||result.status!=="pending")
          throw Error("Invitation update not confirmed.");
        await Promise.allSettled([loadOnboardingInvitations(false),loadInvitePeople(),loadOverview()]);
      }catch(error){try{check();detail.textContent=(error?.message||"Update unconfirmed.")+" Refresh the list before retrying.";}catch{}}
      finally{pendingWrite=false;}
    });actions.append(button);
  }
  const inspect=document.createElement("button");inspect.type="button";inspect.className="pa-action";inspect.textContent="View person";
  inspect.addEventListener("click",()=>{if(!pendingWrite){try{check();void openPersonDetail(item);}catch{}}});actions.append(inspect);
  row.append(title,meta,detail,actions);return row;
}
async function loadOnboardingInvitations(append=false){
  if(!schoolReady)return;
  const run=++onboardingRun,lease=picker.scope.lease(),actor=auth.currentUser?.uid,host=get("pa-onboarding-items"),
    status=get("pa-onboarding-status"),more=get("pa-onboarding-more"),refresh=get("pa-onboarding-refresh");
  const current=()=>{try{picker.scope.assertLease(lease);return run===onboardingRun&&auth.currentUser?.uid===actor&&Boolean(actor)&&schoolReady;}catch{return false;}};
  if(!append){onboardingCursor=null;host.replaceChildren();}
  const after=append?onboardingCursor:null;
  if(append&&!after)return;
  status.textContent="Loading invitations…";refresh.disabled=true;more.disabled=true;
  try{
    const result=await perform("list_onboarding_invitations",{limit:25,after});
    if(!current())return;
    if(result?.schoolId!==lease.schoolId||!Array.isArray(result.items))throw Error("Invitation scope could not be verified.");
    for(const item of result.items)host.append(renderOnboardingRow(item,lease,actor,result.schoolState));
    onboardingCursor=result.nextCursor||null;more.hidden=!onboardingCursor;
    status.textContent=host.children.length?host.children.length+" invitation records shown.":"No invitation records found.";
    if(onboardingCursor)status.textContent+=" Load more for additional records.";
  }catch(error){if(current()){status.textContent=error?.message||"Invitations unavailable.";more.hidden=!onboardingCursor;}}
  finally{if(current()){refresh.disabled=false;more.disabled=false;}}
}
get("pa-onboarding-refresh").addEventListener("click",()=>{if(!pendingWrite)void loadOnboardingInvitations(false);});
get("pa-onboarding-more").addEventListener("click",()=>{if(!pendingWrite)void loadOnboardingInvitations(true);});

function parseCsv(text){
  const rows=[];let row=[],field="",quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'&&text[i+1]==='"'){field+='"';i++;}
      else if(ch==='"')quoted=false;
      else field+=ch;
      continue;
    }
    if(ch==='"'){quoted=true;continue;}
    if(ch===","){row.push(field);field="";continue;}
    if(ch==="\n"){row.push(field);rows.push(row);row=[];field="";continue;}
    if(ch!=="\r")field+=ch;
  }
  if(quoted)throw new Error("CSV has an unclosed quoted field.");
  if(field.length||row.length){row.push(field);rows.push(row);}
  return rows.filter(values=>values.some(value=>String(value).trim()!==""));
}
function normalizeImportHeader(value){
  return String(value||"").trim().toLowerCase().replace(/[\s_-]+/g,"");
}
function importRowsFromCsv(text){
  const matrix=parseCsv(text);
  if(matrix.length<2)throw new Error("CSV needs a header row and at least one person.");
  const supported=new Map([
    ["displayname","displayName"],["firstname","firstName"],["lastname","lastName"],
    ["kind","kind"],["email","email"],["externalid","externalId"],["section","section"]
  ]);
  const headers=matrix[0].map(value=>supported.get(normalizeImportHeader(value))||null);
  if(!headers.includes("displayName")&&!(headers.includes("firstName")||headers.includes("lastName")))
    throw new Error("CSV needs displayName or firstName/lastName columns.");
  if(!headers.includes("email")&&!headers.includes("externalId"))
    throw new Error("CSV needs an email or externalId column for safe duplicate matching.");
  const rows=matrix.slice(1).map(values=>{
    const result={};
    headers.forEach((header,index)=>{if(header)result[header]=String(values[index]??"").trim();});
    return result;
  });
  if(rows.length>200)throw new Error("Import at most 200 people per batch.");
  return rows;
}
function renderImportPreview(preview){
  const host=get("pa-import-results");host.replaceChildren();
  const summary=preview?.summary||{};
  get("pa-import-summary").textContent=
    (summary.rows||0)+" rows · "+(summary.create||0)+" new · "+
    (summary.existing||0)+" already present · "+(summary.invalid||0)+" invalid";
  for(const item of preview?.rows||[]){
    const row=document.createElement("div");row.className="pa-row";row.setAttribute("role","listitem");
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
    name.textContent=item.displayName||"Unnamed row";
    meta.className="pa-muted";
    const hints=[
      item.kind||"unknown",
      item.email?"email supplied":item.externalId?"external ID supplied":"no identity key",
      item.sectionHint?"section hint: "+item.sectionHint:null,
      item.status==="create"?"will create person":
        item.status==="existing"?"already exists":"invalid"
    ].filter(Boolean);
    meta.textContent=hints.join(" · ");
    info.append(name,meta);
    if(Array.isArray(item.errors)&&item.errors.length){
      const error=document.createElement("p");error.className="pa-muted";
      error.style.color="#9f1239";error.textContent=item.errors.join(" ");
      info.append(error);
    }
    row.append(info);host.append(row);
  }
}
function sectionKey(value){
  return String(value||"").trim().replace(/\s+/g," ").toLocaleLowerCase("en");
}
function resetImportCourseMapping(message="Preview a roster with student section hints to prepare reviewed enrollment groups."){
  get("pa-import-course-groups")?.replaceChildren();
  if(get("pa-import-course-status"))get("pa-import-course-status").textContent=message;
}
function offeringLabel(item){
  return [
    item.sectionName||schoolSections.find(section=>section.id===item.sectionId)?.name||item.sectionId,
    item.subjectName||item.subjectId,
    item.termName||schoolTerms.find(term=>term.id===item.termId)?.name||item.termId,
    item.yearName||item.yearId
  ].filter(Boolean).join(" · ");
}
function renderImportCourseMapping(){
  const host=get("pa-import-course-groups"),statusNode=get("pa-import-course-status");
  if(!host||!statusNode)return;
  host.replaceChildren();
  if(standardEnrollmentMode){
    statusNode.textContent="Roster identities can be imported here. Complete section placement and subject enrollment in Enrollment & Registration.";
    return;
  }
  if(!importPreview){
    statusNode.textContent="Preview a roster with student section hints to prepare reviewed enrollment groups.";
    return;
  }
  const valid=(importPreview.rows||[]).filter(item=>
    item.status!=="invalid"&&(!Array.isArray(item.errors)||item.errors.length===0));
  const students=valid.filter(item=>item.kind==="student"&&item.sectionHint&&item.personId);
  const staffHints=valid.filter(item=>item.kind==="staff"&&item.sectionHint).length;
  if(!students.length){
    statusNode.textContent=staffHints?
      "Staff section hints are advisory only. Invite and verify each teacher account before assigning courses.":
      "This preview has no student section hints to map.";
    return;
  }
  const groups=new Map();
  for(const item of students){
    const key=sectionKey(item.sectionHint);
    if(!groups.has(key))groups.set(key,{hint:item.sectionHint,rows:[]});
    groups.get(key).rows.push(item);
  }
  for(const group of groups.values()){
    const matches=schoolSections.filter(section=>
      section.status==="active"&&sectionKey(section.name)===sectionKey(group.hint));
    const section=matches.length===1?matches[0]:null;
    const offerings=section?schoolOfferings.filter(item=>
      item.status==="active"&&item.sectionId===section.id):[];
    const card=document.createElement("section");card.className="pa-row";card.setAttribute("role","listitem");
    const info=document.createElement("div");
    const title=document.createElement("strong");
    title.textContent=group.hint+" · "+group.rows.length+" student"+(group.rows.length===1?"":"s");
    const detail=document.createElement("p");detail.className="pa-muted";
    if(matches.length>1)detail.textContent="More than one active section has this display name. Resolve the catalog ambiguity in Classes before enrolling.";
    else if(!section)detail.textContent="No exact active section match. The hint remains unapplied.";
    else if(!offerings.length)detail.textContent="Matched section "+section.name+", but it has no active course offering.";
    else detail.textContent="Matched section "+section.name+". Choose the exact subject/term offering; nothing is selected automatically.";
    info.append(title,detail);
    card.append(info);

    if(section&&offerings.length){
      const form=document.createElement("form");
      form.style.cssText="width:100%;margin-top:.65rem";
      const selectLabel=document.createElement("label");selectLabel.textContent="Course offering";
      const select=document.createElement("select");select.className="pa-field";select.required=true;
      const blank=document.createElement("option");blank.value="";blank.disabled=true;blank.selected=true;blank.textContent="Choose the exact offering";
      select.append(blank);
      for(const offering of offerings){
        const option=document.createElement("option");option.value=offering.offeringId;
        option.textContent=offeringLabel(offering)||offering.offeringId;select.append(option);
      }
      selectLabel.append(select);

      const button=document.createElement("button");button.type="submit";button.className="pa-action";
      button.textContent="Enroll "+group.rows.length+" reviewed student"+(group.rows.length===1?"":"s");
      button.disabled=!importCommitted||group.rows.length>80;
      form.append(selectLabel,button);
      if(group.rows.length>80){
        const limit=document.createElement("p");limit.className="pa-muted";
        limit.textContent="This section group exceeds the 80-student reviewed bulk limit. Use the Classes bulk enrollment tool in smaller groups.";
        form.append(limit);
      }else if(!importCommitted){
        const pending=document.createElement("p");pending.className="pa-muted";
        pending.textContent="Commit this exact people preview before enrollment controls become available.";
        form.append(pending);
      }
      form.addEventListener("submit",event=>{
        event.preventDefault();
        if(pendingWrite||!importCommitted)return;
        const offeringId=String(select.value||""),reasonText="Reviewed roster-to-course enrollment";
        if(!offeringId){statusNode.textContent="Choose an exact course offering for "+group.hint+".";return;}
        const personIds=[...new Set(group.rows.map(item=>item.personId))];
        if(personIds.length>80){statusNode.textContent="This reviewed group exceeds the safe bulk enrollment limit.";return;}
        if(!confirm("Enroll "+personIds.length+" reviewed student(s) from section hint “"+group.hint+"” into the selected course offering? Existing active enrollments will be skipped and ended history will not be restored."))return;
        void (async()=>{
          pendingWrite=true;button.disabled=true;
          statusNode.textContent="Applying the reviewed "+group.hint+" enrollment…";
          try{
            const result=await performAcademic("bulk_enroll_students",{personIds,offeringId,reason:reasonText});
            await Promise.all([loadAcademics(),loadOverview()]);
            renderImportCourseMapping();
            statusNode.textContent="Reviewed enrollment complete: "+result.created+" created · "+
              result.alreadyActive+" already active · "+result.historyExists+" historical enrollment(s) left unchanged.";
          }catch(error){
            statusNode.textContent=error?.message||"Reviewed import enrollment was not saved.";
            button.disabled=false;
          }finally{pendingWrite=false;}
        })();
      });
      card.append(form);
    }
    host.append(card);
  }
  if(!importCommitted){
    statusNode.textContent="Section groups are advisory. Commit the exact people preview before any reviewed enrollment can be applied.";
  }else if(staffHints){
    statusNode.textContent="Student section groups are ready for review. Staff section hints remain unapplied until verified teacher memberships exist.";
  }else{
    statusNode.textContent="People import committed. Review each section group and explicitly choose a course offering before enrolling.";
  }
}
get("pa-sheet-source-form").addEventListener("submit",event=>{
  event.preventDefault();if(pendingWrite)return;
  const form=event.currentTarget,values=new FormData(form);
  void (async()=>{
    pendingWrite=true;
    const controls=[...form.querySelectorAll("button,input")];controls.forEach(control=>control.disabled=true);
    get("pa-sheet-status").textContent="Validating and saving this school roster source…";
    try{
      const result=await performRosterSource("configure",{
        url:String(values.get("url")||"").trim(),
        reason:String(values.get("reason")||"").trim()
      });
      form.elements.url.value=result.url||"";
      form.elements.reason.value="";
      get("pa-sheet-preview").disabled=false;get("pa-sheet-clear").disabled=false;
      get("pa-sheet-status").textContent="Google Sheets roster source saved for this school.";
    }catch(error){get("pa-sheet-status").textContent=error?.message||"Roster source was not saved.";}
    finally{
      pendingWrite=false;
      controls.forEach(control=>control.disabled=false);
      const configured=Boolean(form.elements.url.value);
      get("pa-sheet-preview").disabled=!configured;get("pa-sheet-clear").disabled=!configured;
    }
  })();
});
get("pa-sheet-preview").addEventListener("click",()=>{
  if(pendingWrite)return;
  void (async()=>{
    const button=get("pa-sheet-preview");button.disabled=true;get("pa-import-commit").disabled=true;
    get("pa-sheet-status").textContent="Fetching the configured published Google Sheet…";
    try{
      const result=await performRosterSource("fetch_csv");
      const rows=importRowsFromCsv(result.csv);
      await previewImportRows(rows,"the configured Google Sheet");
      get("pa-sheet-status").textContent="Google Sheet fetched and previewed. Review the rows before committing.";
    }catch(error){
      importRows=[];importDigest=null;importPreview=null;importCommitted=false;resetImportCourseMapping();
      get("pa-import-results").replaceChildren();get("pa-import-summary").textContent="Preview failed.";
      get("pa-sheet-status").textContent=error?.message||"The configured Google Sheet could not be previewed.";
    }finally{button.disabled=false;}
  })();
});
get("pa-sheet-clear").addEventListener("click",()=>{
  if(pendingWrite)return;
  const reason=prompt("Explain why this school roster source is being removed:");
  if(reason===null)return;
  void (async()=>{
    pendingWrite=true;get("pa-sheet-clear").disabled=true;get("pa-sheet-preview").disabled=true;
    try{
      await performRosterSource("clear",{reason:String(reason).trim()});
      get("pa-sheet-source-form").reset();
      get("pa-sheet-status").textContent="Google Sheets roster source cleared for this school.";
    }catch(error){
      get("pa-sheet-status").textContent=error?.message||"Roster source was not cleared.";
      await loadRosterSourceStatus().catch(()=>{});
    }finally{pendingWrite=false;}
  })();
});
get("pa-import-file").addEventListener("change",event=>{
  importRows=[];importDigest=null;importPreview=null;importCommitted=false;resetImportCourseMapping();
  get("pa-import-results").replaceChildren();get("pa-import-summary").textContent="No file previewed.";
  get("pa-import-commit").disabled=true;
  const file=event.target.files?.[0]||null;
  get("pa-import-preview").disabled=!file;
  get("pa-import-status").textContent=file?
    file.name+" selected. Preview before committing.":"Choose a CSV with up to 200 people.";
});
get("pa-import-template").addEventListener("click",event=>{
  event.preventDefault();
  const csv="email,firstName,lastName,section,kind,externalId\nstudent@example.edu,Ana,Santos,Grade 11 ICT A,student,MCS-0001\n";
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  const link=document.createElement("a");link.href=url;link.download="adminerva-v4-people-import-template.csv";
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
});
get("pa-import-preview").addEventListener("click",()=>{
  if(pendingWrite)return;
  const file=get("pa-import-file").files?.[0];
  if(!file)return;
  void (async()=>{
    if(file.size>512000)throw new Error("CSV is larger than 500 KB.");
    get("pa-import-preview").disabled=true;get("pa-import-commit").disabled=true;
    get("pa-import-status").textContent="Validating this CSV against the active school directory…";
    try{
      importRows=importRowsFromCsv(await file.text());
      await previewImportRows(importRows,"this CSV");
    }catch(error){
      importRows=[];importDigest=null;importPreview=null;importCommitted=false;resetImportCourseMapping();
      get("pa-import-results").replaceChildren();get("pa-import-summary").textContent="Preview failed.";
      get("pa-import-status").textContent=error?.message||"The CSV could not be previewed.";
    }finally{get("pa-import-preview").disabled=!get("pa-import-file").files?.length;}
  })().catch(error=>{get("pa-import-status").textContent=error?.message||"The CSV could not be previewed.";});
});
get("pa-import-commit").addEventListener("click",()=>{
  if(pendingWrite||!importDigest||!importRows.length)return;
  if(!confirm("Create the previewed school person records? This does not grant accounts, memberships, enrollments, teaching assignments, or grades."))return;
  void (async()=>{
    pendingWrite=true;get("pa-import-preview").disabled=true;get("pa-import-commit").disabled=true;
    get("pa-import-status").textContent="Committing the exact reviewed CSV preview…";
    try{
      const result=await perform("commit_import_people",{rows:importRows,expectedDigest:importDigest});
      get("pa-import-status").textContent=result.alreadyCommitted?
        "This exact import was already committed. No duplicate people were created.":
        "Import committed: "+result.created+" people created · "+result.skipped+" already present.";
      importCommitted=true;importDigest=null;
      await Promise.all([loadPeople(false),loadOverview(),loadInvitePeople(),loadAcademics()]);
      renderImportCourseMapping();
    }catch(error){
      get("pa-import-status").textContent=error?.message||"Import was not committed. Preview the file again before retrying.";
      get("pa-import-commit").disabled=false;
    }finally{
      pendingWrite=false;get("pa-import-preview").disabled=!get("pa-import-file").files?.length;
    }
  })();
});

async function performAcademic(action,details={}){
  const lease=picker.scope.lease();
  const response=(await academicsApi({schoolId:lease.schoolId,action,...details,
    ...(assistMode()?{platformMode:"assist"}:{})})).data;
  picker.scope.assertLease(lease);
  return response;
}
function populateOptions(selector,items,idField,nameField="name"){
  const controls=[...document.querySelectorAll(selector)];
  for(const control of controls){
    // Access state also uses data-school-teacher on the shared navigation root.
    // Option population must never mutate a non-select element when selectors collide.
    if(control.tagName!=="SELECT")continue;
    const previous=control.value;control.replaceChildren();
    const blank=document.createElement("option");
    blank.value="";blank.textContent="Choose an option";blank.disabled=true;
    blank.selected=true;control.append(blank);
    for(const item of items){
      const option=document.createElement("option");
      option.value=item[idField];
      option.textContent=item[nameField]||item[idField];
      control.append(option);
    }
    if(items.some(item=>item[idField]===previous))control.value=previous;
  }
}
function populateMultiOptions(selector,items,idField,nameField="name"){
  for(const control of document.querySelectorAll(selector)){
    if(control.tagName!=="SELECT")continue;
    const selected=new Set([...control.selectedOptions].map(option=>option.value));
    control.replaceChildren();
    for(const item of items){
      const option=document.createElement("option");
      option.value=item[idField];option.textContent=item[nameField]||item[idField];
      option.selected=selected.has(option.value);control.append(option);
    }
  }
}
function renderSectionAssignmentOfferings(){
  const form=get("pa-section-assignment-form"),host=get("pa-section-offering-list");
  if(!form||!host)return;
  const sectionId=String(form.elements.sectionId.value||"");
  const offerings=schoolOfferings.filter(item=>item.sectionId===sectionId)
    .map(item=>({...item,label:offeringLabel(item)}))
    .sort((a,b)=>a.label.localeCompare(b.label));
  host.replaceChildren();
  for(const offering of offerings){
    const label=document.createElement("label");
    label.style.cssText="display:flex;align-items:flex-start;gap:.55rem;padding:.55rem .65rem;border:1px solid #cbd5e1;border-radius:10px;background:#fff;cursor:pointer";
    const checkbox=document.createElement("input");
    checkbox.type="checkbox";checkbox.name="offeringIds";checkbox.value=offering.offeringId;
    checkbox.style.cssText="width:18px;height:18px;margin-top:.1rem;flex:0 0 auto";
    const text=document.createElement("span");text.textContent=offering.label;
    label.append(checkbox,text);host.append(label);
  }
  const help=get("pa-section-assignment-help");
  if(help)help.textContent=!sectionId
    ?"Choose a section to see its active subject offerings. Select only the classes this teacher actually handles."
    :offerings.length
      ?offerings.length+" active class"+(offerings.length===1?"":"es")+" available in this section. Tap each subject/period class this teacher handles."
      :"This section has no active course offerings yet. Configure its subjects and periods first.";
}
function workloadNode(tag,text,className=""){
  const node=document.createElement(tag);node.textContent=text;if(className)node.className=className;return node;
}
function workloadButton(label,handler){
  const button=workloadNode("button",label,"pa-action");button.type="button";button.addEventListener("click",handler);return button;
}
function resetWorkload(){
  get("pa-workload-list")?.replaceChildren();
  for(const key of ["teachers","classes","unstaffed","idle"])if(get("pa-workload-"+key))get("pa-workload-"+key).textContent="—";
  if(get("pa-workload-more"))get("pa-workload-more").hidden=true;
  if(get("pa-workload-status"))get("pa-workload-status").textContent="Waiting for verified school access…";
  for(const [key,label] of [["year","All years"],["term","All periods"]])get("pa-workload-"+key)?.replaceChildren(new Option(label,""));
}
function workloadOptions(key,rows,id,name,placeholder){
  const select=get("pa-workload-"+key),previous=select.value;
  const options=new Map(rows.filter(row=>row[id]).map(row=>[row[id],row[name]||row[id]]));
  select.replaceChildren(new Option(placeholder,""));
  for(const [value,label] of [...options].sort((a,b)=>String(a[1]).localeCompare(String(b[1]))))select.add(new Option(label,value));
  if(options.has(previous))select.value=previous;
}
function workloadLabel(row){return [row.subjectName,row.sectionName,row.termName,row.yearName].filter(Boolean).join(" · ");}
function openWorkloadRoster(row){
  if(!schoolReady||pendingWrite)return;
  const form=get("pa-roster-form"),select=form.elements.offeringId;
  if(![...select.options].some(option=>option.value===row.offeringId))select.add(new Option(workloadLabel(row),row.offeringId));
  select.value=row.offeringId;form.scrollIntoView({behavior:"smooth",block:"start"});
  void loadClassRoster(row.offeringId).catch(error=>say(error.message||"Roster unavailable."));
}
function openWorkloadAssignment(teacher){
  if(!schoolReady||pendingWrite)return;
  const form=get("pa-section-assignment-form"),select=form.elements.teacherUid;
  if(![...select.options].some(option=>option.value===teacher.uid))select.add(new Option(teacher.name,teacher.uid));
  select.value=teacher.uid;form.closest("details").open=true;form.scrollIntoView({behavior:"smooth",block:"start"});form.elements.sectionId.focus({preventScroll:true});
}
function renderWorkload(){
  const host=get("pa-workload-list"),more=get("pa-workload-more");host.replaceChildren();more.hidden=true;
  if(!workload){host.append(workloadNode("p","Workload data is not available.","pa-muted"));return;}
  const year=get("pa-workload-year").value,term=get("pa-workload-term").value;
  const rows=(workload.offerings||[]).filter(row=>(!year||row.yearId===year)&&(!term||row.termId===term));
  const teachers=workload.teachers||[],teacherMap=new Map(teachers.map(t=>[t.uid,t.name])),byTeacher=new Map(teachers.map(t=>[t.uid,[]]));
  for(const row of rows)for(const uid of row.teacherUids||[])byTeacher.get(uid)?.push(row);
  const idle=teachers.filter(t=>!byTeacher.get(t.uid)?.length),unstaffed=rows.filter(row=>!row.teacherUids?.length);
  for(const [key,count] of [["teachers",teachers.length],["classes",rows.length],["unstaffed",unstaffed.length],["idle",idle.length]])get("pa-workload-"+key).textContent=String(count);
  const query=get("pa-workload-search").value.trim().toLocaleLowerCase(),matches=values=>!query||values.some(value=>String(value||"").toLocaleLowerCase().includes(query));
  const mode=get("pa-workload-mode").value;let results;
  if(mode==="teachers"||mode==="idle"){
    results=(mode==="idle"?idle:teachers).filter(t=>matches([t.name,...(byTeacher.get(t.uid)||[]).map(workloadLabel)])).sort((a,b)=>a.name.localeCompare(b.name));
    for(const teacher of results.slice(0,workloadLimit)){
      const classes=(byTeacher.get(teacher.uid)||[]).slice().sort((a,b)=>workloadLabel(a).localeCompare(workloadLabel(b)));
      const card=document.createElement("div");card.className="border rounded-xl p-3 mb-2";card.setAttribute("role","listitem");
      const header=document.createElement("div");header.className="flex flex-wrap gap-2 items-center justify-between";
      const summary=document.createElement("div");summary.append(workloadNode("strong",teacher.name),workloadNode("p",classes.length+" class offering(s) · "+new Set(classes.map(row=>row.sectionId)).size+" section(s)","pa-muted"));
      header.append(summary,workloadButton("Assign classes",()=>openWorkloadAssignment(teacher)));card.append(header);
      if(classes.length){
        const details=document.createElement("details");details.className="mt-2";details.append(workloadNode("summary","View assigned classes","font-semibold cursor-pointer"));
        for(const row of classes){const entry=document.createElement("div");entry.className="pa-row";entry.append(workloadNode("span",workloadLabel(row)),workloadButton("View roster",()=>openWorkloadRoster(row)));details.append(entry);}
        card.append(details);
      }
      host.append(card);
    }
  }else{
    results=(mode==="unstaffed"?unstaffed:rows).filter(row=>matches([workloadLabel(row),row.programName,...(row.teacherUids||[]).map(uid=>teacherMap.get(uid))])).sort((a,b)=>workloadLabel(a).localeCompare(workloadLabel(b)));
    for(const row of results.slice(0,workloadLimit)){
      const card=document.createElement("div");card.className="pa-row";card.setAttribute("role","listitem");
      const info=document.createElement("div");info.className="min-w-0";
      info.append(workloadNode("strong",workloadLabel(row)),workloadNode("p",(row.teacherUids||[]).map(uid=>teacherMap.get(uid)||"Teacher").join(", ")||"No verified active teacher","pa-muted"));
      if(row.invalidGrantCount)info.append(workloadNode("p",row.invalidGrantCount+" active grant(s) need access review.","pa-muted"));
      card.append(info,workloadButton("View roster",()=>openWorkloadRoster(row)));host.append(card);
    }
  }
  if(!results.length)host.append(workloadNode("p","No records match these filters.","pa-muted"));
  more.hidden=results.length<=workloadLimit;
  const invalid=rows.reduce((sum,row)=>sum+(row.invalidGrantCount||0),0);
  get("pa-workload-status").textContent="Showing "+Math.min(results.length,workloadLimit)+" of "+results.length+" matching records."+(invalid||workload.unmatchedGrants?" Staffing review: "+invalid+" invalid active grant(s) in this selection; "+(workload.unmatchedGrants||0)+" grant(s) reference inactive or missing offerings school-wide.":"");
}
function refreshWorkloadTerms(){workloadOptions("term",(workload?.offerings||[]).filter(row=>!get("pa-workload-year").value||row.yearId===get("pa-workload-year").value),"termId","termName","All periods");}
async function loadWorkload(){
  if(!schoolReady||!get("pa-workload"))return;
  const run=++workloadRun,button=get("pa-workload-refresh");button.disabled=true;get("pa-workload-status").textContent="Loading faculty workload…";
  try{
    const result=await performAcademic("faculty_workload");if(run!==workloadRun)return;
    workload=result;workloadLimit=12;workloadOptions("year",result.offerings||[],"yearId","yearName","All years");refreshWorkloadTerms();renderWorkload();
  }catch(error){
    if(run!==workloadRun)return;
    workload=null;resetWorkload();get("pa-workload-status").textContent=error?.message||"Faculty workload unavailable.";
  }finally{if(run===workloadRun)button.disabled=false;}
}
get("pa-workload-refresh")?.addEventListener("click",()=>void loadWorkload());
get("pa-workload-year")?.addEventListener("change",()=>{refreshWorkloadTerms();workloadLimit=12;renderWorkload();});
for(const key of ["term","mode","search"])get("pa-workload-"+key)?.addEventListener(key==="search"?"input":"change",()=>{workloadLimit=12;renderWorkload();});
get("pa-workload-more")?.addEventListener("click",()=>{workloadLimit+=12;renderWorkload();});
async function loadAcademics(){
  if(!schoolReady)return;
  const run=++academicRun;
  const kinds=["academic_programs","academic_years","terms","subjects","sections"];
  const [catalogs,offerings,people,teachers]=await Promise.all([
    Promise.all(kinds.map(kind=>performAcademic("list_catalog",{kind}))),
    performAcademic("planning_options"),
    Promise.resolve({students:[]}),
    performAcademic("list_teachers")
  ]);
  if(run!==academicRun||!schoolReady)return;
  for(let i=0;i<kinds.length;i++){
    const items=catalogs[i].items||[];
    if(kinds[i]==="academic_programs")schoolPrograms=items;
    if(kinds[i]==="terms"){schoolTerms=items;continue;}
    if(kinds[i]==="sections"){schoolSections=items;continue;}
    populateOptions('[data-catalog="'+kinds[i]+'"]',items,"id");
  }
  populateOptions('[data-catalog="academic_programs"]',schoolPrograms,"id");
  schoolOfferings=(offerings.offerings||[]).map(item=>({...item,status:"active"}));
  const labeledOfferings=schoolOfferings.map(item=>({...item,label:offeringLabel(item)}))
    .sort((a,b)=>a.label.localeCompare(b.label));
  populateOptions("[data-offering]",labeledOfferings,"offeringId","label");
  populateOptions("[data-assignment-section]",schoolSections.filter(item=>item.status==="active"),"id");
  populateOptions("#pa-section-enrollment-year",catalogs[1].items.filter(row=>row.status==="active"),"id");
  refreshStudentSectionPicker();
  // The large directory uses server-side student search, not a 100-record picker.
  if(!get("pa-class-student-search")?.value.trim())populateOptions("[data-student-person]",[],"personId");
  populateOptions("select[data-school-teacher]",teachers.teachers||[],"uid");
  populateMultiOptions("[data-student-person-bulk]",people.students||[],"personId");
  populateMultiOptions("select[data-school-teacher-bulk]",teachers.teachers||[],"uid");
  renderSectionAssignmentOfferings();
  renderImportCourseMapping();
  if(people.unavailable)say(people.unavailable+" Teaching and class controls remain available.");
}

function refreshStudentSectionPicker(){
  const form=get("pa-section-enrollment-form");
  if(!form)return;
  const yearId=form.elements.yearId.value;
  const termSelect=form.elements.termId,sectionSelect=form.elements.sectionId;
  const oldTerm=termSelect.value,oldSection=sectionSelect.value;
  const terms=schoolTerms.filter(row=>row.status==="active"&&row.yearId===yearId);
  termSelect.replaceChildren(new Option("Choose academic period",""));
  for(const row of terms)termSelect.add(new Option(row.name,row.id));
  if(terms.some(row=>row.id===oldTerm))termSelect.value=oldTerm;
  const term=terms.find(row=>row.id===termSelect.value);
  const sections=schoolSections.filter(row=>row.status==="active"&&
    (!term||row.programId===term.programId));
  sectionSelect.replaceChildren(new Option("Choose section",""));
  for(const row of sections)sectionSelect.add(new Option(row.name,row.id));
  if(sections.some(row=>row.id===oldSection))sectionSelect.value=oldSection;
  refreshStudentSectionPreview();
}
function refreshStudentSectionPreview(){
  const form=get("pa-section-enrollment-form");
  if(!form)return;
  const {yearId,termId,sectionId}=form.elements;
  const term=schoolTerms.find(row=>row.id===termId.value);
  const section=schoolSections.find(row=>row.id===sectionId.value);
  const matches=schoolOfferings.filter(row=>row.status==="active"&&
    row.yearId===yearId.value&&row.termId===termId.value&&
    row.sectionId===sectionId.value&&term?.programId===section?.programId);
  const info=get("pa-section-enrollment-preview");
  info.textContent=!yearId.value||!termId.value||!sectionId.value
    ?"Choose an academic year, period and section to preview the subjects."
    :matches.length
      ?matches.length+" active subject offering(s) will be added for "+section.name+". Existing active enrollments are preserved."
      :"No active subjects match this placement. Configure course offerings first.";
  form.querySelector('button[type="submit"]').disabled=!matches.length;
}
let classStudentSearchRun=0,classStudentSearchTimer=null;
get("pa-class-student-search")?.addEventListener("input",event=>{
  clearTimeout(classStudentSearchTimer);
  const query=event.currentTarget.value.trim();
  const select=get("pa-section-enrollment-form").elements.personId;
  select.replaceChildren(new Option(query?"Searching…":"Search for a student above",""));
  const run=++classStudentSearchRun;
  if(query.length<2)return;
  classStudentSearchTimer=setTimeout(()=>{
    void perform("search_people",{query,kind:"student",status:"active"})
      .then(result=>{
        if(run!==classStudentSearchRun)return;
        select.replaceChildren(new Option("Choose a matching student",""));
        for(const row of result.items||[])
          select.add(new Option(row.displayName+(row.studentNumber?" · "+row.studentNumber:""),row.personId));
        if(!result.items?.length)select.options[0].textContent="No matching students";
      }).catch(error=>{if(run===classStudentSearchRun)say(error.message||"Student search failed.");});
  },250);
});
get("pa-section-enrollment-year")?.addEventListener("change",refreshStudentSectionPicker);
get("pa-section-enrollment-term")?.addEventListener("change",refreshStudentSectionPicker);
get("pa-section-enrollment-section")?.addEventListener("change",refreshStudentSectionPreview);
get("pa-section-enrollment-form")?.addEventListener("submit",event=>{
  event.preventDefault();
  const form=event.currentTarget,d=new FormData(form);
  const personId=String(d.get("personId")||""),sectionId=String(d.get("sectionId")||""),
    yearId=String(d.get("yearId")||""),termId=String(d.get("termId")||""),
    reason="Official section placement assigned";
  if(!personId||!sectionId||!yearId||!termId){say("Select a student and complete the section placement.");return;}
  if(!confirm("Assign this existing student to the selected section and enroll all active subjects for the academic period?"))return;
  void submitAcademic(form,"enroll_student_section",{personId,sectionId,yearId,termId,reason},
    "Existing student assigned to section and matching active subjects. No new account was created.")
    .then(result=>{
      if(result)say("Section placement saved · "+result.created+" subject enrollment(s) added · "+
        result.alreadyActive+" already active.");
    });
});
get("pa-bulk-enrollment-form").addEventListener("submit",event=>{
  event.preventDefault();const form=event.currentTarget;
  const personIds=[...form.elements.personIds.selectedOptions].map(option=>option.value);
  const offeringId=String(form.elements.offeringId.value||"");
  const reason="Reviewed bulk student enrollment";
  if(!personIds.length){say("Select at least one student for bulk enrollment.");return;}
  if(!confirm("Enroll "+personIds.length+" selected student(s) into this course offering? Existing active enrollments will be skipped."))return;
  void submitAcademic(form,"bulk_enroll_students",{personIds,offeringId,reason},
    "Bulk enrollment completed. Existing history was preserved.");
});
get("pa-section-assignment-form")?.elements.sectionId.addEventListener("change",renderSectionAssignmentOfferings);
get("pa-section-assignment-form")?.addEventListener("submit",event=>{
  event.preventDefault();const form=event.currentTarget;
  const teacherUid=String(form.elements.teacherUid.value||""),
    sectionId=String(form.elements.sectionId.value||""),
    offeringIds=[...form.querySelectorAll('input[name="offeringIds"]:checked')].map(input=>input.value),
    reason="Official section teaching assignments";
  if(!teacherUid||!sectionId){say("Choose a verified teacher and section.");return;}
  if(!offeringIds.length){say("Select at least one class or subject offering in this section.");return;}
  if(!confirm("Assign this teacher to "+offeringIds.length+" selected class"+(offeringIds.length===1?"":"es")+" in the section? Existing active assignments will be skipped."))return;
  void submitAcademic(form,"assign_teacher_section",{teacherUid,sectionId,offeringIds,reason},
    "Section teaching assignments saved.").then(result=>{
      if(!result)return;
      say("Section assignment complete · "+result.created+" created · "+result.alreadyActive+
        " already active · "+result.historyExists+" ended assignment"+(result.historyExists===1?"":"s")+" left unchanged.");
    });
});
get("pa-bulk-assignment-form").addEventListener("submit",event=>{
  event.preventDefault();const form=event.currentTarget;
  const teacherUids=[...form.elements.teacherUids.selectedOptions].map(option=>option.value);
  const offeringId=String(form.elements.offeringId.value||"");
  const reason="Reviewed bulk teacher assignment";
  if(!teacherUids.length){say("Select at least one teacher for bulk assignment.");return;}
  if(!confirm("Assign "+teacherUids.length+" selected teacher(s) to this course offering? Existing active assignments will be skipped."))return;
  void submitAcademic(form,"bulk_assign_teachers",{teacherUids,offeringId,reason},
    "Bulk teacher assignment completed. Existing history was preserved.");
});
async function submitAcademic(form,action,fields,message){
  if(pendingWrite)return;
  pendingWrite=true;
  const button=form.querySelector('button[type="submit"]');
  button.disabled=true;say("Saving academic records for your school…");
  try{
    const result=await performAcademic(action,fields);
    form.reset();
    const refreshes=await Promise.allSettled([loadAcademics(),loadWorkload()]);
    say(message+(refreshes.some(item=>item.status==="rejected")?" Some records could not refresh; reload before another change.":""));
    return result||true;
  }catch(error){say(error?.message||"Academic operation was not saved.");return false;}
  finally{pendingWrite=false;button.disabled=false;}
}
get("pa-enrollment-form").addEventListener("submit",event=>{
  event.preventDefault();const form=event.currentTarget,d=new FormData(form);
  void submitAcademic(form,"enroll_student",{
    personId:String(d.get("personId")||""),offeringId:String(d.get("offeringId")||"")
  },"Student enrollment created; previous academic history remains unchanged.");
});
get("pa-assignment-form").addEventListener("submit",event=>{
  event.preventDefault();const form=event.currentTarget,d=new FormData(form);
  void submitAcademic(form,"assign_teacher",{
    teacherUid:String(d.get("teacherUid")||""),offeringId:String(d.get("offeringId")||"")
  },"Teaching assignment created. Private teacher resources remain private.");
});
get("pa-handover-form").addEventListener("submit",event=>{
  event.preventDefault();const form=event.currentTarget,d=new FormData(form),
    offeringId=String(d.get("offeringId")||""),
    fromTeacherUid=String(d.get("fromTeacherUid")||""),
    toTeacherUid=String(d.get("toTeacherUid")||""),
    reason=String(d.get("reason")||"").trim();
  if(fromTeacherUid===toTeacherUid){say("Choose a different replacement teacher.");return;}
  void (async()=>{
    let reviewed;
    try{reviewed=await performAcademic("class_roster",{offeringId});}
    catch(error){say(error?.message||"Refresh the class roster before handover.");return;}
    const fromAssignment=(reviewed.teachers||[]).find(row=>row.teacherUid===fromTeacherUid&&row.status==="active")||null,
      toAssignment=(reviewed.teachers||[]).find(row=>row.teacherUid===toTeacherUid)||null;
    if(!fromAssignment){say("The current teacher assignment changed. Refresh the class roster before handover.");return;}
    if(!confirm("Transfer this class to the replacement teacher? The current assignment will end and existing deployed assessment review responsibility will move. Private teacher resources will NOT transfer."))return;
    const result=await submitAcademic(form,"handover_offering",{
      offeringId,fromTeacherUid,toTeacherUid,
      expectedOfferingRevision:Number(reviewed.offeringRevision)||1,
      expectedFromRevision:Number(fromAssignment.revision)||1,
      expectedToRevision:toAssignment?(Number(toAssignment.revision)||1):0,reason
    },"Teacher handover completed. Private teacher resources kept their original ownership.");
    if(!result)return;
    say("Teacher handover completed · "+Number(result.assessmentCount||0)+
      " deployed assessment review responsibilit"+(Number(result.assessmentCount||0)===1?"y":"ies")+
      " transferred. Private resources were not transferred.");
    if(currentRosterOfferingId===offeringId)
      void loadClassRoster(offeringId).catch(error=>say(error.message||"Refresh class roster."));
  })();
});
function lifecycleButton(label,action,details,targetName){
  const button=document.createElement("button");button.type="button";button.className="pa-action";
  button.style.background=action.startsWith("end_")?"#9a3412":"#166534";
  button.textContent=label;
  button.addEventListener("click",()=>{
    lifecycleChange={action,details,targetName};
    get("pa-academic-lifecycle-title").textContent=
      action.startsWith("end_")?"End class membership":"Restore class membership";
    get("pa-academic-lifecycle-target").textContent=targetName;
    get("pa-academic-lifecycle-form").reset();
    get("pa-academic-lifecycle-dialog").showModal();
  });
  return button;
}
async function loadClassRoster(offeringId){
  const target=get("pa-class-roster");
  const run=++rosterRun;
  currentRosterOfferingId=offeringId;target.replaceChildren();say("Loading class roster…");
  const result=await performAcademic("class_roster",{offeringId});
  if(run!==rosterRun||currentRosterOfferingId!==offeringId)return;
  const studentHeading=document.createElement("h3");
  studentHeading.style.cssText="font-weight:750;margin-top:.75rem";
  studentHeading.textContent="Students";target.append(studentHeading);
  const students=result.students||[];
  if(!students.length){const empty=document.createElement("p");empty.className="pa-muted";
    empty.textContent="No student enrollment history for this offering.";target.append(empty);}
  for(const student of students){
    const row=document.createElement("div");row.className="pa-row";row.setAttribute("role","listitem");
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
    name.textContent=student.name;meta.className="pa-muted";meta.textContent="Enrollment · "+student.status;
    info.append(name,meta);row.append(info);
    row.append(student.status==="active"?
      lifecycleButton("End enrollment","end_enrollment",{
        enrollmentId:student.enrollmentId,expectedRevision:Number(student.revision)||1
      },student.name):
      lifecycleButton("Restore enrollment","restore_enrollment",{
        enrollmentId:student.enrollmentId,expectedRevision:Number(student.revision)||1
      },student.name));
    target.append(row);
  }
  const teacherHeading=document.createElement("h3");
  teacherHeading.style.cssText="font-weight:750;margin-top:1rem";
  teacherHeading.textContent="Teaching assignments";target.append(teacherHeading);
  const teachers=result.teachers||[];
  if(!teachers.length){const empty=document.createElement("p");empty.className="pa-muted";
    empty.textContent="No teaching assignment history for this offering.";target.append(empty);}
  for(const teacher of teachers){
    const row=document.createElement("div");row.className="pa-row";row.setAttribute("role","listitem");
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
    name.textContent=teacher.name;meta.className="pa-muted";meta.textContent="Teacher · "+teacher.status;
    info.append(name,meta);row.append(info);
    row.append(teacher.status==="active"?
      lifecycleButton("End assignment","end_teacher_assignment",{
        teacherUid:teacher.teacherUid,offeringId,expectedRevision:Number(teacher.revision)||1
      },teacher.name):
      lifecycleButton("Restore assignment","restore_teacher_assignment",{
        teacherUid:teacher.teacherUid,offeringId,expectedRevision:Number(teacher.revision)||1
      },teacher.name));
    target.append(row);
  }
  say(students.filter(row=>row.status==="active").length+" active students · "+
    teachers.filter(row=>row.status==="active").length+" active teachers.");
}
get("pa-roster-form").addEventListener("submit",event=>{
  event.preventDefault();
  const id=String(new FormData(event.currentTarget).get("offeringId")||"");
  void loadClassRoster(id).catch(error=>say(error.message||"Roster unavailable."));
});
get("pa-academic-lifecycle-cancel").addEventListener("click",()=>{
  if(pendingWrite)return;
  lifecycleChange=null;get("pa-academic-lifecycle-dialog").close();
});
get("pa-academic-lifecycle-form").addEventListener("submit",event=>{
  event.preventDefault();if(!lifecycleChange||pendingWrite)return;
  const form=event.currentTarget,reason=String(new FormData(form).get("reason")||"").trim();
  const change=lifecycleChange;
  void submitAcademic(form,change.action,{...change.details,reason},
    change.action.startsWith("end_")?
      "Class membership ended. Historical records were preserved.":
      "Class membership restored with a new audit revision.").then(saved=>{
        if(!saved)return;
        lifecycleChange=null;get("pa-academic-lifecycle-dialog").close();
        if(currentRosterOfferingId)
          void loadClassRoster(currentRosterOfferingId).catch(error=>say(error.message||"Refresh class roster."));
      });
});
async function searchLinkedStaff(){
  const run=++staffSearchRun,query=get("pa-staff-access-query").value.trim();
  const select=get("pa-staff-access-person"),message=get("pa-staff-access-status");
  select.replaceChildren(new Option("Choose a verified linked staff record",""));
  if(!query){message.textContent="Enter a staff name.";return;}
  message.textContent="Searching active staff records…";
  let result;
  try{result=await perform("search_people",{query,kind:"staff",status:"active"});}
  catch(error){if(run===staffSearchRun&&schoolReady)throw error;return;}
  if(run!==staffSearchRun||!schoolReady||get("pa-staff-access-query").value.trim()!==query)return;
  const linked=(result.items||[]).filter(person=>person.accountLinked);
  linkedStaffById=new Map(linked.map(person=>[person.personId,person]));
  for(const person of linked)select.append(new Option(person.displayName,person.personId));
  message.textContent=linked.length?
    linked.length+" linked staff record(s) found. Select the intended account.":
    "No linked staff found. Verify the person's account link or use an invitation for an unlinked account.";
}
get("pa-staff-access-search").addEventListener("click",()=>void searchLinkedStaff().catch(error=>{
  get("pa-staff-access-status").textContent=error.message||"Staff search failed.";
}));
get("pa-activate-staff-form").addEventListener("submit",event=>{
  event.preventDefault();
  const form=event.currentTarget,data=new FormData(form);
  const personId=String(data.get("personId")||""),role=String(data.get("role")||"teacher"),
    reason=String(data.get("reason")||"").trim();
  if(!personId)return;
  const reviewed=linkedStaffById.get(personId);
  if(!reviewed){get("pa-staff-access-status").textContent="Refresh the linked staff search before activating access.";return;}
  if(!confirm("Activate this verified linked teacher for the selected school? Class assignments remain unchanged."))return;
  void submitForm(form,"activate_linked_staff",{
    personId,expectedPersonRevision:Number(reviewed.revision)||1,
    role:String(new FormData(form).get("role")||"teacher"),reason
  }).then(result=>{
    if(!result)return;
    get("pa-staff-access-status").textContent=result.status==="already_active"?
      "This staff member already has active "+(result.role||role)+" access.":
      (result.role||role)+" school access activated.";

  });
});
async function loadMemberships(){
  const run=++membershipRun;
  const result=await perform("list_memberships");
  if(run!==membershipRun||!schoolReady)return;
  const host=get("pa-membership-list");host.replaceChildren();
  for(const member of result.members||[]){
    const row=document.createElement("div");row.className="pa-row";row.setAttribute("role","listitem");
    const info=document.createElement("div");
    const name=document.createElement("strong");name.textContent=member.displayName||"Verified school account";
    const detail=document.createElement("p");detail.className="pa-muted";
    detail.textContent=member.roles.join(", ")+" · "+member.status+" · account "+member.uid.slice(0,9);
    info.append(name,detail);row.append(info);
    if(!member.roles.includes("school_admin")&&member.uid!==picker.scope.current?.uid&&
      ["active","suspended"].includes(member.status)){
      const restoring=member.status==="suspended";
      const button=document.createElement("button");button.type="button";button.className="pa-action";
      button.style.background=restoring?"#166534":"#9a3412";
      button.textContent=restoring?"Restore access":"Suspend access";
      button.addEventListener("click",()=>{
        accessChange={
          targetUid:member.uid,action:restoring?"restore_access":"suspend_access",
          name:member.displayName||member.uid.slice(0,9),
          expectedRevision:Number(member.revision)||1
        };
        get("pa-suspension-title").textContent=restoring?"Restore school access":"Suspend school access";
        get("pa-suspension-member").textContent=accessChange.name;
        get("pa-access-reason-label").textContent=restoring?"Reason for restoring access":"Reason for suspension";
        get("pa-access-change-help").textContent=restoring?
          "This restores only the selected school membership after verifying its linked person record. Academic history remains unchanged.":
          "This blocks future work only in the selected school. Academic history remains unchanged.";
        const confirmButton=get("pa-access-change-confirm");
        confirmButton.textContent=restoring?"Confirm restore":"Confirm suspension";
        confirmButton.style.background=restoring?"#166534":"#9a3412";
        get("pa-suspension-form").reset();
        get("pa-suspension-dialog").showModal();
      });
      row.append(button);
    }
    host.append(row);
  }
  if(!host.children.length){
    const empty=document.createElement("p");empty.className="pa-muted";
    empty.textContent="No verified school memberships yet.";host.append(empty);
  }
}
get("pa-refresh-memberships").addEventListener("click",()=>
  void loadMemberships().catch(error=>say(error.message||"Membership list unavailable.")));
get("pa-cancel-suspend").addEventListener("click",()=>{if(pendingWrite)return;accessChange=null;get("pa-suspension-dialog").close();});
get("pa-suspension-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(!accessChange||pendingWrite)return;
  const form=event.currentTarget,change=accessChange;
  const reason=String(new FormData(form).get("reason")||"").trim();
  void submitForm(form,change.action,{
    targetUid:change.targetUid,expectedRevision:change.expectedRevision,reason
  }).then(result=>{
    if(!result)return;
    get("pa-suspension-dialog").close();accessChange=null;

  });
});
function reconciliationTabLabel(tab){
  return tab==="classes"?"Open Classes":tab==="invites"?"Open Invitations":
    tab==="access"?"Open School Access":"Open People";
}
function renderReconciliation(result){
  const counts=result?.counts||{},host=get("pa-reconcile-results");
  get("pa-reconcile-integrity").textContent=Number.isFinite(counts.integrity)?counts.integrity:"—";
  get("pa-reconcile-attention").textContent=Number.isFinite(counts.attention)?counts.attention:"—";
  get("pa-reconcile-review").textContent=Number.isFinite(counts.review)?counts.review:"—";
  get("pa-reconcile-total").textContent=Number.isFinite(counts.total)?counts.total:"—";
  const coverage=result.coverage;
  get("pa-reconcile-coverage").textContent=coverage?
    coverage.activeDirectoryStudents+" active student person records · "+coverage.activeStudentMemberships+" active student memberships · "+coverage.placedDirectoryStudents+" distinct active directory students with "+(coverage.mode==="canonical"?"official registrations":"automatic class placements")+". These are school-wide, all-active-period coverage counts, not a current-period headcount. They exclude unverified legacy identities.":"Coverage breakdown unavailable.";
  host.replaceChildren();
  if(!(result?.issues||[]).length){
    const clear=document.createElement("p");clear.className="pa-muted";
    clear.textContent="No unresolved directory or active class relationships were found in the bounded school review.";
    host.append(clear);
  }else{
    for(const issue of result.issues){
      const row=document.createElement("div");row.className="pa-row";row.setAttribute("role","listitem");
      const info=document.createElement("div");
      const title=document.createElement("strong");title.textContent=issue.label||"School record";
      const detail=document.createElement("p");detail.className="pa-muted";
      detail.textContent=(issue.severity==="integrity"?"Integrity":issue.severity==="attention"?"Attention":"Review")+" · "+(issue.detail||"Review this school relationship.");
      info.append(title,detail);row.append(info);
      if(issue.targetTab&&tabNames.has(issue.targetTab)){
        const button=document.createElement("button");button.type="button";button.className="pa-action";
        button.style.background="#475569";button.textContent=reconciliationTabLabel(issue.targetTab);
        button.addEventListener("click",()=>{
          const schoolId=picker.scope.current?.schoolId;
          if(!schoolId)return;
          if(issue.targetTab==="classes"&&issue.offeringId){
            location.href="school-classes.html?"+new URLSearchParams({schoolId,offeringId:issue.offeringId,panel:"roster"});return;
          }
          if(issue.personId){
            if(standardEnrollmentMode&&["student_no_enrollment","student_registration_without_classes","duplicate_period_registration","registration_dependency"].includes(issue.type)){
              location.href="school-enrollment.html?"+new URLSearchParams({schoolId,personId:issue.personId});return;
            }
            setTab("people");void openPersonDetail({personId:issue.personId,displayName:issue.label||"School record"});return;
          }
          setTab(issue.targetTab);
        });
        row.append(button);
      }
      host.append(row);
    }
  }
  get("pa-reconcile-status").textContent=(result.truncated?
    "Showing the first 150 unresolved relationships. Resolve these before requesting another bounded review. ":
    "")+(result.note||"");
}
async function loadReconciliation(){
  const button=get("pa-reconcile-refresh"),run=++reconciliationRun;
  if(button)button.disabled=true;
  get("pa-reconcile-status").textContent="Checking school identity, access and active class relationships…";
  get("pa-reconcile-coverage").textContent="";
  get("pa-reconcile-results").replaceChildren();
  for(const key of ["integrity","attention","review","total"])get("pa-reconcile-"+key).textContent="—";
  try{
    const result=await perform("reconcile_directory");
    if(run!==reconciliationRun||!schoolReady)return;
    if(result.schoolId!==picker.scope.current?.schoolId||!Array.isArray(result.issues)||!["integrity","attention","review","total"].every(key=>Number.isFinite(result.counts?.[key])))
      throw Error("Directory review response could not be verified.");
    renderReconciliation(result);
    return result;
  }catch(error){
    if(run!==reconciliationRun||!schoolReady)return;
    get("pa-reconcile-status").textContent=error?.message||"Directory reconciliation is unavailable.";
    throw error;
  }finally{if(button&&run===reconciliationRun)button.disabled=false;}
}
get("pa-reconcile-refresh").addEventListener("click",()=>
  void loadReconciliation().catch(()=>{}));
async function loadOverview(){
  const run=++overviewRun;
  for(const id of ["pa-people-count","pa-enroll-count","pa-staff-count","pa-invite-count"])get(id).textContent="—";
  const totals=perform("overview").then(response=>{
    if(run!==overviewRun||!schoolReady)return;
    if(response.schoolId!==picker.scope.current?.schoolId)throw Error("Directory total scope could not be verified.");
    for(const [id,key] of [["pa-people-count","people"],["pa-enroll-count","enrollments"],["pa-staff-count","staff_assignments"],["pa-invite-count","invitations"]])
      get(id).textContent=Number.isFinite(response.counts?.[key])?response.counts[key]:"—";
  }).catch(error=>{if(run===overviewRun&&schoolReady)say(error?.message||"Directory totals unavailable.");});
  await Promise.allSettled([totals,loadReconciliation()]);
}
async function editPersonProfile(person){
  try{
    const record=await perform("get_person",{personId:person.personId});
    openPersonDialog({...person,...record.person},"edit");
  }catch(error){say(error.message||"Person profile could not be loaded.");}
}
function openPersonDialog(person,mode){
  personChange={person,mode};
  const form=get("pa-person-dialog-form"),nameField=get("pa-person-name-field"),
    reasonField=get("pa-person-reason-field"),nameInput=form.elements.displayName,
    reasonInput=form.elements.reason,confirm=get("pa-person-dialog-confirm");
  form.reset();get("pa-person-dialog-target").textContent=person.displayName+" · "+person.kind;
  const studentEdit=mode==="edit"&&person.kind==="student";
  nameField.hidden=mode!=="edit";reasonField.hidden=mode==="edit"&&!studentEdit;
  nameInput.required=mode==="edit";reasonInput.required=mode!=="edit"||studentEdit;
  nameInput.value=person.displayName||"";
  const studentFields=get("pa-student-profile-fields");
  studentFields.hidden=mode!=="edit"||person.kind!=="student";
  form.elements.studentNumber.value=person.studentNumber||"";
  form.elements.birthDate.value=person.birthDate||"";
  get("pa-person-dialog-title").textContent=mode==="edit"?"Edit school person":
    mode==="archive"?"Archive school person":"Restore school person";
  confirm.textContent=mode==="edit"?"Save profile":mode==="archive"?"Archive person":"Restore person";
  confirm.style.background=mode==="archive"?"#9a3412":mode==="restore"?"#166534":"#1d4ed8";
  get("pa-person-dialog-help").textContent=mode==="archive"?
    "Archiving is blocked until active school access, official registration/class relationships, teaching assignments and active pending invitations are ended. Nothing is deleted.":
    mode==="restore"?"Restoring the person record does not automatically restore school access, enrollment, invitations or teaching assignments.":
    "Edit the school identity and student number here. Guardian relationships belong to Student Records; section placement belongs to Enrollment.";
  const lifecycleActions=get("pa-person-lifecycle-actions"),
    enrollmentLink=get("pa-person-open-enrollment"),classesLink=get("pa-person-open-classes");
  lifecycleActions.style.display=mode==="archive"?"flex":"none";
  enrollmentLink.style.display=mode==="archive"&&person.kind==="student"?"inline-flex":"none";
  classesLink.style.display=mode==="archive"?"inline-flex":"none";
  if(person.kind==="student")
    enrollmentLink.href="school-enrollment.html?personId="+encodeURIComponent(person.personId);
  get("pa-person-dialog").showModal();
}
for(const id of ["pa-person-open-access","pa-person-open-invites"]){
  get(id)?.addEventListener("click",()=>{if(get("pa-person-dialog").open)get("pa-person-dialog").close();personChange=null;});
}
get("pa-person-open-classes")?.addEventListener("click",()=>{personChange=null;});
get("pa-person-open-enrollment")?.addEventListener("click",()=>{personChange=null;});
get("pa-person-dialog-cancel").addEventListener("click",()=>{
  if(pendingWrite)return;
  personChange=null;get("pa-person-dialog").close();
});
get("pa-person-dialog-form").addEventListener("submit",event=>{
  event.preventDefault();if(!personChange||pendingWrite)return;
  const form=event.currentTarget,{person,mode}=personChange,values=new FormData(form);
  const action=mode==="edit"?"update_person":mode==="archive"?"archive_person":"restore_person";
  const details={personId:person.personId};
  if(mode==="edit"){
    details.expectedRevision=Number(person.revision)||1;
    details.displayName=String(values.get("displayName")||"").trim();
    if(person.kind==="student"){
      details.studentNumber=String(values.get("studentNumber")||"").trim();
      const birthDate=String(values.get("birthDate")||"").trim();if(birthDate)details.birthDate=birthDate;
      details.reason=String(values.get("reason")||"").trim();
    }
  }
  else {
    details.expectedRevision=Number(person.revision)||1;
    details.reason=String(values.get("reason")||"").trim();
  }
  void submitForm(form,action,details).then(result=>{
    if(!result)return;
    personChange=null;get("pa-person-dialog").close();
  });
});

for(const id of ["pa-person-dialog","pa-suspension-dialog","pa-academic-lifecycle-dialog","pa-invitation-lifecycle-dialog"]){
  get(id)?.addEventListener("cancel",event=>{if(pendingWrite)event.preventDefault();});
}
function detailRow(label,value){
  const row=document.createElement("p");row.className="pa-muted";
  const strong=document.createElement("strong");strong.textContent=label+": ";
  row.append(strong,document.createTextNode(value||"—"));return row;
}
function renderDetailList(host,items,formatter,emptyText){
  host.replaceChildren();
  if(!items?.length){host.append(detailRow("Status",emptyText));return;}
  for(const item of items){
    const row=document.createElement("div");row.className="pa-row";
    row.append(formatter(item));host.append(row);
  }
}
function openInvitationLifecycle(invitation){
  invitationChange={invitation,person:currentDetailPerson};
  const form=get("pa-invitation-lifecycle-form");form.reset();
  get("pa-invitation-lifecycle-target").textContent=
    (currentDetailPerson?.displayName||"School person")+" · "+(invitation.requestedRole||"invitation")+
    " · "+invitation.invitationId;
  get("pa-invitation-lifecycle-dialog").showModal();
}
function renderPersonInvitations(items){
  const host=get("pa-person-detail-invites");host.replaceChildren();
  if(!items?.length){host.append(detailRow("Status","No invitation records"));return;}
  const now=Date.now();
  for(const item of items){
    const row=document.createElement("div");row.className="pa-row";
    const info=document.createElement("div"),title=document.createElement("strong"),meta=document.createElement("p");
    title.textContent=item.requestedRole||"Invitation";meta.className="pa-muted";
    const expired=item.status==="pending"&&item.expiresAt&&item.expiresAt<=now;
    meta.textContent=(expired?"expired":item.status||"unknown")+
      (item.expiresAt?" · expires "+new Date(item.expiresAt).toLocaleString():"")+
      " · revision "+(item.revision||1);
    info.append(title,meta);row.append(info);
    if(item.status==="pending"){
      const revoke=document.createElement("button");revoke.type="button";revoke.className="pa-action";
      revoke.style.background="#9a3412";revoke.textContent=expired?"Revoke expired invite":"Revoke invitation";
      revoke.addEventListener("click",()=>openInvitationLifecycle(item));row.append(revoke);
    }
    host.append(row);
  }
}
const accountReadinessLabel=value=>({school_access_active:"Active school membership (login not verified)",school_access_inactive:"Inactive school access",person_inactive:"Inactive person record",identity_review:"Identity / membership review required",compatibility_identity_review:"Compatibility account review required",registration_required:"Official registration required",guardian_managed:"Guardian-managed; student login not required",registration_review:"Registration account policy needs review",activation_not_enabled:"Roster activation not enabled",email_review_required:"Roster email review required",verified_email_activation_pending:"Verified email activation pending",unavailable:"Account readiness unavailable"})[value]||"Account readiness unavailable";
let currentStaffAppointment=null;
function renderStaffAppointment(person,appointment,membership,demoDraftPreparation=false){
  const card=get("pa-staff-appointment-card"),form=get("pa-staff-appointment-form"),status=get("pa-staff-appointment-status");
  card.hidden=person.kind!=="staff"||person.status!=="active"||picker.scope.current?.platformOverride===true;
  currentStaffAppointment=card.hidden?null:{personId:person.personId,revision:appointment?.revision||0,status:appointment?.status||"unclassified",membership,demoDraftPreparation};
  const explanation=get("pa-staff-appointment-unavailable");
  const draftBlocked=picker.scope.current?.schoolState==="draft"&&!demoDraftPreparation;
  if(explanation){explanation.hidden=person.kind!=="staff"||person.status!=="active"||(!card.hidden&&!draftBlocked);}
  if(card.hidden||draftBlocked){card.hidden=true;currentStaffAppointment=null;return;}
  form.reset();form.elements.classification.value=appointment?.classification||"";
  form.elements.managementLevel.value=appointment?.managementLevel||"none";
  form.elements.positionTitle.value=appointment?.positionTitle||"";
  form.elements.positionTitle.required=form.elements.managementLevel.value!=="none";
  get("pa-staff-appointment-end").hidden=appointment?.status!=="active";
  status.textContent=appointment?.status==="active"?"Active appointment · revision "+appointment.revision:
    appointment?.status==="ended"?"Appointment ended. Save only to establish a new official appointment.":"No verified staff appointment recorded.";
  if(membership?.status!=="active")status.textContent+=" No active linked school membership; internal announcements cannot reach this person yet.";
  form.querySelector('button[type="submit"]').textContent=appointment?.status==="ended"?"Establish appointment":"Save appointment";
}
async function saveStaffAppointment(ending=false){
  const form=get("pa-staff-appointment-form"),status=get("pa-staff-appointment-status"),record=currentStaffAppointment;
  if(pendingWrite||!record||currentDetailPerson?.personId!==record.personId||!get("pa-person-detail-dialog").open)return;
  if(!ending&&!form.reportValidity())return;
  if(ending&&(record.status!=="active"||!confirm("End this official staff appointment? Personnel audience membership will end; account access remains separately managed.")))return;
  const run=detailRun,person=currentDetailPerson,lease=picker.scope.lease();
  const data=new FormData(form),payload={personId:record.personId,expectedRevision:record.revision};
  if(!ending)for(const key of ["classification","managementLevel","positionTitle"])payload[key]=String(data.get(key)||"");
  pendingWrite=true;for(const field of form.elements)field.disabled=true;status.textContent="Saving staff appointment…";
  try{
    const result=await perform(ending?"end_staff_appointment":"save_staff_appointment",payload);
    picker.scope.assertLease(lease);
    if(run!==detailRun||currentDetailPerson?.personId!==record.personId||!get("pa-person-detail-dialog").open)return;
    renderStaffAppointment(person,result.appointment,record.membership,record.demoDraftPreparation);
    status.textContent=ending?"Appointment ended. Historical revisions preserved.":"Staff appointment saved. Access roles unchanged.";
  }catch(error){if(run===detailRun)status.textContent=error?.message||"Appointment save could not be confirmed.";}
  finally{pendingWrite=false;for(const field of form.elements)field.disabled=false;}
}
get("pa-staff-appointment-form").addEventListener("submit",event=>{event.preventDefault();void saveStaffAppointment();});
get("pa-staff-appointment-form").elements.managementLevel.addEventListener("change",event=>{get("pa-staff-appointment-form").elements.positionTitle.required=event.target.value!=="none";});
get("pa-staff-appointment-end").addEventListener("click",()=>void saveStaffAppointment(true));
get("pa-student-activation-form").addEventListener("submit",async event=>{
  event.preventDefault();const form=event.currentTarget,p=currentDetailPerson;
  if(pendingWrite||!p||p.accountReadiness!=="email_review_required"||p.accountLinked||!form.reportValidity())return;
  const lease=picker.scope.lease(),actor=auth.currentUser?.uid,run=detailRun,status=get("pa-student-activation-status"),button=form.querySelector("button");
  const check=()=>{inviteLeaseCheck(lease,actor);if(detailRun!==run||!get("pa-person-detail-dialog").open||currentDetailPerson?.personId!==p.personId)throw Error("Student selection changed.");};
  pendingWrite=true;button.disabled=true;status.textContent="Saving activation email…";
  try{
    check();const result=await perform("prepare_student_activation_email",{personId:p.personId,expectedRevision:p.revision,email:form.elements.email.value.trim()});check();
    if(result?.schoolId!==lease.schoolId||result.personId!==p.personId||result.status!=="verified_email_activation_pending"||![p.revision,p.revision+1].includes(result.revision))throw Error("Activation preparation could not be confirmed.");
    await openPersonDetail(p);
  }catch(error){try{check();status.textContent=(error?.message||"Preparation unconfirmed.")+" Refresh before retrying.";}catch{}}
  finally{pendingWrite=false;if(detailRun===run)button.disabled=false;}
});
get("pa-student-activation-copy").addEventListener("click",async()=>{
  const p=currentDetailPerson;if(!p||p.accountReadiness!=="verified_email_activation_pending"||!get("pa-person-detail-dialog").open)return;
  const lease=picker.scope.lease(),actor=auth.currentUser?.uid,run=detailRun,status=get("pa-student-activation-status");
  try{
    inviteLeaseCheck(lease,actor);const url=new URL("join-school.html",location.href);url.searchParams.set("mode","roster");url.searchParams.set("schoolId",lease.schoolId);
    await navigator.clipboard.writeText(url.href);inviteLeaseCheck(lease,actor);if(run===detailRun)status.textContent="Copied — share the activation link with the student.";
  }catch{if(run===detailRun)status.textContent="Copy unavailable. Use the activation page from Enrollment & Registration.";}
});
async function openPersonDetail(person){
  const run=++detailRun,dialog=get("pa-person-detail-dialog"),lease=picker.scope.lease();
  currentStaffAppointment=null;get("pa-staff-appointment-card").hidden=true;get("pa-staff-appointment-unavailable").hidden=true;
  currentDetailPerson=null;legacyPlacementReview=null;legacyIdentityCandidate=null;recoveryPreview=null;recoveryCanonicalPersonId=null;++recoverySearchRun;
  for(const id of ["pa-account-recovery-card","pa-legacy-identity-card","pa-detail-placement-card","pa-student-activation-card"])get(id).hidden=true;
  get("pa-student-activation-form").reset();get("pa-student-activation-status").textContent="";
  get("pa-person-detail-account-readiness").textContent="Checking account readiness…";
  get("pa-person-detail-enrollment-action").style.display="none";get("pa-person-detail-records-action").style.display="none";get("pa-person-detail-classes-action").hidden=true;
  get("pa-person-detail-title").textContent=person.displayName;
  get("pa-person-detail-meta").textContent="Loading school-scoped identity and academic context…";
  get("pa-person-detail-access").textContent="—";
  get("pa-person-detail-relationships").textContent="—";
  for(const id of ["pa-person-detail-invites","pa-person-detail-links","pa-person-detail-audit"])get(id).replaceChildren();
  if(!dialog.open)dialog.showModal();
  try{
    const result=await perform("get_person",{personId:person.personId});
    if(!dialog.open||run!==detailRun||!schoolReady)return;
    picker.scope.assertLease(lease);
    const p=result.person;if(result.schoolId!==lease.schoolId||p?.personId!==person.personId)throw Error("Person scope could not be verified.");currentDetailPerson=p;
    renderStaffAppointment(p,result.staffAppointment,result.membership,result.demoDraftPreparation===true);
    get("pa-person-detail-account-readiness").textContent=p.kind==="student"?accountReadinessLabel(p.accountReadiness)+". School membership does not verify Firebase password or sign-in availability.":staffOnboardingReadiness({person:p,membership:result.membership,invitations:result.invitations,schoolState:picker.scope.current?.schoolState}).message;
    const activationCard=get("pa-student-activation-card"),activationForm=get("pa-student-activation-form"),activationCopy=get("pa-student-activation-copy");
    const missing=p.kind==="student"&&p.accountReadiness==="email_review_required"&&!p.accountLinked;
    const ready=p.kind==="student"&&p.accountReadiness==="verified_email_activation_pending"&&!p.accountLinked;
    activationCard.hidden=!(missing||ready);
    activationForm.hidden=!missing;activationCopy.hidden=!ready;
    activationForm.querySelector("button").disabled=false;
    if(ready)get("pa-student-activation-status").textContent="Ready for verified-email activation. Share the link with the student; school access has not been granted.";
    const personQuery=new URLSearchParams({schoolId:lease.schoolId,personId:p.personId});
    get("pa-person-detail-title").textContent=p.displayName;
    get("pa-person-detail-meta").textContent=p.kind+" · "+p.status+" · directory revision "+p.revision+
      (p.accountLinked?" · account reference linked":" · no account reference linked");
    get("pa-person-detail-access").textContent=result.membership?
      result.membership.status+" · "+result.membership.roles.join(", "):"No school membership";
    get("pa-person-detail-relationships").textContent=String(result.relationships?.length||0);
    const classesAction=get("pa-person-detail-classes-action"),enrollmentAction=get("pa-person-detail-enrollment-action"),
      recordsAction=get("pa-person-detail-records-action");
    if(p.kind==="student"&&standardEnrollmentMode){
      classesAction.hidden=true;
      enrollmentAction.href="school-enrollment.html?"+personQuery;
      enrollmentAction.style.display="inline-flex";
      recordsAction.href="school-student-records.html?"+personQuery;
      recordsAction.style.display="inline-flex";
    }else{
      classesAction.hidden=false;classesAction.textContent=p.kind==="student"?"Enrollment relationships":"Teaching & classes";
      enrollmentAction.style.display="none";
      recordsAction.style.display=p.kind==="student"?"inline-flex":"none";
      if(p.kind==="student")recordsAction.href="school-student-records.html?"+personQuery;
    }
    const recoveryCard=get("pa-account-recovery-card");
    recoveryCard.hidden=p.kind!=="student"||p.status!=="active";
    recoveryPreview=null;recoveryCanonicalPersonId=recoveryCard.hidden?null:p.personId;
    if(!recoveryCard.hidden){
      const recoveryForm=get("pa-account-recovery-form");
      recoveryForm.reset();recoveryForm.elements.personId.value=p.personId;
      get("pa-account-recovery-search").value="";
      get("pa-account-recovery-replacement").replaceChildren(
        new Option("Search for a linked student account","")
      );
      get("pa-account-recovery-summary").textContent=p.accountLinked?
        "This student already has a linked account. Preview will show whether the previous school login will be suspended.":
        "Search for the student's newly verified duplicate account, then preview the recovery.";
      get("pa-account-recovery-confirm").disabled=true;
    }
    const legacyCard=get("pa-legacy-identity-card");
    legacyCard.hidden=p.kind!=="student"||p.status!=="active";
    legacyIdentityCandidate=null;
    if(!legacyCard.hidden){
      const legacyForm=get("pa-legacy-identity-form");
      legacyForm.reset();
      legacyForm.elements.personId.value=p.personId;
      legacyForm.elements.expectedRevision.value=String(p.revision||1);
      get("pa-legacy-identity-search").value="";
      get("pa-legacy-identity-candidates").replaceChildren();
      get("pa-legacy-identity-current").textContent=(p.legacyStudentIds||[]).length
        ?"Linked legacy IDs: "+p.legacyStudentIds.join(", ")
        :"No legacy identity is linked yet.";
      get("pa-legacy-identity-link").disabled=true;
    }
    const placementCard=get("pa-detail-placement-card");
    placementCard.hidden=p.kind!=="student"||standardEnrollmentMode;
    legacyPlacementReview=null;
    if(!placementCard.hidden){
      directoryPlacementCatalog=null;
      await loadPlacementCatalog();
      if(!dialog.open||run!==detailRun)return;
      const placementForm=get("pa-detail-placement-form");
      placementForm.reset();placementForm.elements.personId.value=p.personId;
      get("pa-detail-placement-status").textContent="";
      let reviewed;
      try{
        reviewed=await performAcademic("review_student_section_placement",{personId:p.personId});
      }catch(error){
        if(!dialog.open||run!==detailRun)return;
        reviewed={unavailable:true,person:{personId:p.personId}};
        get("pa-detail-placement-status").textContent=error?.message||"Current placement could not be checked.";
      }
      if(!dialog.open||run!==detailRun)return;
      picker.scope.assertLease(lease);
      if(reviewed?.person?.personId!==p.personId)throw Error("Placement review scope changed.");
      legacyPlacementReview=reviewed;
      renderDetailPlacementState();
      updateDetailPlacementPicker();
    }

    renderPersonInvitations(result.invitations);
    renderDetailList(get("pa-person-detail-links"),result.relationships,item=>
      detailRow(item.kind==="enrollment"?"Enrollment":"Teaching assignment",
        item.offeringId+" · "+item.status+" · revision "+item.revision),
      "No enrollment or teaching assignment records");
    renderDetailList(get("pa-person-detail-audit"),result.audit,item=>
      detailRow(item.action,(item.reason?item.reason+" · ":"")+
        (item.createdAt?new Date(item.createdAt).toLocaleString():"time unavailable")),
      "No recent person audit entries");
  }catch(error){
    if(dialog.open&&run===detailRun&&schoolReady)get("pa-person-detail-meta").textContent=error?.message||"Person details are unavailable.";
  }
}

function resetRecoveryPreview(message="Preview the account replacement before saving."){
  recoveryPreview=null;
  get("pa-account-recovery-summary").textContent=message;
  const reconcile=get("pa-account-recovery-reconcile");
  if(reconcile){reconcile.style.display="none";reconcile.removeAttribute("href");}
  get("pa-account-recovery-confirm").disabled=true;
}
get("pa-account-recovery-search")?.addEventListener("input",event=>{
  clearTimeout(recoverySearchTimer);resetRecoveryPreview();
  const query=event.currentTarget.value.trim(),select=get("pa-account-recovery-replacement");
  select.replaceChildren(new Option(query?"Searching…":"Search for a linked student account",""));
  const run=++recoverySearchRun;
  if(query.length<2)return;
  recoverySearchTimer=setTimeout(()=>{
    void perform("search_people",{query,kind:"student",status:"active"}).then(result=>{
      if(run!==recoverySearchRun||!recoveryCanonicalPersonId)return;
      const matches=(result.items||[]).filter(person=>
        person.personId!==recoveryCanonicalPersonId&&person.accountLinked);
      select.replaceChildren(new Option(matches.length?
        "Choose the newly linked student record":"No other linked student records found",""));
      for(const person of matches)
        select.add(new Option(person.displayName+
          (person.studentNumber?" · "+person.studentNumber:""),person.personId));
    }).catch(error=>{
      if(run===recoverySearchRun)resetRecoveryPreview(error?.message||"Account search failed.");
    });
  },250);
});
get("pa-account-recovery-replacement")?.addEventListener("change",()=>resetRecoveryPreview());
get("pa-account-recovery-preview")?.addEventListener("click",()=>{
  const form=get("pa-account-recovery-form"),
    personId=String(form.elements.personId.value||""),
    replacementPersonId=String(form.elements.replacementPersonId.value||"");
  if(!personId||!replacementPersonId||pendingWrite)return;
  const button=get("pa-account-recovery-preview");button.disabled=true;
  resetRecoveryPreview("Checking identity, enrollment and academic-history conflicts…");
  void perform("preview_student_account_recovery",{personId,replacementPersonId}).then(preview=>{
    if(personId!==recoveryCanonicalPersonId||
       replacementPersonId!==String(form.elements.replacementPersonId.value||""))return;
    recoveryPreview=preview;
    const lines=[
      "Keep "+preview.canonical.displayName+" as the canonical student.",
      "Move the login currently linked to "+preview.replacement.displayName+" to this student.",
      preview.previousAccountWillBeSuspended?
        "The previous school login will be suspended.":"No active previous school login needs suspension."
    ];
    if(preview.blockers?.length)lines.push("Blocked: "+preview.blockers.join(" "));
    else lines.push("No duplicate registration, enrollment, grade, submission, evidence or record-history blockers were found.");
    get("pa-account-recovery-summary").textContent=lines.join(" ");
    const reconcile=get("pa-account-recovery-reconcile"),
      enrollmentBlocked=(preview.blockers||[]).some(message=>String(message).toLowerCase().includes("active class enrollment"));
    if(reconcile){
      reconcile.style.display=enrollmentBlocked?"inline-flex":"none";
      if(enrollmentBlocked){
        reconcile.textContent=standardEnrollmentMode?"Open enrollment reconciliation":"Open duplicate placement controls";
        reconcile.href=(standardEnrollmentMode?"school-enrollment.html?personId=":"people-access.html?personId=")+
          encodeURIComponent(preview.replacement.personId);
      }else{
        reconcile.textContent="Open enrollment reconciliation";
        reconcile.removeAttribute("href");
      }
    }
    get("pa-account-recovery-confirm").disabled=Boolean(preview.blockers?.length);
  }).catch(error=>resetRecoveryPreview(error?.message||"Account recovery preview failed."))
    .finally(()=>{button.disabled=false;});
});
get("pa-account-recovery-form")?.addEventListener("submit",event=>{
  event.preventDefault();
  const form=event.currentTarget,d=new FormData(form),preview=recoveryPreview;
  if(!preview||preview.blockers?.length||pendingWrite||!form.reportValidity())return;
  const personId=String(d.get("personId")||""),
    replacementPersonId=String(d.get("replacementPersonId")||""),
    reason=String(d.get("reason")||"").trim();
  if(personId!==preview.canonical.personId||replacementPersonId!==preview.replacement.personId){
    resetRecoveryPreview("The selected account changed. Preview the recovery again.");return;
  }
  if(!confirm("Replace this student's school login with the selected verified account? The existing student identity, registration, classes and academic history remain canonical."))return;
  const button=get("pa-account-recovery-confirm");
  pendingWrite=true;button.disabled=true;
  get("pa-account-recovery-summary").textContent=
    "Recovering the login while preserving the canonical student record…";
  void perform("recover_student_account",{
    personId,replacementPersonId,reason,
    expectedCanonicalRevision:preview.expected.canonicalRevision,
    expectedReplacementRevision:preview.expected.replacementRevision,
    expectedReplacementMembershipRevision:preview.expected.replacementMembershipRevision,
    expectedCanonicalMembershipRevision:preview.expected.canonicalMembershipRevision
  }).then(async result=>{
    say(result.displayName+" now uses the replacement verified login. Existing registration and academic history were preserved.");
    ++detailRun;get("pa-person-detail-dialog").close();
    recoveryPreview=null;recoveryCanonicalPersonId=null;
    await Promise.allSettled([loadPeople(false),loadOverview(),loadMemberships()]);
  }).catch(error=>resetRecoveryPreview(error?.message||"Student account recovery failed."))
    .finally(()=>{pendingWrite=false;button.disabled=false;});
});


function renderLegacyIdentityCandidates(result){
  const host=get("pa-legacy-identity-candidates");
  host.replaceChildren();legacyIdentityCandidate=null;
  get("pa-legacy-identity-link").disabled=true;
  const candidates=result.candidates||[];
  if(!candidates.length){
    const empty=document.createElement("p");empty.className="pa-muted";
    empty.textContent="No legacy student records matched this search.";host.append(empty);return;
  }
  for(const candidate of candidates){
    const row=document.createElement("label");row.className="pa-row";
    row.style.cssText="display:flex;gap:.7rem;align-items:flex-start;cursor:pointer";
    const radio=document.createElement("input");radio.type="checkbox";radio.name="legacyStudentCandidate";
    radio.value=candidate.legacyStudentId;
    const conflicts=(candidate.linkedPersonIds||[]).filter(id=>id!==result.person.personId);
    radio.disabled=Boolean(conflicts.length)||candidate.alreadyLinkedHere;
    const body=document.createElement("div"),title=document.createElement("strong"),meta=document.createElement("p"),
      evidence=document.createElement("p");
    title.textContent=candidate.displayName+" · "+candidate.legacyStudentId;
    meta.className="pa-muted";meta.textContent=[
      candidate.email||"no email",candidate.section||"no section",
      candidate.studentNumber?"student # "+candidate.studentNumber:null,
      candidate.status||"active"
    ].filter(Boolean).join(" · ");
    evidence.className="pa-muted";
    if(candidate.alreadyLinkedHere)evidence.textContent="Already linked to this canonical student.";
    else if(conflicts.length)evidence.textContent="Blocked: already linked to another canonical person.";
    else{
      const matches=[];
      if(candidate.nameMatchesCanonical)matches.push("name matches");
      if(candidate.studentNumberMatchesCanonical)matches.push("student number matches");
      if(candidate.exactMatch)matches.push("exact search match");
      evidence.textContent=matches.length?"Evidence: "+matches.join(", ")+".":"Review carefully: no strong automatic identity match.";
    }
    radio.addEventListener("change",()=>{
      const selected=new Map((legacyIdentityCandidate||[]).map(item=>[item.legacyStudentId,item]));
      if(radio.checked)selected.set(candidate.legacyStudentId,candidate);else selected.delete(candidate.legacyStudentId);
      legacyIdentityCandidate=[...selected.values()];
      get("pa-legacy-identity-link").disabled=!legacyIdentityCandidate.length;
    });
    body.append(title,meta,evidence);row.append(radio,body);host.append(row);
  }
}
get("pa-legacy-identity-find")?.addEventListener("click",()=>{
  if(pendingWrite||!currentDetailPerson)return;
  const form=get("pa-legacy-identity-form"),query=get("pa-legacy-identity-search").value.trim(),
    button=get("pa-legacy-identity-find");
  if(query.length<2){get("pa-legacy-identity-current").textContent="Enter at least 2 characters to search the historical directory.";return;}
  button.disabled=true;legacyIdentityCandidate=null;get("pa-legacy-identity-link").disabled=true;
  get("pa-legacy-identity-current").textContent="Searching the historical student directory…";
  void perform("search_legacy_student_candidates",{personId:String(form.elements.personId.value||""),query})
    .then(result=>{
      if(!get("pa-person-detail-dialog").open)return;
      form.elements.expectedRevision.value=String(result.person.revision||1);
      get("pa-legacy-identity-current").textContent=(result.person.legacyStudentIds||[]).length
        ?"Linked legacy IDs: "+result.person.legacyStudentIds.join(", ")
        :"No legacy identity is linked yet.";
      renderLegacyIdentityCandidates(result);
    })
    .catch(error=>{
      get("pa-legacy-identity-candidates").replaceChildren();
      get("pa-legacy-identity-current").textContent=error?.message||"Historical identity search failed.";
    }).finally(()=>{button.disabled=false;});
});
get("pa-legacy-identity-form")?.addEventListener("submit",event=>{
  event.preventDefault();
  if(pendingWrite||!legacyIdentityCandidate?.length||!event.currentTarget.reportValidity())return;
  const form=event.currentTarget,d=new FormData(form),
    personId=String(d.get("personId")||""),
    expectedRevision=Number(d.get("expectedRevision")),
    reason=String(d.get("reason")||"").trim(),
    candidates=legacyIdentityCandidate,button=get("pa-legacy-identity-link");
  if(!confirm("Link reviewed legacy student record(s) "+candidates.map(candidate=>candidate.legacyStudentId).join(", ")+" to "+(currentDetailPerson?.displayName||"this student")+"? This only establishes identity continuity; it does not rewrite enrollment, grades, submissions or Studio work."))return;
  pendingWrite=true;button.disabled=true;
  get("pa-legacy-identity-current").textContent="Linking the reviewed historical identity and rebuilding compatibility access…";
  void perform("link_legacy_student_identity",{
    personId,legacyStudentIds:candidates.map(candidate=>candidate.legacyStudentId),expectedRevision,reason
  }).then(async result=>{
    say((result.legacyStudentIds||[result.legacyStudentId]).length+" historical identities linked. Existing compatibility access was preserved.");
    legacyIdentityCandidate=null;
    await Promise.allSettled([loadPeople(false),loadOverview()]);
    if(get("pa-person-detail-dialog").open&&currentDetailPerson)
      await openPersonDetail({...currentDetailPerson,personId});
  }).catch(error=>{
    get("pa-legacy-identity-current").textContent=error?.message||"Legacy identity reconciliation failed.";
  }).finally(()=>{pendingWrite=false;button.disabled=false;});
});

let directoryPlacementCatalog=null;
async function loadPlacementCatalog(){
  if(directoryPlacementCatalog)return directoryPlacementCatalog;
  const lease=picker.scope.lease();
  const kinds=["academic_years","terms","sections"];
  const [years,terms,sections,offers]=await Promise.all([
    ...kinds.map(kind=>performAcademic("list_catalog",{kind})),
    performAcademic("planning_options")
  ]);
  picker.scope.assertLease(lease);
  directoryPlacementCatalog={
    years:(years.items||[]).filter(r=>r.status==="active"),
    terms:(terms.items||[]).filter(r=>r.status==="active"),
    sections:(sections.items||[]).filter(r=>r.status==="active"),
    offerings:(offers.offerings||[]).filter(r=>r.status==="active")
  };
  return directoryPlacementCatalog;
}
function reviewedMove(yearId,termId){
  const catalog=directoryPlacementCatalog,review=legacyPlacementReview;
  if(!catalog||!review||review.unavailable||review.activeRegistrations?.length)return null;
  const active=(review.activeLegacyEnrollments||[]).filter(row=>row.yearId===yearId&&row.termId===termId);
  if(!active.length)return null;
  const byId=new Map(catalog.offerings.map(row=>[row.offeringId,row]));
  if(active.some(row=>!byId.has(row.offeringId)||row.registrationId||byId.get(row.offeringId).sectionId!==row.sectionId))return null;
  const source=active.filter(row=>byId.get(row.offeringId).rosterMode!=="selective");
  const sectionIds=new Set(source.map(row=>row.sectionId));
  if(!source.length||sectionIds.size!==1)return null;
  const sourceSection=catalog.sections.find(row=>row.id===source[0].sectionId);
  if(!sourceSection?.gradeLevel)return null;
  return {source,sourceSection};
}
function renderDetailPlacementState(){
  const box=get("pa-detail-current-placement"),summary=get("pa-detail-current-placement-summary"),
    endButton=get("pa-detail-placement-end"),endReason=get("pa-detail-placement-end-reason"),
    form=get("pa-detail-placement-form");
  if(!box||!form)return;
  const official=legacyPlacementReview?.activeRegistrations||[],
    legacy=legacyPlacementReview?.activeLegacyEnrollments||[];
  if(legacyPlacementReview?.unavailable){
    box.hidden=false;summary.textContent="Current placement could not be verified. Placement changes are disabled until the record is refreshed.";
    endButton.hidden=true;endReason.parentElement.hidden=true;form.hidden=true;return;
  }
  if(official.length){
    const current=official[0],section=directoryPlacementCatalog?.sections?.find(row=>row.id===current.sectionId)?.name||current.sectionId||"assigned section";
    box.hidden=false;summary.textContent="Official registration active · "+section+". Use Enrollment & Registration for lifecycle changes.";
    endButton.hidden=true;endReason.parentElement.hidden=true;
    form.hidden=true;return;
  }
  form.hidden=false;
  if(!legacy.length){
    box.hidden=true;endButton.hidden=false;endReason.parentElement.hidden=false;endReason.value="";
    return;
  }
  const sectionIds=[...new Set(legacy.map(row=>row.sectionId).filter(Boolean))],
    sectionNames=sectionIds.map(id=>directoryPlacementCatalog?.sections?.find(row=>row.id===id)?.name||id),
    registrationLinked=legacy.some(row=>Boolean(row.registrationId));
  box.hidden=false;
  summary.textContent=legacy.length+" active pre-canonical class enrollment"+(legacy.length===1?"":"s")+
    (sectionNames.length?" · "+sectionNames.join(", "):"")+
    (registrationLinked?" · linked registration history requires registrar review":"");
  endButton.hidden=true;endReason.parentElement.hidden=true;
  get("pa-detail-placement-preview").textContent=registrationLinked
    ?"This placement is linked to registration history. Open Enrollment & Registration instead of changing it here."
    :"Choose the current academic period and a different section to move the student.";
  const periods=new Map(legacy.filter(row=>row.yearId&&row.termId).map(row=>[row.yearId+"|"+row.termId,row]));
  if(periods.size===1){const row=[...periods.values()][0];form.elements.yearId.value=row.yearId;form.elements.termId.value=row.termId;}
}
function updateDetailPlacementPicker(stage="year"){
  const catalog=directoryPlacementCatalog,form=get("pa-detail-placement-form");
  if(!catalog)return;
  const select=(control,rows,label)=>{
    const previous=control.value;control.replaceChildren(new Option(label,""));
    for(const row of rows)control.add(new Option(row.name,row.id));
    if(rows.some(row=>row.id===previous))control.value=previous;
  };
  const legacy=legacyPlacementReview?.activeLegacyEnrollments||[],moving=legacy.length>0;
  const official=Boolean(legacyPlacementReview?.activeRegistrations?.length);
  if(stage==="year"){
    select(form.elements.yearId,catalog.years.filter(row=>!moving||legacy.some(item=>item.yearId===row.id)),"Choose academic year");
    if(moving&&form.elements.yearId.options.length===2)form.elements.yearId.selectedIndex=1;
  }
  if(stage!=="section"){
    select(form.elements.termId,catalog.terms.filter(row=>row.yearId===form.elements.yearId.value&&(!moving||legacy.some(item=>item.yearId===row.yearId&&item.termId===row.id))),"Choose academic period");
    if(moving&&form.elements.termId.options.length===2)form.elements.termId.selectedIndex=1;
    const term=catalog.terms.find(row=>row.id===form.elements.termId.value),review=reviewedMove(form.elements.yearId.value,form.elements.termId.value);
    select(form.elements.sectionId,catalog.sections.filter(row=>term&&row.programId===term.programId&&(!moving||review&&row.id!==review.sourceSection.id&&String(row.gradeLevel)===String(review.sourceSection.gradeLevel))),"Choose section");
  }
  const {yearId,termId,sectionId}=form.elements,review=reviewedMove(yearId.value,termId.value);
  const offerings=catalog.offerings.filter(row=>row.yearId===yearId.value&&row.termId===termId.value&&row.sectionId===sectionId.value&&(!moving||row.rosterMode!=="selective"));
  const unavailable=!legacyPlacementReview||Boolean(legacyPlacementReview.unavailable)||official;
  const ready=!unavailable&&Boolean(offerings.length)&&(!moving||Boolean(review));
  const reasonWrap=get("pa-detail-placement-reason-wrap"),reason=form.elements.moveReason;
  reasonWrap.hidden=!moving;reason.required=moving;reason.disabled=!moving;
  get("pa-detail-placement-preview").textContent=unavailable?"Current placement could not be verified or is official. Review before changing placement.":
    moving&&!review?"Choose a reviewed period with one unambiguous automatic section placement.":
    offerings.length?(moving?review.source.length+" old class enrollment(s) will end only if all "+offerings.length+" destination classes are assigned. Selective classes and history are preserved.":offerings.length+" active subject offering(s) will be added."):
    "Choose a section with active subjects in the selected academic year and period.";
  const button=form.querySelector('button[type="submit"]');button.textContent=moving?"Move to section":"Assign section";button.disabled=!ready;
}
get("pa-detail-placement-end")?.addEventListener("click",()=>{
  if(pendingWrite||!legacyPlacementReview?.person?.personId)return;
  const legacy=legacyPlacementReview.activeLegacyEnrollments||[],
    reason=String(get("pa-detail-placement-end-reason")?.value||"").trim();
  if(!legacy.length)return;
  if(reason.length<12){
    get("pa-detail-placement-status").textContent="Enter a placement change reason of at least 12 characters.";return;
  }
  if(legacy.some(row=>Boolean(row.registrationId))){
    get("pa-detail-placement-status").textContent="This placement is linked to registration history. Use Enrollment & Registration instead.";return;
  }
  if(!confirm("End this student's current pre-canonical section placement? Enrollment history will be preserved."))return;
  const button=get("pa-detail-placement-end"),personId=legacyPlacementReview.person.personId;
  pendingWrite=true;button.disabled=true;
  get("pa-detail-placement-status").textContent="Ending current placement while preserving enrollment history…";
  void performAcademic("end_student_section_placement",{
    personId,reason,
    enrollments:legacy.map(row=>({enrollmentId:row.enrollmentId,expectedRevision:Number(row.expectedRevision)||1}))
  }).then(async result=>{
    get("pa-detail-placement-status").textContent="Ended · "+result.courseCount+" legacy class enrollment"+
      (result.courseCount===1?"":"s")+" preserved in history. You can now assign a new section or continue account recovery.";
    legacyPlacementReview=await performAcademic("review_student_section_placement",{personId});
    renderDetailPlacementState();updateDetailPlacementPicker();
    await Promise.allSettled([loadOverview(),loadPeople(false)]);
  }).catch(error=>{
    get("pa-detail-placement-status").textContent=error?.message||"The current placement was not ended.";
  }).finally(()=>{pendingWrite=false;button.disabled=false;});
});
get("pa-detail-placement-form")?.elements.yearId.addEventListener("change",()=>updateDetailPlacementPicker("term"));
get("pa-detail-placement-form")?.elements.termId.addEventListener("change",()=>updateDetailPlacementPicker("term"));
get("pa-detail-placement-form")?.elements.sectionId.addEventListener("change",()=>updateDetailPlacementPicker("section"));
get("pa-detail-placement-form")?.addEventListener("submit",event=>{
  event.preventDefault();
  const form=event.currentTarget,d=new FormData(form);
  const data={...Object.fromEntries(["personId","yearId","termId","sectionId"].map(name=>[name,String(d.get(name)||"").trim()])),reason:"Official section placement assigned"};
  if(!form.reportValidity()||pendingWrite||!legacyPlacementReview||legacyPlacementReview.unavailable||legacyPlacementReview.activeRegistrations?.length||legacyPlacementReview.person?.personId!==data.personId||currentDetailPerson?.personId!==data.personId)return;
  const moving=Boolean(legacyPlacementReview?.activeLegacyEnrollments?.length),review=reviewedMove(data.yearId,data.termId);
  if(moving){
    if(!review||review.sourceSection.id===data.sectionId)return;
    data.sourceSectionId=review.sourceSection.id;data.enrollments=review.source.map(row=>({enrollmentId:row.enrollmentId,expectedRevision:row.expectedRevision}));
    data.targetOfferingIds=directoryPlacementCatalog.offerings.filter(row=>row.yearId===data.yearId&&row.termId===data.termId&&row.sectionId===data.sectionId&&row.rosterMode!=="selective").map(row=>row.offeringId);
    data.reason=String(d.get("moveReason")||"").trim();if(data.reason.length<12||!data.targetOfferingIds.length)return;
  }
  if(!confirm(moving?"Move the student and update the reviewed class enrollments together? Prior academic history is retained.":"Assign this existing student to the selected section and enroll the matching active subjects?"))return;
  const button=form.querySelector('button[type="submit"]');
  pendingWrite=true;button.disabled=true;
  get("pa-detail-placement-status").textContent="Saving section and subject enrollments…";
  void performAcademic(moving?"move_student_section_placement":"enroll_student_section",data).then(async result=>{
    say(moving?"Moved · "+result.ended+" old class enrollments ended; "+result.created+" destination classes added.":"Saved · "+result.created+" subjects added; "+result.alreadyActive+" already enrolled.");
    ++detailRun;
    get("pa-person-detail-dialog").close();
    await Promise.allSettled([loadPeople(false),loadOverview()]);
    directoryPlacementCatalog=null;
  }).catch(error=>{
    get("pa-detail-placement-status").textContent=(error?.message||"Section assignment failed.")+" Reopen the student to verify the latest placement before retrying.";
    legacyPlacementReview={unavailable:true};
  }).finally(()=>{pendingWrite=false;updateDetailPlacementPicker("section");});
});
get("pa-invitation-lifecycle-cancel").addEventListener("click",()=>{
  if(pendingWrite)return;invitationChange=null;get("pa-invitation-lifecycle-dialog").close();
});
get("pa-invitation-lifecycle-dialog").addEventListener("cancel",event=>{
  if(pendingWrite)event.preventDefault();else invitationChange=null;
});
get("pa-invitation-lifecycle-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(pendingWrite||!invitationChange||!event.currentTarget.reportValidity())return;
  const form=event.currentTarget,change=invitationChange,
    reason=String(new FormData(form).get("reason")||"").trim(),
    button=get("pa-invitation-lifecycle-confirm");
  pendingWrite=true;button.disabled=true;say("Revoking school invitation…");
  void perform("revoke_invitation",{
    invitationId:change.invitation.invitationId,
    expectedRevision:Number(change.invitation.revision)||1,reason
  }).then(async()=>{
    invitationChange=null;get("pa-invitation-lifecycle-dialog").close();
    say("Invitation revoked. The record and audit history were preserved.");
    if(change.person&&get("pa-person-detail-dialog").open)
      await openPersonDetail(change.person);
    await Promise.allSettled([loadOverview(),loadInvitePeople()]);
  }).catch(error=>say(error?.message||"The invitation was not revoked."))
    .finally(()=>{pendingWrite=false;button.disabled=false;});
});
get("pa-person-detail-close").addEventListener("click",()=>{
  recoveryPreview=null;recoveryCanonicalPersonId=null;legacyIdentityCandidate=null;clearTimeout(recoverySearchTimer);
  get("pa-person-detail-dialog").close();
});

function directoryFilters(){
  const values=new FormData(get("pa-person-search"));
  return {
    query:String(values.get("query")||"").trim(),
    kind:String(values.get("kind")||"all"),
    status:String(values.get("status")||"all")
  };
}
function directoryFilterActive(filters){
  return Boolean(filters.query)||filters.kind!=="all"||filters.status!=="all";
}
async function loadPeople(append) {
  if(!schoolReady)return;
  if(loadingPeople){if(!append){peopleReloadQueued=true;++peopleRun;}return;}
  loadingPeople=true;const run=++peopleRun,button=get("pa-more"),note=get("pa-person-filter-note");
  button.disabled=true;
  try {
    const filters=directoryFilters(),filtered=directoryFilterActive(filters);
    const response=filtered?
      await perform("search_people",filters):
      await perform("list_people",append&&after?{after}:undefined);
    if(run!==peopleRun||!schoolReady)return;
    if(!append||filtered)list.replaceChildren();
    for(const person of response.items||[]){
      const row=document.createElement("div");row.className="pa-row";row.setAttribute("role","listitem");
      const identity=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("div");
      name.textContent=person.displayName;meta.className="pa-muted";
      meta.textContent=person.kind+" · "+person.status+" · "+(person.accountLinked?"Account linked":"Account not linked");
      identity.append(name,meta);row.append(identity);
      const actions=document.createElement("div");actions.style.cssText="display:flex;gap:.4rem;flex-wrap:wrap";
      const view=document.createElement("button");view.type="button";view.className="pa-action";view.style.background="#0f766e";view.textContent="View details";
      view.addEventListener("click",()=>void openPersonDetail(person));
      actions.append(view);
      if(person.status==="active"){
        const edit=document.createElement("button");edit.type="button";edit.className="pa-action";edit.textContent="Edit";
        edit.addEventListener("click",()=>void editPersonProfile(person));
        actions.append(edit);
      }
      if(["active","archived"].includes(person.status)){
        const lifecycle=document.createElement("button");lifecycle.type="button";lifecycle.className="pa-action";
        lifecycle.style.background=person.status==="active"?"#9a3412":"#166534";
        lifecycle.textContent=person.status==="active"?"Archive":"Restore";
        lifecycle.addEventListener("click",()=>openPersonDialog(person,person.status==="active"?"archive":"restore"));
        actions.append(lifecycle);
      }
      row.append(actions);list.append(row);
    }
    if(!list.children.length){
      const empty=document.createElement("p");empty.className="pa-muted";
      empty.textContent=filtered?"No school people match these filters.":
        "No people records yet. Verify migration before importing historical rosters.";
      list.append(empty);
    }
    if(filtered){
      after=null;button.hidden=true;
      note.hidden=!response.truncated;
      note.textContent=response.truncated?
        "Showing the first 50 matches. Narrow the search or filters to refine the result.":"";
    }else{
      after=response.nextCursor;button.hidden=!after;note.hidden=true;note.textContent="";
    }
  }catch(error){if(run===peopleRun&&schoolReady)say(error.message||"Could not load this school directory.");}
  finally{loadingPeople=false;button.disabled=false;if(peopleReloadQueued){peopleReloadQueued=false;void loadPeople(false);}}
}
get("pa-more").addEventListener("click",()=>void loadPeople(true));
get("pa-export-people").addEventListener("click",()=>{
  if(pendingWrite)return;
  void (async()=>{
    const button=get("pa-export-people");button.disabled=true;
    say("Preparing a school-scoped directory export…");
    try{
      const result=await perform("export_people");
      const quote=value=>'"'+String(value??"").replaceAll('"','""')+'"';
      const lines=[["personId","displayName","kind","recordStatus","accountLinked","membershipStatus","roles","revision"]
        .map(quote).join(",")];
      for(const row of result.rows||[])lines.push([
        row.personId,row.displayName,row.kind,row.status,row.accountLinked?"yes":"no",
        row.membershipStatus,(row.roles||[]).join("|"),row.revision
      ].map(quote).join(","));
      const blob=new Blob([lines.join("\r\n")+"\r\n"],{type:"text/csv;charset=utf-8"});
      const url=URL.createObjectURL(blob),link=document.createElement("a");
      link.href=url;
      link.download="adminerva-"+picker.scope.current.schoolId+"-people-"+new Date(result.generatedAt||Date.now()).toISOString().slice(0,10)+".csv";
      document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);
      say("Directory export prepared from the active verified school only.");
    }catch(error){say(error?.message||"Directory export could not be prepared.");}
    finally{button.disabled=false;}
  })();
});

get("pa-person-search").addEventListener("input",()=>{
  clearTimeout(peopleSearchTimer);
  peopleSearchTimer=setTimeout(()=>{after=null;void loadPeople(false);},250);
});
get("pa-person-search").addEventListener("change",()=>{after=null;void loadPeople(false);});
async function submitForm(form,action,details,{provisionName=""}={}) {
  if(pendingWrite)return null;
  const button=form.querySelector('button[type="submit"]'),lease=picker.scope.lease(),actorUid=auth.currentUser?.uid;
  pendingWrite=true;button.disabled=true;say("Saving within your verified school…");
  try {
    const result=await perform(action,details);
    form.reset();
    if(action==="invite"){form.elements.role.value=details.role;updateProvisionOption();updateInviteProfile();}
    say(action==="invite"?(result.personCreated?"Staff profile and invitation saved.":"Invitation saved or reused.")+" Email delivery is not yet confirmed.":
      action==="suspend_access"?"School access suspended. Historical academic records were preserved.":
      action==="restore_access"?"School access restored after identity revalidation. Historical records were unchanged.":
      action==="update_person"?"School person record updated.":
      action==="archive_person"?"School person archived without deleting academic history.":
      action==="restore_person"?"School person restored. Access and class assignments remain separately controlled.":
      "Person created. No account or enrollment was created.");
    if(action==="invite"&&result.invitationId){
      const host=get("pa-invitation-result");
      host.replaceChildren();
      const title=document.createElement("p"),draft=inviteSchoolState!=="active"&&inviteSchoolState!=="pilot";
      title.textContent=result.personCreated?"Staff profile and invitation created together.":"Invitation ready — existing profile preserved.";
      title.textContent+=" Share it with the exact invited email. No membership has been granted.";
      if(draft)title.textContent+=" Draft school: prepare account setup now, but do not attempt school invitation acceptance until access is authorized.";
      const link=document.createElement("a");
      const url=new URL("join-school.html",location.href);
      url.searchParams.set("schoolId",picker.scope.current.schoolId);
      url.searchParams.set("invitationId",result.invitationId);
      link.href=url.href;link.textContent=url.href;link.style.cssText="overflow-wrap:anywhere;color:#1d4ed8;text-decoration:underline";
      const hint=document.createElement("p");hint.className="pa-muted";
      hint.textContent="The invited person's verified email must match. This link is not a public school signup.";
      host.append(title);
      const share=document.createElement("a"),schoolName=picker.scope.current?.name||lease.schoolId;
      const subject="Your Adminerva invitation — "+schoolName;
      const body="You have been invited to "+schoolName+" as "+details.role+".\n\n"+
        (draft?"This school is still preparing access. Keep this invitation for when access is ready.\n\n":"Sign in with the invited email address, then accept the invitation to access your school.\n\n")+url.href;
      share.href="mailto:"+encodeURIComponent(details.email)+"?subject="+encodeURIComponent(subject)+"&body="+encodeURIComponent(body);
      share.className="pa-action";share.textContent="Open invitation email draft";
      const copy=document.createElement("button");copy.type="button";copy.className="pa-action";copy.textContent="Copy invitation link";
      copy.addEventListener("click",async()=>{try{picker.scope.assertLease(lease);await navigator.clipboard.writeText(url.href);picker.scope.assertLease(lease);copy.textContent="Copied";}catch{copy.textContent="Copy unavailable — use invitation link";}});
      const shareRow=document.createElement("div");shareRow.style.cssText="display:flex;gap:.5rem;flex-wrap:wrap;margin:.65rem 0";shareRow.append(share,copy);host.append(shareRow);
      const delivery=document.createElement("p");delivery.className="pa-muted";delivery.textContent="Adminerva has saved the invitation. Automatic invitation email delivery is not configured; open the draft and send it from your email app.";host.append(delivery);
      const fallback=document.createElement("details"),summary=document.createElement("summary");
      summary.textContent="Invitation link";fallback.append(summary,link,hint);host.append(fallback);
      if(provisionName){
        const progress=document.createElement("p");host.append(progress);
        let created=false;
        try{
          picker.scope.assertLease(lease);
          if(auth.currentUser?.uid!==actorUid||picker.scope.current?.platformOverride!==true||assistMode()!=="assist"||!["teacher","registrar"].includes(details.role))throw Error("Authority changed");
          progress.textContent="Checking the invited email…";
          let existingLogin=null;
          try{existingLogin=(await platformUserApi({action:"lookup",query:details.email})).data?.account;
            if(!existingLogin?.uid||existingLogin.email?.toLowerCase()!==details.email.toLowerCase())throw Error("Account lookup not confirmed");
          }catch(error){if(!isMissingStaffLogin(error))throw error;}
          picker.scope.assertLease(lease);
          if(auth.currentUser?.uid!==actorUid)throw Error("Account context changed");
          if(existingLogin){
            progress.textContent=existingLogin.disabled?"Invitation saved; the existing login is disabled and needs account recovery.":existingLogin.emailVerified?"Invitation saved; existing verified login retained. No password reset needed.":"Invitation saved; existing login retained. The recipient needs to verify their email.";
          }else{
          progress.textContent="Preparing the missing login…";
          const result=(await platformUserApi({action:"create",email:details.email,displayName:provisionName,reason:"Prepare explicitly invited "+details.role+" login for school "+lease.schoolId+"."})).data;
          created=true;picker.scope.assertLease(lease);
          if(auth.currentUser?.uid!==actorUid||result.account?.email?.toLowerCase()!==details.email.toLowerCase())throw Error("Account context changed");
          await sendPasswordResetEmail(auth,result.account.email);
          picker.scope.assertLease(lease);
          progress.textContent="Login created; Firebase accepted the password setup email request. The recipient must set a password and verify the mailbox. "+(draft?"School invitation acceptance is not available in this draft.":"Then confirm the school invitation.")+" Delivery is not independently confirmed.";
          }
        }catch(error){
          progress.textContent=created?"Login created, but setup email was not confirmed. Do not recreate the account; use Forgot password with the exact email.":"Invitation saved. Login setup could not be confirmed. Check this exact email before retrying. No existing password was reset.";
        }
      }
    }
    const personWrite=result.personCreated===true||["create_person","update_person","archive_person","restore_person"].includes(action);
    const refreshes=await Promise.allSettled(personWrite
      ?[loadPeople(false),loadOverview(),loadAcademics(),loadInvitePeople(),loadMemberships()]
      :[loadOverview(),...(["activate_linked_staff","suspend_access","restore_access"].includes(action)?[loadAcademics(),loadMemberships()]:[])]);
    if(refreshes.some(item=>item.status==="rejected"))say("Change saved successfully. Some school data could not refresh; reopen the affected tab or refresh the page.");
    return result;
  }catch(error){say(error.message||"This change was not saved.");return null;}
  finally{pendingWrite=false;button.disabled=false;}
}
get("pa-add-person").addEventListener("submit",event=>{
  event.preventDefault();const values=new FormData(event.currentTarget);
  const kind=String(values.get("kind")||"");
  void submitForm(event.currentTarget,"create_person",{person:{
    displayName:String(values.get("displayName")||""),kind
  }}).then(result=>{
    if(result&&kind==="student")
      say("Student directory record created. Next: use Invitations if this learner needs to sign in, then Classes to enroll the student.");
  });
});
get("pa-create-invite").addEventListener("submit",event=>{
  event.preventDefault();const values=new FormData(event.currentTarget);
  const form=event.currentTarget,provision=get("pa-invite-provision");
  if(!schoolReady||pendingWrite||!form.reportValidity())return;
  const role=String(values.get("role")||""),staff=["teacher","registrar"].includes(role),personId=String(values.get("personId")||"");
  const createStaff=staff&&personId==="__new_staff__",option=form.elements.personId.selectedOptions[0];
  const displayName=createStaff?String(values.get("displayName")||"").trim():option?.textContent.trim()||"";
  const provisionName=provision.checked&&!provision.disabled?displayName:"";
  const details={email:String(values.get("email")||"").trim().toLowerCase(),role,
    ...(createStaff?{createStaffProfile:true,displayName}:{personId}),
    ...(staff?{unifiedStaff:true,...(!createStaff?{expectedPersonRevision:Number(option?.dataset.revision)}:{})}:{})};
  void submitForm(form,"invite",details,{provisionName}).then(result=>{if(result)void Promise.allSettled([loadInvitePeople(),loadOnboardingInvitations(false)]);});
});
try{
  await picker.load();
  if(!auth.currentUser){
    say("Sign in to use the school directory.");
    const link=document.createElement("a");link.href="login.html";link.textContent="Go to sign in";
    status.append(" ",link);
  }
}catch(error){say(error.message||"Unable to check your school membership.");}
