import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";
import {authorizeGithubSession,firebaseGithubLinked,getGithubSession} from "./github-session.mjs?v=42df1f790572";

import {GoogleAuthProvider,GithubAuthProvider,EmailAuthProvider,reauthenticateWithPopup,linkWithCredential,reload,getIdToken,sendEmailVerification,sendPasswordResetEmail,updatePassword,reauthenticateWithCredential} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolStudentProfile");
const el=id=>document.getElementById(id);
let busy=false,epoch=0,profile=null,profileUid=null;
let clearanceEpoch=0,clearanceBusy=false,clearanceData=null;

function say(message,error=false){
  el("studentSettingsStatus").textContent=message;
  el("studentSettingsStatus").className="av-settings-status "+(error?"text-rose-700":"text-slate-600");
}
function make(tag,className,text){
  const node=document.createElement(tag);if(className)node.className=className;
  if(text!==undefined)node.textContent=String(text);return node;
}
async function call(action,details={}){
  const lease=picker.scope.lease();
  const result=(await api({schoolId:lease.schoolId,action,...details})).data;
  picker.scope.assertLease(lease);return result;
}
function setBusy(value){
  busy=value;
  for(const control of document.querySelectorAll("#studentSettingsWorkspace input,#studentSettingsWorkspace button"))
    control.disabled=value;
  const github=el("studentSettingsGithubConnect");if(github)github.disabled=value;
  if(!value)renderPasswordAvailability();
  renderClearanceControls();
}
function classLabel(item){return [item.section,item.subject,item.term,item.year].filter(Boolean).join(" · ");}
function providerLabel(providerId){
  if(providerId==="google.com")return "Google";
  if(providerId==="github.com")return "GitHub";
  if(providerId==="password")return "Email / password";
  return providerId||"Unknown";
}
function renderPasswordAvailability(){
  const user=auth.currentUser,ids=(user?.providerData||[]).map(item=>item.providerId),verified=Boolean(profile?.personId&&profileUid===user?.uid&&profile.schoolId===picker?.scope.current?.schoolId&&user?.emailVerified&&user.email);
  const form=el("studentPasswordSetup");form.hidden=!(verified&&!ids.includes("password")&&ids.some(id=>id==="google.com"||id==="github.com"));
  for(const control of form.querySelectorAll("input,button"))control.disabled=busy||form.hidden;
  const linked=verified&&ids.includes("password"),management=el("studentPasswordManagement");
  management.hidden=!linked;
  el("studentCurrentPasswordRow").hidden=ids.some(id=>id==="google.com"||id==="github.com");
  el("studentCurrentPassword").required=!el("studentCurrentPasswordRow").hidden&&linked;
  for(const control of management.querySelectorAll("input,button"))control.disabled=busy||!linked;
  el("studentRefreshAccount").disabled=busy||!profile?.personId||profileUid!==user?.uid;
  const verification=el("studentEmailVerification");
  verification.hidden=!(profile?.personId&&profileUid===user?.uid&&profile.schoolId===picker?.scope.current?.schoolId&&user?.email&&user.emailVerified===false);
  for(const control of verification.querySelectorAll("button"))control.disabled=busy||verification.hidden;
}
function renderAccount(){
  const user=auth.currentUser,providers=[...new Set((user?.providerData||[]).map(item=>providerLabel(item.providerId)))];
  el("studentSettingsAccountEmail").textContent=user?.email||"Unavailable";
  el("studentSettingsProviders").textContent=providers.length?providers.join(" · "):"Primary sign-in";
  el("studentSettingsAccountBadge").textContent=user?.emailVerified===false?"Email verification needed":"Verified sign-in";
  el("studentSettingsAccountBadge").className="av-settings-role-chip";
  el("studentSettingsAccountBadge").dataset.primary=String(user?.emailVerified!==false);
  renderPasswordAvailability();renderGithub();
}
function renderGithub(){
  const user=auth.currentUser,session=getGithubSession(user?.uid),linked=firebaseGithubLinked(user),
    state=el("studentSettingsGithubState"),detail=el("studentSettingsGithubDetail"),button=el("studentSettingsGithubConnect");
  if(session.active){
    state.textContent="Session active"+(session.username?" · @"+session.username:"");
    state.className="rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-1 text-xs font-bold";
    detail.textContent="Private repository access is available in this browser tab. Project Hub and repository evidence can reuse this session.";
    button.textContent="Reconnect GitHub";
  }else if(linked){
    state.textContent="Linked · session authorization needed";
    state.className="rounded-full bg-amber-50 text-amber-700 border border-amber-200 px-2 py-1 text-xs font-bold";
    detail.textContent="GitHub is linked to your Adminerva login, but private repository access needs a fresh browser-session authorization.";
    button.textContent="Authorize GitHub";
  }else{
    state.textContent="Not connected";
    state.className="rounded-full bg-slate-100 text-slate-600 px-2 py-1 text-xs font-bold";
    detail.textContent="Connect GitHub here if a class uses repository evidence or you need access to private repositories.";
    button.textContent="Connect GitHub";
  }
}
async function connectGithub(){
  if(busy)return;
  setBusy(true);say("Connecting GitHub to this browser session…");
  try{
    const session=await authorizeGithubSession();
    renderAccount();render();
    say("GitHub connected"+(session.username?" as @"+session.username:"")+". Repository configuration and historical school evidence were not rewritten.");
  }catch(error){
    renderAccount();
    say(error?.message||"GitHub connection did not finish.",true);
  }finally{setBusy(false);}
}
function repositoryForm(item){
  const form=make("form","av-settings-card");
  form.dataset.offeringId=item.offeringId;
  const heading=make("div","flex flex-col sm:flex-row gap-2 sm:items-start sm:justify-between");
  const identity=make("div","");
  identity.append(make("strong","block",classLabel(item)),
    make("span","block text-xs text-slate-500 mt-1","Offering "+item.offeringId));
  const saved=make("span","av-settings-role-chip",
    item.repository?"Configured":"Not configured");
  heading.append(identity,saved);form.append(heading);
  const grid=make("div","grid sm:grid-cols-2 gap-3 mt-4");
  const repoLabel=make("label","text-sm font-bold","Repository URL");
  const repoInput=document.createElement("input");repoInput.name="repositoryUrl";repoInput.type="url";
  repoInput.required=true;repoInput.maxLength=300;repoInput.className="mt-1 w-full border border-slate-300 rounded-lg p-2.5 bg-white";
  repoInput.placeholder="https://github.com/owner/repository";repoInput.value=item.repositoryUrl||"";
  repoLabel.append(repoInput);
  const userLabel=make("label","text-sm font-bold","GitHub username (optional)");
  const userInput=document.createElement("input");userInput.name="githubUsername";userInput.maxLength=39;
  userInput.className="mt-1 w-full border border-slate-300 rounded-lg p-2.5 bg-white";
  userInput.value=item.githubUsername||getGithubSession().username||"";
  userLabel.append(userInput);grid.append(repoLabel,userLabel);form.append(grid);
  const actions=make("div","mt-3 flex flex-wrap gap-2");
  const save=make("button","av-primary-button","Save repository");
  save.type="submit";actions.append(save);
  if(item.repository){
    const clear=make("button","av-secondary-button text-rose-700","Clear");
    clear.type="button";
    clear.addEventListener("click",()=>void clearRepository(item));
    actions.append(clear);
  }
  form.append(actions);
  form.addEventListener("submit",event=>void saveRepository(event,item));
  return form;
}
function render(){
  const count=profile?.classes?.length||0;
  el("studentSettingsName").textContent=profile?.displayName||"Student";
  el("studentSettingsIdentity").textContent=count+" active course offering"+(count===1?"":"s")+" linked to this verified school account.";
  el("studentSettingsPersonId").textContent=profile?.personId||"—";
  el("studentSettingsClassCount").textContent=String(count);
  renderAccount();
  const host=el("studentSettingsClasses");host.replaceChildren();
  if(!profile?.classes?.length){
    host.append(make("p","av-settings-card av-settings-muted",
      "No active course offering is linked to this school account yet."));
    return;
  }
  for(const item of profile.classes)host.append(repositoryForm(item));
}
async function refresh(){
  const sequence=++epoch,uid=auth.currentUser?.uid;profile=null;profileUid=null;setBusy(true);say("Loading verified school profile…");
  try{
    const result=await call("my_profile");
    if(sequence!==epoch||auth.currentUser?.uid!==uid)return;
    if(!result?.personId||result.schoolId!==picker.scope.current?.schoolId)throw Error("Verified student profile scope changed.");
    profile=result;profileUid=uid;
    render();el("studentSettingsWorkspace").hidden=false;
    say("Student settings loaded. Repository credentials are not stored in the school profile.");
  }catch(error){if(sequence===epoch)say(error?.message||"Student settings could not load.",true);}
  finally{if(sequence===epoch)setBusy(false);}
}
async function saveRepository(event,item){
  event.preventDefault();if(busy)return;
  const form=event.currentTarget,data=new FormData(form);setBusy(true);
  try{
    say("Saving school-scoped repository configuration…");
    await call("save_repository",{offeringId:item.offeringId,
      repositoryUrl:String(data.get("repositoryUrl")||"").trim(),
      githubUsername:String(data.get("githubUsername")||"").trim()});
    await refresh();say("Repository configuration saved for "+classLabel(item)+".");
  }catch(error){say(error?.message||"Repository configuration was not saved.",true);}
  finally{setBusy(false);}
}
async function clearRepository(item){
  if(busy||!confirm("Clear the saved repository for "+classLabel(item)+"? This does not delete the GitHub repository."))return;
  setBusy(true);
  try{
    await call("clear_repository",{offeringId:item.offeringId});
    await refresh();say("Repository configuration cleared.");
  }catch(error){say(error?.message||"Repository configuration was not cleared.",true);}
  finally{setBusy(false);}
}
// Verification is a Firebase account action, never a school-person rewrite.
async function verifyAccountEmail(action){
  if(busy||el("studentEmailVerification").hidden)return;
  const user=auth.currentUser,uid=user?.uid,email=user?.email,status=el("studentPasswordStatus");
  if(!uid||!email||profileUid!==uid||!profile?.personId)return;
  const lease=picker.scope.lease();
  const assertCurrent=()=>{
    picker.scope.assertLease(lease);
    if(auth.currentUser?.uid!==uid||auth.currentUser?.email!==email||profileUid!==uid)throw Error("Account changed");
  };
  setBusy(true);
  try{
    assertCurrent();await reload(user);assertCurrent();
    if(action==="send"&&!user.emailVerified){
      await sendEmailVerification(user);assertCurrent();
      status.textContent="Verification email requested. Open the link in your inbox or spam folder, then select Check verification.";
    }else{
      await getIdToken(user,true);assertCurrent();
      status.textContent=user.emailVerified?"Email verified. Your linked sign-in methods and school records are unchanged.":"Email is not verified yet. Open the verification link, then check again.";
    }
  }catch(error){
    if(auth.currentUser?.uid===uid&&profileUid===uid)status.textContent=error.code==="auth/too-many-requests"?"Too many verification requests. Use the email already sent or try again later.":"Verification could not finish. Check your connection and try again.";
  }finally{renderAccount();setBusy(false);}
}
el("studentSendVerification").addEventListener("click",()=>void verifyAccountEmail("send"));
el("studentCheckVerification").addEventListener("click",()=>void verifyAccountEmail("check"));
// All credential operations affect only the currently verified Firebase UID.
function credentialContext(){
  const user=auth.currentUser,uid=user?.uid,email=user?.email,personId=profile?.personId;
  if(!uid||!email||profileUid!==uid||!personId)throw Error("Account unavailable");
  const lease=picker.scope.lease();
  const check=()=>{
    picker.scope.assertLease(lease);
    if(auth.currentUser?.uid!==uid||auth.currentUser?.email!==email||profileUid!==uid||profile?.personId!==personId)throw Error("Account changed");
  };
  return {user,uid,email,personId,lease,check};
}
async function manageLinkedPassword(action,event){
  event?.preventDefault();
  if(busy||el("studentPasswordManagement").hidden)return;
  const status=el("studentPasswordStatus"),password=el("studentChangePassword").value,confirmation=el("studentChangeConfirm").value,current=el("studentCurrentPassword").value;
  el("studentChangePassword").value="";el("studentChangeConfirm").value="";el("studentCurrentPassword").value="";
  if(action==="change"&&(password!==confirmation||password.length<12||password.length>128)){status.textContent="Use matching passwords of 12–128 characters.";return;}
  let ctx;try{ctx=credentialContext();}catch{return;}
  const {user,uid,email,personId,lease,check}=ctx;
  if(!user.emailVerified||!user.providerData.some(row=>row.providerId==="password"))return;
  setBusy(true);
  try{
    check();
    if(action==="reset"){
      await sendPasswordResetEmail(auth,email);check();
      status.textContent="Password reset requested for your signed-in email. Check your inbox and spam folder. Your account and school records are unchanged.";
      return;
    }
    status.textContent="Confirm your existing account to change the password…";
    const ids=user.providerData.map(row=>row.providerId);
    const provider=ids.includes("google.com")?new GoogleAuthProvider():ids.includes("github.com")?new GithubAuthProvider():null;
    const proof=provider?await reauthenticateWithPopup(user,provider):await reauthenticateWithCredential(user,EmailAuthProvider.credential(email,current));
    check();
    if(proof.user.uid!==uid||!user.emailVerified)throw Error("Account changed");
    const fresh=await call("my_profile");check();
    if(fresh.personId!==personId||fresh.schoolId!==lease.schoolId)throw Error("School identity changed");
    await updatePassword(user,password);check();
    await reload(user);await getIdToken(user,true);check();
    status.textContent=user.emailVerified?"Password changed. Existing sign-in methods and school records are preserved.":"Password update returned, but email verification is pending. Verify your email before signing in.";
  }catch(error){
    if(auth.currentUser?.uid===uid&&profileUid===uid)status.textContent=error.code==="auth/too-many-requests"?"Too many requests. Try again later.":action==="reset"?"Password recovery could not finish. Try again later.":"Password change could not be confirmed. Use password reset if needed; do not repeatedly retry.";
  }finally{renderAccount();setBusy(false);}
}
el("studentPasswordManagement").addEventListener("submit",event=>void manageLinkedPassword("change",event));
el("studentResetLinkedPassword").addEventListener("click",()=>void manageLinkedPassword("reset"));
el("studentRefreshAccount").addEventListener("click",async()=>{
  if(busy)return;let ctx;try{ctx=credentialContext();}catch{return;}
  setBusy(true);
  try{await reload(ctx.user);ctx.check();await getIdToken(ctx.user,true);ctx.check();el("studentPasswordStatus").textContent="Sign-in methods refreshed.";}
  catch{if(auth.currentUser?.uid===ctx.uid)el("studentPasswordStatus").textContent="Account status could not be refreshed.";}
  finally{renderAccount();setBusy(false);}
});
el("studentPasswordSetup").addEventListener("submit",async event=>{
  event.preventDefault();if(busy||el("studentPasswordSetup").hidden)return;
  const user=auth.currentUser,uid=user?.uid,email=user?.email,providers=(user?.providerData||[]).map(item=>item.providerId);
  const status=el("studentPasswordStatus"),password=el("studentNewPassword").value,confirmation=el("studentConfirmPassword").value;
  el("studentNewPassword").value="";el("studentConfirmPassword").value="";
  if(!uid||profileUid!==uid||!profile?.personId||!email||!user.emailVerified||providers.includes("password")){status.textContent="Reload your verified account before adding a password.";return;}
  if(password!==confirmation||password.length<12||password.length>128){status.textContent="Use matching passwords of 12–128 characters.";return;}
  const provider=providers.includes("google.com")?new GoogleAuthProvider():providers.includes("github.com")?new GithubAuthProvider():null;
  if(!provider){status.textContent="A supported existing sign-in method is required.";return;}
  const lease=picker.scope.lease(),personId=profile.personId;
  setBusy(true);status.textContent="Confirm your existing account in the sign-in window…";
  try{
    const verified=await reauthenticateWithPopup(user,provider);
    picker.scope.assertLease(lease);
    if(verified.user.uid!==uid||auth.currentUser?.uid!==uid||user.email!==email||!user.emailVerified)throw Error("Account changed");
    const fresh=await call("my_profile");
    picker.scope.assertLease(lease);
    if(fresh.personId!==personId||fresh.schoolId!==lease.schoolId||auth.currentUser?.uid!==uid||user.email!==email||!user.emailVerified)throw Error("School identity changed");
    const result=await linkWithCredential(user,EmailAuthProvider.credential(email,password));
    if(result.user.uid!==uid||auth.currentUser?.uid!==uid)throw Error("Account changed");
    await reload(user);await getIdToken(user,true);
    picker.scope.assertLease(lease);
    if(auth.currentUser?.uid!==uid||user.email!==email||!user.providerData.some(row=>row.providerId==="password"))throw Error("Account setup not confirmed");
    status.textContent=user.emailVerified
      ?"Password added to your existing account. Your Google/GitHub sign-in and school records are unchanged."
      :"Password linked to your existing account. Email verification is still required before password sign-in. Use Send verification email below; do not add another password.";
  }catch(error){
    // A link may have succeeded even when reload/token refresh failed.
    // Never retry linking automatically or claim success from an exception.
    if(auth.currentUser?.uid===uid&&auth.currentUser?.email===email&&profileUid===uid&&auth.currentUser.providerData.some(row=>row.providerId==="password")){
      status.textContent="Email/password is listed on this account, but the final refresh could not be confirmed. Verify your email if needed; do not add another password.";
    }else if(auth.currentUser?.uid===uid&&profileUid===uid)status.textContent=error.code==="auth/operation-not-allowed"?"Password sign-in is not enabled yet. Keep using your existing login."
      :["auth/credential-already-in-use","auth/email-already-in-use"].includes(error.code)?"This email needs account reconciliation. Contact your school; no accounts will be merged here."
      :"Password setup could not be confirmed. Check your sign-in methods before retrying.";
  }finally{renderAccount();setBusy(false);}
});
el("studentSettingsGithubConnect")?.addEventListener("click",()=>void connectGithub());
document.addEventListener("adminerva:github-session",()=>{renderAccount();render();});

