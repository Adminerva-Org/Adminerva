import {mountInstructionChooser} from "../lesson-review/instruction-workspace.mjs?v=20261229-material-coverage1";
import {mountCoordinatorAppointments} from "./coordinator-appointments.mjs?v=20261207-1";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createLessonReviewQueue} from "../lesson-review/lesson-review-queue.mjs?v=20261215-3";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning"),academics=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
const panel=document.getElementById("academicLessonReview"),host=document.getElementById("academicLessonReviewQueue"),workspaceHost=document.getElementById("academicClassInstructionHost"),reviews=document.getElementById("academicSubmittedReviews"),appointments=document.getElementById("academicCoordinatorAppointments");
let scope=null,workspace=null,disposeQueue=null,disposeAppointments=null,generation=0,loading=false;
export function academicCurriculumUnsaved(){return Boolean(workspace?.hasUnsaved());}
export function clearAcademicLessonReview(){
 ++generation;loading=false;workspace?.dispose();workspace=null;disposeQueue?.();disposeQueue=null;disposeAppointments?.();disposeAppointments=null;scope=null;
 if(panel){panel.hidden=true;panel.open=false;}if(reviews)reviews.open=false;if(appointments)appointments.open=false;
 host?.replaceChildren();workspaceHost?.replaceChildren();appointments?.querySelector("[data-appointment-host]")?.replaceChildren();
}
function context(){
 if(!scope?.current)return null;
 const lease=scope.lease(),activeScope=scope,run=generation,current=()=>{try{return generation===run&&scope===activeScope&&auth.currentUser?.uid===lease.uid&&activeScope.assertLease(lease);}catch{return false;}};
 const call=async(action,fields={})=>{if(!current())throw Error("School or account changed.");const result=(await api({...fields,action,schoolId:lease.schoolId})).data;if(!current())throw Error("School or account changed.");return result;};
 return {lease,current,call};
}
async function openWorkspace(){
 if(!panel?.open||workspace||loading||!workspaceHost)return;
 const ctx=context();if(!ctx)return;loading=true;workspaceHost.textContent="Loading verified class offerings…";
 try{
  const response=await academics({schoolId:ctx.lease.schoolId,action:"planning_options"});
  if(!ctx.current())return;
  const grades=new Map((response.data.sectionRecords||[]).map(x=>[x.sectionId,x]));
  const options=(response.data.offerings||[]).filter(r=>grades.has(r.sectionId)).map(r=>({offeringId:r.offeringId,programId:r.programId,programName:r.programName,gradeLevel:grades.get(r.sectionId).gradeLevel,pathway:grades.get(r.sectionId).pathway,rosterMode:r.rosterMode,subjectId:r.subjectId,subjectName:r.subjectName,yearId:r.yearId,yearName:r.yearName,termId:r.termId,termName:r.termName,label:[r.programName,r.subjectName,r.sectionName,grades.get(r.sectionId).gradeLevel,r.termName,r.yearName].filter(Boolean).join(" · ")})).sort((a,b)=>a.label.localeCompare(b.label));
  workspace=mountInstructionChooser({host:workspaceHost,call:ctx.call,isCurrent:ctx.current,scope:"school",options,initialOfferingId:new URL(location.href).searchParams.get("offeringId")||""});
 }catch(e){
  if(ctx.current()){const retry=document.createElement("button");retry.type="button";retry.className="av-secondary-button min-h-11";retry.textContent="Retry class lookup";retry.onclick=()=>void openWorkspace();workspaceHost.replaceChildren(document.createTextNode(e.message+" "),retry);}
 }finally{if(ctx.current())loading=false;}
}
function openReviews(){const ctx=context();if(!ctx||!panel?.open||!reviews?.open||disposeQueue)return;disposeQueue=createLessonReviewQueue({host,call:ctx.call,isCurrent:ctx.current,admin:true,uid:ctx.lease.uid});}
function openAppointments(){const ctx=context();if(!ctx||!panel?.open||!appointments?.open||disposeAppointments)return;disposeAppointments=mountCoordinatorAppointments({host:appointments.querySelector("[data-appointment-host]"),call:ctx.call,isCurrent:ctx.current,schoolId:ctx.lease.schoolId});}
export function setAcademicLessonReview(nextScope){
 clearAcademicLessonReview();if(!panel||!host||!workspaceHost||!nextScope?.current?.roles.includes("school_admin"))return;
 scope=nextScope;panel.hidden=false;
 if(location.hash==="#academicLessonReview")panel.open=true;
 void openWorkspace();openReviews();openAppointments();
}
panel?.addEventListener("toggle",()=>{if(panel.open){void openWorkspace();openReviews();openAppointments();}});
reviews?.addEventListener("toggle",()=>{if(reviews.open)openReviews();});
appointments?.addEventListener("toggle",()=>{if(appointments.open)openAppointments();});
