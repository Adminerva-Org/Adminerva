import {platformWorkspaceAdmitted,platformScopedRequest} from "./platform-operations-attention.mjs?v=20261225-resilience1";
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {setApplicationState} from "./application-state.mjs?v=20261227-ux1";
import {demoMailbox,matchesDemoMailbox} from "./demo-account-discovery.mjs?v=20261225-demo-directory1";
import {createDemoVaultControls} from "./demo-credential-vault.mjs?v=20261226-recovery1";
import {sendPasswordResetEmail,onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";

const el=id=>document.getElementById(id);
const functions=getFunctions(app,"asia-southeast1");
const usersApi=httpsCallable(functions,"platformUsers");
const peopleApi=httpsCallable(functions,"peopleDirectory");
const vaultApi=httpsCallable(functions,"platformDemoCredentials");
let workspaceOwner="",workspaceEpoch=0;
const admitted=()=>Boolean(auth.currentUser?.emailVerified&&workspaceOwner===auth.currentUser.uid&&platformWorkspaceAdmitted(el("adminerva-nav").dataset,workspaceOwner));
const current=turn=>turn===workspaceEpoch&&admitted();
const scopedCall=(call,fields)=>platformScopedRequest(call,fields,{capture:()=>workspaceEpoch,isCurrent:current,onDenied:()=>{workspaceOwner="";clearWorkspace();status.textContent="Backend access denied. Account data cleared. Reload and verify Platform Administrator access before continuing.";}});
const api=fields=>scopedCall(usersApi,fields),schoolAccessApi=fields=>scopedCall(peopleApi,fields);
const list=el("pu-list"),status=el("pu-status"),dialog=el("pu-detail"),createDialog=el("pu-create-dialog");
let displayPage=0,directoryLoaded=false,directoryError=false,creationNeedsRefresh=false,selectedDemoMailbox="";
const displayPageSize=30;
let items=[],busy=false,listRun=0,detailRun=0,currentAccount=null,currentMemberships=[],currentTestAccount={active:false,status:"none",revision:0},testSchoolTargets=null;

const vault=createDemoVaultControls({el,call:vaultApi,isCurrent:()=>admitted()&&dialog.open&&Boolean(currentAccount),isBusy:()=>busy});
let resetLinkEpoch=0;
function clearResetLink(){
  resetLinkEpoch++;
  el("pu-reset-link").value="";
  el("pu-reset-output").hidden=true;
  delete el("pu-reset-status").dataset.avState;el("pu-reset-status").textContent="";
}
function resetLegacyVault(){
  vault.reset();
  el("pu-vault-legacy").open=false;
  el("pu-vault-legacy").hidden=true;
}
function recoveryLink(value){
  try{
    const url=new URL(value);
    return url.origin==="https://"+app.options.authDomain&&url.pathname==="/__/auth/action"&&
      url.searchParams.get("mode")==="resetPassword"&&url.searchParams.get("oobCode")?url.href:null;
  }catch{return null;}
}

function node(tag,className="",text=""){
  const out=document.createElement(tag);
  if(className)out.className=className;
  if(text!==undefined)out.textContent=text;
  return out;
}
function accountState(item){
  if(item.disabled)return "Disabled";
  return item.emailVerified?"Enabled · verified":"Enabled · email unverified";
}
function when(value){
  if(!value)return "Never / unavailable";
  const date=new Date(value);
  return Number.isNaN(date.getTime())?String(value):date.toLocaleString();
}
function setBusy(value,message=""){
  busy=value;
  for(const id of ["pu-refresh","pu-demo-show","pu-create","pu-consent-open","pu-save-profile","pu-reset-password","pu-platform-authority","pu-lifecycle","pu-create-submit","pu-test-toggle","pu-test-grant"]){
    const target=el(id);if(target)target.disabled=value||!admitted()||(id==="pu-create"&&creationNeedsRefresh);
  }
  if(message)status.textContent=message;
  el("pu-reset-password").disabled=value||!admitted()||!currentAccount||currentAccount.disabled||!currentAccount.email;
  vault.render();
}
function sortItems(){
  items.sort((a,b)=>(a.displayName||a.email||a.uid).localeCompare(b.displayName||b.email||b.uid));
}
function replaceItem(account){
  const index=items.findIndex(item=>item.uid===account.uid);
  if(index>=0)items[index]=account;else items.push(account);
  sortItems();
}
function visible(item,{query,account,role}){
  if(selectedDemoMailbox&&!matchesDemoMailbox(item.email,selectedDemoMailbox))return false;
  if(query&&![item.displayName,item.email,item.uid].some(value=>String(value||"").toLocaleLowerCase("en").includes(query)))return false;
  if(account==="enabled"&&item.disabled)return false;
  if(account==="disabled"&&!item.disabled)return false;
  if(account==="verified"&&!item.emailVerified)return false;
  if(account==="unverified"&&item.emailVerified)return false;
  if(role==="platform_admin"&&!item.platformAdmin)return false;
  if(role==="platform_admin_archived"&&item.platformAdminStatus!=="archived")return false;
  if(role==="standard"&&item.platformAdminStatus!=="none")return false;
  return true;
}
function render(){
  const filters={query:el("pu-search").value.trim().toLocaleLowerCase("en"),account:el("pu-account-filter").value,role:el("pu-role-filter").value};
  const rows=[],metrics={total:items.length,enabled:0,disabled:0,unverified:0,admins:0};let demoCount=0;
  for(const item of items){
    if(visible(item,filters))rows.push(item);
    if(item.disabled)metrics.disabled++;else metrics.enabled++;
    if(!item.emailVerified)metrics.unverified++;
    if(item.platformAdmin)metrics.admins++;
    if(selectedDemoMailbox&&matchesDemoMailbox(item.email,selectedDemoMailbox))demoCount++;
  }
  const fragment=document.createDocumentFragment();
  el("pu-directory-title").textContent=selectedDemoMailbox?"Demo accounts matching mailbox":"Account directory";
  el("pu-demo-clear").hidden=!selectedDemoMailbox;
  if(selectedDemoMailbox){
    const count=demoCount;
    el("pu-demo-status").textContent=directoryLoaded?count+" existing login"+(count===1?"":"s")+" match this mailbox. Manage an account to review its school memberships or generate a recovery link.":directoryError?"Directory unavailable. Refresh to retry.":"Waiting for verified account directory.";
  }
  const pages=Math.max(1,Math.ceil(rows.length/displayPageSize));displayPage=Math.max(0,Math.min(displayPage,pages-1));
  const start=displayPage*displayPageSize,end=Math.min(start+displayPageSize,rows.length);
  for(const [id,value] of Object.entries(metrics))el("pu-stat-"+id).textContent=directoryLoaded?String(value):"—";
  el("pu-count").textContent=directoryLoaded?rows.length+" matching · "+items.length+" total":"Unavailable";
  el("pu-page-label").textContent=directoryLoaded&&rows.length?(start+1)+"–"+end+" of "+rows.length:"—";
  el("pu-page-back").disabled=!directoryLoaded||displayPage===0;el("pu-page-forward").disabled=!directoryLoaded||displayPage>=pages-1;
  if(!directoryLoaded||!rows.length){
    list.replaceChildren(node("p","text-sm text-slate-600 py-8 text-center",!directoryLoaded?(directoryError?"Account directory unavailable. Refresh to retry.":"Waiting for verified account directory."):items.length?
      "No accounts match the current search and filters.":"No Firebase Auth accounts were returned."));
    return;
  }
  for(const item of rows.slice(start,end)){
    const row=node("article","pu-account-row");
    const info=node("div","min-w-0");
    info.append(
      node("strong","block break-words",item.displayName||item.email||"Unnamed account"),
      node("p","text-xs text-slate-600 mt-1 break-words",
        [item.email||"No email",accountState(item),
          item.platformAdminStatus==="active"?"Platform Admin":
          item.platformAdminStatus==="archived"?"Platform Admin retired":"Standard user"].join(" · "))
    );
    const actions=node("div","flex flex-wrap items-center gap-2");

    const open=node("button","pu-btn","Manage");open.type="button";
    open.addEventListener("click",()=>void openDetail(item));
    if(selectedDemoMailbox&&item.email){
      const copy=node("button","pu-btn","Copy email");copy.type="button";
      copy.addEventListener("click",async()=>{
        const turn=workspaceEpoch;if(!current(turn)||!directoryLoaded||!matchesDemoMailbox(item.email,selectedDemoMailbox))return;
        try{await navigator.clipboard.writeText(item.email);if(current(turn))el("pu-demo-status").textContent="Login email copied.";}catch{if(current(turn))el("pu-demo-status").textContent="Clipboard unavailable. Select the displayed email and copy it manually.";}
      });actions.append(copy);
    }
    actions.append(open);row.append(info,actions);fragment.append(row);
  }
  list.replaceChildren(fragment);
}
async function loadAll(){
  if(!admitted()||busy)return;
  const turn=workspaceEpoch,run=++listRun;setBusy(true,"Loading the complete platform account directory…");directoryLoaded=false;directoryError=false;items=[];displayPage=0;render();
  try{
    const result=(await api({action:"list_all"})).data;
    if(run!==listRun||!current(turn))return;
    if(!Array.isArray(result.items))throw new Error("Account directory response unavailable.");
    items=result.items;directoryLoaded=true;creationNeedsRefresh=false;
    sortItems();render();
    status.textContent=items.length+" platform account"+(items.length===1?"":"s")+" loaded. Search and filters apply to the complete directory.";
  }catch(error){
    if(run!==listRun||!current(turn))return;
    items=[];directoryLoaded=false;directoryError=true;render();status.textContent=error?.message||"The complete user directory could not be loaded.";
  }finally{if(run===listRun&&current(turn))setBusy(false);}
}
function detailTile(label,value){
  const box=node("div","rounded-xl border border-slate-200 bg-slate-50 p-3");
  box.append(node("span","text-xs text-slate-500",label),node("strong","block mt-1 break-words",value));
  return box;
}

function enterSchoolAssist({schoolId,personId,enrollmentMode}){
  if(!admitted()||!schoolId||!personId)return;
  try{
    sessionStorage.setItem("Adminerva_platform_view_school",schoolId);
    sessionStorage.setItem("Adminerva_platform_view_role","schooladmin");
    sessionStorage.setItem("Adminerva_platform_test_mode","1");
    sessionStorage.setItem("Adminerva_platform_school_mode","assist");
  }catch{}
  const target=enrollmentMode==="canonical"?"school-enrollment.html":"people-access.html";
  const url=new URL(target,location.href);
  url.searchParams.set("schoolId",schoolId);
  url.searchParams.set("personId",personId);
  if(enrollmentMode!=="canonical")url.hash="classes";
  location.href=url.href;
}
function selectedTestSchool(){
  return testSchoolTargets?.find(item=>item.schoolId===el("pu-test-school")?.value)||null;
}
async function suspendTestSchoolAccess(membership){
  if(!admitted()||busy||!currentAccount||!membership?.testStudentAccess||membership.status!=="active")return;
  const reason=testStudentReason();if(!reason)return;
  if(!confirm("Suspend this test student's access to “"+membership.schoolName+"”? Historical school records and the test person will be preserved."))return;
  const turn=workspaceEpoch,uid=currentAccount.uid;
  setBusy(true,"Suspending test student school access…");
  el("pu-test-status").textContent="Suspending the reviewed school membership through System Admin Assist…";
  try{
    await schoolAccessApi({
      schoolId:membership.schoolId,action:"suspend_access",
      targetUid:uid,expectedRevision:membership.revision,reason,platformMode:"assist"
    });
    if(!current(turn))return;
    await fetchDetail(uid);
    if(!current(turn))return;
    el("pu-test-status").textContent="Test student access suspended for "+membership.schoolName+
      ". Historical school records were preserved.";
  }catch(error){if(current(turn))el("pu-test-status").textContent=error?.message||"Test student school access could not be suspended.";}
  finally{if(current(turn)){setBusy(false);renderTestControls();}}
}
function renderTestControls(){
  const active=currentTestAccount?.active===true,account=currentAccount;
  const state=el("pu-test-state"),toggle=el("pu-test-toggle"),grant=el("pu-test-grant"),
    select=el("pu-test-school"),note=el("pu-test-school-note");
  if(!state||!toggle||!grant||!select||!note)return;
  select.disabled=busy;
  if(String(currentTestAccount?.status||"").startsWith("demo_")){
    const canRetire=currentTestAccount.status==="demo_reserved",staged=currentTestAccount.demoStaged===true;
    state.textContent=(canRetire?(staged?"Staged demo identity":"Demo-only reservation"):currentTestAccount.status==="demo_retired"?(staged?"Staged identity quarantined":"Demo reservation retired"):"Demo reservation requires review")+" · "+(currentTestAccount.demoSchoolId||"review required")+" · No ordinary school access";
    toggle.textContent=canRetire?(staged?"Quarantine staged identity":"Retire demo reservation"):"Demo-only restriction";toggle.className="pu-btn warn";toggle.disabled=busy||!canRetire;grant.disabled=true;select.disabled=true;
    note.textContent=staged?"Quarantine preserves the linked person, suspended membership and school history. It does not unlink the account, transfer records or release ordinary access.":canRetire?"Retirement preserves the identity restriction and audit history. It does not release this account to ordinary school or platform access.":"This account remains restricted. Conversion and ordinary access are not available.";return;
  }
  state.textContent=active
    ?"Test student designation active · revision "+(currentTestAccount.revision||1)
    :"Not designated as a test student";
  toggle.textContent=active?"Retire test designation":"Designate as test student";
  toggle.className="pu-btn "+(active?"warn":"");
  toggle.disabled=busy||Boolean(account?.disabled)||Boolean(account?.platformAdmin)||(!active&&!account?.emailVerified);
  if(!active&&!account?.emailVerified)state.textContent+=" · Verify the login email before designation.";
  if(account?.disabled)state.textContent+=" · Restore the login account first.";
  if(account?.platformAdmin)state.textContent+=" · Platform Administrator accounts are ineligible.";

  const previous=select.value;
  select.replaceChildren(new Option(testSchoolTargets?"Choose target school":"Loading schools…",""));
  for(const school of testSchoolTargets||[]){
    const label=school.name+" · "+(school.enrollmentMode==="canonical"?"canonical":"legacy-compatible")+
      (school.productionAuthorized?" · production":"");
    select.add(new Option(label,school.schoolId));
  }
  if((testSchoolTargets||[]).some(item=>item.schoolId===previous))select.value=previous;
  const target=selectedTestSchool();
  const existing=target?currentMemberships.find(item=>item.schoolId===target.schoolId):null;
  if(!target){
    note.textContent="Choose an active or pilot school. Existing school history is never moved or deleted.";
  }else if(existing?.status==="active"&&(existing.roles||[]).includes("student")){
    note.textContent="This test student already has active student access to "+target.name+". Use Manage placement below to change its section.";
  }else{
    note.textContent=(target.productionAuthorized
      ?"Production school selected. This action is audited and should be used only for an explicitly designated test account. "
      :"")+(target.enrollmentMode==="canonical"
      ?"After access is added, use Enrollment & Registration for official section placement."
      :"After access is added, use People & Access compatibility placement to choose the section.");
  }
  grant.textContent=existing?.status==="suspended"?"Restore student access":"Add student access";
  grant.disabled=busy||!active||!target||Boolean(account?.disabled)||Boolean(account?.platformAdmin)||
    Boolean(existing?.status==="active"&&(existing.roles||[]).includes("student"));
}
async function ensureTestSchoolTargets(){
  const turn=workspaceEpoch;if(!current(turn))return;
  if(testSchoolTargets){renderTestControls();return testSchoolTargets;}
  try{
    const result=(await api({action:"list_test_school_targets"})).data;
    if(!current(turn))return;
    testSchoolTargets=Array.isArray(result.schools)?result.schools:[];
  }catch(error){
    if(!current(turn))return;
    el("pu-test-status").textContent=error?.message||"School targets could not be loaded.";
    testSchoolTargets=null;
  }
  renderTestControls();return testSchoolTargets;
}
function populateDetail(result){
  const account=result.account;currentAccount=account;
  currentMemberships=Array.isArray(result.memberships)?result.memberships:[];
  currentTestAccount=result.testAccount&&typeof result.testAccount==="object"?result.testAccount:{active:false,status:"none",revision:0};
  el("pu-vault-legacy").open=false;
  const legacyVisible=matchesDemoMailbox(account.email,selectedDemoMailbox)||String(currentTestAccount.status||"").startsWith("demo_")||currentMemberships.some(row=>row.schoolState==="draft"&&row.productionAuthorized===false&&row.roles?.includes("school_admin"));
  el("pu-vault-legacy").hidden=!legacyVisible;
  vault.configure({target:account,memberships:currentMemberships,testAccount:currentTestAccount,operatorGrant:items.find(item=>item.uid===workspaceOwner)?.platformAdminStatus,visible:legacyVisible,legacy:true});
  el("pu-detail-title").textContent=account.displayName||account.email||"User account";
  el("pu-detail-meta").textContent=(account.email||"No email")+" · "+account.uid;
  el("pu-open-logs").href="platform-logs.html?uid="+encodeURIComponent(account.uid);
  el("pu-detail-account").replaceChildren(
    detailTile("Account state",accountState(account)),
    detailTile("Platform role",account.platformAdminStatus==="active"?"Platform Administrator":
      account.platformAdminStatus==="archived"?"Platform Administrator · retired":"Standard user"),
    detailTile("Created",when(account.createdAt)),
    detailTile("Last sign-in",when(account.lastSignInAt)),
    detailTile("Providers",(account.providers||[]).join(", ")||"Unavailable")
  );
  el("pu-profile-name").value=account.displayName||"";
  clearResetLink();
  el("pu-reset-password").disabled=busy||account.disabled||!account.email;
  el("pu-action-status").textContent="";
  const authority=el("pu-platform-authority");
  authority.textContent=account.platformAdminStatus==="active"?"Retire Platform Admin":
    account.platformAdminStatus==="archived"?"Restore Platform Admin":"Grant Platform Admin";
  authority.className="pu-btn "+(account.platformAdminStatus==="active"?"warn":"");
  authority.disabled=busy||account.disabled;

  const lifecycle=el("pu-lifecycle");
  lifecycle.textContent=account.disabled?"Restore account":"Disable account";
  lifecycle.className="pu-btn "+(account.disabled?"success":"warn");
  lifecycle.disabled=busy||(!account.disabled&&account.platformAdmin);

  renderTestControls();
  void ensureTestSchoolTargets();
  const host=el("pu-memberships");host.replaceChildren();
  for(const membership of result.memberships||[]){
    const card=node("article","rounded-xl border border-slate-200 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3");
    const info=node("div","min-w-0");
    info.append(
      node("strong","block break-words",membership.schoolName),
      node("p","text-xs text-slate-600 mt-1 break-words",
        membership.schoolId+" · "+membership.schoolState+" · "+membership.status+" · "+((membership.roles||[]).join(", ")||"no active school role"))
    );
    const actions=node("div","flex flex-wrap gap-2 shrink-0");
    const link=node("a","pu-btn","Open School Registry");link.href="owner-schools.html?schoolId="+encodeURIComponent(membership.schoolId);
    actions.append(link);
    if(currentTestAccount.active&&membership.status==="active"&&(membership.roles||[]).includes("student")&&membership.personId){
      const placement=node("button","pu-btn primary","Manage placement");placement.type="button";
      placement.addEventListener("click",()=>enterSchoolAssist(membership));
      actions.append(placement);
    }
    if(currentTestAccount.active&&membership.testStudentAccess===true&&membership.status==="active"){
      const suspend=node("button","pu-btn warn","Suspend test access");suspend.type="button";
      suspend.addEventListener("click",()=>void suspendTestSchoolAccess(membership));
      actions.append(suspend);
    }
    card.append(info,actions);host.append(card);
  }
  if(!host.children.length)host.append(node("p","text-sm text-slate-600 py-4","No indexed school memberships are attached to this account."));
  el("pu-detail-status").textContent=(result.memberships||[]).length+" school membership"+((result.memberships||[]).length===1?"":"s")+" loaded.";
  el("pu-test-status").textContent="";
}
async function fetchDetail(uid){
  const turn=workspaceEpoch;
  const result=(await api({action:"get",uid})).data;
  if(!current(turn)||!dialog.open||currentAccount?.uid!==uid||result.account?.uid!==uid)throw Error("Account review changed.");
  populateDetail(result);replaceItem(result.account);render();
  return result;
}
async function openDetail(item){
  if(!admitted()||busy)return;
  const turn=workspaceEpoch,run=++detailRun;
  resetLegacyVault();clearResetLink();el("pu-reset-password").disabled=true;currentAccount=null;currentMemberships=[];currentTestAccount={active:false,status:"none",revision:0};
  el("pu-test-reason").value="";
  el("pu-test-status").textContent="";
  el("pu-detail-title").textContent=item.displayName||item.email||"User account";
  el("pu-detail-meta").textContent=item.email||item.uid;
  el("pu-detail-account").replaceChildren(detailTile("Account","Loading…"));
  el("pu-memberships").replaceChildren();
  el("pu-detail-status").textContent="Loading school membership metadata…";
  dialog.showModal();
  try{
    const result=(await api({action:"get",uid:item.uid})).data;
    if(run!==detailRun||!dialog.open||!current(turn))return;
    if(result.account?.uid!==item.uid)throw Error("Account review scope mismatch.");
    populateDetail(result);replaceItem(result.account);render();
  }catch(error){
    if(run!==detailRun||!dialog.open||!current(turn))return;
    el("pu-detail-status").textContent=error?.message||"User details could not be loaded.";
  }
}
function administrativeReason(action){
  const labels={update_profile:"Update profile",grant_platform_admin:"Grant Platform Administrator authority",
    archive_platform_admin:"Retire Platform Administrator authority",restore_platform_admin:"Restore Platform Administrator authority",
    disable:"Disable account",restore:"Restore account"};
  const value=prompt((labels[action]||"Change account")+" for "+(currentAccount.email||currentAccount.uid)+". Enter the audit reason (at least 12 characters).");
  if(value===null)return null;
  const clean=value.trim();
  if(clean.length<12||clean.length>500){
    el("pu-action-status").textContent="Enter an administrative reason of 12–500 characters.";return null;
  }
  return clean;
}
function testStudentReason(){
  const input=el("pu-test-reason"),value=input.value.trim();
  if(value.length<12){
    el("pu-test-status").textContent="Enter a reason of at least 12 characters in Test student mobility before making this change.";
    input.focus();
    return null;
  }
  return value;
}
async function runDetailAction(action,payload,message){
  if(!admitted()||busy||!currentAccount)return;
  const turn=workspaceEpoch,uid=currentAccount.uid;
  const reason=action==="reset_password"?"Administrator requested a password reset link.":action==="update_profile"?"Administrator updated account display name.":administrativeReason(action);
  if(!reason||!current(turn)||currentAccount?.uid!==uid||!dialog.open)return;
  vault.invalidate();clearResetLink();
  const resetTurn=resetLinkEpoch,actionStatus=el(action==="reset_password"?"pu-reset-status":"pu-action-status");
  setBusy(true,message);
  setApplicationState(actionStatus,action==="reset_password"?"loading":"saving",message);
  try{
    const result=(await api({action,uid,reason,...payload})).data;
    if(!current(turn)||currentAccount?.uid!==uid)return;
    if(result.account){if(result.account.uid!==uid)throw Error("Account response scope mismatch.");replaceItem(result.account);render();}
    if(action==="reset_password"){
      if(resetTurn!==resetLinkEpoch||!dialog.open)return;
      const url=recoveryLink(result.resetLink);
      if(!url)throw Error("The password reset link could not be verified.");
      el("pu-reset-link").value=url;el("pu-reset-output").hidden=false;
    }else await fetchDetail(uid);
    if(!current(turn))return;
    setApplicationState(actionStatus,"saved",
      action==="update_profile"?"Account profile updated.":
      action==="disable"?"Account disabled. Historical school records were not deleted.":
      action==="restore"?"Account restored and may sign in again.":
      action==="grant_platform_admin"?"Platform Administrator authority granted.":
      action==="archive_platform_admin"?"Platform Administrator authority retired. The login account was not deleted.":
      action==="restore_platform_admin"?"Platform Administrator authority restored.":
      "Password reset link generated. Share it only through a trusted channel.");
  }catch(error){
    if(current(turn)&&(action!=="reset_password"||resetTurn===resetLinkEpoch))setApplicationState(actionStatus,"error",error?.message||"The account operation could not be completed.");
  }finally{
    if(current(turn)){setBusy(false);
    if(currentAccount){
      el("pu-lifecycle").disabled=busy||(!currentAccount.disabled&&currentAccount.platformAdmin);
      el("pu-platform-authority").disabled=busy||currentAccount.disabled;
      renderTestControls();
    }}
  }
}
async function copyInput(input,statusTarget){
  const turn=workspaceEpoch,value=input.value,resetTurn=resetLinkEpoch;
  const active=()=>current(turn)&&input.value===value&&Boolean(input.closest("dialog")?.open)&&(input.id!=="pu-reset-link"||resetTurn===resetLinkEpoch);
  if(!value||!active())return;
  try{await navigator.clipboard.writeText(value);if(active())setApplicationState(statusTarget,"saved","Link copied to clipboard.");}
  catch{
    if(!active())return;
    let copied=false;
    try{input.focus();input.select();copied=document.execCommand("copy")===true;}catch{}
    if(active())setApplicationState(statusTarget,copied?"saved":"attention",copied?"Link copied to clipboard.":"Automatic copy unavailable. Copy the selected link manually if needed.");
  }
}

for(const id of ["pu-search","pu-account-filter","pu-role-filter"])el(id).addEventListener(id==="pu-search"?"input":"change",()=>{displayPage=0;render();});
el("pu-page-back").addEventListener("click",()=>{displayPage--;render();});
el("pu-page-forward").addEventListener("click",()=>{displayPage++;render();});
el("pu-refresh").addEventListener("click",()=>void loadAll());
function applyDemoMailbox(value){
  if(!admitted()||busy)return;
  const mailbox=demoMailbox(value);
  if(!mailbox){el("pu-demo-status").textContent="Enter the base Gmail address without a plus alias.";el("pu-demo-mailbox").focus();return;}
  selectedDemoMailbox=mailbox;el("pu-demo-mailbox").value=mailbox;
  for(const id of ["pu-search","pu-account-filter","pu-role-filter"])el(id).value="";
  displayPage=0;render();
}
el("pu-demo-show").addEventListener("click",()=>applyDemoMailbox(el("pu-demo-mailbox").value));
el("pu-demo-mailbox").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();applyDemoMailbox(event.currentTarget.value);}});
el("pu-demo-clear").addEventListener("click",()=>{if(!admitted()||busy)return;selectedDemoMailbox="";el("pu-demo-mailbox").value="";el("pu-demo-status").textContent="Enter a base Gmail address to find its existing aliases.";displayPage=0;render();});
const consentDialog=el("pu-consent-dialog"),consentPreview=el("pu-consent-preview"),consentApply=el("pu-consent-apply"),consentInput=el("pu-consent-accounts"),consentConfirm=el("pu-consent-confirm"),consentResult=el("pu-consent-result");
let eligibleConsent=[],consentRowsSnapshot=[],consentBusy=false,consentVersion=0;
function invalidateConsent(){++consentVersion;eligibleConsent=[];consentRowsSnapshot=[];consentConfirm.checked=false;consentApply.disabled=true;consentResult.replaceChildren();}
function consentRows(rows){
  const labels={eligible:"Ready to initialize",initialized:"Enabled",already_enabled:"Already enabled",existing_choice_preserved:"Saved choice preserved",v4_only_legacy_unavailable:"V4 only · legacy collector unavailable",no_active_legacy_student:"No eligible legacy student",account_ineligible:"Not eligible",account_missing:"Account no longer exists"};
  consentResult.replaceChildren();
  const counts=new Map();for(const row of rows)counts.set(row.status,(counts.get(row.status)||0)+1);
  consentResult.append(node("p","font-semibold text-sm", [...counts].map(([key,count])=>count+" "+(labels[key]||key)).join(" · ")));
  const browserLabels={on:"On",default_on:"Default on",off:"Off"};
  const researchLabels={on_if_school_eligible:"On if school eligible",off:"Off",not_designated:"Not designated"};
  const browserCounts=new Map();for(const row of rows)if(row.browserPreference)browserCounts.set(row.browserPreference,(browserCounts.get(row.browserPreference)||0)+1);
  if(browserCounts.size)consentResult.append(node("p","text-xs text-slate-600","Browser diagnostics: "+[...browserCounts].map(([key,count])=>count+" "+browserLabels[key]).join(" · ")));
  const listing=node("div","max-h-60 overflow-auto divide-y");
  for(const row of rows){
    const item=items.find(x=>x.uid===row.uid),entry=node("div","py-2");
    entry.append(node("p","text-xs font-semibold break-all",(item?.email||row.uid)+" — "+(labels[row.status]||row.status)));
    if(row.browserPreference)entry.append(node("p","text-xs text-slate-600","Browser: "+browserLabels[row.browserPreference]+" · Studio research: "+researchLabels[row.researchPreference]));
    listing.append(entry);
  }
  consentResult.append(listing);
}
async function runConsent(apply){
 if(consentBusy||!admitted())return;
 const owner=auth.currentUser.uid,scope=workspaceEpoch,turn=++consentVersion;
 if(!apply){
   eligibleConsent=[];consentRowsSnapshot=[];consentConfirm.checked=false;consentApply.disabled=true;
   const tokens=[...new Set(consentInput.value.split(/[\s,;]+/).map(x=>x.trim()).filter(Boolean))];
   if(!tokens.length){consentResult.textContent="Enter the account emails or IDs from the consented cohort.";return;}
   const found=tokens.map(token=>items.filter(item=>item.uid===token||item.email?.toLowerCase()===token.toLowerCase()));
   if(found.some(matches=>matches.length!==1)){consentResult.textContent="Some entries are missing or ambiguous. Reload the directory and check the account list.";return;}
   eligibleConsent=[...new Set(found.map(matches=>matches[0].uid))];
 }else if(!consentConfirm.checked||!eligibleConsent.length)return;
 const targets=[...eligibleConsent],rows=apply?consentRowsSnapshot.map(row=>({...row})):[];
 consentBusy=true;consentInput.disabled=true;consentPreview.disabled=true;consentApply.disabled=true;consentConfirm.disabled=true;
 try{
   for(let offset=0;offset<targets.length;offset+=25){
     if(turn!==consentVersion||auth.currentUser?.uid!==owner||!current(scope))return;
     const result=(await api({action:apply?"initialize_activity_consent":"preview_activity_consent",uids:targets.slice(offset,offset+25),...(apply?{consentConfirmed:true}:{})})).data;
     if(turn!==consentVersion||auth.currentUser?.uid!==owner||!current(scope))return;
     for(const row of result.rows||[]){const index=rows.findIndex(value=>value.uid===row.uid);if(index<0)rows.push(row);else rows[index]={...rows[index],...row};}
     consentRows(rows);
   }
   consentRowsSnapshot=rows;eligibleConsent=apply?[]:rows.filter(row=>row.status==="eligible").map(row=>row.uid);
   consentConfirm.checked=false;
 }catch(error){
   if(!current(scope)||turn!==consentVersion)return;
   eligibleConsent=[];consentRows(rows);
   consentResult.append(node("p","text-sm text-red-700","Batch stopped. Completed results above remain valid; preview again before retrying."));
 }finally{
   if(current(scope)&&turn===consentVersion){consentBusy=false;consentInput.disabled=false;consentPreview.disabled=false;consentConfirm.disabled=false;
   consentApply.disabled=!eligibleConsent.length||!consentConfirm.checked;}
 }
}
el("pu-consent-open").addEventListener("click",()=>{if(!admitted()||busy||!items.length)return;consentInput.value="";invalidateConsent();consentDialog.showModal();});
el("pu-consent-close").addEventListener("click",()=>{if(!consentBusy)consentDialog.close();});
consentDialog.addEventListener("cancel",event=>{if(consentBusy)event.preventDefault();else invalidateConsent();});
consentInput.addEventListener("input",invalidateConsent);
consentPreview.addEventListener("click",()=>void runConsent(false));
consentConfirm.addEventListener("change",()=>{consentApply.disabled=consentBusy||!eligibleConsent.length||!consentConfirm.checked;});
consentApply.addEventListener("click",()=>void runConsent(true));

