/** Optional research invitation. Only the canonical Home content is exchanged. */
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const panel=document.getElementById("research-invitation"),home=document.getElementById("student-regular-home");
if(panel&&home){
 const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolResearchInvitation",{timeout:45000});
 const nav=document.getElementById("adminerva-nav"),status=panel.querySelector("[role=status]"),open=panel.querySelector("[data-research-open]"),
   skip=panel.querySelector("[data-research-skip]"),check=panel.querySelector("[data-research-check]"),
   code=panel.querySelector("[data-research-code]"),link=panel.querySelector("[data-research-link]"),resume=document.getElementById("research-reopen");
 let uid="",schoolId="",epoch=0,busy=false,opened=false,prepared=false,eligible=false,dismissal=null;
 function current(){return uid&&auth.currentUser?.uid===uid&&nav.dataset.verifiedRole==="student"&&nav.dataset.platformAdmin!=="true";}
 function clearLink(){prepared=false;opened=false;code.hidden=true;code.textContent="";link.hidden=true;link.removeAttribute("href");}
 function normal(allowReopen=false){
  const wasHidden=home.hidden;
  panel.hidden=true;home.hidden=false;resume.hidden=!allowReopen;clearLink();
  if(wasHidden)document.dispatchEvent(new CustomEvent("adminerva:student-home-visible"));
 }
 function show(message){
  panel.hidden=false;home.hidden=true;resume.hidden=true;status.textContent=message;
 }
 function controls(disabled,action=""){
  panel.setAttribute("aria-busy",String(disabled));
  open.hidden=prepared;open.disabled=disabled;open.textContent=disabled&&action==="open"?"Preparing survey…":"Prepare survey";
  link.hidden=!prepared;
  check.hidden=!opened;check.disabled=disabled;check.textContent=disabled&&action==="check"?"Checking response…":"Check response";
  // The optional exit is always operable, including during a slow request.
  skip.disabled=false;
 }
 function payload(action){return {schoolId,action};}
 async function perform(action){
  if(!current()||!schoolId||busy)return;
  const id=++epoch;busy=true;controls(true,action);
  let followup=false;
  if(action==="status")status.textContent="Checking research invitation…";
  else status.textContent=action==="open"?"Preparing your private survey link…":action==="reopen"?"Opening research invitation…":"Checking submitted responses…";
  function unavailable(){
   if(action==="status"){normal(false);return;}
   show("The survey service is taking longer than expected. Try again, or continue to your regular Home.");
   controls(false);
  }
  const timer=setTimeout(()=>{if(id===epoch&&current()){++epoch;busy=false;unavailable();}},action==="status"?8000:44000);
  try{
   const data=(await api(payload(action))).data;
   if(id!==epoch||!current())return;
   if(data.state==="completed"||data.state==="inactive"){eligible=false;normal();return;}
   if(data.state==="dismissed"){eligible=true;normal(true);return;}
   if(data.state!=="invited"){unavailable();return;}
   eligible=true;
   followup=action==="status"&&data.checkRequired===true;
   if(data.checkRequired===true)opened=true;
   show(opened?"If you submitted the survey, check your response to return to Home.":"Prepare your private survey link or continue to your regular Home.");
   if(action==="open"&&data.url&&data.code){
    const u=new URL(data.url);
    if(u.origin!=="https://docs.google.com"||!/^\/forms\/d\/(?:e\/)?[A-Za-z0-9_-]+\/viewform$/.test(u.pathname))throw Error("Invalid survey link");
    prepared=true;link.href=u.href;link.hidden=false;code.textContent="Your research code: "+data.code;code.hidden=false;
    status.textContent="Your link is ready. Open the survey in a new tab. Return here after submitting.";
    if(document.activeElement===open)link.focus();
   }else if(action==="check"&&opened){
    status.textContent="No submitted response was found yet. Submit the survey, then check again, or continue to Home.";
   }
  }catch{if(id===epoch&&current())unavailable();}
  finally{clearTimeout(timer);if(id===epoch&&current()){busy=false;controls(false);if(followup)void perform("check");}}
 }
 function reset(){++epoch;busy=false;uid="";schoolId="";eligible=false;dismissal=null;normal();}
 function start(){
  if(nav.dataset.verifiedRole!=="student"||nav.dataset.platformAdmin==="true"||!auth.currentUser){reset();return;}
  const nextUid=auth.currentUser.uid;
  let schools=[];try{schools=JSON.parse(nav.dataset.verifiedStudentSchools||"[]");}catch{}
  let preferred;try{preferred=sessionStorage.getItem("Adminerva_last_verified_school_"+nextUid);}catch{}
  const nextSchool=schools.includes(preferred)?preferred:schools.length===1?schools[0]:"";
  if(uid===nextUid&&schoolId===nextSchool)return;
  reset();uid=nextUid;schoolId=nextSchool;
  if(schoolId)void perform("status");
 }
 open.addEventListener("click",()=>void perform("open"));
 link.addEventListener("click",()=>{opened=true;controls(busy,busy?"check":"");if(!busy)status.textContent="Return here after submitting, then select Check response.";});
 check.addEventListener("click",()=>void perform("check"));
 skip.addEventListener("click",()=>{
  // Immediate normal Home even if saving the preference fails.
  ++epoch;busy=false;normal(true);
  if(current()&&schoolId&&eligible){
   const pending=api(payload("dismiss")).catch(()=>{});dismissal=pending;
   pending.finally(()=>{if(dismissal===pending)dismissal=null;});
  }
 });
 resume.addEventListener("click",async()=>{
  if(!current()||busy)return;
  const previous=dismissal,expected=epoch;
  if(previous){resume.disabled=true;await previous;resume.disabled=false;if(epoch!==expected||!current())return;}
  clearLink();show("Research participation is optional.");void perform("reopen");
 });
 document.addEventListener("adminerva:role-ready",start);
 auth.onAuthStateChanged(user=>{if(uid&&user?.uid!==uid)reset();});
 if(nav.dataset.verifiedRole)start();
 document.addEventListener("visibilitychange",()=>{if(!document.hidden&&opened&&!panel.hidden)void perform("check");});
}
