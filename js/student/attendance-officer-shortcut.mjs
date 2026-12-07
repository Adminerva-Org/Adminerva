import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const host=document.getElementById("attendance-officer-shortcut"),link=document.getElementById("attendance-officer-link"),api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAttendance");
let generation=0;
function hide(){host.hidden=true;host.style.display="none";}
async function refresh(){
 const turn=++generation;hide();
 const nav=document.getElementById("adminerva-nav"),uid=auth.currentUser?.uid,schoolId=nav?.dataset.verifiedSchoolId;
 if(!uid||nav?.dataset.verifiedAccountUid!==uid||nav.dataset.verifiedRole!=="student"||nav.dataset.platformAdmin==="true"||!schoolId)return;
 try{
  const {data}=await api({schoolId,action:"officer_access"});
  if(turn!==generation||auth.currentUser?.uid!==uid||nav.dataset.verifiedSchoolId!==schoolId||data.schoolId!==schoolId||data.available!==true)return;
  const url=new URL("student-attendance-officer.html",location.href);url.searchParams.set("schoolId",schoolId);link.href=url.href;host.hidden=false;host.style.removeProperty("display");
 }catch{/* No appointment or unavailable service never reveals the shortcut. */}
}
document.addEventListener("adminerva:role-ready",()=>void refresh());
await auth.authStateReady();auth.onAuthStateChanged(()=>void refresh());void refresh();
window.addEventListener("pageshow",event=>{if(event.persisted)void refresh();});
