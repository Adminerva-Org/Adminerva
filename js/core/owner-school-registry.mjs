import {platformWorkspaceAdmitted,platformScopedRequest} from "./platform-operations-attention.mjs?v=20261225-resilience1";
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {normalizeDemoStudentBatch,prepareDemoStudentBatch,stageDemoStudentBatch} from "./demo-student-batch.mjs?v=20261227-stage";
import {stageDemoStaffSelection,DEMO_STAFF_STAGE_LIMIT,demoStaffBlockerLabels} from "./demo-staff-stage.mjs?v=20261229-outcomes";
import {sendPasswordResetEmail,onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const functions=getFunctions(app,"asia-southeast1");
const schoolsCallable=httpsCallable(functions,"platformSchools");
const usersCallable=httpsCallable(functions,"platformUsers");
const readinessCallable=httpsCallable(functions,"schoolCutoverReadiness");
const byId=id=>document.getElementById(id);
const status=byId("owner-status"),workspace=byId("owner-content"),
  schoolList=byId("owner-schools"),actions=byId("owner-actions");
let selected=null,schools=[],governanceRoles=[],schoolGovernanceAssignments=[],governanceRoleEdit=null,
  governanceLifecycleChange=null,schoolAdmins=[],busy=false,latestReadiness=null,latestCutoverPackage=null,
  onboardingSchoolId="",selectionEpoch=0;
let workspaceOwner="",workspaceEpoch=0,registryReady=false,registryLoading=false;
const admitted=()=>Boolean(auth.currentUser?.emailVerified&&auth.currentUser.uid===workspaceOwner&&platformWorkspaceAdmitted(byId("adminerva-nav")?.dataset,workspaceOwner));
const currentWorkspace=turn=>turn===workspaceEpoch&&admitted();
const scopedCall=(call,fields)=>platformScopedRequest(call,fields,{capture:()=>workspaceEpoch,isCurrent:currentWorkspace,onDenied:()=>{workspaceOwner="";clearRegistry();say("Backend access denied. School registry data cleared; verify Platform Administrator access before continuing.");}});
const api=fields=>scopedCall(schoolsCallable,fields),usersApi=fields=>scopedCall(usersCallable,fields),readinessApi=fields=>scopedCall(readinessCallable,fields);
const say=text=>status.textContent=text;
function scopedForms(){return [...actions.querySelectorAll("form")].filter(form=>form.id!=="owner-governance-create");}
function setFormReady(form,ready){
  if(!form)return;
  form.dataset.scopeReady=String(ready);
  for(const field of form.elements)field.disabled=busy||!ready||!registryReady||!admitted();
}
function resetSchoolForms(){
  for(const form of scopedForms()){
    form.reset();
    form.dataset.schoolId=selected?.schoolId||"";
    form.dataset.selectionEpoch=String(selectionEpoch);
    setFormReady(form,!["owner-cutover-decisions","owner-governance-assign","owner-activate-standard","owner-resume"].includes(form.id));
  }
  byId("owner-governance-role-select")?.replaceChildren();
}
async function execute(action,details={}){
  return (await api({action,...details})).data;
}
async function resolveAccountUid(value,{allowDisabled=false}={}){
  const turn=workspaceEpoch,schoolTurn=selectionEpoch;
  if(!currentWorkspace(turn)||!registryReady)throw Error("Reload the verified school registry first.");
  const identity=String(value||"").trim();
  if(!identity)throw new Error("Enter the administrator email or account UID.");
  if(!identity.includes("@"))return identity;
  const result=(await usersApi({action:"lookup",query:identity})).data;
  if(!currentWorkspace(turn)||schoolTurn!==selectionEpoch)throw Error("School selection or workspace changed. Review the account again.");
  const account=result?.account;
  if(!account?.uid)throw new Error("The account could not be resolved.");
  if(account.disabled&&!allowDisabled)
    throw new Error("This Firebase account is disabled. Re-enable the account before granting or restoring school access.");
  return account.uid;
}
function isLegacyProvisioning(school=selected){
  if(!school)return false;
  return school.provisioningMode==="legacy_migration"||
    (school.provisioningMode!=="standard"&&(school.compatibilityMode||"legacy_allowed")==="legacy_allowed");
}
function updateCutoverAvailability(){
  const button=byId("owner-cutover")?.querySelector('button[type="submit"]');
  if(!button||!selected)return;
  const packageReady=selected.schoolId!=="mcs-manila"||
    (latestCutoverPackage?.recorded===true&&latestCutoverPackage?.ready===true&&latestCutoverPackage?.fresh===true);
  button.disabled=busy||!admitted()||!registryReady||!(latestReadiness?.ready===true&&packageReady);
}
function choose(id,afterWrite=false){
  if(!admitted()||!registryReady||busy&&!afterWrite)return;
  ++selectionEpoch;
  selected=schools.find(s=>s.schoolId===id)||null;
  resetSchoolForms();
  for(const button of schoolList.querySelectorAll("button"))
    button.setAttribute("aria-pressed",String(button.dataset.schoolId===id));
  actions.hidden=!selected;
  byId("owner-open-selected").hidden=!selected;
  if(!selected)return;
  byId("owner-state-summary").textContent=selected.state||"Unknown";
  byId("owner-admin-summary").textContent="Checking…";
  byId("owner-setup-summary").textContent=selected.state==="archived"?"Archived":"Checking…";

  const legacy=isLegacyProvisioning(selected);
  byId("owner-current").textContent=selected.displayName;
  byId("owner-current-status").textContent=selected.schoolId+" · "+selected.state+" · "+
    (selected.tenantPurpose==="demo"?"demonstration tenant":legacy?"legacy pilot / migration":"standard school setup")+" · revision "+selected.revision;

  const lifecycle=byId("owner-pilot-command"),
    lifecycleLabel=lifecycle?.querySelector("p"),lifecycleHeading=lifecycle?.querySelector("h3"),
    summary=byId("owner-pilot-summary"),jump=byId("owner-pilot-jump");
  if(lifecycleLabel)lifecycleLabel.textContent=legacy?"Legacy school lifecycle":"School lifecycle";
  if(lifecycleHeading)lifecycleHeading.textContent=legacy?"Pilot / migration state":"School setup & activation";

  if(legacy){
    if(summary){
      if(selected.state==="draft")summary.textContent="Draft legacy tenant · Review migration readiness before starting the controlled pilot.";
      else if(selected.state==="pilot")summary.textContent="Legacy pilot active · Continue Quarter 3 work here; legacy compatibility remains available.";
      else if(selected.state==="active")summary.textContent="Legacy institution active · Review migration/cutover controls before changing compatibility.";
      else summary.textContent=selected.state+" · Review the historical institution lifecycle.";
    }
    if(jump){
      jump.textContent=selected.state==="draft"?"Review legacy pilot setup":
        selected.state==="pilot"?"Review legacy pilot":"Review legacy institution controls";
      jump.hidden=selected.state==="archived";
    }
  }else{
    if(summary){
      if(selected.tenantPurpose==="demo")summary.textContent="Demo · Draft-only setup. Controlled access remains blocked pending verified isolation safeguards.";
      else if(selected.state==="draft")summary.textContent="Draft · Complete the school setup checklist, then activate the school. No pilot or migration cutover is required.";
      else if(selected.state==="active")summary.textContent="Active · This is a standard school tenant for normal teacher and student operations.";
      else if(selected.state==="suspended")summary.textContent="Suspended · Existing school data is preserved while normal access is paused.";
      else summary.textContent=selected.state+" · Standard school provisioning.";
    }
    if(jump){
      jump.textContent=selected.state==="draft"?"Continue school setup":"Review school setup";
      jump.hidden=selected.state==="archived";
    }
  }

  const registryForm=byId("owner-registry-update");
  if(registryForm){
    registryForm.hidden=selected.state==="archived";
    registryForm.elements.displayName.value=selected.displayName||"";
  }
  const demo=selected.tenantPurpose==="demo";
  byId("owner-demo-notice").hidden=!demo;
  byId("owner-demo-review").disabled=selected.state!=="draft";
  byId("owner-demo-review-result").textContent="Run the read-only review to check which accounts still need preparation.";
  byId("owner-demo-candidates").disabled=selected.state!=="draft";
  byId("owner-demo-candidate-result").replaceChildren();
  byId("owner-demo-students").disabled=selected.state!=="draft";
  byId("owner-demo-student-result").replaceChildren();
  byId("owner-designate-demo").hidden=demo||legacy||selected.state!=="draft"||selected.productionAuthorized!==false||Boolean(selected.pilot)||selected.compatibilityMode!=="v4_only";
  byId("owner-archive-school").hidden=!["draft","suspended"].includes(selected.state);
  byId("owner-restore-school").hidden=selected.state!=="archived";

  const standard=byId("owner-standard-setup");
  if(standard)standard.hidden=legacy||selected.state==="archived";
  for(const node of document.querySelectorAll("[data-legacy-provisioning]"))node.hidden=!legacy;

  byId("owner-start-pilot").hidden=!legacy||selected.state!=="draft";
  byId("owner-end-pilot").hidden=!legacy||selected.state!=="pilot";
  byId("owner-activate").hidden=!legacy||!["draft","pilot"].includes(selected.state);
  byId("owner-suspend").hidden=selected.state!=="active";
  byId("owner-resume").hidden=selected.state!=="suspended";
  byId("owner-grant").hidden=selected.state==="archived";
  byId("owner-cutover").hidden=!legacy||selected.compatibilityMode==="v4_only";
  byId("owner-cutover-rollback").hidden=!legacy||selected.compatibilityMode!=="v4_only";
  byId("owner-cutover-mode").textContent=legacy?
    "Legacy compatibility: "+(selected.compatibilityMode||"legacy_allowed").replace("_"," "):"";

  latestReadiness=null;latestCutoverPackage=null;updateCutoverAvailability();
  if(byId("owner-activate-standard"))byId("owner-activate-standard").hidden=true;
  const packageSection=byId("owner-cutover-package-section");
  if(packageSection)packageSection.hidden=selected.schoolId!=="mcs-manila";

  if(selected.state!=="archived"&&legacy){
    void loadReadiness(selected.schoolId);
    void loadCutoverPackage(selected.schoolId);
    void loadCutoverDecisions(selected.schoolId);
  }else if(selected.state!=="archived"){
    void loadStandardSetup(selected.schoolId);
  }
  if(selected.state==="suspended")void loadRecoveryStatus(selected.schoolId);
  schoolAdmins=[];renderSchoolAdmins();void loadSchoolAdmins(selected.schoolId);
  void loadSchoolAudit(selected.schoolId);
  void loadGovernanceRoles(selected.schoolId);
}
function administratorIdentity(admin){
  return admin.email||admin.uid;
}
function prefillAdminAccess(admin,mode){
  const form=byId(mode==="restore"?"owner-admin-restore":"owner-admin-suspend");
  if(!form)return;
  form.elements.targetUid.value=administratorIdentity(admin);
  form.scrollIntoView({behavior:"smooth",block:"center"});
  form.elements.reason.focus({preventScroll:true});
}
function renderSchoolAdmins(){
  const host=byId("owner-admin-list"),message=byId("owner-admin-list-status");
  if(!host||!message)return;
  host.replaceChildren();
  if(!schoolAdmins.length){
    const empty=document.createElement("p");empty.className="own-muted";
    empty.textContent="No School Administrator membership is currently recorded.";
    host.append(empty);message.textContent="0 School Administrators loaded.";return;
  }
  const activeCount=schoolAdmins.filter(admin=>admin.status==="active").length;
  for(const admin of schoolAdmins){
    const card=document.createElement("article");
    card.style.cssText="display:flex;justify-content:space-between;align-items:flex-start;gap:.75rem;flex-wrap:wrap;border:1px solid var(--av-border,#e2e8f0);border-radius:10px;padding:.75rem;background:var(--av-surface-muted,#f8fafc)";
    const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
    name.textContent=admin.displayName||admin.email||admin.uid;meta.className="own-muted";
    meta.textContent=[
      admin.email||"No account email",
      admin.status,
      "membership rev "+admin.revision,
      admin.isFirstAdmin?"designated first administrator":"",
      admin.accountDisabled?"Firebase account disabled":admin.emailVerified?"verified account":"account verification unavailable"
    ].filter(Boolean).join(" · ");
    info.append(name,meta);
    const controls=document.createElement("div");controls.style.cssText="display:flex;gap:.45rem;flex-wrap:wrap";
    if(admin.status==="active"){
      const button=document.createElement("button");button.type="button";button.className="own-button warn";button.textContent="Suspend";
      button.disabled=activeCount<=1;
      button.title=activeCount<=1?"Designate another active School Administrator before suspending the last administrator.":"";
      button.addEventListener("click",()=>prefillAdminAccess(admin,"suspend"));controls.append(button);
    }else if(admin.status==="suspended"){
      const button=document.createElement("button");button.type="button";button.className="own-button";button.textContent="Restore";
      button.disabled=admin.accountDisabled||!admin.emailVerified;
      button.title=button.disabled?"Restore the Firebase identity to a verified active account first.":"";
      button.addEventListener("click",()=>prefillAdminAccess(admin,"restore"));controls.append(button);
    }
    card.append(info,controls);host.append(card);
  }
  message.textContent=schoolAdmins.length+" School Administrator"+(schoolAdmins.length===1?"":"s")+" loaded · "+activeCount+" active.";
}
async function loadSchoolAdmins(schoolId=selected?.schoolId){
  const turn=selectionEpoch,message=byId("owner-admin-list-status");
  if(!schoolId||!message)return null;
  message.textContent="Loading current School Administrators…";byId("owner-admin-summary").textContent="Checking…";hostClearUnavailable();
  try{
    const result=await execute("list_school_admins",{schoolId});
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    if(!Array.isArray(result.admins))throw Error("Administrator directory unavailable.");
    schoolAdmins=result.admins;renderSchoolAdmins();
    const active=schoolAdmins.filter(admin=>admin.status==="active"),verified=active.filter(admin=>admin.emailVerified&&!admin.accountDisabled);
    byId("owner-admin-summary").textContent=verified.length+" verified / "+active.length+" active"+(active.some(admin=>!admin.email)?" · identity unresolved":"");return result;
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId){
      schoolAdmins=[];renderSchoolAdmins();
      message.textContent=error?.message||"School Administrators could not be loaded.";
      byId("owner-admin-summary").textContent="Unavailable";hostClearUnavailable();
    }
    return null;
  }
}
function hostClearUnavailable(){const host=byId("owner-admin-list");if(host)host.replaceChildren();}
function reviewedAdminRevision(targetUid){
  const admin=schoolAdmins.find(item=>item.uid===targetUid);
  return Number(admin?.revision)||null;
}
function auditLabel(action){
  return String(action||"platform change").replace(/^school_/,"").replace(/^platform_/,"").replaceAll("_"," ");
}
async function loadSchoolAudit(schoolId=selected?.schoolId){
  const turn=selectionEpoch,host=byId("owner-audit-list"),message=byId("owner-audit-status");
  if(!host||!message||!schoolId)return null;
  host.replaceChildren();message.textContent="Loading recent platform audit history…";
  try{
    const result=await execute("list_school_audit",{schoolId});
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    for(const event of result.events||[]){
      const card=document.createElement("article");
      card.style.cssText="border:1px solid var(--av-border,#e2e8f0);border-radius:10px;padding:.75rem;background:var(--av-surface-muted,#f8fafc)";
      const title=document.createElement("strong");title.textContent=auditLabel(event.action);
      const meta=document.createElement("p");meta.className="own-muted";
      meta.textContent=(event.source==="assist"?"System Admin assist · ":"Platform control · ")+
        (event.createdAt?new Date(event.createdAt).toLocaleString():"Time unavailable")+
        (event.actorUid?" · actor "+event.actorUid:"");
      card.append(title,meta);
      const parts=[];
      for(const [key,value] of Object.entries(event.detail||{}))if(value)
        parts.push((key==="reason"?"Reason":key.replaceAll("_"," "))+": "+value);
      if(parts.length){const detail=document.createElement("p");detail.className="own-muted";detail.textContent=parts.join(" · ");card.append(detail);}
      host.append(card);
    }
    if(!host.children.length){
      const empty=document.createElement("p");empty.className="own-muted";empty.textContent="No school-scoped platform audit events are recorded yet.";host.append(empty);
    }
    message.textContent=(result.events||[]).length+" recent event"+((result.events||[]).length===1?"":"s")+" loaded."+
      (result.truncated?" Showing the most recent 50.":"");
    return result;
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId)message.textContent=error?.message||"Platform audit history could not be loaded.";
    return null;
  }
}
async function loadRecoveryStatus(schoolId=selected?.schoolId){
  const turn=selectionEpoch,form=byId("owner-resume"),host=byId("owner-resume-readiness"),
    refreshButton=byId("owner-resume-refresh");
  if(!form||!host||!schoolId)return null;
  setFormReady(form,false);
  if(refreshButton)refreshButton.disabled=busy;
  host.textContent="Checking production authorization and active School Administrator coverage…";
  try{
    const result=await execute("get_recovery_status",{schoolId});
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    if(result?.schoolId!==schoolId||result.state!==selected.state||result.revision!==selected.revision||typeof result.canResume!=="boolean"||!Array.isArray(result.blockers))throw Error("Recovery evidence does not match the selected school and revision.");
    host.replaceChildren();
    const summary=document.createElement("p");summary.style.fontWeight="800";
    summary.textContent=result.canResume
      ?"Recovery checks passed. Institution-level access can be restored after recording a reason."
      :"Recovery is blocked until the requirements below are resolved.";
    host.append(summary);
    const detail=document.createElement("p");detail.className="own-muted";
    detail.textContent="Prior production authorization: "+(result.productionAuthorized?"yes":"no")+
      " · Active School Administrators: "+result.activeAdminCount+
      " · Suspended School Administrators: "+result.suspendedAdminCount;
    host.append(detail);
    if(result.blockers?.length){
      const list=document.createElement("ul");list.style.cssText="margin:.55rem 0 0;padding-left:1.25rem";
      for(const blocker of result.blockers){const item=document.createElement("li");item.textContent=blocker;list.append(item);}
      host.append(list);
    }
    setFormReady(form,result.canResume&&result.state==="suspended"&&result.revision===selected.revision);
    if(refreshButton)refreshButton.disabled=busy;
    return result;
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId){
      host.textContent=(error?.message||"Recovery requirements could not be checked.")+" Refresh before restoring access.";
      setFormReady(form,false);
      if(refreshButton)refreshButton.disabled=busy;
    }
    return null;
  }
}
async function loadDemoOnboardingReview(){
  if(busy||selected?.tenantPurpose!=="demo"||selected.state!=="draft")return;
  const turn=selectionEpoch,schoolId=selected.schoolId,host=byId("owner-demo-review-result"),button=byId("owner-demo-review");
  const current=()=>admitted()&&registryReady&&turn===selectionEpoch&&selected?.schoolId===schoolId;
  button.disabled=true;host.textContent="Checking existing directory, invitations and login preparation…";
  try{
    const result=await execute("get_demo_onboarding_review",{schoolId});
    if(!current())return;
    if(result.schoolId!==schoolId||result.schoolRevision!==selected.revision||result.accessEnabled!==false)throw Error("Demo review scope could not be confirmed. Refresh the school.");
    host.replaceChildren();
    if(result.coverage!=="bounded"||!result.counts){host.textContent="Review limit reached. Use People & Access for a more detailed review; totals are not available.";return;}
    const labels={staffProfiles:"Active staff profiles",studentProfiles:"Active student profiles",linkedStaff:"Staff with account references",linkedStudents:"Students with account references",studentsWithActiveRegistration:"Students with active registration records",activeTeacherMemberships:"Active teacher memberships",activeStudentMemberships:"Active student memberships",activeAdminMemberships:"Active administrator memberships",pendingInvitations:"Pending invitations",stagedStaffMemberships:"Staged staff identities (sign-in blocked)",stagedStudentMemberships:"Staged student identities (sign-in blocked)",quarantinedStagedMemberships:"Quarantined staged identities (history retained)",stagedMembershipsRequiringReview:"Staged identities requiring reconciliation"};
    const inviteLabels={missingLogin:"No matching login found",emailUnverified:"Email not verified",verifiedLogin:"Verified enabled login",disabled:"Login disabled",expired:"Expired invitation",review:"Invitation or identity needs review",unavailable:"Login lookup unavailable"};
    const append=(values,keys)=>{
      const list=document.createElement("ul");list.style.cssText="padding-left:1.2rem;display:grid;gap:.2rem;margin:.5rem 0";
      for(const [key,label] of Object.entries(keys)){
        const row=document.createElement("li");row.textContent=label+": "+(Number.isSafeInteger(values?.[key])?values[key]:"Unavailable");list.append(row);
      }host.append(list);
    };
    const heading=text=>{const node=document.createElement("h4");node.style.fontWeight="750";node.textContent=text;host.append(node);};
    const jump=(label,action)=>{
      const button=document.createElement("button");button.type="button";button.className="own-button";button.style.cssText="margin:.3rem .3rem .3rem 0";button.textContent=label;
      button.addEventListener("click",()=>{if(current()&&!busy)action();});host.append(button);
    };
    heading("Onboarding next actions");
    jump("Prepare staff logins",()=>enterSchoolAssist("people-access.html#invites"));
    jump("Stage prepared staff",()=>{byId("owner-demo-candidates").scrollIntoView({block:"center"});void loadDemoStaffCandidates();});
    jump("Prepare registered students",()=>{byId("owner-demo-students").scrollIntoView({block:"center"});void loadDemoStudentPreparation();});
    jump("Open Classes & Scheduling",()=>enterSchoolAssist("school-classes.html"));
    const identitySummary=document.createElement("p");identitySummary.textContent="Staged staff: "+result.counts.stagedStaffMemberships+" / "+result.counts.staffProfiles+" profiles · Staged students: "+result.counts.stagedStudentMemberships+" / "+result.counts.studentProfiles+" profiles. Counts are preparation evidence, not live access or appointment completion.";host.append(identitySummary);
    heading("School setup");
    if(Array.isArray(result.setupChecks)){
      const list=document.createElement("ul");list.style.cssText="padding-left:1.2rem;display:grid;gap:.2rem";
      for(const check of result.setupChecks){const row=document.createElement("li");row.textContent=(check.ok?"✓ ":"○ ")+check.label+" — "+check.detail;list.append(row);}host.append(list);
    }else{const unavailable=document.createElement("p");unavailable.textContent="Academic setup evidence unavailable.";host.append(unavailable);}
    jump("Open academic configuration",()=>enterSchoolAssist("school-academic-configuration.html"));
    heading("Demo verification and class-preview session");
    const gate=result.admissionCheck,actor=auth.currentUser?.uid,gateWorkspace=workspaceEpoch;
    const gateStatus=document.createElement("p");
    const active=gate?.status==="open",accounts=Array.isArray(gate?.accounts)?gate.accounts:[],candidates=Array.isArray(result.verificationCandidates)?result.verificationCandidates:[];
    const candidateNames=new Map(candidates.map(row=>[row.uid,row.displayName+" · "+row.role]));
    if(candidates.length){
      const passwordHeading=document.createElement("h4");passwordHeading.textContent="Staged accounts · password and login management";host.append(passwordHeading);
      const accountList=document.createElement("div");accountList.style.cssText="display:grid;gap:.35rem;max-height:15rem;overflow:auto";
      for(const item of candidates.slice().sort((a,b)=>a.displayName.localeCompare(b.displayName,undefined,{numeric:true}))){
        if(!/^[A-Za-z0-9_-]{1,128}$/.test(item.uid))continue;
        const link=document.createElement("a");link.href="system-users.html#account="+encodeURIComponent(item.uid);link.textContent="Manage login: "+item.displayName+" · "+item.role;accountList.append(link);
      }host.append(accountList);
      const note=document.createElement("p");note.textContent="The existing System Users account dialog rechecks vault eligibility and administrator authority. No password is shown here.";host.append(note);
    }
    gateStatus.textContent=active?"Restricted access is open for "+accounts.length+" account(s) "+(gate.persistent===true?"until paused by an administrator.":"until "+new Date(gate.expiresAt).toLocaleString()+"."):"No current verification window. Ordinary school access remains blocked.";host.append(gateStatus);
    if(active&&gate.allowDemoClassroom===true){const hint=document.createElement("p");hint.textContent="Classroom testing enabled: selected teachers may publish text announcements/materials and enrolled students may read them.";host.append(hint);}
    if(gate&&Number.isSafeInteger(gate.revision)&&["open","paused","expired"].includes(gate.status)){
      const form=document.createElement("form");form.style.cssText="display:grid;gap:.65rem;max-width:34rem";
      const reason=document.createElement("input");reason.className="own-field";reason.placeholder="Verification or revocation reason";reason.setAttribute("aria-label","Verification reason");reason.required=true;reason.minLength=12;reason.maxLength=500;
      const selectedInputs=[];
      const removal=document.createElement("select");removal.className="own-field";removal.setAttribute("aria-label","Remove an account or pause everyone");
      const duration=document.createElement("select");duration.className="own-field";duration.setAttribute("aria-label","Verification session duration");
      const previewLabel=document.createElement("label"),preview=document.createElement("input");preview.type="checkbox";
      const classroomLabel=document.createElement("label"),classroom=document.createElement("input");classroom.type="checkbox";
      classroomLabel.append(classroom,document.createTextNode(" Allow Classroom testing: teacher text publishing and student reading (synthetic content only)"));
      const makeOption=(value,label)=>{const option=document.createElement("option");option.value=value;option.textContent=label;return option;};
      if(active){
        const summary=document.createElement("p");summary.textContent="Remove one account without unlinking its records, or pause everyone. Removed accounts must be selected in a new session to return.";form.append(summary);
        removal.append(makeOption("","Pause everyone"));
        for(const row of accounts)removal.append(makeOption(row.uid,"Remove "+(candidateNames.get(row.uid)||row.role+" · "+row.uid.slice(-8))));
        form.append(removal);
      }else{
        const fieldset=document.createElement("fieldset");fieldset.style.cssText="display:grid;gap:.35rem;min-width:0;max-height:18rem;overflow:auto;border:1px solid var(--av-border,#cbd5e1);border-radius:.5rem;padding:.6rem";
        const legend=document.createElement("legend");legend.textContent="Select 1–24 prepared synthetic accounts";fieldset.append(legend);
        for(const item of candidates){
          const label=document.createElement("label"),input=document.createElement("input");
          input.type="checkbox";input.value=item.uid;selectedInputs.push(input);
          label.style.cssText="display:flex;align-items:flex-start;gap:.4rem;overflow-wrap:anywhere";
          label.append(input,document.createTextNode(item.displayName+" · "+item.role+" · "+item.uid.slice(-8)));fieldset.append(label);
        }
        if(!candidates.length){const empty=document.createElement("p");empty.textContent="No staged identities available. Complete staff/student staging first.";fieldset.append(empty);}
        const selectionStatus=document.createElement("p");selectionStatus.setAttribute("role","status");selectionStatus.textContent="0 selected. Each login and school binding will be rechecked before opening.";
        const count=()=>{const total=selectedInputs.filter(input=>input.checked).length;selectionStatus.textContent=total+" selected. "+(total>24?"Select no more than 24.":"Every selected login will be rechecked.");};
        fieldset.addEventListener("change",count);
        for(const value of [15,60,120])duration.append(makeOption(String(value),value+" minutes"));
        duration.append(makeOption("0","Until paused — restricted class access"));
        const policyHelp=document.createElement("p");policyHelp.textContent="Until paused keeps selected synthetic accounts authorized for read-only classes and timetables. Every request is revalidated. Normal school access remains blocked.";form.append(policyHelp);
        previewLabel.append(preview,document.createTextNode(" Allow read-only own-class preview (teachers/students only; no rosters or grades)"));
        form.append(fieldset,selectionStatus,duration,previewLabel,classroomLabel);
      }
      const submit=document.createElement("button");submit.type="submit";submit.className="own-button";submit.textContent=active?"Apply access restriction":"Open verification session";submit.disabled=!active&&!candidates.length;
      const link=document.createElement("a");link.href="join-school.html?mode=demo-check&schoolId="+encodeURIComponent(schoolId);link.textContent="Open demo sign-in verification page";
      form.append(reason,submit);host.append(form,link);
      form.addEventListener("submit",async event=>{
        event.preventDefault();if(!current()||!currentWorkspace(gateWorkspace)||busy||submit.disabled||!actor||auth.currentUser?.uid!==actor)return;
        const mode=active?(removal.value?"revoke":"pause"):"open",opening=mode==="open",allowOwnClasses=opening&&preview.checked;
        const targets=selectedInputs.filter(input=>input.checked).map(input=>input.value),persistent=opening&&duration.value==="0",allowDemoClassroom=opening&&classroom.checked;
        if(allowDemoClassroom&&!allowOwnClasses){gateStatus.textContent="Classroom testing requires own-class access.";return;}
        if(persistent&&!allowOwnClasses){gateStatus.textContent="Until paused requires explicit read-only class preview permission.";return;}
        if(opening&&(targets.length<1||targets.length>24)){gateStatus.textContent="Select 1–24 staged accounts.";return;}
        if(allowOwnClasses&&candidates.some(row=>targets.includes(row.uid)&&row.role==="registrar")){
          gateStatus.textContent="Class preview supports teachers and students only. Remove Registrar accounts or turn off class preview.";return;
        }
        if(!confirm(opening?(persistent?"Open persistent restricted access until paused for ":"Open a "+duration.value+"-minute session for ")+targets.length+" exact synthetic accounts? "+(allowOwnClasses?"Own-class preview is enabled. ":"")+(allowDemoClassroom?"Selected teachers may publish synthetic classroom text; students may read it. ":"")+"Normal school access remains blocked.":mode==="revoke"?"Remove this account from the current session without unlinking its school records?":"Pause all accounts in this session immediately?"))return;
        for(const field of form.elements)field.disabled=true;
        try{
          const receipt=await execute("set_demo_admission_check",{schoolId,mode,
            ...(opening?{targetUids:targets,durationMinutes:Number(duration.value),persistent,confirmPersistent:persistent,confirmSyntheticOnly:true,allowOwnClasses,allowDemoClassroom}:mode==="revoke"?{targetUid:removal.value}:{}),
            expectedSchoolRevision:result.schoolRevision,expectedCheckRevision:gate.revision,reason:reason.value});
          if(!current()||!currentWorkspace(gateWorkspace)||auth.currentUser?.uid!==actor)return;
          const remaining=opening?targets.length:mode==="revoke"?accounts.length-1:0;
          if(receipt.schoolId!==schoolId||receipt.schoolRevision!==result.schoolRevision||receipt.checkRevision!==gate.revision+1||
             receipt.status!==(remaining?"open":"paused")||receipt.accountCount!==remaining||receipt.accessEnabled!==false||
             (opening&&(receipt.allowOwnClasses!==allowOwnClasses||Boolean(receipt.allowDemoClassroom)!==allowDemoClassroom||receipt.durationMinutes!==Number(duration.value)||Boolean(receipt.persistent)!==persistent)))throw Error("Session change could not be verified.");
          gateStatus.textContent="Session "+receipt.status+" · "+remaining+" account(s). Reload prepared accounts before another change.";
        }catch(error){if(current()&&currentWorkspace(gateWorkspace)&&auth.currentUser?.uid===actor)gateStatus.textContent=(error?.message||"Outcome unconfirmed.")+" Reload prepared accounts before retrying.";}
      });
    }
    heading("People and school memberships");append(result.counts,labels);
    jump("Open People & Access",()=>enterSchoolAssist("people-access.html"));
    heading("Staff invitation and login review");
    if(result.invitationReview)append(result.invitationReview,inviteLabels);
    else {const note=document.createElement("p");note.textContent="More than 25 pending invitations; individual login review is unavailable in this batch.";host.append(note);}
    if(result.staffCandidateReview)append(result.staffCandidateReview,{reviewedWithCurrentVerifiedLogin:"Staff candidate reviews with matching current verified login"});
    jump("Review staff candidates",()=>{byId("owner-demo-candidates").scrollIntoView({block:"center"});void loadDemoStaffCandidates();});
    heading("Student registration and login preparation");
    if(result.studentPreparation)append(result.studentPreparation,{linked:"Existing account references",registration_required:"Official registration required",guardian_managed:"Guardian-managed",registration_review:"Registration needs review",email_required:"Registered email required",review_email:"Ready for exact roster email review"});
    jump("Open Enrollment & Registration",()=>enterSchoolAssist("school-enrollment.html"));
    jump("Review student logins",()=>{byId("owner-demo-students").scrollIntoView({block:"center"});void loadDemoStudentPreparation();});
    const note=document.createElement("p");note.textContent="Preparation evidence only. No activation or access is authorized. A verified login does not prove password usability, test-only identity, exclusive school membership or enrollment eligibility. Candidate evidence must be revalidated before admission.";host.append(note);
  }catch(error){if(current())host.textContent=error?.message||"Demo onboarding review is unavailable.";}
  finally{if(current())button.disabled=false;}
}
byId("owner-demo-review")?.addEventListener("click",()=>void loadDemoOnboardingReview());

