import {mountDeliveryChooser} from "../lesson-review/instruction-delivery.mjs?v=20261207-3";
import {mountCurriculumChooser} from "../lesson-review/curriculum-map.mjs?v=20261207-4";
import {mountCoordinatorAppointments} from "./coordinator-appointments.mjs?v=20261207-1";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createLessonReviewQueue} from "../lesson-review/lesson-review-queue.mjs?v=20261207-3";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
const panel=document.getElementById("academicLessonReview"),host=document.getElementById("academicLessonReviewQueue");
let scope=null,dispose=null,disposeAppointments=null,curriculum=null,curriculumRun=0,delivery=null,deliveryRun=0;
const deliveryPanel=document.getElementById("academicInstructionDelivery");
function clearDelivery(){++deliveryRun;delivery?.();delivery=null;deliveryPanel?.querySelector("[data-delivery-host]")?.replaceChildren();}
const curriculumPanel=document.getElementById("academicCurriculumMaps"),academics=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
export function academicCurriculumUnsaved(){return Boolean(curriculum?.hasUnsaved());}
function clearCurriculum(){++curriculumRun;curriculum?.dispose();curriculum=null;curriculumPanel?.querySelector("[data-curriculum-host]")?.replaceChildren();}
const appointments=document.getElementById("academicCoordinatorAppointments");
export function clearAcademicLessonReview(){
 clearDelivery();clearCurriculum();dispose?.();dispose=null;disposeAppointments?.();disposeAppointments=null;scope=null;
 if(panel){panel.hidden=true;panel.open=false;}
 host?.replaceChildren();
}
function openQueue(){
 if(!scope?.current||!panel?.open||dispose)return;
 const lease=scope.lease(),activeScope=scope;
 const current=()=>{try{return scope===activeScope&&auth.currentUser?.uid===lease.uid&&activeScope.assertLease(lease);}catch{return false;}};
 const call=async(action,fields)=>{
  if(!current())throw Error("School or account changed. Reopen academic review.");
  const result=(await api({...fields,action,schoolId:lease.schoolId})).data;
  if(!current())throw Error("School or account changed. Reopen academic review.");
  return result;
 };
 dispose=createLessonReviewQueue({host,call,isCurrent:current,admin:true,uid:lease.uid});
 async function openCurriculum(){
  if(!curriculumPanel?.open||curriculum||!current())return;
  const run=++curriculumRun,area=curriculumPanel.querySelector("[data-curriculum-host]");area.textContent="Loading academic contexts…";
  try{
   const response=await academics({schoolId:lease.schoolId,action:"planning_options"});
   if(!current()||run!==curriculumRun)return;
   const grades=new Map((response.data.sectionRecords||[]).map(x=>[x.sectionId,x.gradeLevel])),options=new Map();
   for(const row of response.data.offerings||[]){
    const grade=grades.get(row.sectionId);if(!grade)continue;
    const key=JSON.stringify([row.programId,grade,row.subjectId,row.yearId,row.termId]);
    if(!options.has(key))options.set(key,{offeringId:row.offeringId,label:[row.programName,grade,row.subjectName,row.yearName,row.termName].join(" · ")});
   }
   curriculum=mountCurriculumChooser({host:area,call,isCurrent:current,scope:"school",options:[...options.values()].sort((a,b)=>a.label.localeCompare(b.label))});
  }catch(e){if(current()&&run===curriculumRun)area.textContent=e.message;}
 }
 if(curriculumPanel)curriculumPanel.ontoggle=()=>{if(curriculumPanel.open)void openCurriculum();};
 void openCurriculum();
 async function openDelivery(){
  if(!deliveryPanel?.open||delivery||!current())return;
  const run=++deliveryRun,area=deliveryPanel.querySelector("[data-delivery-host]");area.textContent="Loading classes…";
  try{const response=await academics({schoolId:lease.schoolId,action:"planning_options"});if(!current()||run!==deliveryRun)return;delivery=mountDeliveryChooser({host:area,call,isCurrent:current,scope:"school",options:(response.data.offerings||[]).map(r=>({offeringId:r.offeringId,label:[r.subjectName,r.sectionName,r.termName,r.yearName].join(" · ")})).sort((a,b)=>a.label.localeCompare(b.label))});}catch(e){if(current()&&run===deliveryRun)area.textContent=e.message;}
 }
 if(deliveryPanel)deliveryPanel.ontoggle=()=>{if(deliveryPanel.open)void openDelivery();};void openDelivery();
 if(appointments?.open&&!disposeAppointments)disposeAppointments=mountCoordinatorAppointments({host:appointments.querySelector("[data-appointment-host]"),call,isCurrent:current,schoolId:lease.schoolId});
 if(appointments)appointments.ontoggle=()=>{if(appointments.open&&!disposeAppointments&&current())disposeAppointments=mountCoordinatorAppointments({host:appointments.querySelector("[data-appointment-host]"),call,isCurrent:current,schoolId:lease.schoolId});else if(!appointments.open){disposeAppointments?.();disposeAppointments=null;}};
}
export function setAcademicLessonReview(nextScope){
 clearAcademicLessonReview();
 if(!panel||!host||!nextScope?.current?.roles.includes("school_admin"))return;
 scope=nextScope;panel.hidden=false;
 if(location.hash==="#academicLessonReview")panel.open=true;
 openQueue();
}
panel?.addEventListener("toggle",()=>{if(panel.open)openQueue();else{clearDelivery();dispose?.();dispose=null;disposeAppointments?.();disposeAppointments=null;}});
