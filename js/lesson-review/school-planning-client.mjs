import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {resolveStaffRole} from "../core/staff-session.mjs?v=1.3.0";
import {chooseLessonStore,canonicalLessonKey,schoolLessonEnvelope,decodeSchoolLesson} from "./school-lesson-model.mjs?v=20261207-1";
export {canonicalLessonKey,schoolLessonEnvelope,decodeSchoolLesson};
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
let pickerScope=null,resolveInitial;
const initialReady=new Promise(resolve=>{resolveInitial=resolve;});
export function finishPlannerSchoolLookup(scope){pickerScope=scope;resolveInitial();}
export async function planningStore(){
 await initialReady;
 const user=auth.currentUser,role=await resolveStaffRole(user),context=pickerScope?.current;
 if(!user?.emailVerified||auth.currentUser?.uid!==user.uid)throw Error("Sign in again to open your lesson plans.");
 if(context&&window.plannerDraftSchoolId&&window.plannerDraftSchoolId!==context.schoolId)throw Error("Return to the school that owns this open lesson.");
 const mode=chooseLessonStore({context,legacyRole:role,requested:window.plannerCanonicalRequested,
  loaded:window.loadedPersonalPlan,draftSchoolId:window.plannerDraftSchoolId});
 if(mode==="legacy"&&context?.compatibilityMode==="v4_only")throw Error("Legacy lesson storage is not available in this school.");
 return {mode,context,uid:user.uid,legacyRole:role};
}
export async function schoolPlanningLease(){
 await initialReady;
 const lease=pickerScope?.lease();
 if(!lease||auth.currentUser?.uid!==lease.uid||!pickerScope.current?.roles.includes("teacher"))
  throw Error("Select your verified teaching school.");
 return lease;
}
export function assertSchoolPlanningLease(lease){
 pickerScope?.assertLease(lease);
 if(!lease||auth.currentUser?.uid!==lease.uid)throw Error("Account or school changed. Reload the planner.");
}
export async function schoolPlanningCall(lease,action,fields={}){
 assertSchoolPlanningLease(lease);
 const result=(await api({...fields,schoolId:lease.schoolId,action})).data;
 assertSchoolPlanningLease(lease);
 return result;
}
export async function refreshPlanningMode(){
 const status=document.getElementById("plannerStorageStatus"),button=document.getElementById("plannerStorageSwitch");
 if(!status||!button)return;
 try{
  const store=await planningStore(),context=store.context;
  status.textContent=store.mode==="school"?"School lesson library · "+context.name+" · drafts private until submitted/shared.":"Personal lesson library · existing plans remain in their original workspace.";
  button.hidden=!(context?.roles.includes("teacher")&&context.compatibilityMode==="legacy_allowed"&&store.legacyRole);
  button.textContent=store.mode==="school"?"Open older personal plans":"Use school lesson library";
  button.disabled=Boolean(window.loadedPersonalPlan?.schoolId);
 }catch(error){status.textContent=error.message;button.hidden=true;}
}
document.addEventListener("adminerva:lesson-storage-changed",()=>void refreshPlanningMode());
window.switchPlannerStorage=async()=>{
 try{
  const store=await planningStore();
  if(window.loadedPersonalPlan?.schoolId)throw Error("This open lesson is already school-scoped. Reopen the planner to inspect older personal plans.");
  if(store.mode==="legacy"){
   if(!store.context?.roles.includes("teacher"))throw Error("Select your teaching school.");
   if(window.plannerDraftSchoolId&&window.plannerDraftSchoolId!==store.context.schoolId)throw Error("This draft belongs to another school. Reopen its original school.");
   if(window.currentPlan?.length&&!confirm("Save this preparation as a new private school lesson? The older personal record and its revisions will remain unchanged."))return;
   window.plannerCanonicalRequested=true;
   if(window.currentPlan?.length)window.plannerDraftSchoolId=store.context.schoolId;
  }else{
   if(window.currentPlan?.length||window.currentCurriculumAlignment)throw Error("Close or reload the current planner before returning to older personal plans.");
   window.plannerCanonicalRequested=false;window.plannerDraftSchoolId="";
  }
  window.protectPlannerDraft?.();
  await refreshPlanningMode();
 }catch(error){alert(error.message);}
};
