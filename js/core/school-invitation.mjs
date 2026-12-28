import {app,auth} from "./firebase-core.js?v=1.3.0";
import {invitationEntryDestination,rosterEntryDestination,acceptedInvitationDestination} from "./session-destination-v4-pilot.mjs?v=20261229-roster";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const functions=getFunctions(app,"asia-southeast1");
const invitationAction=httpsCallable(functions,"acceptSchoolInvitation");
const rosterAction=httpsCallable(functions,"activateSchoolRosterAccess");
const demoAction=httpsCallable(functions,"tenantSchools");
const form=document.getElementById("join-form"),account=document.getElementById("join-account"),
  status=document.getElementById("join-result"),title=document.getElementById("join-title"),
  intro=document.getElementById("join-intro"),help=document.getElementById("join-help"),
  submit=document.getElementById("join-submit");
const params=new URLSearchParams(location.search);
const school=params.get("schoolId"),invitation=params.get("invitationId");
const rosterEntry=rosterEntryDestination("join-school.html"+location.search),rosterMode=Boolean(rosterEntry);
const demoMode=params.get("mode")==="demo-check";
const exactEntry=!rosterMode&&!demoMode?invitationEntryDestination("join-school.html"+location.search):null;
const previewHost=document.getElementById("join-demo-classes");
let previewEpoch=0,expiryTimer=null,reviewTimer=null;
function clearPreview(){
  ++previewEpoch;if(expiryTimer!==null)clearTimeout(expiryTimer);expiryTimer=null;
  if(reviewTimer!==null)clearTimeout(reviewTimer);reviewTimer=null;
  if(previewHost){previewHost.replaceChildren();previewHost.hidden=true;}
}
if(demoMode){
  onAuthStateChanged(auth,()=>{clearPreview();status.textContent="";});
  form.elements.schoolId.addEventListener("input",()=>{clearPreview();status.textContent="";});
  document.addEventListener("visibilitychange",()=>{if(document.hidden)clearPreview();});
}

if(/^[a-z][a-z0-9-]{1,63}$/.test(school||""))
  form.elements.schoolId.value=school;
if(/^[A-Za-z0-9_-]{1,128}$/.test(invitation||"")){
  form.elements.invitationId.value=invitation;
  form.elements.invitationId.required=true;
}
if(!invitation&&!rosterMode)submit.textContent="Confirm staff invitation by email";
if(exactEntry){
  title.textContent="Accept your school invitation";
  intro.textContent="Sign in using the email address your school invited. Adminerva will check your invitation and school access.";
  document.getElementById("join-school-field").hidden=true;
  form.elements.schoolId.readOnly=true;
  if(exactEntry.invitationId){
    document.getElementById("join-invite-field").hidden=true;form.elements.invitationId.readOnly=true;
  }else document.getElementById("join-invite-field").hidden=true;
  submit.textContent="Accept invitation";
  help.textContent="If your invitation has expired or your email does not match, ask your school administrator to renew the existing invitation.";
}

if(rosterMode){
  title.textContent="Activate your student account";
  intro.textContent="Sign in with the same verified email recorded during school enrollment. You do not need an individual invitation ID.";
  help.textContent="If your verified email is not recognized, ask the School Administrator or Registrar to check your enrollment record. The activation link itself does not grant school access.";
  document.getElementById("join-school-field").hidden=true;
  document.getElementById("join-invite-field").hidden=true;
  form.elements.invitationId.required=false;
  form.elements.schoolId.readOnly=true;form.elements.invitationId.value="";
  submit.textContent="Activate my student account";
}