async function loadDemoStaffCandidates(){
  if(busy||selected?.tenantPurpose!=="demo"||selected.state!=="draft")return;
  const schoolId=selected.schoolId,turn=selectionEpoch,actor=auth.currentUser?.uid,host=byId("owner-demo-candidate-result"),button=byId("owner-demo-candidates");
  const current=()=>admitted()&&registryReady&&turn===selectionEpoch&&selected?.schoolId===schoolId&&Boolean(actor)&&auth.currentUser?.uid===actor;
  const schoolRevision=selected.revision;
  button.disabled=true;host.textContent="Loading pending staff invitations…";
  try{
    const result=await execute("list_demo_staff_candidates",{schoolId});
    if(!current())return;
    if(result.schoolId!==schoolId||result.schoolRevision!==selected.revision||result.accessEnabled!==false||!Array.isArray(result.candidates))throw Error("Refresh the selected school before reviewing candidates.");
    host.replaceChildren();
    if(result.stagingAuthority!=="explicit_active"){
      const notice=document.createElement("p");notice.setAttribute("role","status");notice.textContent=result.stagingAuthority==="explicit_grant_required"?"Your registry access is recognized, but staging requires an explicit active Platform Administrator grant on your own login. No staging was attempted. Review your authority in System Users; do not grant administrator access to demo teachers.":"Staging authority could not be confirmed. The updated platformSchools backend is required before staging. No changes were made.";host.append(notice);
      const link=document.createElement("a");link.href="system-users.html#account="+encodeURIComponent(actor);link.textContent="Review my platform account";host.append(link);
      return;
    }
    if(!result.candidates.length){host.textContent="No current unlinked staff invitations are available. Prepare staff in People & Access first.";return;}
    const candidates=result.candidates.slice().sort((a,b)=>a.displayName.localeCompare(b.displayName,undefined,{numeric:true}));
    const form=document.createElement("form");form.style.cssText="display:grid;gap:.65rem;min-width:0";
    const hint=document.createElement("p");hint.textContent="Only enabled, email-verified logins may be selected. Identity conflicts are still checked by the server. Staging leaves ordinary sign-in suspended.";
    const recovery=document.createElement("a");recovery.href="system-users.html";recovery.textContent="Review login or password recovery in System Users";
    const selectAll=document.createElement("button");selectAll.type="button";selectAll.className="own-button";selectAll.textContent="Select up to 12 eligible verified candidates";
    const picks=[],count=document.createElement("p");count.setAttribute("role","status");
    const list=document.createElement("div");list.style.cssText="display:grid;gap:.5rem";
    for(const item of candidates){
      const card=document.createElement("section");card.style.cssText="display:grid;gap:.35rem;border:1px solid var(--av-border,#cbd5e1);border-radius:.5rem;padding:.65rem;min-width:0;overflow-wrap:anywhere";
      const label=document.createElement("label"),pick=document.createElement("input");pick.type="checkbox";
      const title=document.createElement("strong");title.textContent=item.displayName+" · "+item.role;
      label.append(pick,document.createTextNode(" "),title);
      const email=document.createElement("span");email.textContent=item.email;
      const state=document.createElement("p"),conflict=item.reservationState==="review_required"||item.loginState!=="verified";
      const loginLabels={missing_login:"Login not created — prepare the existing invitation first.",email_unverified:"Email not verified — sign in and verify this exact email.",disabled:"Login disabled — review account recovery.",unavailable:"Login status unavailable — reload before staging."};
      state.textContent=item.loginState!=="verified"?(loginLabels[item.loginState]||"Login readiness unconfirmed — reload before staging."):item.reservationState==="review_required"?"Existing designation requires individual reconciliation.":item.reservationState==="reserved"?"Verified login · reserved — ready to stage":item.reviewed?"Verified login · reviewed — ready to reserve":"Verified login — ready for identity review";
      pick.disabled=conflict;pick.addEventListener("change",()=>{confirmInput.checked=false;syncSelection();});picks.push({item,pick,state,conflict});
      card.append(label,email,state);list.append(card);
    }
    function syncSelection(){
      const total=picks.filter(row=>row.pick.checked).length;
      for(const row of picks)row.pick.disabled=row.conflict||(!row.pick.checked&&total>=DEMO_STAFF_STAGE_LIMIT);
      count.textContent=total+" selected; maximum "+DEMO_STAFF_STAGE_LIMIT+".";
      submit.disabled=!total;
    }
    selectAll.addEventListener("click",()=>{if(busy||!current())return;let count=picks.filter(row=>row.pick.checked).length;for(const row of picks)if(!row.conflict&&!row.pick.checked&&count<DEMO_STAFF_STAGE_LIMIT){row.pick.checked=true;count++;}confirmInput.checked=false;syncSelection();});
    const confirmLabel=document.createElement("label"),confirmInput=document.createElement("input");confirmInput.type="checkbox";confirmInput.required=true;
    confirmLabel.append(confirmInput,document.createTextNode(" I confirm the selected exact logins are synthetic-only. Review, reservation and staging will leave ordinary school access suspended."));
    const submit=document.createElement("button");submit.type="submit";submit.className="own-button";submit.textContent="Review, reserve & stage selected staff";
    const summary=document.createElement("p");summary.setAttribute("role","status");
    form.append(hint,recovery,selectAll,count,list,confirmLabel,submit,summary);host.append(form);syncSelection();
    form.addEventListener("submit",async event=>{
      event.preventDefault();if(busy||!current()||submit.disabled||!confirmInput.checked||!form.reportValidity())return;
      const items=picks.filter(row=>row.pick.checked).map(row=>row.item);
      const scopeTurn=workspaceEpoch;busy=true;button.disabled=true;
      for(const field of form.elements)field.disabled=true;
      const checkScope=()=>{if(!current()||!currentWorkspace(scopeTurn)||selected.revision!==schoolRevision)throw Error("School or account changed.");};
      const labels={not_started:"Not started",review_required:"Candidate changed or login not verified — reload before action",reviewing:"Checking exact verified identity",reserving:"Reserving demo-only identity",staging:"Linking suspended membership",staged:"Staged — ordinary sign-in remains suspended",blocked:"Blocked — no write for this step",unconfirmed:"Outcome unconfirmed — reload before another operation"};
      try{
        const outcome=await stageDemoStaffSelection(items,{schoolId,schoolRevision,reason:"Review and stage selected verified synthetic staff identities for demo-only access.",checkScope,
          readCandidates:()=>execute("list_demo_staff_candidates",{schoolId}),execute,
          onChange:results=>{if(!current())return;for(const entry of results){const row=picks.find(value=>value.item.personId===entry.item.personId);if(row)row.state.textContent=labels[entry.state]+(entry.blocker?" · "+demoStaffBlockerLabels[entry.blocker]:"")+(entry.errorCode?" · "+entry.phase+" ("+entry.errorCode+")":"");}}});
        if(current()){
          const staged=outcome.results.filter(row=>row.state==="staged").length,blocked=outcome.results.filter(row=>row.state==="blocked"||row.state==="review_required").length,failed=outcome.results.find(row=>row.state==="unconfirmed");
          summary.textContent=staged+" staged; "+blocked+" need individual review. "+(failed?"Stopped at "+failed.item.displayName+" · "+failed.phase+" ("+failed.errorCode+"). Use Review and stage staff identities to reconcile before retrying; previous confirmed steps are retained.":"Review prepared accounts or reload candidates. Confirmed candidate blockers did not interrupt other eligible identities.");
        }
      }catch{if(current())summary.textContent="Outcome requires review. Reload candidates before retrying.";}
      finally{if(currentWorkspace(scopeTurn))busy=false;if(current())button.disabled=false;}
    });
  }catch(error){if(current())host.textContent=error?.message||"Candidate list unavailable.";}
  finally{if(current())button.disabled=false;}
}
byId("owner-demo-candidates")?.addEventListener("click",()=>void loadDemoStaffCandidates());