const clearanceOfficeLabels={registrar:"Registrar",finance:"Finance",library:"Library",property:"Property / equipment"};
const clearanceStatusLabels={pending:"Pending review",documented_clear:"Documented clear",documented_hold:"Contact the office"};
function renderClearanceControls(){
 const panel=el("clearance"),scope=picker?.scope.current;
 const allowed=scope?.enrollmentMode==="canonical"&&!scope?.platformOverride&&scope?.roles?.includes("student")&&Boolean(auth.currentUser?.uid);
 panel.hidden=!allowed;
 el("studentClearanceLoad").disabled=busy||clearanceBusy||!allowed;
 el("studentClearanceRegistration").disabled=busy||clearanceBusy||!el("studentClearanceRegistration").options.length;
 el("studentClearanceRequest").disabled=busy||clearanceBusy||!allowed||!clearanceData?.canRequest||clearanceData.registrationId!==el("studentClearanceRegistration").value;
 el("studentClearanceRefresh").disabled=busy||clearanceBusy||!allowed||!el("studentClearanceRegistration").value;
}
function resetClearance(){
 ++clearanceEpoch;clearanceBusy=false;clearanceData=null;el("studentClearanceRegistration").replaceChildren();el("studentClearanceItems").replaceChildren();el("studentClearanceStatus").textContent="";
 renderClearanceControls();
}
function renderClearance(data){
 clearanceData=data;const host=el("studentClearanceItems");host.replaceChildren();
 for(const item of data.items||[])host.append(make("p","av-settings-card", (clearanceOfficeLabels[item.office]||"Office")+" · "+(clearanceStatusLabels[item.state]||"Pending review")));
 const summary={pending:"Required evidence is incomplete.",ready:"Ready for Registrar review.",confirmed:"Documentary review confirmed.",outdated:"Previous review needs updating."};
 const request={pending:" Review requested.",resolved:" Previous request resolved.",outdated:" Previous request is outdated."};
 el("studentClearanceStatus").textContent=data.enabled?(summary[data.reviewState]||"Review unavailable.")+(request[data.requestState]||""):"Your school has not configured required clearance offices.";
 renderClearanceControls();
}
async function loadClearance(action){
 if(busy||clearanceBusy)return;
 const seq=++clearanceEpoch,uid=auth.currentUser?.uid,schoolId=picker.scope.current?.schoolId,registrationId=el("studentClearanceRegistration").value;
 if(!uid||!schoolId||(action!=="list_my_clearance_registrations"&&!registrationId))return;
 clearanceData=null;clearanceBusy=true;el("studentClearanceItems").replaceChildren();el("studentClearanceStatus").textContent="Loading clearance…";renderClearanceControls();
 if(action==="list_my_clearance_registrations")el("studentClearanceRegistration").replaceChildren();
 try{
  const result=await call(action,action==="list_my_clearance_registrations"?{}:{registrationId});
  if(seq!==clearanceEpoch||auth.currentUser?.uid!==uid||schoolId!==picker.scope.current?.schoolId)return;
  if(result.schoolId!==schoolId)throw Error("Clearance school scope changed.");
  if(action==="list_my_clearance_registrations"){
   const select=el("studentClearanceRegistration");
   if(!Array.isArray(result.items)||result.items.some(item=>typeof item.registrationId!=="string"||typeof item.label!=="string"||!["active","ended"].includes(item.status))||new Set(result.items.map(item=>item.registrationId)).size!==result.items.length)throw Error("Registration list could not be verified.");
   for(const item of result.items){const option=make("option","",item.label+" · "+item.status);option.value=item.registrationId;select.append(option);}
   if(result.items.some(item=>item.registrationId===registrationId))select.value=registrationId;
   el("studentClearanceStatus").textContent=select.options.length?"Select a registration.":"No official registrations available.";
   if(select.options.length){clearanceBusy=false;await loadClearance("get_my_registration_clearance");}
  }else{
   if(result.registrationId!==registrationId||el("studentClearanceRegistration").value!==registrationId)throw Error("Clearance registration scope changed.");
   if(typeof result.enabled!=="boolean"||typeof result.canRequest!=="boolean"||!Array.isArray(result.items)||result.items.some(item=>!Object.hasOwn(clearanceOfficeLabels,item.office)||!Object.hasOwn(clearanceStatusLabels,item.state))||new Set(result.items.map(item=>item.office)).size!==result.items.length||!["pending","ready","confirmed","outdated"].includes(result.reviewState)||!["none","pending","resolved","outdated"].includes(result.requestState))throw Error("Clearance status could not be verified. Refresh to retry.");
   renderClearance(result);
  }
 }catch(error){if(seq===clearanceEpoch)el("studentClearanceStatus").textContent=error?.message||"Clearance unavailable. Load registrations to retry.";}
 finally{if(seq===clearanceEpoch){clearanceBusy=false;renderClearanceControls();}}
}
el("studentClearanceLoad").addEventListener("click",()=>void loadClearance("list_my_clearance_registrations"));
el("studentClearanceRegistration").addEventListener("change",()=>void loadClearance("get_my_registration_clearance"));
el("studentClearanceRefresh").addEventListener("click",()=>void loadClearance("get_my_registration_clearance"));
el("studentClearanceRequest").addEventListener("click",()=>{if(clearanceData?.canRequest&&clearanceData.registrationId===el("studentClearanceRegistration").value)void loadClearance("request_my_registration_clearance");});
auth.onAuthStateChanged(()=>{if(clearanceData||clearanceBusy)resetClearance();});