if(demoMode){
  title.textContent="Verify demo school sign-in";
  intro.textContent="Use the exact verified synthetic login prepared by your System Administrator. This checks the current identity binding only.";
  help.textContent="Your administrator must include your account in a current verification session. If explicitly enabled, you can view your own assigned classes or enrollments. Normal school access, rosters and grades remain unavailable.";
  document.getElementById("join-invite-field").hidden=true;form.elements.invitationId.required=false;
  submit.textContent="Verify my demo sign-in";
}
await auth.authStateReady();
if(!auth.currentUser){
  account.textContent=rosterMode
    ?"Sign in with the verified email used during enrollment first."
    :"Sign in with your invited account first.";
  const link=document.createElement("a");
  link.href="login.html?returnTo="+encodeURIComponent("join-school.html"+location.search);
  link.textContent=rosterMode?"Sign in to activate your school account":"Sign in to accept your invitation";
  account.append(" ",link);
}else if(!auth.currentUser.emailVerified){
  account.textContent="Verify your account email before continuing. ";
  const verifyLink=document.createElement("a");verifyLink.href="login.html?returnTo="+encodeURIComponent("join-school.html"+location.search);
  verifyLink.textContent="Open account verification";account.append(verifyLink);
}else{
  account.textContent=rosterMode
    ?"Signed in as "+auth.currentUser.email+". Adminerva will check this email against your official school registration."
    :"Signed in as "+auth.currentUser.email+". Invitation approval is checked by the server. If this is not the invited email, switch accounts.";
  {
    const switchLink=document.createElement("a");switchLink.href="login.html?switch=1&returnTo="+encodeURIComponent("join-school.html"+location.search);
    switchLink.textContent="Use a different account";account.append(" ",switchLink);
  }
  form.hidden=false;
}