async function loadDemoStudentPreparation(){
  if(busy||selected?.tenantPurpose!=="demo"||selected.state!=="draft")return;
  const schoolId=selected.schoolId,turn=selectionEpoch,actor=auth.currentUser?.uid,host=byId("owner-demo-student-result"),button=byId("owner-demo-students");
  const current=()=>admitted()&&registryReady&&turn===selectionEpoch&&selected?.schoolId===schoolId&&Boolean(actor)&&auth.currentUser?.uid===actor;
  const assertCurrent=()=>{if(!current())throw Error("School or account changed.");};
  button.disabled=true;host.textContent="Checking official student registrations…";
  try{
    const result=await execute("list_demo_student_preparation",{schoolId});
    if(!current())return;
    if(result.schoolId!==schoolId||result.schoolRevision!==selected.revision||result.accessEnabled!==false||!Array.isArray(result.students))throw Error("Refresh the selected school.");
    host.replaceChildren();
    if(!result.students.length){host.textContent="No active student profiles found. Prepare official registrations in Enrollment & Registration first.";return;}
    const batchRows=[];
    const batchPanel=document.createElement("section");batchPanel.style.cssText="display:grid;gap:.5rem;border:1px solid var(--av-border,#cbd5e1);border-radius:.5rem;padding:.75rem;min-width:0";
    const batchTitle=document.createElement("strong");batchTitle.textContent="Prepare up to 12 registered student logins";
    const batchHelp=document.createElement("p");batchHelp.textContent="Select eligible students below, enter each exact registered email and confirm synthetic-only use. All selected identities are reviewed before new accounts are created. Use Prepare missing logins to create accounts, or Stage verified students to link existing verified accounts without granting access. Existing passwords are never reset.";
    const batchButton=document.createElement("button");batchButton.type="button";batchButton.className="own-button";batchButton.textContent="Prepare missing logins";
    const stageButton=document.createElement("button");stageButton.type="button";stageButton.className="own-button";stageButton.textContent="Stage verified students";
    const batchStatus=document.createElement("div");batchStatus.setAttribute("role","status");batchStatus.style.cssText="overflow-wrap:anywhere";
    const selectStudents=document.createElement("button");selectStudents.type="button";selectStudents.className="own-button";selectStudents.textContent="Select up to 12 eligible students";
    const syntheticLabel=document.createElement("label"),synthetic=document.createElement("input");synthetic.type="checkbox";syntheticLabel.append(synthetic,document.createTextNode(" Confirm all selected students are synthetic-only accounts"));
    selectStudents.addEventListener("click",()=>{if(busy||!current())return;let count=batchRows.filter(row=>row.batchPick.checked).length;for(const row of batchRows)if(!row.submit.disabled&&!row.batchPick.checked&&count<12){row.batchPick.checked=true;if(synthetic.checked)row.confirmInput.checked=true;count++;}});
    synthetic.addEventListener("change",()=>{if(busy||!current())return;for(const row of batchRows)if(row.batchPick.checked)row.confirmInput.checked=synthetic.checked;});
    batchPanel.append(batchTitle,batchHelp,selectStudents,syntheticLabel,batchButton,stageButton,batchStatus);host.append(batchPanel);
    const labels={linked:"Existing account link — review school access",registration_required:"Official registration required",guardian_managed:"Guardian-managed — no student login required",registration_review:"Review registration and account responsibility",email_required:"Registered activation email required",review_email:"Ready for exact registered email review"};
    for(const item of result.students){
      const card=document.createElement("section");card.style.cssText="display:grid;gap:.5rem;border:1px solid var(--av-border,#cbd5e1);border-radius:.5rem;padding:.75rem;min-width:0;overflow-wrap:anywhere";
      const title=document.createElement("strong");title.textContent=item.displayName;
      const state=document.createElement("p");state.textContent=labels[item.state]||"Review required";card.append(title,state);
      if(item.state==="review_email"){
        const form=document.createElement("form");form.style.cssText="display:grid;gap:.5rem";
        const email=document.createElement("input");email.type="email";email.required=true;email.maxLength=254;email.autocomplete="off";email.className="own-field";email.placeholder="Exact registered student email";email.setAttribute("aria-label","Exact registered student email");
        const confirmLabel=document.createElement("label"),confirmInput=document.createElement("input");confirmInput.type="checkbox";confirmInput.required=true;confirmLabel.append(confirmInput,document.createTextNode(" I confirm this is a synthetic-only student account."));
        const submit=document.createElement("button");submit.type="submit";submit.className="own-button";submit.textContent="Review login preparation";
        const batchPick=document.createElement("input");batchPick.type="checkbox";
        const batchLabel=document.createElement("label");batchLabel.append(batchPick,document.createTextNode(" Include in student login batch"));
        batchRows.push({item,email,confirmInput,batchPick,state,submit});
        batchPick.addEventListener("change",()=>{if(batchPick.checked&&synthetic.checked)confirmInput.checked=true;});
        form.append(email,confirmLabel,batchLabel,submit);
        form.addEventListener("submit",async event=>{
          event.preventDefault();if(busy||!current()||submit.disabled)return;
          const exactEmail=email.value.trim().toLowerCase();
          const payload={schoolId,personId:item.personId,email:exactEmail,expectedSchoolRevision:result.schoolRevision,expectedPersonRevision:item.personRevision,confirmSyntheticOnly:confirmInput.checked};
          const scopeTurn=workspaceEpoch;busy=true;button.disabled=true;
          submit.disabled=true;email.disabled=true;confirmInput.disabled=true;state.textContent="Checking the registered email and login…";
          let created=false,attempted=false,staging=false;
          try{
            const review=async()=>{
              assertCurrent();
              const evidence=await execute("review_demo_student_email",payload);assertCurrent();
              if(evidence.schoolId!==schoolId||evidence.personId!==item.personId||evidence.personRevision!==item.personRevision||evidence.schoolRevision!==result.schoolRevision||evidence.accessEnabled!==false)throw Error("Review scope changed.");
              return evidence.state;
            };
            const outcome=await review();
            const messages={verified_login:"Existing verified login found. No membership or access granted.",email_unverified:"Existing login found; complete email verification. Do not recreate it.",disabled:"Existing login is disabled. Review in System Users.",identity_review:"Existing identity needs reconciliation.",unavailable:"Login lookup unavailable."};
            if(outcome==="verified_login"){
              state.textContent="Verified registered login found. Staging will link the official student record but leave school sign-in suspended.";
              if(!confirm("Stage "+exactEmail+" for the registered synthetic student "+item.displayName+" in "+schoolId+"? School access remains blocked."))return;
              assertCurrent();staging=true;attempted=true;
              const evidence=await execute("stage_demo_student_identity",{...payload,reason:"Stage reviewed synthetic student for official registration and demo setup."});assertCurrent();
              if(evidence.schoolId!==schoolId||evidence.personId!==item.personId||evidence.personRevision!==item.personRevision+1||
                 evidence.schoolRevision!==result.schoolRevision||evidence.state!=="staged"||evidence.accessEnabled!==false)throw Error("Staging outcome could not be verified.");
              state.textContent="Official student identity linked. School membership remains suspended. Reload to review the staged account.";
              batchPick.checked=false;batchPick.disabled=true;form.hidden=true;return;
            }
            if(outcome!=="missing_login"){state.textContent=messages[outcome]||"Review required.";return;}
            state.textContent="No login exists for the exact registered email.";
            if(!confirm("Create a new synthetic student login for "+exactEmail+" in "+schoolId+" and request a password setup email? No membership or school access will be granted."))return;
            if(await review()!=="missing_login")throw Error("Login status changed. Review before retrying.");
            attempted=true;
            const createdAccount=(await usersApi({action:"create",email:exactEmail,displayName:item.displayName,reason:"Prepare synthetic student login for school "+schoolId+" after official registration review."})).data?.account;
            created=true;assertCurrent();
            if(!createdAccount?.uid||createdAccount.email?.toLowerCase()!==exactEmail)throw Error("Account result needs review.");
            await sendPasswordResetEmail(auth,exactEmail);assertCurrent();
            state.textContent="Login created; password setup email request accepted. Delivery and mailbox verification are not confirmed. No school membership granted.";
          }catch(error){
            if(current())state.textContent=staging?"Student staging outcome unconfirmed. Reload and review the canonical person and membership before retrying.":created?"Login created but setup outcome unconfirmed. Use existing account recovery, not recreation.":attempted?"Login creation unconfirmed. Check System Users before retrying.":error?.message||"Preparation review unavailable.";
          }finally{if(currentWorkspace(scopeTurn))busy=false;if(current()){button.disabled=false;email.disabled=false;confirmInput.disabled=false;submit.disabled=attempted;if(attempted){batchPick.checked=false;batchPick.disabled=true;}}}
        });
        card.append(form);
      }
      host.append(card);
    }
    batchButton.disabled=stageButton.disabled=batchRows.length===0;
    const runStudentBatch=async(mode)=>{
      const staging=mode==="stage";
      if(busy||!current()||(staging?stageButton:batchButton).disabled)return;
      let rows;
      try{
        rows=normalizeDemoStudentBatch(batchRows.filter(entry=>entry.batchPick.checked&&!entry.submit.disabled).map(entry=>({
          personId:entry.item.personId,email:entry.email.value,confirmSyntheticOnly:entry.confirmInput.checked
        })),result.students);
      }catch(error){batchStatus.textContent=error?.message||"Check the selected students.";return;}
      const descriptions={not_started:"Not started",reviewing:"Checking registration and login",rechecking:"Rechecking exact identity",missing_login:"No login found",verified_login:"Verified login exists — ready to stage",staged:"Staged — ordinary school access suspended",stage_unconfirmed:"Staging unconfirmed — reload and reconcile",email_unverified:"Existing login; verify email",disabled:"Existing login disabled",identity_review:"Identity conflict — review",unavailable:"Lookup unavailable",review_unconfirmed:"Review unconfirmed",login_unconfirmed:"Account creation unconfirmed — check System Users",email_unconfirmed:"Login created; password setup request unconfirmed",prepared:"Login created; password setup requested (delivery unconfirmed)"};
      const scopeTurn=workspaceEpoch,controls=[...host.querySelectorAll("button,input")],enabled=controls.filter(control=>!control.disabled);let mayEdit=false;busy=true;
      for(const control of controls)control.disabled=true;
      button.disabled=true;
      try{
        const options={
          checkScope:assertCurrent,
          review:async row=>{
            const evidence=await execute("review_demo_student_email",{schoolId,personId:row.personId,email:row.email,
              expectedSchoolRevision:result.schoolRevision,expectedPersonRevision:row.expectedPersonRevision,confirmSyntheticOnly:true});
            assertCurrent();
            if(evidence.schoolId!==schoolId||evidence.personId!==row.personId||evidence.personRevision!==row.expectedPersonRevision||
              evidence.schoolRevision!==result.schoolRevision||evidence.accessEnabled!==false)throw Error("Review scope changed.");
            return evidence.state;
          },
          confirmStage:verified=>confirm("Stage "+verified.length+" verified synthetic students in "+schoolId+"?\n"+verified.map(row=>row.displayName+" · "+row.email).join("\n")+"\nSchool access remains suspended; other rows are not staged."),
          stage:async row=>{
            const evidence=await execute("stage_demo_student_identity",{schoolId,personId:row.personId,email:row.email,
              expectedSchoolRevision:result.schoolRevision,expectedPersonRevision:row.expectedPersonRevision,confirmSyntheticOnly:true,
              reason:"Stage selected verified synthetic student for official registration and demo setup."});
            assertCurrent();
            if(evidence.schoolId!==schoolId||evidence.schoolRevision!==result.schoolRevision)throw Error("Staging scope changed.");
            return evidence;
          },
          confirmCreate:missing=>confirm("Create "+missing.length+" new synthetic student logins for "+schoolId+" and request password setup emails?\n"+
            missing.map(row=>row.displayName+" · "+row.email).join("\n")+"\nNo school access will be granted."),
          createLogin:async row=>(await usersApi({action:"create",email:row.email,displayName:row.displayName,
            reason:"Prepare synthetic student login for school "+schoolId+" after official registration review."})).data?.account,
          sendSetup:row=>{assertCurrent();return sendPasswordResetEmail(auth,row.email);},
          onChange:results=>{if(!current())return;for(const item of results){
            const entry=batchRows.find(row=>row.item.personId===item.row.personId);
            if(entry)entry.state.textContent=descriptions[item.state]||"Review required";
          }}
        };
        const outcome=await (staging?stageDemoStudentBatch(rows,options):prepareDemoStudentBatch(rows,options));
        mayEdit=outcome.results.every(row=>!["login_unconfirmed","email_unconfirmed","prepared","stage_unconfirmed","staged"].includes(row.state)&&!row.loginConfirmed);
        if(current())batchStatus.textContent=(outcome.cancelled?"Operation cancelled. ":outcome.stopped?"Batch stopped; review the row outcomes before retrying. ":"Batch finished. ")+(staging?outcome.results.filter(row=>row.state==="staged").length+" staged. ":"")+
          (mayEdit?"No mutation started; edit the retained entries or choose the next action. ":"Reload student preparation before another operation. ")+"Existing accounts were not reset; ordinary school access remains suspended.";
      }catch(error){if(current())batchStatus.textContent=(error?.message||"Batch outcome unconfirmed.")+" Reload and reconcile before retrying.";}
      finally{if(currentWorkspace(scopeTurn))busy=false;if(current()){button.disabled=false;if(mayEdit)for(const control of enabled)control.disabled=false;}}
    };
    batchButton.addEventListener("click",()=>void runStudentBatch("prepare"));
    stageButton.addEventListener("click",()=>void runStudentBatch("stage"));
  }catch(error){if(current())host.textContent=error?.message||"Student preparation review unavailable.";}
  finally{if(current())button.disabled=false;}
}
byId("owner-demo-students")?.addEventListener("click",()=>void loadDemoStudentPreparation());



