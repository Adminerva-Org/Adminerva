import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {mountInstructionChooser} from "./instruction-workspace.mjs?v=20261229-material-coverage1";
import {createLessonReviewQueue} from "./lesson-review-queue.mjs?v=20261215-3";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
const panel=document.getElementById("plannerCoordinatorReview"),host=panel?.querySelector("[data-coordinator-review-host]");
let active=null,dispose=null,generation=0,workspace=null,workspaceRun=0;
function clearWorkspace(){++workspaceRun;workspace?.dispose();workspace=null;}
export function coordinatorCurriculumUnsaved(){return Boolean(workspace?.hasUnsaved());}
export function clearCoordinatorReviewScope(){
 clearWorkspace();++generation;active=null;dispose?.();dispose=null;if(panel){panel.hidden=true;panel.open=false;}host?.replaceChildren();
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
 clearWorkspace();dispose?.();dispose=null;host.replaceChildren();
 const select=document.createElement("select");select.className="block w-full border rounded-lg p-2 min-h-11";select.setAttribute("aria-label","Coordinator subject and academic period");
 select.add(new Option("Choose appointed subject and academic period",""));
 for(const row of state.rows)select.add(new Option([row.subjectName,row.yearName,row.termName].join(" · "),row.appointmentId));
 const area=document.createElement("div");area.className="space-y-3 min-w-0";
 const reviews=document.createElement("details"),heading=document.createElement("summary"),queue=document.createElement("div");heading.textContent="Submitted lesson reviews";heading.className="font-semibold cursor-pointer";reviews.className="border rounded-lg p-3";queue.className="mt-3 space-y-3";reviews.append(heading,queue);reviews.hidden=true;
 let selection="";
 select.onchange=async()=>{
  if(workspace?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?")){select.value=selection;return;}
  selection=select.value;clearWorkspace();dispose?.();dispose=null;area.replaceChildren();queue.replaceChildren();reviews.open=false;reviews.hidden=true;
  const row=state.rows.find(r=>r.appointmentId===selection);if(!row)return;
  const reviewScope={subjectId:row.subjectId,yearId:row.yearId,termId:row.termId},run=++workspaceRun;reviews.hidden=false;
  reviews.ontoggle=()=>{if(reviews.open&&!dispose&&state.current()&&run===workspaceRun)dispose=createLessonReviewQueue({host:queue,call:state.call,isCurrent:()=>state.current()&&run===workspaceRun,coordinator:true,uid:state.lease.uid,reviewScope});};
  area.textContent="Loading appointed classes…";
  try{const data=await state.call("curriculum_coordinator_options",{scope:"coordinator",...reviewScope,includeSections:true});if(!state.current()||run!==workspaceRun)return;workspace=mountInstructionChooser({host:area,call:state.call,isCurrent:()=>state.current()&&run===workspaceRun,scope:"coordinator",options:data.options.map(r=>({offeringId:r.offeringId,label:[r.programName,r.gradeLevel,r.sectionName].filter(Boolean).join(" · ")}))});}
  catch(e){if(state.current()&&run===workspaceRun){const retry=document.createElement("button");retry.type="button";retry.className="av-secondary-button min-h-11";retry.textContent="Retry class lookup";retry.onclick=()=>void select.onchange();area.replaceChildren(document.createTextNode(e.message+" "),retry);}}
 };
 host.append(select);
 if(state.cursor){const more=document.createElement("button");more.type="button";more.className="av-secondary-button min-h-11";more.textContent="Load more appointments";more.onclick=async()=>{if(workspace?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?"))return;more.disabled=true;await discover(state);};host.append(more);}
 const reload=document.createElement("button");reload.type="button";reload.className="av-secondary-button min-h-11";reload.textContent="Refresh appointments";reload.onclick=async()=>{if(workspace?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?"))return;reload.disabled=true;state.rows=[];state.cursor=null;await discover(state);};
 host.append(reload,area,reviews);
 if(state.rows.length===1){select.value=state.rows[0].appointmentId;void select.onchange();}
}
panel?.addEventListener("toggle",()=>{if(panel.open&&active&&!host.childElementCount)render(active);});