form.addEventListener("submit",async event=>{
  event.preventDefault();
  if(!form.reportValidity())return;
  const actor=auth.currentUser?.uid;
  if(!actor||!auth.currentUser?.emailVerified){status.textContent="Sign in with your verified invited email first.";return;}
  const button=form.querySelector("button");
  if(button.disabled)return;
  const schoolId=form.elements.schoolId.value.trim();
  const invitationId=form.elements.invitationId.value.trim();
  button.disabled=true;
  status.textContent=rosterMode
    ?"Checking your verified email against the active school enrollment roster…"
    :"Validating invitation and activating school access…";
  try{
    if(demoMode){
      clearPreview();const turn=previewEpoch;
      const current=()=>actor&&auth.currentUser?.uid===actor&&form.elements.schoolId.value.trim()===schoolId&&turn===previewEpoch;
      status.textContent="Checking the current demo verification window…";
      const data=(await demoAction({demoAdmissionCheck:true,schoolId})).data;
      if(!current()||data?.schoolId!==schoolId||data.status!=="verified"||data.accessEnabled!==false||
         !["teacher","registrar","student"].includes(data.role)||!Number.isSafeInteger(data.validUntil)||data.validUntil<=Date.now())
        throw Error("Verification result could not be confirmed. Reload and try again.");
      status.textContent="Verified demo "+data.role+" identity for "+schoolId+". "+(data.persistent===true?"Restricted access remains enabled until paused; verification is refreshed regularly.":"Verification expires at "+new Date(data.validUntil).toLocaleTimeString()+".")+" Normal school access remains disabled.";
      if(data.classPreviewAllowed===true&&previewHost){
        const check=document.createElement("button");check.type="button";check.className="join-button";check.textContent="View my classes";
        previewHost.hidden=false;previewHost.append(check);
        let leaseUntil=data.validUntil;
        const renewLease=receipt=>{
          leaseUntil=receipt.validUntil;clearTimeout(expiryTimer);
          expiryTimer=setTimeout(()=>{clearPreview();status.textContent="Verification expired. Verify your account again.";},Math.max(0,leaseUntil-Date.now()));
        };
        const samePolicy=receipt=>Boolean(receipt.persistent)===Boolean(data.persistent)&&Number.isSafeInteger(receipt.validUntil)&&receipt.validUntil>Date.now()&&
          (data.persistent===true||receipt.validUntil===data.validUntil);
        renewLease(data);
        // A displayed preview is not authority. While it is visible, check
        // the same receipt at most once a minute; pause/removal changes the
        // revision and hides the view. All explicit reads recheck on server.
        const review=async()=>{
          if(!current())return;
          try{
            const latest=(await demoAction({demoAdmissionCheck:true,schoolId})).data;
            if(!current())return;
            if(latest.schoolId!==schoolId||latest.role!==data.role||latest.status!=="verified"||latest.accessEnabled!==false||
               latest.classPreviewAllowed!==true||latest.checkRevision!==data.checkRevision||!samePolicy(latest))
              throw Error("Verification session changed.");
            renewLease(latest);reviewTimer=setTimeout(review,60000);
          }catch(error){if(current()){clearPreview();status.textContent="Verification session changed or is unavailable. Verify again before viewing classes.";}}
        };
        reviewTimer=setTimeout(review,60000);
        check.addEventListener("click",async()=>{
          if(!current()||check.disabled)return;
          check.disabled=true;
          const old=previewHost.querySelector("div");old?.remove();
          try{
            const result=(await demoAction({demoAdmissionCheck:true,schoolId,includeOwnClasses:true})).data;
            if(!current())return;
            if(result.schoolId!==schoolId||result.status!=="verified"||result.accessEnabled!==false||result.role!==data.role||
               result.checkRevision!==data.checkRevision||!samePolicy(result)||
               result.classPreview?.readOnly!==true||!Array.isArray(result.classPreview.classes)||result.classPreview.classes.length>50)
              throw Error("Class preview could not be confirmed.");
            const body=document.createElement("div"),heading=document.createElement("h2");
            heading.textContent="My classes — read-only";heading.style.fontSize="1.05rem";body.append(heading);
            const list=document.createElement("ul");list.style.cssText="padding-left:1.2rem;overflow-wrap:anywhere;display:grid;gap:.5rem";
            for(const item of result.classPreview.classes){
              if(!["subject","section","period","year","division"].every(key=>typeof item[key]==="string"))throw Error("Class preview requires review.");
              const row=document.createElement("li");row.textContent=item.subject+" · "+item.section+" · "+item.period+" · "+item.year+" · "+item.division;list.append(row);
            }
            if(result.classPreview.classes.length)body.append(list);
            else{const empty=document.createElement("p");empty.textContent="No active classes assigned or enrolled yet.";body.append(empty);}
            renewLease(result);previewHost.append(body);check.textContent="Refresh my classes";
          }catch(error){if(current()){clearPreview();status.textContent=(error?.message||"Class preview unavailable.")+" Verify your account again.";}}
          finally{if(current())check.disabled=false;}
        });
      }
      return;
    }
    if(rosterMode&&(schoolId!==rosterEntry.schoolId||invitationId))throw Error("Open your original student activation link again.");
    if(exactEntry&&(schoolId!==exactEntry.schoolId||invitationId!==(exactEntry.invitationId||"")))throw Error("Open the original invitation again.");
    const data=rosterMode
      ?(await rosterAction({schoolId})).data
      :(await invitationAction({schoolId,invitationId})).data;
    if(auth.currentUser?.uid!==actor||!auth.currentUser?.emailVerified)return;
    status.replaceChildren();
    const message=document.createElement("span");
    if(rosterMode){
      message.textContent=(data.alreadyActive?"School access is already active for ":"School access activated for ")+
        (data.displayName||"this student")+".";
      const destination=data.role==="student"?acceptedInvitationDestination(data,schoolId):"";
      if(!destination)throw Error("Student access result could not be confirmed. Retry the original activation link.");
      const home=document.createElement("a");
      home.href=destination;home.textContent="Open your student workspace";
      status.append(message," ",home);
      try{sessionStorage.setItem("Adminerva_last_verified_school_"+actor,schoolId);}catch{}
      form.hidden=true;location.assign(destination);return;
    }else{
      const destination=acceptedInvitationDestination(data,schoolId);
      if(!destination)throw Error("School access result could not be confirmed. Retry the original invitation.");
      message.textContent="School access approved. Opening your workspace…";
      const home=document.createElement("a");home.href=destination;home.textContent="Open your workspace";
      status.append(message," ",home);
      // This is a preference only. The destination verifies membership again.
      try{sessionStorage.setItem("Adminerva_last_verified_school_"+actor,schoolId);}catch{}
      form.hidden=true;
      location.assign(destination);return;
    }
    form.hidden=true;
  }catch(error){
    if(auth.currentUser?.uid!==actor)return;
    status.textContent=error?.message||(rosterMode
      ?"Your account could not be matched to an active school enrollment record."
      :"The invitation could not be accepted. Confirm the school and invitation IDs with your administrator.");
  }finally{button.disabled=false;}
});