async function loadStandardSetup(schoolId=selected?.schoolId){
  const turn=selectionEpoch;
  const host=byId("owner-setup-readiness"),form=byId("owner-activate-standard");
  if(!host||!schoolId)return null;
  setFormReady(form,false);
  host.textContent="Checking school setup…";byId("owner-setup-summary").textContent="Checking…";
  try{
    const result=await execute("get_setup_status",{schoolId});
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    host.replaceChildren();
    const summary=document.createElement("p");summary.style.fontWeight="800";
    summary.textContent=result.ready?
      (result.state==="active"?"School setup is complete and the school is active.":"Required setup is complete. The school can be activated."):
      "Complete "+result.checks.filter(check=>!check.ok).length+" setup item(s) before activation.";
    host.append(summary);
    byId("owner-setup-summary").textContent=result.ready?"Required setup complete":Array.isArray(result.checks)?result.checks.filter(check=>!check.ok).length+" item(s) remaining":"Unavailable";
    const list=document.createElement("ol");
    list.style.cssText="margin:.7rem 0 0;padding-left:1.25rem;display:grid;gap:.35rem";
    for(const check of result.checks||[]){
      const item=document.createElement("li");
      item.textContent=(check.ok?"✓ ":"○ ")+check.label+" — "+check.detail;
      item.style.color=check.ok?"var(--opc-healthy,#166534)":"var(--av-muted,#475569)";
      list.append(item);
    }
    host.append(list);
    if(form){form.hidden=selected.tenantPurpose==="demo"||result.tenantPurpose==="demo"||!(result.ready&&result.state==="draft");setFormReady(form,!form.hidden);}
    return result;
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId){host.textContent=error?.message||"School setup status could not be loaded.";byId("owner-setup-summary").textContent="Unavailable";}
    if(turn===selectionEpoch&&selected?.schoolId===schoolId&&form)form.hidden=true;
    return null;
  }
}
async function loadReadiness(schoolId=selected?.schoolId){
  const turn=selectionEpoch;
  const host=byId("owner-readiness");
  if(!schoolId){host.textContent="Select a school.";return null;}
  latestReadiness=null;updateCutoverAvailability();
  host.textContent="Checking canonical school integrity…";byId("owner-setup-summary").textContent="Checking…";
  try{
    const result=(await readinessApi({action:"overview",schoolId})).data;
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    host.replaceChildren();
    const summary=document.createElement("p");summary.style.fontWeight="700";
    summary.textContent=result.ready?"Technical readiness checks passed.":"Cutover blocked by "+result.blockers.length+" technical check(s).";
    host.append(summary);
    const list=document.createElement("ul");list.style.cssText="margin:.6rem 0 0;padding-left:1.2rem";
    for(const check of result.checks||[]){
      const item=document.createElement("li");
      item.textContent=(check.ok?"✓ ":"✕ ")+check.label+" — "+check.detail;
      if(!check.ok)item.style.color="var(--opc-danger,#9f1239)";
      list.append(item);
    }
    host.append(list);
    latestReadiness=result;byId("owner-setup-summary").textContent=result.ready?"Technical checks passed":Array.isArray(result.blockers)?result.blockers.length+" technical blocker(s)":"Unavailable";updateCutoverAvailability();
    return result;
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId){host.textContent=error?.message||"Cutover readiness could not be checked.";byId("owner-setup-summary").textContent="Unavailable";}
    return null;
  }
}
async function loadCutoverPackage(schoolId=selected?.schoolId){
  const turn=selectionEpoch;
  const host=byId("owner-cutover-package-status");
  if(!host||!schoolId)return null;
  if(schoolId!=="mcs-manila"){
    latestCutoverPackage={required:false,recorded:false,ready:true,fresh:true};
    updateCutoverAvailability();return latestCutoverPackage;
  }
  latestCutoverPackage=null;updateCutoverAvailability();
  host.textContent="Checking the recorded MCS cutover package…";
  try{
    const result=await execute("get_mcs_cutover_package",{schoolId});
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    latestCutoverPackage=result;
    if(!result.recorded)host.textContent="No successful cutover package is recorded yet.";
    else if(!result.ready)host.textContent="The recorded cutover package is not marked ready.";
    else if(!result.fresh)host.textContent="The recorded cutover package is older than 24 hours. Generate and record a fresh package.";
    else host.textContent="Cutover package recorded and fresh · package "+String(result.packageSha256||"").slice(0,12)+"…";
    updateCutoverAvailability();
    return result;
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId){latestCutoverPackage=null;updateCutoverAvailability();}
    if(turn===selectionEpoch&&selected?.schoolId===schoolId)host.textContent=error?.message||"Cutover package status could not be loaded.";
    return null;
  }
}
function governanceRoleById(roleId){
  return governanceRoles.find(role=>role.roleId===roleId)||null;
}
function cancelGovernanceRoleEdit({quiet=false}={}){
  const form=byId("owner-governance-create");
  governanceRoleEdit=null;
  if(form){
    form.reset();
    form.elements.roleId.readOnly=false;
    byId("owner-governance-create-submit").textContent="Create governance role";
    byId("owner-governance-edit-cancel").hidden=true;
  }
  if(!quiet)say("Governance role edit cancelled.");
}
function beginGovernanceRoleEdit(role){
  if(busy||role.status!=="active")return;
  governanceRoleEdit={...role};
  const form=byId("owner-governance-create");
  form.elements.roleId.value=role.roleId;form.elements.roleId.readOnly=true;
  form.elements.displayName.value=role.displayName||"";
  form.elements.description.value=role.description||"";
  byId("owner-governance-create-submit").textContent="Save governance role";
  byId("owner-governance-edit-cancel").hidden=false;
  form.scrollIntoView({behavior:"smooth",block:"center"});
  form.elements.displayName.focus({preventScroll:true});
}
function openGovernanceLifecycle(change){
  if(busy)return;
  governanceLifecycleChange=change;
  const form=byId("owner-governance-lifecycle-form");form.reset();
  const role=change.role||governanceRoleById(change.assignment?.roleId),
    actionLabel=change.type==="role"
      ?(change.mode==="restore"?"Restore role":"Archive role")
      :(change.mode==="restore"?"Restore school assignment":"End school assignment");
  byId("owner-governance-lifecycle-title").textContent=actionLabel;
  byId("owner-governance-lifecycle-target").textContent=
    (role?.displayName||role?.roleId||change.assignment?.roleId||"Governance role")+
    (change.type==="assignment"&&selected?" · "+selected.displayName:"");
  byId("owner-governance-lifecycle-help").textContent=change.type==="role"
    ?change.mode==="restore"
      ?"Restoring makes this policy-responsibility label available for assignment again. It does not grant any application permission."
      :"Archive only after active school assignments are ended. Historical assignments and audit events remain retained."
    :change.mode==="restore"
      ?"Restoring reactivates this policy-responsibility assignment only. The platform role definition must also be active."
      :"Ending removes this governance responsibility from the selected school without deleting its assignment history.";
  const confirm=byId("owner-governance-lifecycle-confirm");
  confirm.textContent=actionLabel;confirm.className="own-button "+(change.mode==="restore"?"":"warn");
  byId("owner-governance-lifecycle-dialog").showModal();
}
function renderGovernanceRoles(){
  const catalogHost=byId("owner-governance-catalog-list"),
    assignmentHost=byId("owner-governance-assignment-list");
  if(catalogHost){
    catalogHost.replaceChildren();
    const ordered=[...governanceRoles].sort((a,b)=>
      Number(a.status==="archived")-Number(b.status==="archived")||
      String(a.displayName||a.roleId).localeCompare(String(b.displayName||b.roleId)));
    for(const role of ordered){
      const card=document.createElement("article");
      card.style.cssText="display:flex;justify-content:space-between;align-items:flex-start;gap:.65rem;flex-wrap:wrap;border:1px solid var(--av-border,#e2e8f0);border-radius:10px;padding:.7rem;background:var(--av-surface-muted,#f8fafc)";
      const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
      name.textContent=role.displayName||role.roleId;meta.className="own-muted";
      meta.textContent=role.roleId+" · "+role.status+" · revision "+(role.revision||1)+(role.description?" · "+role.description:"");
      info.append(name,meta);
      const actions=document.createElement("div");actions.style.cssText="display:flex;gap:.4rem;flex-wrap:wrap";
      if(role.status==="active"){
        const edit=document.createElement("button");edit.type="button";edit.className="own-button";
        edit.textContent="Edit";edit.addEventListener("click",()=>beginGovernanceRoleEdit(role));actions.append(edit);
        const archive=document.createElement("button");archive.type="button";archive.className="own-button warn";
        archive.textContent="Archive";archive.addEventListener("click",()=>openGovernanceLifecycle({type:"role",mode:"archive",role}));actions.append(archive);
      }else if(role.status==="archived"){
        const restore=document.createElement("button");restore.type="button";restore.className="own-button";
        restore.textContent="Restore";restore.addEventListener("click",()=>openGovernanceLifecycle({type:"role",mode:"restore",role}));actions.append(restore);
      }
      card.append(info,actions);catalogHost.append(card);
    }
    if(!catalogHost.children.length){
      const empty=document.createElement("p");empty.className="own-muted";empty.textContent="No custom governance roles exist yet.";catalogHost.append(empty);
    }
  }
  if(assignmentHost){
    assignmentHost.replaceChildren();
    const ordered=[...schoolGovernanceAssignments].sort((a,b)=>
      Number(a.status==="ended")-Number(b.status==="ended")||
      String(governanceRoleById(a.roleId)?.displayName||a.roleId).localeCompare(String(governanceRoleById(b.roleId)?.displayName||b.roleId)));
    for(const assignment of ordered){
      const role=governanceRoleById(assignment.roleId),card=document.createElement("article");
      card.style.cssText="display:flex;justify-content:space-between;align-items:flex-start;gap:.65rem;flex-wrap:wrap;border:1px solid var(--av-border,#e2e8f0);border-radius:10px;padding:.7rem;background:var(--av-surface-muted,#f8fafc)";
      const info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("p");
      name.textContent=role?.displayName||assignment.roleId;meta.className="own-muted";
      meta.textContent=assignment.status+" · revision "+(assignment.revision||1)+
        (assignment.assignedAt?" · assigned "+new Date(assignment.assignedAt).toLocaleString():"");
      info.append(name,meta);
      const action=document.createElement("button");action.type="button";
      action.className="own-button "+(assignment.status==="active"?"warn":"");
      action.textContent=assignment.status==="active"?"End assignment":"Restore assignment";
      action.addEventListener("click",()=>openGovernanceLifecycle({
        type:"assignment",mode:assignment.status==="active"?"end":"restore",assignment,role
      }));
      card.append(info,action);assignmentHost.append(card);
    }
    if(!assignmentHost.children.length){
      const empty=document.createElement("p");empty.className="own-muted";
      empty.textContent="No governance-role assignment history is recorded for this school.";assignmentHost.append(empty);
    }
  }
}
async function loadGovernanceRoles(schoolId=selected?.schoolId){
  const turn=selectionEpoch;
  const message=byId("owner-governance-status"),select=byId("owner-governance-role-select");
  if(!message||!select||!schoolId)return null;
  const form=byId("owner-governance-assign");
  setFormReady(form,false);
  message.textContent="Loading governance roles…";
  try{
    const [catalog,assigned]=await Promise.all([
      execute("list_governance_roles"),execute("list_school_governance_roles",{schoolId})
    ]);
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    governanceRoles=catalog.roles||[];
    schoolGovernanceAssignments=assigned.roles||[];
    const assignmentIds=new Set(schoolGovernanceAssignments.map(role=>role.roleId)),
      activeAssignments=schoolGovernanceAssignments.filter(role=>role.status==="active"),
      available=governanceRoles.filter(role=>role.status==="active"&&!assignmentIds.has(role.roleId)),
      previous=select.value;
    select.replaceChildren();
    const blank=document.createElement("option");blank.value="";blank.textContent="Choose unassigned governance role…";select.append(blank);
    for(const role of available){
      const option=document.createElement("option");option.value=role.roleId;
      option.textContent=role.displayName+" · "+role.roleId;select.append(option);
    }
    if(available.some(role=>role.roleId===previous))select.value=previous;
    renderGovernanceRoles();
    setFormReady(form,available.length>0);
    message.textContent=activeAssignments.length?
      activeAssignments.length+" active governance role assignment"+(activeAssignments.length===1?"":"s")+" for "+selected.displayName+
        (available.length?" · "+available.length+" additional role"+(available.length===1?"":"s")+" available.":" · no additional unassigned active roles.")
      :"No active custom governance role is assigned to this school. School Admin remains the default data steward."+
        (available.length?" "+available.length+" role"+(available.length===1?" is":"s are")+" available to assign.":"");
    return {catalog:governanceRoles,assignments:schoolGovernanceAssignments};
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId){
      governanceRoles=[];schoolGovernanceAssignments=[];renderGovernanceRoles();
      message.textContent=error?.message||"Governance roles could not be loaded.";
    }
    return null;
  }
}

