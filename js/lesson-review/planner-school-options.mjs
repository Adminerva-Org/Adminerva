import {mountDeliveryLedger} from "./instruction-delivery.mjs?v=20261207-2";
import {setCoordinatorReviewScope,clearCoordinatorReviewScope,coordinatorCurriculumUnsaved} from "./coordinator-review.mjs?v=20261207-4";
import {mountCurriculumMap} from "./curriculum-map.mjs?v=20261207-3";
import {mountAlignmentEditor} from "./curriculum-alignment.mjs?v=20261207-2";
import {finishPlannerSchoolLookup,refreshPlanningMode} from "./school-planning-client.mjs?v=20261207-2";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {resolveStaffRole} from "../core/staff-session.mjs?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";
import {workspaceOnReady,lessonStorage} from "./workspace-session.mjs?v=1.3.0";
import {loadSchoolOptions,fillSchoolDatalist} from "../core/school-options.mjs?v=1.3.0";
import {isLegacyScheduleYear,legacyScheduleNotice} from "./legacy-schedule-compat.mjs?v=1.4.18";

const field=id=>document.getElementById(id);
const academicsApi=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
const requestedOfferingId=String(new URL(location.href).searchParams.get("offeringId")||"");
let officialMap=null,delivery=null;
const deliveryPanel=field("plannerClassDelivery"),deliveryHost=deliveryPanel?.querySelector("[data-delivery-host]");
function showDelivery(){
 delivery?.();delivery=null;if(!deliveryPanel||!deliveryHost)return;
 const scope=picker?.scope,offeringId=window.currentPlannerOfferingId;deliveryPanel.hidden=!(scope?.current&&offeringId);if(deliveryPanel.hidden||!deliveryPanel.open)return;
 const lease=scope.lease(),current=()=>{try{return auth.currentUser?.uid===lease.uid&&window.currentPlannerOfferingId===offeringId&&scope.assertLease(lease);}catch{return false;}};
 const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
 delivery=mountDeliveryLedger({host:deliveryHost,offeringId,isCurrent:current,call:async(action,fields)=>{if(!current())throw Error("Class context changed.");const response=await api({...fields,schoolId:lease.schoolId,action});if(!current())throw Error("Class context changed.");return response.data;}});
}
deliveryPanel?.addEventListener("toggle",()=>{if(deliveryPanel.open)showDelivery();});
const mapPanel=field("plannerOfficialCurriculum"),mapHost=mapPanel?.querySelector("[data-curriculum-host]");
function showOfficialMap(){
 showDelivery();officialMap?.dispose();officialMap=null;
 if(!mapPanel||!mapHost)return;
 const scope=picker?.scope,offeringId=window.currentPlannerOfferingId;
 const clear=field("plannerAlignmentClear"),alignment=window.currentCurriculumAlignment;
 if(clear)clear.hidden=!alignment;
 mapPanel.hidden=!(scope?.current&&offeringId);if(mapPanel.hidden||!mapPanel.open)return;
 const lease=scope.lease(),current=()=>{try{return auth.currentUser?.uid===lease.uid&&window.currentPlannerOfferingId===offeringId&&scope.assertLease(lease);}catch{return false;}};
 const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolPlanning");
 officialMap=mountCurriculumMap({host:mapHost,offeringId,isCurrent:current,alignmentEditor:mountAlignmentEditor,call:async(action,fields)=>{if(!current())throw Error("Class context changed.");const response=await api({...fields,schoolId:lease.schoolId,action});if(!current())throw Error("Class context changed.");return response.data;}});
}
field("plannerAlignmentClear")?.addEventListener("click",()=>{if(window.currentCurriculumAlignment&&confirm("Remove the planned curriculum link? Saved revisions remain unchanged.")){window.currentCurriculumAlignment=null;window.protectPlannerDraft?.();showOfficialMap();}});
mapPanel?.addEventListener("toggle",()=>{if(mapPanel.open)showOfficialMap();});
document.addEventListener("adminerva:lesson-storage-changed",()=>showOfficialMap());
let serial=0,picker=null,offerings=[],sectionRecords=[],pendingOfferingId=requestedOfferingId||String(window.pendingPlannerOfferingId||"");

