import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";
const el=id=>document.getElementById(id),api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAttendance");
const labels={present:"Present",absent:"Absent",late:"Tardy",excused:"Excused"},codes={present:"□",absent:"A",late:"T",excused:"E"},cycle={present:"absent",absent:"late",late:"excused",excused:"present"};
let picker,context=null,rows=new Map(),undo=[],busy=false,dirty=false,generation=0;
function status(message){el("officerStatus").textContent=message;}
function clear(){
 ++generation;context=null;rows.clear();undo=[];dirty=false;el("officerRows").replaceChildren();el("officerWorkspace").hidden=true;el("officerScope").textContent="Attendance officer access";
}
async function call(action,details={}){
 const lease=picker.scope.lease(),uid=auth.currentUser?.uid;
 if(!uid||!picker.scope.current?.roles.includes("student"))throw Error("Verified student access required.");
 const result=(await api({schoolId:lease.schoolId,action,...details})).data;
 picker.scope.assertLease(lease);if(auth.currentUser?.uid!==uid||result.schoolId!==lease.schoolId)throw Error("School or identity changed.");return result;
}
function controls(){
 el("officerUndo").disabled=busy||!context||!undo.length;el("officerSubmit").disabled=busy||!context||!rows.size||context.submitted&&!dirty;
 el("officerReload").disabled=busy;el("officerRetry").disabled=busy;el("officerRetry").hidden=Boolean(context);for(const button of el("officerRows").querySelectorAll("button"))button.disabled=busy;
 const counts={present:0,absent:0,late:0,excused:0};for(const row of rows.values())counts[row.status]++;
 el("officerSummary").textContent=Object.entries(counts).map(([key,count])=>labels[key]+" "+count).join(" · ")+(dirty?" · Unsaved":"");
}
function paint(button,row){
 button.textContent=codes[row.status];button.setAttribute("aria-label",row.name+" · "+labels[row.status]+" · Tap to change");
 button.className="shrink-0 min-w-[64px] min-h-[44px] rounded-lg border text-lg font-bold "+({absent:"bg-rose-100 text-rose-800",late:"bg-amber-100 text-amber-900",excused:"bg-blue-100 text-blue-800"}[row.status]||"bg-white");
}
function deliberateTap(button,handler){
 let press=null,blocked=false;
 const changed=e=>!press||e.pointerId!==press.id||Math.hypot(e.clientX-press.x,e.clientY-press.y)>8||window.scrollY!==press.scroll;
 button.addEventListener("pointerdown",e=>{blocked=!e.isPrimary||e.button!==0;press=blocked?null:{id:e.pointerId,x:e.clientX,y:e.clientY,scroll:window.scrollY,released:false};});
 button.addEventListener("pointermove",e=>{if(press&&changed(e))blocked=true;});
 button.addEventListener("pointerup",e=>{if(changed(e))blocked=true;else press.released=true;});
 button.addEventListener("pointercancel",()=>{press=null;blocked=true;});
 button.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){blocked=false;press=null;}});
 button.addEventListener("click",e=>{const valid=e.detail===0&&!blocked||press?.released&&!blocked&&window.scrollY===press.scroll;press=null;blocked=false;if(valid)handler();});
}
function render(){
 const host=el("officerRows");host.replaceChildren();const q=el("officerSearch").value.trim().toLocaleLowerCase();
 for(const [id,row] of rows){
  if(q&&!row.name.toLocaleLowerCase().includes(q))continue;
  const item=document.createElement("div");item.className="flex items-center justify-between gap-3 py-1 min-h-[48px]";
  const name=document.createElement("span");name.className="min-w-0 break-words text-sm font-semibold";name.textContent=row.name;
  const button=document.createElement("button");button.type="button";paint(button,row);
  deliberateTap(button,()=>{if(busy||!context)return;undo.push({id,status:row.status});row.status=cycle[row.status];dirty=true;paint(button,row);controls();});
  item.append(name,button);host.append(item);
 }
 controls();
}
async function load({force=false}={}){
 if(busy||!picker.scope.current)return;if(dirty&&!force&&!confirm("Discard unsaved draft marks?"))return;
 clear();const turn=generation;busy=true;controls();status("Checking current attendance appointment…");
 try{
  const result=await call("officer_today");if(turn!==generation)return;
  el("officerScope").textContent=result.sectionName+" · "+result.date;
  if(result.locked){status("Today's attendance is already official or is not scheduled. No student editing is available.");return;}
  if(!Array.isArray(result.students)||!Number.isInteger(result.revision)||result.students.some(row=>!row.personId||typeof row.name!=="string"||!Object.hasOwn(labels,row.status)))throw Error("The draft roster could not be verified.");
  context={sectionId:result.sectionId,yearId:result.yearId,date:result.date,revision:result.revision,submitted:result.submitted};
  rows=new Map(result.students.map(row=>[row.personId,{name:row.name,status:row.status}]));
  el("officerWorkspace").hidden=false;status(result.submitted?"Draft submitted. You may revise it until your adviser confirms.":"Mark exceptions, then submit the full current roster.");
  render();
 }catch(error){if(turn===generation){clear();status(error?.message||"Attendance officer access unavailable.");}}
 finally{busy=false;controls();}
}
async function submit(){
 if(busy||!context||!rows.size||context.submitted&&!dirty)return;
 const snapshot=context;busy=true;controls();status("Submitting draft…");
 try{
  const result=await call("officer_submit",{date:snapshot.date,expectedRevision:snapshot.revision,entries:[...rows].map(([personId,row])=>({personId,status:row.status}))});
  if(result.date!==snapshot.date||result.sectionId!==snapshot.sectionId||result.yearId!==snapshot.yearId||result.revision!==snapshot.revision+1)throw Error("Submission response could not be verified.");
  dirty=false;undo=[];context={...snapshot,revision:result.revision,submitted:true};status("Draft submitted. Awaiting adviser confirmation.");
 }catch(error){
  const code=String(error?.code||"").split("/").pop();
  if(["unavailable","deadline-exceeded","internal","unknown","cancelled"].includes(code)||!code){status("Submission could not be confirmed. Your marks are still here. Retry Submit; if the draft changed, reload.");}
  else{clear();status((error?.message||"Submission could not be confirmed.")+" Check access again to load the latest record.");}
 }
 finally{busy=false;controls();}
}
el("officerSearch").addEventListener("input",render);
el("officerUndo").addEventListener("click",()=>{if(busy||!undo.length)return;const previous=undo.pop();rows.get(previous.id).status=previous.status;dirty=true;render();});
el("officerSubmit").addEventListener("click",()=>void submit());
el("officerReload").addEventListener("click",()=>void load());
el("officerRetry").addEventListener("click",()=>{if(picker.scope.current)void load();else void picker.load();});
window.addEventListener("beforeunload",e=>{if(dirty){e.preventDefault();e.returnValue="";}});
window.addEventListener("pageshow",e=>{if(e.persisted){clear();void picker.load();}});
document.addEventListener("visibilitychange",async()=>{
 if(document.visibilityState!=="visible"||!context||busy)return;
 if(!dirty){void load({force:true});return;}
 const turn=generation;
 try{const result=await call("officer_access");if(turn===generation&&result.available!==true){clear();status("Your attendance officer access has ended.");}}
 catch(error){if(turn===generation){clear();status(error?.message||"Officer access cannot be verified. Check access again.");}}
});
picker=createTenantSchoolPicker({host:el("officerSchool"),status:null,onBeforeChange:async()=>{if(busy||dirty&&!confirm("Discard unsaved attendance draft?"))throw Error("Finish your current draft before switching schools.");clear();},onReady:()=>void load()});
await auth.authStateReady();
let accountUid=auth.currentUser?.uid||null;
auth.onAuthStateChanged(user=>{
 const uid=user?.uid||null;
 if(uid===accountUid)return;
 accountUid=uid;clear();picker.signOut();status(uid?"Account changed. Check access again.":"Sign in with an authorized student account.");
});
try{const state=await picker.load();if(!auth.currentUser)status("Sign in with an authorized student account.");else if(state?.state==="choose_school")status("Choose your school.");}catch(error){status(error?.message||"Verified school access unavailable.");}