async function loadCutoverDecisions(schoolId=selected?.schoolId){
  const turn=selectionEpoch;
  const form=byId("owner-cutover-decisions"),message=byId("owner-cutover-decisions-status");
  if(!form||!message||!schoolId)return null;
  setFormReady(form,false);
  message.textContent="Loading owner decision record…";
  try{
    const result=await execute("get_cutover_decisions",{schoolId});
    if(turn!==selectionEpoch||selected?.schoolId!==schoolId)return null;
    const data=result.decisions||{};
    for(const name of ["institutionalAuthorityReference","calendarReference","privacyPolicyReference",
      "retentionPolicyReference","retentionMode","backupPolicyReference","dataStewardRole",
      "aiPermission","repositoryPermission","notes"]){
      const field=form.elements.namedItem(name);if(field)field.value=data[name]||"";
    }
    for(const name of ["firstAdminAcknowledged","schoolAdminConfigurationReviewed"]){
      const field=form.elements.namedItem(name);if(field)field.checked=data[name]===true;
    }
    setFormReady(form,true);
    const first=result.firstAdminUid||"not designated";
    message.textContent=result.decisions?
      "Decision record loaded. First school administrator: "+first+(result.firstAdminActive?" (active).":" (not active)."):
      "No decision record yet. First school administrator: "+first+(result.firstAdminActive?" (active).":" (not active).");
    return result;
  }catch(error){
    if(turn===selectionEpoch&&selected?.schoolId===schoolId)message.textContent=error?.message||"Owner decisions could not be loaded.";
    return null;
  }
}
function renderSchoolList(){
  const query=byId("owner-school-search").value.trim().toLocaleLowerCase(),state=byId("owner-school-state").value;
  const visible=schools.filter(school=>(!state||school.state===state)&&(!query||[school.displayName,school.schoolId].some(value=>String(value||"").toLocaleLowerCase().includes(query))));
  byId("owner-school-count").textContent=visible.length+" matching · "+schools.length+" loaded"+(selected&&!visible.some(school=>school.schoolId===selected.schoolId)?" · Selected institution is outside filter":"");
  const fragment=document.createDocumentFragment();
  for(const school of visible){
    const item=document.createElement("div");item.setAttribute("role","listitem");
    const button=document.createElement("button");button.type="button";button.dataset.schoolId=school.schoolId;
    button.setAttribute("aria-pressed",String(selected?.schoolId===school.schoolId));
    const name=document.createElement("strong");name.textContent=school.displayName;
    const meta=document.createElement("span");meta.className="own-muted";
    meta.textContent=school.state+" · "+school.schoolId+" · "+(school.tenantPurpose==="demo"?"demo":isLegacyProvisioning(school)?"legacy migration":"standard");
    button.append(name,meta);button.addEventListener("click",()=>{if(!busy&&selected?.schoolId!==school.schoolId){choose(school.schoolId);byId("owner-school-count").textContent=visible.length+" matching · "+schools.length+" loaded";if(selected?.schoolId===school.schoolId&&matchMedia("(max-width: 960px)").matches)byId("owner-current").focus();}});
    item.append(button);fragment.append(item);
  }
  if(!visible.length){const blank=document.createElement("p");blank.className="own-muted";blank.textContent=schools.length?"No matching institutions.":"No schools have been provisioned.";fragment.append(blank);}
  schoolList.replaceChildren(fragment);
}
byId("owner-open-selected").addEventListener("click",()=>{if(admitted()&&registryReady&&selected&&!actions.hidden)byId("owner-current").focus();});
byId("owner-return-directory").addEventListener("click",()=>{if(admitted()&&registryReady)byId("owner-school-search").focus();});
for(const id of ["owner-school-search","owner-school-state"])byId(id).addEventListener(id.endsWith("search")?"input":"change",renderSchoolList);
async function refresh(prefer=selected?.schoolId){
  const turn=workspaceEpoch;
  if(!currentWorkspace(turn)||registryLoading)throw Error("Verified platform workspace required.");
  registryLoading=true;byId("owner-registry-reload").disabled=true;
  try{
    const records=await execute("list");
    if(!currentWorkspace(turn))throw Error("Workspace changed.");
    if(!Array.isArray(records.schools))throw Error("Institution directory unavailable.");
    schools=records.schools;registryReady=true;
    const preferred=prefer?(schools.some(school=>school.schoolId===prefer)?prefer:null):schools[0]?.schoolId;
    choose(preferred,true);renderSchoolList();workspace.hidden=false;
    if(prefer&&!preferred)say("Requested school is not in the returned registry. Choose an institution explicitly.");
    return true;
  }finally{if(currentWorkspace(turn)){registryLoading=false;byId("owner-registry-reload").disabled=busy;}}
}
async function submit(form,action,fields){
  if(!admitted()||!registryReady||registryLoading||busy)return null;
  const turn=workspaceEpoch;
  if(scopedForms().includes(form)&&(!selected||form.dataset.schoolId!==fields.schoolId||
     form.dataset.selectionEpoch!==String(selectionEpoch)||form.dataset.scopeReady!=="true")){
    say("Wait for the selected school's form to load before recording a change.");return null;
  }
  if(!form.reportValidity())return null;
  const buttons=[...document.querySelectorAll(".own-button")].filter(button=>!button.disabled);
  busy=true;buttons.forEach(button=>button.disabled=true);
  for(const scoped of scopedForms())setFormReady(scoped,scoped.dataset.scopeReady==="true");
  say("Checking owner privileges and recording the action…");
  try {
    const response=await execute(action,fields);
    if(!currentWorkspace(turn))return null;
    const message="School operation recorded: "+action.replaceAll("_"," ")+".";
    form.reset();
    try{await refresh(response.schoolId||fields.schoolId);if(!currentWorkspace(turn))return null;say(message);}catch{
      if(currentWorkspace(turn)){clearRegistry();say(message+" Registry refresh failed. Reload and review before another change.");}
      return null;
    }
    return response;
  }catch(error){
    if(currentWorkspace(turn)){clearRegistry();say("School operation not confirmed. Reload the registry and review the recorded state before retrying.");}
    return null;
  }finally{
    if(currentWorkspace(turn)){busy=false;buttons.forEach(button=>button.disabled=false);
      for(const scoped of scopedForms())setFormReady(scoped,scoped.dataset.scopeReady==="true");
      byId("owner-registry-reload").disabled=false;updateCutoverAvailability();}
  }
}
function schoolSlug(value){
  return String(value||"").trim().toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,64).replace(/-+$/,"");
}
function showOnboardingStep(step){
  const host=byId("owner-onboarding");if(!host)return;
  host.hidden=false;
  host.querySelectorAll("[data-onboard-step]").forEach(node=>node.hidden=Number(node.dataset.onboardStep)!==step);
  host.querySelectorAll("[data-onboard-indicator]").forEach(node=>{
    const current=Number(node.dataset.onboardIndicator);
    node.dataset.active=String(current===step);
    node.dataset.complete=String(current<step);
  });
  host.scrollIntoView({behavior:"smooth",block:"nearest"});
}
function closeOnboarding(){const host=byId("owner-onboarding");if(host)host.hidden=true;}
function enterSchoolAssist(target="school-admin.html"){
  const schoolId=selected?.schoolId;if(!schoolId||!admitted()||!registryReady||busy)return;
  try{
    sessionStorage.setItem("Adminerva_platform_view_school",schoolId);
    sessionStorage.setItem("Adminerva_platform_view_role","schooladmin");
    sessionStorage.setItem("Adminerva_platform_test_mode","1");
    sessionStorage.setItem("Adminerva_platform_school_mode","assist");
  }catch{}
  const url=new URL(target,location.href);url.searchParams.set("schoolId",schoolId);
  location.href=url.href;
}
function enterSchoolPreview(role="schooladmin"){
  const schoolId=onboardingSchoolId||selected?.schoolId;if(!schoolId||!admitted()||!registryReady||busy)return;
  try{
    sessionStorage.setItem("Adminerva_platform_view_school",schoolId);
    sessionStorage.setItem("Adminerva_platform_view_role",role);
    sessionStorage.setItem("Adminerva_platform_test_mode","1");
    sessionStorage.setItem("Adminerva_platform_school_mode","preview");
  }catch{}
  location.href=role==="student"?"student-home.html":role==="teacher"?"teacher-home.html":"school-admin.html";
}
document.querySelectorAll("[data-owner-assist-target]").forEach(button=>{
  button.addEventListener("click",()=>{if(!busy&&selected)enterSchoolAssist(button.dataset.ownerAssistTarget||"school-admin.html");});
});
byId("owner-pilot-jump")?.addEventListener("click",()=>{
  if(!selected)return;
  const legacy=isLegacyProvisioning(selected);
  const target=legacy?
    (selected.state==="draft"?byId("owner-start-pilot"):
      selected.state==="pilot"?byId("owner-end-pilot"):byId("owner-actions")):
    byId("owner-standard-setup");
  target?.scrollIntoView({behavior:"smooth",block:"center"});
  const focusable=target?.querySelector("input,button,select,textarea,a");
  setTimeout(()=>focusable?.focus?.(),250);
});
byId("owner-onboarding-start")?.addEventListener("click",()=>{
  if(!admitted()||!registryReady||busy)return;
  onboardingSchoolId="";const form=byId("owner-create");form?.reset();
  if(form?.elements.schoolId)form.elements.schoolId.dataset.manual="false";
  showOnboardingStep(1);form?.elements.displayName?.focus();
});
byId("owner-onboarding-close")?.addEventListener("click",closeOnboarding);
byId("owner-onboarding-done")?.addEventListener("click",closeOnboarding);
const createForm=byId("owner-create");
createForm?.elements.displayName?.addEventListener("input",()=>{
  const idField=createForm.elements.schoolId;
  if(idField.dataset.manual!=="true")idField.value=schoolSlug(createForm.elements.displayName.value);
});
createForm?.elements.schoolId?.addEventListener("input",event=>{event.currentTarget.dataset.manual="true";});
byId("owner-create").addEventListener("submit",event=>{
  event.preventDefault();const f=event.currentTarget,d=new FormData(f);
  void (async()=>{
    const response=await submit(f,"create_draft",{schoolId:String(d.get("schoolId")||"").trim(),
      displayName:String(d.get("displayName")||"").trim()});
    if(!response)return;
    onboardingSchoolId=response.schoolId;
    const summary=byId("owner-onboarding-summary");
    if(summary)summary.textContent="“"+(selected?.displayName||response.schoolId)+"” is registered as a draft. Continue platform configuration now or preview the school workspace.";
    showOnboardingStep(2);
  })();
});
byId("owner-onboarding-admin")?.addEventListener("submit",event=>{
  event.preventDefault();if(!onboardingSchoolId)return;
  const f=event.currentTarget,d=new FormData(f);
  void (async()=>{
    let targetUid;
    try{targetUid=await resolveAccountUid(d.get("targetUid"));}catch(error){say(error?.message||"Administrator account lookup failed.");return;}
    const response=await submit(f,"grant_school_admin",{
      schoolId:onboardingSchoolId,targetUid,
      reason:String(d.get("reason")||"").trim()
    });
    if(response)showOnboardingStep(3);
  })();
});
byId("owner-onboarding-skip-admin")?.addEventListener("click",()=>showOnboardingStep(3));
byId("owner-onboarding-policies")?.addEventListener("click",()=>{
  closeOnboarding();
  if(onboardingSchoolId)choose(onboardingSchoolId);
  const target=byId("owner-standard-setup");
  target?.scrollIntoView({behavior:"smooth",block:"start"});
  target?.querySelector("a,button")?.focus();
});
byId("owner-onboarding-preview")?.addEventListener("click",()=>enterSchoolPreview("schooladmin"));
byId("owner-governance-edit-cancel").addEventListener("click",()=>cancelGovernanceRoleEdit());
byId("owner-governance-create").addEventListener("submit",event=>{
  event.preventDefault();const form=event.currentTarget,d=new FormData(form),edit=governanceRoleEdit;
  const action=edit?"update_governance_role":"create_governance_role",
    details={
      schoolId:selected?.schoolId||undefined,
      roleId:edit?edit.roleId:String(d.get("roleId")||"").trim().toLowerCase(),
      displayName:String(d.get("displayName")||"").trim(),
      description:String(d.get("description")||"").trim(),
      ...(edit?{expectedRevision:edit.revision}: {})
    };
  void (async()=>{
    const response=await submit(form,action,details);
    if(response){governanceRoleEdit=null;byId("owner-governance-edit-cancel").hidden=true;
      byId("owner-governance-create-submit").textContent="Create governance role";
      form.elements.roleId.readOnly=false;
    }
  })();
});
byId("owner-governance-assign").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const form=event.currentTarget,d=new FormData(form);
  void submit(form,"assign_governance_role",{
    schoolId:selected.schoolId,roleId:String(d.get("roleId")||"").trim(),
    reason:String(d.get("reason")||"").trim()
  });
});
byId("owner-governance-lifecycle-cancel").addEventListener("click",()=>{
  if(busy)return;governanceLifecycleChange=null;byId("owner-governance-lifecycle-dialog").close();
});
byId("owner-governance-lifecycle-dialog").addEventListener("cancel",event=>{
  if(busy)event.preventDefault();else governanceLifecycleChange=null;
});
byId("owner-governance-lifecycle-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(busy||!selected||!governanceLifecycleChange||!event.currentTarget.reportValidity())return;
  const form=event.currentTarget,d=new FormData(form),change=governanceLifecycleChange,
    reason=String(d.get("reason")||"").trim();
  let action,details;
  if(change.type==="role"){
    action=change.mode==="restore"?"restore_governance_role":"archive_governance_role";
    details={schoolId:selected.schoolId,roleId:change.role.roleId,
      expectedRevision:change.role.revision,reason};
  }else{
    action=change.mode==="restore"?"restore_governance_role_assignment":"end_governance_role_assignment";
    details={schoolId:selected.schoolId,roleId:change.assignment.roleId,
      expectedRevision:change.assignment.revision,reason};
  }
  void (async()=>{
    const response=await submit(form,action,details);
    if(response){governanceLifecycleChange=null;byId("owner-governance-lifecycle-dialog").close();}
  })();
});
byId("owner-designate-demo")?.addEventListener("submit",event=>{
  event.preventDefault();if(!selected||selected.state!=="draft"||selected.tenantPurpose==="demo"||isLegacyProvisioning(selected))return;
  const form=event.currentTarget,data=new FormData(form);
  if(String(data.get("confirmSchoolId")||"").trim()!==selected.schoolId){say("Enter the exact selected tenant ID.");return;}
  if(!confirm("Designate "+selected.displayName+" ("+selected.schoolId+") as a synthetic-only demonstration tenant and keep it in draft?"))return;
  void submit(form,"designate_demo",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    confirmSchoolId:String(data.get("confirmSchoolId")||"").trim(),confirmSyntheticOnly:data.get("confirmSyntheticOnly")==="on",
    reason:String(data.get("reason")||"").trim()});
});
byId("owner-registry-update")?.addEventListener("submit",event=>{
  event.preventDefault();if(!selected||selected.state==="archived")return;
  const f=event.currentTarget,d=new FormData(f);
  void submit(f,"update_registry",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    displayName:String(d.get("displayName")||"").trim(),
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-archive-school")?.addEventListener("submit",event=>{
  event.preventDefault();if(!selected||!["draft","suspended"].includes(selected.state))return;
  const f=event.currentTarget,d=new FormData(f);
  if(!confirm("Retire "+selected.displayName+"? The tenant and all historical data will be preserved, but normal school access will remain unavailable until reviewed restoration."))return;
  void submit(f,"archive_school",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-restore-school")?.addEventListener("submit",event=>{
  event.preventDefault();if(!selected||selected.state!=="archived")return;
  const f=event.currentTarget,d=new FormData(f);
  if(!confirm("Restore the retired tenant "+selected.displayName+" to its prior safe state? This will not activate production access."))return;
  void submit(f,"restore_archived_school",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-grant").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  void (async()=>{
    let targetUid;
    try{targetUid=await resolveAccountUid(d.get("targetUid"));}catch(error){say(error?.message||"Administrator account lookup failed.");return;}
    const response=await submit(f,"grant_school_admin",{schoolId:selected.schoolId,targetUid,
      reason:String(d.get("reason")||"").trim()});
    if(response)void loadSchoolAdmins(selected.schoolId);
  })();
});
byId("owner-admin-suspend").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  void (async()=>{
    let targetUid;
    try{targetUid=await resolveAccountUid(d.get("targetUid"),{allowDisabled:true});}catch(error){say(error?.message||"Administrator account lookup failed.");return;}
    const expectedMembershipRevision=reviewedAdminRevision(targetUid);
    if(!Number.isSafeInteger(expectedMembershipRevision)){
      say("Refresh the School Administrator list and choose the administrator again.");return;
    }
    if(!confirm("Suspend this school administrator for "+selected.displayName+"? This pauses all V4 access for that school membership."))return;
    const response=await submit(f,"suspend_school_admin",{schoolId:selected.schoolId,targetUid,expectedMembershipRevision,
      reason:String(d.get("reason")||"").trim()});
    if(response)void loadSchoolAdmins(selected.schoolId);
  })();
});
byId("owner-admin-restore").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  void (async()=>{
    let targetUid;
    try{targetUid=await resolveAccountUid(d.get("targetUid"));}catch(error){say(error?.message||"Administrator account lookup failed.");return;}
    const expectedMembershipRevision=reviewedAdminRevision(targetUid);
    if(!Number.isSafeInteger(expectedMembershipRevision)){
      say("Refresh the School Administrator list and choose the administrator again.");return;
    }
    const response=await submit(f,"restore_school_admin",{schoolId:selected.schoolId,targetUid,expectedMembershipRevision,
      reason:String(d.get("reason")||"").trim()});
    if(response)void loadSchoolAdmins(selected.schoolId);
  })();
});
byId("owner-start-pilot").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f),acknowledgements={
    limitedScopeReviewed:d.get("limitedScopeReviewed")==="on",
    legacyCompatibilityRequired:d.get("legacyCompatibilityRequired")==="on",
    productionNotAuthorized:d.get("productionNotAuthorized")==="on"
  };
  if(!Object.values(acknowledgements).every(Boolean)){say("Complete all controlled-pilot acknowledgements.");return;}
  if(!confirm("Start limited V4 pilot access for "+selected.displayName+" while keeping legacy compatibility?"))return;
  void submit(f,"start_pilot",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    scopeReference:String(d.get("scopeReference")||"").trim(),
    reason:String(d.get("reason")||"").trim(),acknowledgements});
});
byId("owner-end-pilot").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  if(!confirm("Return "+selected.displayName+" to draft access? Canonical pilot data will be preserved."))return;
  void submit(f,"end_pilot",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-activate").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  const attestation=Object.fromEntries(["institutionalDataAuthority","provenanceVerified","calendarConfigured","privacyPolicyApproved"]
    .map(name=>[name,d.get(name)==="on"]));
  if(!Object.values(attestation).every(Boolean)){say("Complete all required institutional attestations.");return;}
  if(!confirm("Activate "+selected.displayName+"? Only proceed with verified authority and readiness."))return;
  void submit(f,"activate",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    reason:String(d.get("reason")||"").trim(),attestation});
});
byId("owner-cutover-package").addEventListener("submit",async event=>{
  event.preventDefault();if(!selected||selected.schoolId!=="mcs-manila"||busy)return;
  const f=event.currentTarget;if(!f.reportValidity())return;
  const d=new FormData(f),file=d.get("packageFile");
  if(!(file instanceof File)||!file.size){say("Choose the generated MCS cutover package JSON.");return;}
  if(file.size>512000){say("Cutover package file is unexpectedly large. Regenerate the summary package.");return;}
  const schoolId=selected.schoolId,turn=selectionEpoch;
  let packageData;
  try{packageData=JSON.parse(await file.text());}
  catch{say("The selected cutover package is not valid JSON.");return;}
  if(busy||turn!==selectionEpoch||selected?.schoolId!==schoolId){say("School selection changed. Choose the package again.");return;}
  if(!confirm("Record this successful MCS cutover package for "+selected.displayName+"? This does not switch compatibility mode."))return;
  void submit(f,"record_mcs_cutover_package",{schoolId:selected.schoolId,package:packageData,
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-cutover-decisions").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  const decisions={
    institutionalAuthorityReference:String(d.get("institutionalAuthorityReference")||"").trim(),
    calendarReference:String(d.get("calendarReference")||"").trim(),
    privacyPolicyReference:String(d.get("privacyPolicyReference")||"").trim(),
    retentionPolicyReference:String(d.get("retentionPolicyReference")||"").trim(),
    retentionMode:String(d.get("retentionMode")||""),
    backupPolicyReference:String(d.get("backupPolicyReference")||"").trim(),
    dataStewardRole:String(d.get("dataStewardRole")||"school_admin").trim(),
    aiPermission:String(d.get("aiPermission")||""),
    repositoryPermission:String(d.get("repositoryPermission")||""),
    firstAdminAcknowledged:d.get("firstAdminAcknowledged")==="on",
    schoolAdminConfigurationReviewed:d.get("schoolAdminConfigurationReviewed")==="on",
    notes:String(d.get("notes")||"").trim()
  };
  void submit(f,"save_cutover_decisions",{schoolId:selected.schoolId,decisions,
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-setup-refresh")?.addEventListener("click",()=>{
  if(selected&&!isLegacyProvisioning(selected))void loadStandardSetup(selected.schoolId);
});
byId("owner-activate-standard")?.addEventListener("submit",event=>{
  event.preventDefault();if(!selected||isLegacyProvisioning(selected))return;
  const f=event.currentTarget,d=new FormData(f);
  if(!confirm("Activate "+selected.displayName+" for normal school operations?"))return;
  void submit(f,"activate_standard",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-readiness-refresh").addEventListener("click",()=>{
  if(selected)void loadReadiness(selected.schoolId);
});
byId("owner-cutover").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f),
    keys=["continuityBackupCaptured","migrationReconciled","rollbackReviewed","v4RoutesValidated"],
    attestation=Object.fromEntries(keys.map(key=>[key,d.get(key)==="on"]));
  if(!Object.values(attestation).every(Boolean)){say("Complete all cutover attestations.");return;}
  if(!confirm("Enable V4-only compatibility for "+selected.displayName+"? Legacy 3.x data is preserved, but migrated staff will be fenced from legacy global workspaces."))return;
  void submit(f,"set_compatibility_mode",{schoolId:selected.schoolId,expectedRevision:selected.revision,mode:"v4_only",
    reason:String(d.get("reason")||"").trim(),attestation});
});
byId("owner-cutover-rollback").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  if(!confirm("Restore legacy compatibility for "+selected.displayName+"? Canonical V4 data will remain unchanged."))return;
  void submit(f,"set_compatibility_mode",{schoolId:selected.schoolId,expectedRevision:selected.revision,mode:"legacy_allowed",
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-suspend").addEventListener("submit",event=>{
  event.preventDefault();if(!selected)return;
  const f=event.currentTarget,d=new FormData(f);
  if(!confirm("Suspend "+selected.displayName+"? All verified v4 school access will be denied."))return;
  void submit(f,"suspend",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    reason:String(d.get("reason")||"").trim()});
});
byId("owner-admin-list-refresh")?.addEventListener("click",()=>{
  if(selected&&!busy)void loadSchoolAdmins(selected.schoolId);
});
byId("owner-audit-refresh")?.addEventListener("click",()=>{
  if(selected&&!busy)void loadSchoolAudit(selected.schoolId);
});
byId("owner-resume-refresh")?.addEventListener("click",()=>{
  if(selected?.state==="suspended"&&!busy)void loadRecoveryStatus(selected.schoolId);
});
byId("owner-resume").addEventListener("submit",event=>{
  event.preventDefault();if(!selected||selected.state!=="suspended")return;
  const f=event.currentTarget,d=new FormData(f);
  if(!confirm("Restore normal access for "+selected.displayName+"? Existing membership suspensions and school policies will still apply."))return;
  void submit(f,"resume",{schoolId:selected.schoolId,expectedRevision:selected.revision,
    reason:String(d.get("reason")||"").trim()});
});
function clearRegistry(){
  ++workspaceEpoch;++selectionEpoch;registryReady=false;registryLoading=false;busy=false;selected=null;schools=[];schoolAdmins=[];governanceRoles=[];schoolGovernanceAssignments=[];governanceRoleEdit=null;governanceLifecycleChange=null;latestReadiness=null;latestCutoverPackage=null;onboardingSchoolId="";
  workspace.hidden=true;actions.hidden=true;closeOnboarding();
  for(const id of ["owner-schools","owner-admin-list","owner-audit-list","owner-governance-catalog-list","owner-governance-assignment-list","owner-governance-role-select","owner-demo-review-result","owner-demo-candidate-result","owner-demo-student-result","owner-resume-readiness","owner-setup-readiness","owner-readiness"])byId(id)?.replaceChildren();
  for(const id of ["owner-current","owner-current-status","owner-pilot-summary","owner-admin-summary","owner-setup-summary","owner-state-summary","owner-audit-status","owner-admin-list-status","owner-governance-status","owner-cutover-package-status","owner-cutover-decisions-status","owner-onboarding-summary"])if(byId(id))byId(id).textContent="";
  resetSchoolForms();cancelGovernanceRoleEdit({quiet:true});
  for(const id of ["owner-create","owner-onboarding-admin","owner-governance-lifecycle-form"])byId(id)?.reset();
  const lifecycle=byId("owner-governance-lifecycle-dialog");if(lifecycle?.open)lifecycle.close();
  byId("owner-open-selected").hidden=true;
  byId("owner-school-search").value="";byId("owner-school-count").textContent="Directory not loaded.";
  byId("owner-registry-reload").disabled=!admitted();
}
// Workspace lifecycle starts here.
let initialRoutePending=true;
async function reloadRegistry(prefer){
 if(!admitted()||busy||registryLoading)return;
 const turn=workspaceEpoch;
 try{
  await refresh(prefer);
  if(currentWorkspace(turn)&&(!prefer||selected))say("School Registry loaded. School-specific private academic records are never displayed here.");
 }catch{
  if(currentWorkspace(turn)){clearRegistry();say("School Registry unavailable. Verify access and reload before making any changes.");}
 }
}
function reconcileWorkspace(){
 const user=auth.currentUser,uid=user?.emailVerified&&platformWorkspaceAdmitted(byId("adminerva-nav")?.dataset,user.uid)?user.uid:"";
 if(uid&&uid===workspaceOwner)return;
 workspaceOwner=uid;clearRegistry();
 if(!uid){say(user?"Waiting for verified platform workspace access…":"Sign in with a verified Platform Administrator account.");return;}
 const prefer=initialRoutePending?new URL(location.href).searchParams.get("schoolId")||undefined:undefined;
 initialRoutePending=false;void reloadRegistry(prefer);
}
byId("owner-registry-reload").addEventListener("click",()=>void reloadRegistry(selected?.schoolId));
document.addEventListener("adminerva:role-ready",reconcileWorkspace);
onAuthStateChanged(auth,()=>{workspaceOwner="";reconcileWorkspace();});