const settingsLinks=[...document.querySelectorAll('#studentSettingsWorkspace .av-settings-nav a[href^="#"]')];
function setCurrentSettingsLink(id){
  for(const link of settingsLinks)link.toggleAttribute("aria-current",link.hash==="#"+id);
}
for(const link of settingsLinks)link.addEventListener("click",()=>setCurrentSettingsLink(link.hash.slice(1)));
if("IntersectionObserver" in window){
  const observer=new IntersectionObserver(entries=>{
    const visible=entries.filter(entry=>entry.isIntersecting)
      .sort((a,b)=>Math.abs(a.boundingClientRect.top)-Math.abs(b.boundingClientRect.top))[0];
    if(visible)setCurrentSettingsLink(visible.target.id);
  },{rootMargin:"-18% 0px -68% 0px",threshold:0});
  for(const link of settingsLinks){
    const section=document.querySelector(link.hash);if(section)observer.observe(section);
  }
}
if(location.hash&&document.querySelector(location.hash))setCurrentSettingsLink(location.hash.slice(1));

const picker=createTenantSchoolPicker({
  host:el("studentSettingsSchoolSwitcher"),status:el("studentSettingsStatus"),
  onBeforeChange:async()=>{
    if(busy)throw new Error("Finish the current save before switching schools.");
    ++epoch;resetClearance();profile=null;profileUid=null;el("studentPasswordSetup").reset();el("studentPasswordStatus").textContent="";el("studentSettingsWorkspace").hidden=true;
  },
  onReady:scope=>{if(scope.current)void refresh();}
});
try{
  await picker.load();
  if(!auth.currentUser)say("Sign in with a verified school student account.",true);
}catch(error){say(error?.message||"Unable to load verified school Student Settings.",true);}