el("pu-create").addEventListener("click",()=>{
  if(!admitted()||busy||creationNeedsRefresh)return;
  el("pu-create-form").reset();el("pu-create-submit").hidden=false;el("pu-create-output").hidden=true;el("pu-create-link").value="";el("pu-create-status").textContent="";
  createDialog.showModal();
});
el("pu-detail-close").addEventListener("click",()=>{if(busy)return;resetLegacyVault();clearResetLink();++detailRun;currentAccount=null;currentMemberships=[];currentTestAccount={active:false,status:"none",revision:0};dialog.close();});
dialog.addEventListener("cancel",event=>{if(busy){event.preventDefault();return;}resetLegacyVault();clearResetLink();++detailRun;currentAccount=null;currentMemberships=[];currentTestAccount={active:false,status:"none",revision:0};});
el("pu-create-close").addEventListener("click",()=>{if(!busy)createDialog.close();});
createDialog.addEventListener("cancel",event=>{if(busy)event.preventDefault();});
el("pu-test-school").addEventListener("change",renderTestControls);
el("pu-test-toggle").addEventListener("click",async()=>{
  if(!admitted()||busy||!currentAccount)return;
  const turn=workspaceEpoch;
  const reason=testStudentReason();if(!reason)return;
  if(String(currentTestAccount?.status||"").startsWith("demo_")){
    if(currentTestAccount.status!=="demo_reserved")return;
    const uid=currentAccount.uid,schoolId=currentTestAccount.demoSchoolId,expectedRevision=currentTestAccount.revision;
    const staged=currentTestAccount.demoStaged===true;
    if(!confirm(staged?"Quarantine the staged identity for "+schoolId+"? Preserve the existing linked person, suspended membership and all academic history. The login remains restricted; this cannot be undone here.":"Retire the demo reservation for "+schoolId+"? The login remains restricted. No school or platform access will be granted."))return;
    setBusy(true,"Retiring reviewed demo reservation…");
    try{
      const result=(await api({action:"retire_demo_reservation",uid,schoolId,expectedRevision,confirmKeepRestricted:true,reason,...(staged?{confirmPreserveSchoolRecords:true}:{})})).data;
      if(result.uid!==uid||result.schoolId!==schoolId||result.status!=="retired"||result.ordinaryAccessRestricted!==true||result.accessEnabled!==false||(staged&&result.schoolRecordsPreserved!==true))throw Error("Retirement outcome unconfirmed.");
      if(!current(turn))return;
      await fetchDetail(uid);if(!current(turn))return;el("pu-test-status").textContent=staged?"Staged identity quarantined. School links and records preserved; login remains restricted.":"Reservation retired. Login remains restricted.";
    }catch(error){if(current(turn))el("pu-test-status").textContent=(error?.message||"Retirement could not be confirmed.")+" Refresh the account before retrying.";}
    finally{if(current(turn)){setBusy(false);renderTestControls();}}
    return;
  }
  const action=currentTestAccount.active?"retire_test_student":"mark_test_student",uid=currentAccount.uid;
  if(!currentTestAccount.active&&!confirm("Designate this login as a TEST STUDENT? Use this only for a controlled test account. Existing school history will remain intact."))return;
  setBusy(true,currentTestAccount.active?"Retiring test-student designation…":"Designating test student…");
  el("pu-test-status").textContent=currentTestAccount.active?
    "Checking active test school access before retiring the designation…":"Saving audited test-student designation…";
  try{
    await api({action,uid,reason});
    if(!current(turn))return;
    await fetchDetail(uid);
    if(!current(turn))return;
    el("pu-test-status").textContent=action==="mark_test_student"?
      "Test-student controls enabled for this login.":"Test-student designation retired.";
  }catch(error){if(current(turn))el("pu-test-status").textContent=error?.message||"The test-student designation could not be changed.";}
  finally{if(current(turn)){setBusy(false);renderTestControls();}}
});
el("pu-test-grant").addEventListener("click",async()=>{
  if(!admitted()||busy||!currentAccount||!currentTestAccount.active)return;
  const turn=workspaceEpoch;
  const target=selectedTestSchool();
  if(!target){el("pu-test-status").textContent="Select a target school first.";el("pu-test-school").focus();return;}
  const reason=testStudentReason();if(!reason)return;
  if(target.productionAuthorized&&!confirm("Add this explicitly designated test student to the production school “"+target.name+"”? The action is audited and existing school history is preserved."))return;
  const uid=currentAccount.uid;
  setBusy(true,"Adding test student school access…");
  el("pu-test-status").textContent="Creating or restoring the target school's student identity and membership…";
  try{
    const result=(await schoolAccessApi({
      schoolId:target.schoolId,action:"activate_test_student_access",
      targetUid:uid,reason,platformMode:"assist"
    })).data;
    if(!current(turn))return;
    await fetchDetail(uid);
    if(!current(turn))return;
    el("pu-test-school").value=target.schoolId;renderTestControls();
    el("pu-test-status").textContent="Student access active in "+target.name+
      ". Use Manage placement to choose or change the section.";
    if(result?.createdPerson)el("pu-test-status").textContent+=" A school-scoped test student person was created; no source-school record was moved.";
  }catch(error){if(current(turn))el("pu-test-status").textContent=error?.message||"Target school access could not be granted.";}
  finally{if(current(turn)){setBusy(false);renderTestControls();}}
});