function classLabel(item){
  return [item.subjectName,item.sectionName,item.termName,item.yearName].filter(Boolean).join(" · ");
}
function fillList(id,values){
  const list=field(id);if(!list)return;
  const unique=[...new Set(values.filter(value=>typeof value==="string"&&value.trim()))].sort((a,b)=>a.localeCompare(b));
  list.replaceChildren(...unique.map(value=>new Option(value,value)));
}
function setIfOption(select,value){
  if(!select||!value)return false;
  const option=[...select.options].find(row=>row.value===value||row.textContent.trim()===value);
  if(!option)return false;select.value=option.value;return true;
}
function openPlanContextCompatible(item){
  if(!Array.isArray(window.currentPlan)||!window.currentPlan.length)return true;
  const currentSubject=String(window.currentPlanSubject||field("lpSubject").value||"").trim().toLocaleLowerCase("en"),
    nextSubject=String(item.subjectName||"").trim().toLocaleLowerCase("en"),
    section=sectionRecords.find(row=>row.sectionId===item.sectionId),
    currentGrade=String(window.currentTargetGrade||field("lpGradeLevel").value||"").trim().toLocaleLowerCase("en"),
    nextGrade=String(section?.gradeLevel||"").trim().toLocaleLowerCase("en"),
    currentYear=String(field("lpSchoolYear").value||"").trim(),
    nextYear=String(item.yearName||"").trim();
  if(currentSubject&&nextSubject&&currentSubject!==nextSubject)return false;
  if(currentGrade&&nextGrade&&currentGrade!==nextGrade)return false;
  if(currentYear&&nextYear&&currentYear!==nextYear)return false;
  const term=String(field("lpAcademicTerm").value||"").trim().toLowerCase();
  if(term&&item.termName&&term!==String(item.termName).trim().toLowerCase())return false;
  return true;
}
function applyOffering(id,{announce=true}={}){
  const select=field("lpClassOffering"),status=field("plannerClassContextStatus");
  if(!id){
    window.currentPlannerOfferingId="";
    window.currentPlannerSchoolId=picker?.scope.current?.schoolId||"";
    window.currentPlannerClassContext=null;
    showOfficialMap();if(select)select.value="";
    if(status)status.textContent="Reusable preparation mode. Choose an assigned class when you want verified class context.";
    return true;
  }
  const item=offerings.find(row=>row.offeringId===id);if(!item){pendingOfferingId=id;return false;}
  if(!openPlanContextCompatible(item)){
    if(select)select.value=window.currentPlannerOfferingId||"";
    if(status)status.textContent="This open lesson has different subject, grade or school-year content. Start a new/copy lesson before attaching that class context; the current lesson was not relabeled.";
    return false;
  }
  pendingOfferingId="";
  window.currentPlannerOfferingId=item.offeringId;
  window.currentPlannerSchoolId=picker?.scope.current?.schoolId||"";
  window.currentPlannerClassContext={
    schoolId:window.currentPlannerSchoolId,offeringId:item.offeringId,
    programId:item.programId||"",programName:item.programName||"",
    sectionId:item.sectionId||"",sectionName:item.sectionName||"",
    subjectId:item.subjectId||"",subjectName:item.subjectName||"",
    yearId:item.yearId||"",yearName:item.yearName||"",
    termId:item.termId||"",termName:item.termName||""
  };
  if(select)select.value=item.offeringId;showOfficialMap();
  const hasPlan=Array.isArray(window.currentPlan)&&window.currentPlan.length>0;
  const section=sectionRecords.find(row=>row.sectionId===item.sectionId);
  if(!hasPlan){
    field("lpSubject").value=item.subjectName||field("lpSubject").value;
    field("lpProgram").value=item.programName||field("lpProgram").value;
    field("lpSchoolYear").value=item.yearName||field("lpSchoolYear").value;
    if(section?.gradeLevel)setIfOption(field("lpGradeLevel"),section.gradeLevel);
    if(item.termName&&!setIfOption(field("lpAcademicTerm"),item.termName)){
      field("lpAcademicTerm").add(new Option(item.termName,item.termName));field("lpAcademicTerm").value=item.termName;
    }
    window.currentPlanSubject=field("lpSubject").value.trim()||window.currentPlanSubject;
    window.currentTargetGrade=field("lpGradeLevel").value||window.currentTargetGrade;
  }
  if(status)status.textContent="Class context: "+classLabel(item)+
    ". Saving keeps this association for navigation, but the lesson remains reusable private preparation.";
  if(announce)window.protectPlannerDraft?.();
  if(announce)document.dispatchEvent(new CustomEvent("adminerva:planner-class-context",{detail:{
    schoolId:window.currentPlannerSchoolId,offeringId:item.offeringId,sectionId:item.sectionId,
    subjectId:item.subjectId,yearId:item.yearId,termId:item.termId
  }}));
  return true;
}
window.setPlannerOfferingContext=id=>applyOffering(String(id||""),{announce:false});

