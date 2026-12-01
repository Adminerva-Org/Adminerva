/** Optional survey takeover of the canonical Student Home. Never gates academic access. */
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const panel=document.getElementById("research-invitation"),home=document.getElementById("student-regular-home");
if(panel&&home){
 const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolResearchInvitation",{timeout:45000});
 const nav=document.getElementById("adminerva-nav"),status=panel.querySelector("[role=status]"),open=panel.querySelector("[data-research-open]"),
   skip=panel.querySelector("[data-research-skip]"),check=panel.querySelector("[data-research-check]"),
   code=panel.querySelector("[data-research-code]"),link=panel.querySelector("[data-research-link]"),resume=document.getElementById("research-reopen");
 let uid="",schoolId="",epoch=0,busy=false,opened=false;
 function current(){return uid&&auth.currentUser?.uid===uid&&nav.dataset.verifiedRole==="student";}
 function normal(allowReopen=false){
  panel.hidden=true;home.hidden=false;resume.hidden=!allowReopen;code.textContent="";link.hidden=true;link.removeAttribute("href");
  document.dispatchEvent(new CustomEvent("adminerva:student-home-visible"));
 }
 function show(message){
  panel.hidden=false;home.hidden=true;resume.hidden=true;status.textContent=message;
 }
 function controls(disabled){open.disabled=disabled;check.disabled=disabled;open.hidden=false;}
 function payload(action){return {schoolId,action};}
 async function perform(action){
  if(!current()||!schoolId||busy)return;
  const id=++epoch;busy=true;controls(true);
  let followup=false;
  if(action==="status")status.textContent="Checking research invitation…";
  else status.textContent=action==="open"?"Preparing your private survey link…":action==="dismiss"?"Returning to Home…":"Checking submitted responses…";
  // A slow, unavailable or unconfigured invitation must not obstruct classes.
  function unavailable(){if(action==="status"){normal(false);return;}show("The survey service is taking longer than expected. Retry, or continue to your regular Home.");controls(false);}
  const timer=setTimeout(()=>{if(id===epoch&&current()){++epoch;busy=false;unavailable();}},action==="status"?8000:44000);
  try{
   const data=(await api(payload(action))).data;
   if(id!==epoch||!current())return;
   if(data.state==="completed"||data.state==="inactive"){normal();return;}
   if(data.state==="dismissed"){normal(true);return;}
   if(data.state!=="invited"){unavailable();return;}
   followup=action==="status"&&data.checkRequired===true;
   show(opened?"After submitting the survey, select Check response to restore Home.":"Your participation is optional. Choose the survey or continue to your regular Home.");
   if(action==="open"&&data.url&&data.code){
    const u=new URL(data.url);
    if(u.origin!=="https://docs.google.com"||!/^\/forms\/d\/(?:e\/)?[A-Za-z0-9_-]+\/viewform$/.test(u.pathname))throw Error("Invalid survey link");
    opened=true;link.href=u.href;link.hidden=false;code.textContent="Your research code: "+data.code;
    status.textContent="Your link is ready. Open the survey, then return here and check your response.";
   }
  }catch{if(id===epoch&&current())unavailable();}
  finally{clearTimeout(timer);if(id===epoch&&current()){busy=false;controls(false);if(followup)void perform("check");}}
 }
 function start(){
  if(nav.dataset.verifiedRole!=="student"||nav.dataset.platformAdmin==="true"||!auth.currentUser)return;
  if(uid===auth.currentUser.uid)return;
  uid=auth.currentUser.uid;
  let schools=[];try{schools=JSON.parse(nav.dataset.verifiedStudentSchools||"[]");}catch{}
  let preferred;try{preferred=sessionStorage.getItem("Adminerva_last_verified_school_"+uid);}catch{}
  schoolId=schools.includes(preferred)?preferred:schools.length===1?schools[0]:"";
  if(schoolId)void perform("status");
 }
 open.addEventListener("click",()=>void perform("open"));
 check.addEventListener("click",()=>void perform("check"));
 skip.addEventListener("click",()=>{
  // Immediate normal Home even if saving the preference fails.
  ++epoch;busy=false;normal(true);
  if(current()&&schoolId)void api(payload("dismiss")).catch(()=>{});
 });
 resume.addEventListener("click",()=>{if(!current())return;opened=false;show("Research participation is optional.");void perform("reopen");});
 document.addEventListener("adminerva:role-ready",start);start();
 document.addEventListener("visibilitychange",()=>{if(!document.hidden&&opened&&!panel.hidden)void perform("check");});
}