el("pu-save-profile").addEventListener("click",()=>{
  const displayName=el("pu-profile-name").value.trim();
  if(displayName.length<2){el("pu-action-status").textContent="Enter a display name of at least 2 characters.";return;}
  void runDetailAction("update_profile",{displayName},"Saving account profile…");
});
el("pu-reset-password").addEventListener("click",()=>void runDetailAction("reset_password",{},"Generating password reset link…"));
el("pu-platform-authority").addEventListener("click",()=>{
  if(!currentAccount)return;
  const action=currentAccount.platformAdminStatus==="active"?"archive_platform_admin":
    currentAccount.platformAdminStatus==="archived"?"restore_platform_admin":"grant_platform_admin";
  void runDetailAction(action,{},action==="archive_platform_admin"?
    "Retiring Platform Administrator authority…":
    action==="restore_platform_admin"?"Restoring Platform Administrator authority…":
    "Granting Platform Administrator authority…");
});

el("pu-lifecycle").addEventListener("click",()=>{
  if(!currentAccount)return;
  const action=currentAccount.disabled?"restore":"disable";
  void runDetailAction(action,{},currentAccount.disabled?"Restoring account…":"Disabling account…");
});
el("pu-copy-reset").addEventListener("click",()=>{if(dialog.open&&!el("pu-reset-output").hidden)void copyInput(el("pu-reset-link"),el("pu-reset-status"));});
el("pu-open-reset").addEventListener("click",()=>{
  if(!admitted()||!dialog.open||!currentAccount||el("pu-reset-output").hidden)return;
  const url=recoveryLink(el("pu-reset-link").value);
  if(url)window.open(url,"_blank","noopener,noreferrer");
});
el("pu-vault-legacy").addEventListener("toggle",()=>{if(!el("pu-vault-legacy").open)vault.invalidate();});
document.addEventListener("visibilitychange",()=>{if(document.hidden)clearResetLink();});
window.addEventListener("pagehide",clearResetLink);
el("pu-copy-create-link").addEventListener("click",()=>void copyInput(el("pu-create-link"),el("pu-create-status")));
el("pu-create-form").addEventListener("submit",async event=>{
  event.preventDefault();if(!admitted()||busy||creationNeedsRefresh)return;
  const turn=workspaceEpoch,displayName=el("pu-create-name").value.trim(),email=el("pu-create-email").value.trim(),
    reason="Administrator created a standalone login account.";
  if(displayName.length<2||!email){
    el("pu-create-status").textContent="Enter a display name and valid email.";return;
  }
  setBusy(true,"Creating login account…");el("pu-create-status").textContent="Creating login account…";
  try{
    const result=(await api({action:"create",displayName,email,reason})).data;
    if(!current(turn))return;
    replaceItem(result.account);render();
    const createdEmail=result.account?.email;
    el("pu-create-output").hidden=true;el("pu-create-link").value="";
    // Firebase delivers the password setup message. The Auth creation is already
    // committed, so a mail failure must never invite a second account creation.
    try{
      if(!createdEmail||createdEmail.toLowerCase()!==email.toLowerCase())throw Error("Account email mismatch");
      if(!current(turn))return;
      await sendPasswordResetEmail(auth,createdEmail);
      if(!current(turn))return;
      el("pu-create-status").textContent="Account created. Firebase accepted the password setup email request. Ask the recipient to check their inbox and spam folder; mailbox verification is still required.";
    }catch{
      if(!current(turn))return;
      if(result.setupLink){el("pu-create-link").value=result.setupLink;el("pu-create-output").hidden=false;}
      el("pu-create-status").textContent="Account created, but email delivery could not be requested. Do not create it again. Use Forgot password with the exact address, or the private setup link if shown.";
    }
    el("pu-create-submit").hidden=true;
    status.textContent=directoryLoaded?items.length+" platform accounts loaded, including the newly created account.":"Account created. Refresh to load the complete directory.";
  }catch(error){if(current(turn)){creationNeedsRefresh=true;el("pu-create-status").textContent="Account creation not confirmed. Close this dialog and refresh the directory before retrying; the server may have committed.";el("pu-create-submit").hidden=true;}}
  finally{if(current(turn))setBusy(false);}
});

