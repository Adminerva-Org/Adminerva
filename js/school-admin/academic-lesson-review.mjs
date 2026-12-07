import {mountCoordinatorAppointments} from "./coordinator-appointments.mjs?v=20261207-1";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createLessonReviewQueue} from "../lesson-review/lesson-review-queue.mjs?v=20261207-2";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
const panel=document.getElementById("academicLessonReview"),host=document.getElementById("academicLessonReviewQueue");
let scope=null,dispose=null,disposeAppointments=null;
const appointments=document.getElementById("academicCoordinatorAppointments");
export function clearAcademicLessonReview(){
 dispose?.();dispose=null;disposeAppointments?.();disposeAppointments=null;scope=null;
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
panel?.addEventListener("toggle",()=>{if(panel.open)openQueue();else{dispose?.();dispose=null;disposeAppointments?.();disposeAppointments=null;}});
