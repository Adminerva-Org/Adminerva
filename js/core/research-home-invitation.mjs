/** Optional research invitation. Only canonical Home content is exchanged; normal Home remains usable during admission. */
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const panel=document.getElementById("research-invitation"),home=document.getElementById("student-regular-home");
if(panel&&home){
 const fn=getFunctions(app,"asia-southeast1");
 const api=httpsCallable(fn,"schoolResearchInvitation",{timeout:45000});
 const tenantApi=httpsCallable(fn,"tenantSchools",{timeout:30000});
 const nav=document.getElementById("adminerva-nav"),status=panel.querySelector("[role=status]"),open=panel.querySelector("[data-research-open]"),
   skip=panel.querySelector("[data-research-skip]"),check=panel.querySelector("[data-research-check]"),
   code=panel.querySelector("[data-research-code]"),link=panel.querySelector("[data-research-link]"),resume=document.getElementById("research-reopen"),
   note=document.getElementById("research-recovery-note"),recovery=document.getElementById("research-recovery");
 const SCHOOL=/^[a-z][a-z0-9-]{1,63}$/;
 let explicit=false,requested="";
 try{
  const url=new URL(location.href);
  explicit=url.searchParams.get("research")==="1";
  const id=url.searchParams.get("schoolId")||"";
  if(explicit&&SCHOOL.test(id))requested=id;
  if(explicit){url.searchParams.delete("research");history.replaceState(history.state,"",url.href);}
 }catch{}
 let uid="",schoolId="",epoch=0,busy=false,opened=false,prepared=false,eligible=false,dismissal=null,needsRetry=false,manual=false;
 function current(){return uid&&auth.currentUser?.uid===uid&&nav.dataset.verifiedRole==="student"&&nav.dataset.platformAdmin!=="true";}
 function clearLink(){prepared=false;opened=false;code.hidden=true;code.textContent="";link.hidden=true;link.removeAttribute("href");}
 function normal(allowReopen=false,message="",retry=false){
  const wasHidden=home.hidden;
  panel.hidden=true;home.hidden=false;resume.hidden=!allowReopen;resume.disabled=false;needsRetry=retry;
  resume.textContent=retry?"Check research invitation":"Open optional research invitation";
  if(note){note.hidden=!message;note.textContent=message;}
  if(recovery)recovery.hidden=!allowReopen&&!message;
  clearLink();
  if(wasHidden)document.dispatchEvent(new CustomEvent("adminerva:student-home-visible"));
 }
 function show(message){panel.hidden=false;home.hidden=true;resume.hidden=true;status.textContent=message;}
 function controls(disabled,action=""){
  panel.setAttribute("aria-busy",String(disabled));
  open.hidden=prepared;open.disabled=disabled;open.textContent=disabled&&action==="open"?"Preparing survey…":"Prepare survey";
  link.hidden=!prepared;
  check.hidden=!opened;check.disabled=disabled;check.textContent=disabled&&action==="check"?"Checking response…":"Check response";
  skip.disabled=false;
 }
 function payload(action){return {schoolId,action};}
 function admissionUnavailable(message="Could not check the research invitation. Your regular Home is available; select Check research invitation to retry."){
  normal(true,message,true);
 }
 async function perform(action){
  if(!current()||!schoolId||busy)return;
  const id=++epoch;busy=true;controls(true,action);
  let followup=false;
  if(action==="status"){
   status.textContent="Checking research invitation…";
   if(manual){normal(true,"Checking research invitation…",true);resume.disabled=true;}
  }
  else status.textContent=action==="open"?"Preparing your private survey link…":action==="reopen"?"Opening research invitation…":"Checking submitted responses…";
  function unavailable(){
   if(action==="status"||action==="reopen"){admissionUnavailable();return;}
   show("The survey service is taking longer than expected. Try again, or continue to your regular Home.");controls(false);
  }
  // Status stays asynchronous over usable regular Home. A slow cold start must not silently erase access.
  const timer=setTimeout(()=>{if(id===epoch&&current()){++epoch;busy=false;unavailable();}},44000);
  try{
   const data=(await api(payload(action))).data;
   if(id!==epoch||!current())return;
   if(data.state==="completed"){eligible=false;normal();return;}
   if(data.state==="inactive"){
    eligible=false;
    if(manual)admissionUnavailable("No active research invitation was found for this account. If you belong to an invited class, ask your teacher to verify your enrollment.");
    else normal();
    return;
   }
   if(data.state==="unavailable"&&data.reason==="enrollment_lookup"){
    eligible=false;admissionUnavailable("Your enrollment could not be verified. Ask School Administration to check your current class enrollment, then retry.");return;
   }
   if(data.state==="unavailable"&&data.reason==="student_record"){
    eligible=false;admissionUnavailable("Your school student record could not be verified. Ask School Administration to check your account link, then retry.");return;
   }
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
  }catch(error){
   if(id===epoch&&current()){
    if(action==="status"&&["functions/permission-denied","functions/unauthenticated"].includes(error?.code))
     admissionUnavailable("School access could not be verified for this account. Check your sign-in or ask School Administration to verify your membership.");
    else unavailable();
   }
  }
  finally{clearTimeout(timer);if(id===epoch&&current()){busy=false;controls(false);if(followup)void perform("check");}}
 }
 function reset(){++epoch;busy=false;uid="";schoolId="";eligible=false;dismissal=null;manual=false;normal();}
 function listedSchools(){
  try{const rows=JSON.parse(nav.dataset.verifiedStudentSchools||"[]");return Array.isArray(rows)?rows.filter(id=>typeof id==="string"&&SCHOOL.test(id)):[];}catch{return [];}
 }
 function selectSchool(schools){
  // A school-specific opt-in link is not an authority grant: every request is checked on the server.
  if(requested)return requested;
  let preferred="";try{preferred=sessionStorage.getItem("Adminerva_last_verified_school_"+uid)||"";}catch{}
  return schools.includes(preferred)?preferred:schools.length===1?schools[0]:"";
 }
 async function recoverMembership(){
  if(!current()||busy)return;
  if(requested){schoolId=requested;void perform("status");return;}
  const id=++epoch;busy=true;
  normal(true,"Checking your school access…",true);resume.disabled=true;
  try{
   const response=(await tenantApi({preferredSchoolId:null})).data;
   if(id!==epoch||!current())return;
   const schools=(Array.isArray(response?.schools)?response.schools:[]).filter(s=>s?.platformOverride!==true&&s?.roles?.includes("student")&&typeof s.schoolId==="string"&&SCHOOL.test(s.schoolId)).map(s=>s.schoolId);
   schoolId=selectSchool(schools);busy=false;
   if(schoolId){normal();void perform("status");return;}
   admissionUnavailable(schools.length>1?"Use the school-specific research invitation link from your teacher, then retry.":"No verified student school membership was found. Ask School Administration to check your account link, then retry.");
  }catch{if(id===epoch&&current())admissionUnavailable();}
  finally{if(id===epoch&&current()){busy=false;resume.disabled=false;}}
 }
 function start(){
  if(nav.dataset.verifiedRole!=="student"||nav.dataset.platformAdmin==="true"||!auth.currentUser){reset();return;}
  const nextUid=auth.currentUser.uid;
  if(uid===nextUid)return;
  reset();uid=nextUid;manual=explicit;explicit=false;
  schoolId=selectSchool(listedSchools());
  if(schoolId)void perform("status");
  else void recoverMembership();
 }
 open.addEventListener("click",()=>void perform("open"));
 link.addEventListener("click",()=>{opened=true;controls(busy,busy?"check":"");if(!busy)status.textContent="Return here after submitting, then select Check response.";});
 check.addEventListener("click",()=>void perform("check"));
 skip.addEventListener("click",()=>{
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
  manual=true;
  if(needsRetry||!schoolId){void recoverMembership();return;}
  clearLink();show("Research participation is optional.");void perform("reopen");
 });
 document.addEventListener("adminerva:role-ready",start);
 auth.onAuthStateChanged(user=>{if(uid&&user?.uid!==uid)reset();});
 if(nav.dataset.verifiedRole)start();
 document.addEventListener("visibilitychange",()=>{if(!document.hidden&&opened&&!panel.hidden)void perform("check");});
}