async function canonicalRefresh(){
  if(!picker?.scope.current)throw Error("Choose a verified school to load assigned classes.");
  const turn=++serial,label=field("plannerCatalogStatus"),lease=picker.scope.lease();
  label.textContent="Loading verified teaching assignments…";
  const response=await academicsApi({schoolId:lease.schoolId,action:"planning_options",assignmentScope:"teacher"});
  picker.scope.assertLease(lease);if(turn!==serial)return;
  const choices=response.data||{};
  offerings=choices.offerings||[];sectionRecords=choices.sectionRecords||[];
  fillList("plannerSubjectChoices",[field("lpSubject").value,...(choices.subjects||[])]);
  fillList("plannerProgramChoices",[field("lpProgram").value,...(choices.programs||[])]);
  fillList("plannerSchoolYears",[field("lpSchoolYear").value,...(choices.schoolYears||[])]);
  const select=field("lpClassOffering"),previous=select.value||window.currentPlannerOfferingId||pendingOfferingId;
  select.replaceChildren(new Option("Reusable preparation · no single class selected",""));
  for(const item of [...offerings].sort((a,b)=>classLabel(a).localeCompare(classLabel(b))))
    select.add(new Option(classLabel(item),item.offeringId));
  if(previous&&offerings.some(item=>item.offeringId===previous))applyOffering(previous,{announce:false});
  else if(previous){pendingOfferingId=previous;applyOffering("",{announce:false});}
  label.textContent=offerings.length+
    " assigned class"+(offerings.length===1?"":"es")+" loaded from Classes & Scheduling. "+
    (offerings.length?"Choose one for class context or keep this lesson reusable.":"No active teaching assignments are available; School Admin must assign the class first.")+
    (isLegacyScheduleYear(field("lpSchoolYear").value.trim())?" "+legacyScheduleNotice():"");
}
async function legacyFallback(error){
  if(picker?.scope.current?.compatibilityMode==="v4_only"||window.plannerCanonicalRequested||!await resolveStaffRole(auth.currentUser))throw Error("Verified school teaching choices are unavailable; retry.");
  const turn=++serial,label=field("plannerCatalogStatus");
  const choices=await loadSchoolOptions({schoolYear:field("lpSchoolYear").value.trim(),gradeLevel:field("lpGradeLevel").value});
  if(turn!==serial)return;
  fillSchoolDatalist("plannerSubjectChoices",[field("lpSubject").value,...choices.subjects]);
  fillSchoolDatalist("plannerProgramChoices",[field("lpProgram").value,...choices.programs]);
  fillSchoolDatalist("plannerSchoolYears",[field("lpSchoolYear").value,...choices.schoolYears]);
  offerings=[];sectionRecords=[];field("lpClassOffering").replaceChildren(new Option("Legacy preparation · no canonical class context",""));
  window.currentPlannerOfferingId="";window.currentPlannerSchoolId="";window.currentPlannerClassContext=null;showOfficialMap();
  label.textContent="Canonical assigned classes are unavailable, so the planner is using legacy school choices for compatibility. "+
    (error?.message?"Reason: "+error.message+" ":"")+
    (choices.sections.length?"Legacy sections: "+choices.sections.join(", "):"No legacy sections found.")+
    (isLegacyScheduleYear(field("lpSchoolYear").value.trim())?" "+legacyScheduleNotice():"");
}
async function refresh(){
  try{await canonicalRefresh();}catch(error){try{await legacyFallback(error);}catch{field("plannerCatalogStatus").textContent="Teaching choices could not load. Existing saved values remain editable.";}}
}
window.refreshPlannerSchoolChoices=refresh;

workspaceOnReady(async()=>{
  if(!field("lpSubject").value)field("lpSubject").value=window.currentPlanSubject||lessonStorage.getItem("Adminerva_defaultSubject")||"";
  field("lpClassOffering").addEventListener("change",()=>{if(applyOffering(field("lpClassOffering").value))window.protectPlannerDraft?.();});
  for(const id of ["lpSubject","lpProgram","lpAcademicTerm"]){field(id)?.addEventListener("change",()=>{if(window.currentPlannerOfferingId)applyOffering("",{announce:false});window.protectPlannerDraft?.();});}
  for(const id of ["lpSchoolYear","lpGradeLevel"])field(id).addEventListener("change",()=>{
    if(window.currentPlannerOfferingId)applyOffering("",{announce:false});
    window.protectPlannerDraft?.();void refresh();
  });
  picker=createTenantSchoolPicker({
    host:field("plannerSchoolSwitcher"),status:null,
    onBeforeChange:async()=>{
      if(coordinatorCurriculumUnsaved())throw Error("Save or discard your curriculum draft before switching schools.");
      if(window.currentPlan?.length)throw Error("Finish this lesson and reopen the planner before switching schools.");
      clearCoordinatorReviewScope();window.invalidatePlannerLibrary?.();
      ++serial;offerings=[];sectionRecords=[];pendingOfferingId="";
      window.currentPlannerOfferingId="";window.currentPlannerSchoolId="";window.currentPlannerClassContext=null;showOfficialMap();
      field("lpClassOffering").replaceChildren(new Option("Reusable preparation · no single class selected",""));
    },
    onReady:scope=>{void refresh();void refreshPlanningMode();setCoordinatorReviewScope(scope);}
  });
  try{
    const state=await picker.load();
    if(state?.state==="choose_school")field("plannerCatalogStatus").textContent="Choose a verified school to load your assigned classes.";
    if(!picker.scope.current)await legacyFallback();
    else if(window.pendingPlannerOfferingId){
      pendingOfferingId=String(window.pendingPlannerOfferingId);window.pendingPlannerOfferingId="";
      if(offerings.some(item=>item.offeringId===pendingOfferingId))applyOffering(pendingOfferingId,{announce:false});
    }
  }catch(error){try{await legacyFallback(error);}catch{field("plannerCatalogStatus").textContent="Teaching context is unavailable.";}}
  finally{finishPlannerSchoolLookup(picker?.scope);void refreshPlanningMode();}
});