// Clear account data and private setup links immediately when the workspace changes.
let routePending=true;
function clearWorkspace(){
 resetLegacyVault();clearResetLink();
 ++workspaceEpoch;++listRun;++detailRun;items=[];displayPage=0;directoryLoaded=false;directoryError=false;creationNeedsRefresh=false;selectedDemoMailbox="";
 el("pu-demo-mailbox").value="";el("pu-demo-status").textContent="Enter a base Gmail address to find its existing aliases.";
 currentAccount=null;currentMemberships=[];currentTestAccount={active:false,status:"none",revision:0};testSchoolTargets=null;
 invalidateConsent();consentBusy=false;consentInput.value="";consentInput.disabled=false;consentPreview.disabled=false;consentConfirm.disabled=false;
 for(const d of [dialog,createDialog,consentDialog])if(d.open)d.close();
 for(const id of ["pu-detail-account","pu-memberships","pu-test-school"])el(id).replaceChildren();
 for(const id of ["pu-detail-title","pu-detail-meta","pu-detail-status","pu-test-status","pu-action-status","pu-create-status","pu-test-state","pu-test-school-note"])el(id).textContent="";
 for(const id of ["pu-search","pu-profile-name","pu-test-reason","pu-reset-link","pu-create-link"])el(id).value="";
 el("pu-open-logs").href="platform-logs.html";el("pu-reset-output").hidden=true;el("pu-create-output").hidden=true;el("pu-create-form").reset();
 setBusy(false);render();
}
async function reconcileWorkspace(){
 const user=auth.currentUser,uid=user?.emailVerified&&platformWorkspaceAdmitted(el("adminerva-nav").dataset,user.uid)?user.uid:"";
 if(uid&&uid===workspaceOwner)return;
 workspaceOwner=uid;clearWorkspace();
 if(!uid){status.textContent=user?"Waiting for verified platform workspace access…":"Sign in with a verified System Administrator account.";return;}
 const turn=workspaceEpoch,route=routePending?new URLSearchParams(location.hash.slice(1)):null,target=route?.get("account");routePending=false;
 await loadAll();
 if(!current(turn)||!directoryLoaded)return;
 if(route?.has("demo"))applyDemoMailbox(route.get("demo"));
 if(target){const item=items.find(row=>row.uid===target);if(item)await openDetail(item);else status.textContent="The requested account is not in the returned directory. Review the account identity before creating or restoring anything.";}
}
document.addEventListener("adminerva:role-ready",()=>void reconcileWorkspace());
onAuthStateChanged(auth,()=>{workspaceOwner="";clearWorkspace();void reconcileWorkspace();});
