import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {mountDeliveryChooser} from "./instruction-delivery.mjs?v=20261208-2";
import {mountCurriculumChooser} from "./curriculum-map.mjs?v=20261207-4";
import {createLessonReviewQueue} from "./lesson-review-queue.mjs?v=20261207-3";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
const panel=document.getElementById("plannerCoordinatorReview"),host=panel?.querySelector("[data-coordinator-review-host]");
let active=null,dispose=null,generation=0,editor=null,mapRun=0,delivery=null,deliveryRun=0;
function clearDelivery(){++deliveryRun;delivery?.();delivery=null;}
function clearMap(){++mapRun;editor?.dispose();editor=null;}
export function coordinatorCurriculumUnsaved(){return Boolean(editor?.hasUnsaved());}
export function clearCoordinatorReviewScope(){
 clearDelivery();clearMap();++generation;active=null;dispose?.();dispose=null;if(panel){panel.hidden=true;panel.open=false;}host?.replaceChildren();
}
export function setCoordinatorReviewScope(scope){
 clearCoordinatorReviewScope();
 if(!host||!scope.current?.roles.includes("teacher"))return;
 const lease=scope.lease(),run=generation;
 const current=()=>{try{return generation===run&&auth.currentUser?.uid===lease.uid&&scope.assertLease(lease);}catch{return false;}};
 const call=async(action,fields={})=>{
  if(!current())throw Error("School or account changed.");
  const result=(await api({...fields,schoolId:lease.schoolId,action})).data;
  if(!current())throw Error("School or account changed.");return result;
 };
 active={current,call,lease,rows:[],cursor:null};
 void discover(active);
}
async function discover(state){
 try{
  const page=await state.call("my_coordinator_appointments",{cursor:state.cursor});
  if(!state.current()||active!==state)return;
  state.rows.push(...page.appointments);state.cursor=page.nextCursor;
  panel.hidden=!(state.rows.length||state.cursor);
  if(panel.open)render(state);
 }catch(error){if(state.current())console.warn("Coordinator appointment lookup unavailable",error?.code||"unknown");}
}
function render(state){
 if(!state?.current()||!panel.open)return;
 clearDelivery();clearMap();dispose?.();dispose=null;host.replaceChildren();
 const select=document.createElement("select");select.className="block w-full border rounded-lg min-h-11";select.setAttribute("aria-label","Coordinator subject and academic period");
 select.add(new Option("Choose appointed subject and academic period",""));
 for(const row of state.rows)select.add(new Option([row.subjectName,row.yearName,row.termName].join(" · "),row.appointmentId));
 const queue=document.createElement("div");queue.className="space-y-3";
 const map=document.createElement("details"),title=document.createElement("summary"),area=document.createElement("div");title.textContent="Official curriculum maps";title.className="font-semibold cursor-pointer";area.className="mt-3 space-y-3";map.className="border rounded-lg p-3";map.hidden=true;map.append(title,area);let selection="";
 const deliveryPanel=document.createElement("details"),deliveryTitle=document.createElement("summary"),deliveryArea=document.createElement("div");deliveryTitle.textContent="Class instructional delivery";deliveryTitle.className="font-semibold cursor-pointer";deliveryPanel.className="border rounded-lg p-3";deliveryArea.className="mt-3 space-y-3";deliveryPanel.hidden=true;deliveryPanel.append(deliveryTitle,deliveryArea);
 select.onchange=()=>{
  if(editor?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?")){select.value=selection;return;}
  selection=select.value;clearDelivery();deliveryPanel.hidden=true;deliveryPanel.open=false;deliveryArea.replaceChildren();clearMap();map.open=false;map.hidden=true;area.replaceChildren();dispose?.();dispose=null;queue.replaceChildren();
  const row=state.rows.find(r=>r.appointmentId===select.value);if(!row)return;
  const reviewScope={subjectId:row.subjectId,yearId:row.yearId,termId:row.termId};
  dispose=createLessonReviewQueue({host:queue,call:state.call,isCurrent:state.current,coordinator:true,uid:state.lease.uid,reviewScope});
  deliveryPanel.hidden=false;deliveryPanel.ontoggle=async()=>{
   if(!deliveryPanel.open||delivery||!state.current())return;
   const turn=++deliveryRun;deliveryArea.textContent="Loading appointed classes…";
   try{const data=await state.call("curriculum_coordinator_options",{scope:"coordinator",...reviewScope,includeSections:true});if(!state.current()||turn!==deliveryRun)return;delivery=mountDeliveryChooser({host:deliveryArea,call:state.call,isCurrent:state.current,scope:"coordinator",options:data.options.map(r=>({offeringId:r.offeringId,label:[r.programName,r.gradeLevel,r.sectionName].join(" · ")}))});}catch(e){if(state.current()&&turn===deliveryRun)deliveryArea.textContent=e.message;}
  };
  map.hidden=false;map.ontoggle=async()=>{
   if(!map.open||editor||!state.current())return;
   const run=++mapRun;area.textContent="Loading appointed curriculum scopes…";
   try{const data=await state.call("curriculum_coordinator_options",{scope:"coordinator",...reviewScope});
    if(!state.current()||run!==mapRun)return;
    editor=mountCurriculumChooser({host:area,call:state.call,isCurrent:state.current,scope:"coordinator",options:data.options.map(r=>({offeringId:r.offeringId,label:r.programName+" · "+r.gradeLevel}))});
   }catch(e){if(state.current()&&run===mapRun)area.textContent=e.message;}
  };
 };
 host.append(select);
 if(state.cursor){const more=document.createElement("button");more.type="button";more.className="av-secondary-button min-h-11";more.textContent="Load more appointments";more.onclick=async()=>{if(editor?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?"))return;more.disabled=true;await discover(state);};host.append(more);}
 const reload=document.createElement("button");reload.type="button";reload.className="av-secondary-button min-h-11";reload.textContent="Refresh appointments";reload.onclick=async()=>{if(editor?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?"))return;reload.disabled=true;state.rows=[];state.cursor=null;await discover(state);};host.append(reload,map,deliveryPanel,queue);
 if(state.rows.length===1){select.value=state.rows[0].appointmentId;select.onchange();}
}
panel?.addEventListener("toggle",()=>{if(panel.open&&active&&!host.childElementCount)render(active);});
