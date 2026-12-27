import {projectAgenda,WEEKDAYS} from "./classroom-agenda.mjs?v=20261227-1";
import {beginContentLoading} from "../core/application-state.mjs?v=20261227-ux1";
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";

import {createClassTvOfficerPanel} from "./class-tv-officer.mjs?v=20261211-1";

const functions=getFunctions(app,"asia-southeast1");
const profileApi=httpsCallable(functions,"schoolStudentProfile");
const assessmentsApi=httpsCallable(functions,"schoolAssessments");
const schedulesApi=httpsCallable(functions,"schoolSchedules");
const el=id=>document.getElementById(id);
const classTvApi=httpsCallable(functions,"schoolClassTv");
const fallback={subjectId:"computer-programming",subject:"Computer Programming",classes:[],offeringIds:[],legacy:true};
let picker=null,subjects=[],busy=false,epoch=0;
let agenda=null,deadlineLimit=6,subjectsState="idle";
let endSubjectsLoading=()=>{};
const days=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

async function callTv(schoolId,action,details={}){
  const uid=auth.currentUser?.uid;
  const lease=picker.scope.lease();
  if(!uid||lease.schoolId!==schoolId)throw Error("Class TV school access changed.");
  const result=(await classTvApi({...details,schoolId,action})).data;
  picker.scope.assertLease(lease);
  if(auth.currentUser?.uid!==uid)throw Error("Class TV account changed.");
  return result;
}
const officerDialog=el("classTvOfficerDialog");
const officerPanel=createClassTvOfficerPanel({
  host:el("classTvOfficer"),launch:el("classTvOfficerOpen"),dialog:officerDialog,
  select:el("classTvOfficerSection"),noticeHost:el("classTvOfficerNotices"),
  lookup:schoolId=>callTv(schoolId,"officer_sections"),
  call:({schoolId,sectionId,yearId},action,data={})=>callTv(schoolId,action,{...data,sectionId,yearId})
});
el("classTvOfficerClose").addEventListener("click",()=>{if(!officerPanel.isBusy())officerDialog.close();});
window.addEventListener("pagehide",officerPanel.clear);
let officerUid=auth.currentUser?.uid;
auth.onAuthStateChanged(user=>{
  if(officerUid&&user?.uid!==officerUid)officerPanel.clear();
  officerUid=user?.uid;
});

function node(tag,className,text){
  const item=document.createElement(tag);if(className)item.className=className;
  if(text!==undefined)item.textContent=String(text);return item;
}
function subjectPageFor(item){
  const params=new URLSearchParams();
  if(item?.subjectId)params.set("subjectId",item.subjectId);
  if(item?.subject)params.set("subject",item.subject);
  if(item?.offeringIds?.length===1)params.set("offeringId",item.offeringIds[0]);
  if(item?.legacy)params.set("legacy","1");
  else if(picker?.scope.current?.schoolId)params.set("schoolId",picker.scope.current.schoolId);
  params.set("v","20261115-stream3");
  return "student-subject.html?"+params.toString();
}
function subjectMatches(item,term){
  const haystack=[item.subject,...(item.classes||[]).flatMap(row=>[row.section,row.term,row.year])].join(" ").toLowerCase();
  return !term||term.split(/\s+/).every(word=>haystack.includes(word));
}
function resetSubjectSearch(){el("classroomSubjectSearch").value="";}
function renderSubjects(){
  endSubjectsLoading();endSubjectsLoading=()=>{};
  const host=el("classroomSubjects"),search=el("classroomSubjectSearch");host.replaceChildren();
  const term=search.value.trim().toLowerCase(),visible=subjects.filter(item=>subjectMatches(item,term));
  el("classroomSubjectControls").hidden=!subjects.length;
  el("classroomSubjectClear").hidden=!search.value;
  el("classroomSubjectCount").textContent=subjects.length?visible.length+" of "+subjects.length+" classrooms shown.":"";
  if(!subjects.length&&subjectsState==="ready")host.append(node("p","col-span-full rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600","No active subjects are assigned to this school account yet."));
  if(subjects.length&&!visible.length)host.append(node("p","col-span-full rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600","No classrooms match. Clear or change your search."));
  for(const item of visible){
    const card=node("a","text-left rounded-xl border border-slate-200 bg-white p-4 hover:border-cyan-500 focus-visible:ring-2 focus-visible:ring-cyan-500","");
    card.href=subjectPageFor(item);card.dataset.subjectId=item.subjectId;
    const top=node("div","flex justify-between items-start gap-3");
    top.append(node("strong","text-base",item.subject));
    if(item.legacy)top.append(node("span","rounded-md border px-2 py-1 text-xs text-slate-600","Historical"));
    card.append(top);
    const row=item.classes?.[0];
    const context=[row?.section,row?.term,row?.year].filter(Boolean).join(" · ");
    card.append(node("span","block text-xs text-slate-500 mt-2",context||(item.legacy?"Historical classroom access":"Active school enrollment")));
    const count=item.assignmentCount;
    if(Number.isFinite(count))card.append(node("span","block text-xs font-bold text-slate-700 mt-3",
      count+" listed assignment"+(count===1?"":"s")));
    else if(!item.legacy)card.append(node("span","block text-xs text-slate-600 mt-3","Assignment count unavailable"));
    card.append(node("span","av-classroom-open block text-sm font-extrabold text-cyan-800","Open classroom →"));
    host.append(card);
  }
}
// One card per official offering, not per subject name. Two sections or
// terms of the same subject retain distinct classroom streams and links.
function groupSubjects(profile,tasks){
  const byOffering=new Map(),countsAvailable=Array.isArray(tasks);
  for(const row of profile?.classes||[]){
    if(!row?.offeringId||!row.subjectId||byOffering.has(row.offeringId))continue;
    byOffering.set(row.offeringId,{subjectId:row.subjectId,subject:row.subject||"Subject",classes:[row],offeringIds:[row.offeringId],legacy:false,assignmentCount:countsAvailable?0:null});
  }
  const seen=new Set();
  for(const task of tasks||[]){
    const item=byOffering.get(task.offeringId);
    if(item&&task.taskId&&!seen.has(task.taskId)){seen.add(task.taskId);item.assignmentCount++;}
  }
  return [...byOffering.values()].sort((a,b)=>a.subject.localeCompare(b.subject)||String(a.classes[0].section||"").localeCompare(String(b.classes[0].section||""))||String(a.classes[0].term||"").localeCompare(String(b.classes[0].term||""))||a.offeringIds[0].localeCompare(b.offeringIds[0]));
}
function clearAgenda(){
  agenda=null;deadlineLimit=6;el("classroomAgenda").hidden=true;
  el("classroomWeeklySchedule").replaceChildren();el("classroomDeadlines").replaceChildren();
  el("classroomDeadlineMore").hidden=true;el("classroomAgendaStatus").textContent="";
}
function renderAgenda(){
  if(!agenda)return;
  const {meetings,deadlines,scheduleAvailable,deadlineAvailable,timezone,schoolId,uid,scheduleLoading}=agenda;
  if(auth.currentUser?.uid!==uid||picker?.scope.current?.schoolId!==schoolId){clearAgenda();return;}
  const scheduleHost=el("classroomWeeklySchedule"),deadlineHost=el("classroomDeadlines");
  scheduleHost.replaceChildren();deadlineHost.replaceChildren();el("classroomAgenda").hidden=false;
  el("classroomAgendaStatus").textContent=[scheduleLoading?"Loading official schedule…":!scheduleAvailable?"Official schedule unavailable.":null,!deadlineAvailable?"Assessment deadlines unavailable.":null].filter(Boolean).join(" ")||"Based on your official school enrollment.";
  const offeringLink=row=>subjectPageFor({subjectId:row.subjectId,subject:row.subject,offeringIds:[row.offeringId]});
  if(!scheduleAvailable||!meetings.length)scheduleHost.append(node("p","text-sm text-slate-600 p-2",scheduleLoading?"Loading official weekly meetings…":scheduleAvailable?"No official weekly meetings have been entered.":"Schedule could not be loaded. Refresh to retry."));
  else for(const [index,day] of WEEKDAYS.entries()){
    const slots=meetings.filter(slot=>slot.day===day);if(!slots.length)continue;
    const group=node("section","rounded-xl border border-slate-200 p-2");
    group.append(node("h4","text-xs uppercase font-bold text-slate-500",days[index]));
    for(const slot of slots){
      const link=node("a","block rounded-lg px-2 py-2 min-h-[44px] hover:bg-slate-50");
      link.href=offeringLink(slot.row);link.append(node("strong","block text-sm text-slate-900 break-words",slot.row.subject),
        node("span","block text-xs text-slate-600",slot.startTime+"–"+slot.endTime+(slot.room?" · "+slot.room:"")));group.append(link);
    }scheduleHost.append(group);
  }
  let format;try{format=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short",...(timezone?{timeZone:timezone}:{})});}catch{format=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"});}
  el("classroomScheduleZone").textContent=timezone&&!scheduleLoading?"School time: "+timezone:"Meeting times are as entered by the school. Deadlines use your device time.";
  if(!deadlineAvailable||!deadlines.length)deadlineHost.append(node("p","text-sm text-slate-600 p-2",deadlineAvailable?"No upcoming scheduled deadlines.":"Deadlines could not be loaded. Refresh to retry."));
  else for(const item of deadlines.slice(0,deadlineLimit)){
    const link=node("a","block rounded-lg border border-slate-200 p-3 min-h-[44px] hover:bg-slate-50");
    const q=new URLSearchParams({schoolId,offeringId:item.row.offeringId,subjectId:item.row.subjectId||"",subject:item.row.subject||""});
    link.href="student-assessments.html?"+q.toString()+"#"+encodeURIComponent(item.taskId);
    link.append(node("strong","block text-sm text-slate-900 break-words",item.title),
      node("span","block text-xs text-slate-600",item.row.subject+" · "+format.format(item.dueAt)));deadlineHost.append(link);
  }
  el("classroomDeadlineMore").hidden=!deadlineAvailable||deadlines.length<=deadlineLimit;
}
el("classroomDeadlineMore").addEventListener("click",()=>{deadlineLimit+=6;renderAgenda();});
let classroomUid=auth.currentUser?.uid;
auth.onAuthStateChanged(user=>{
  if(classroomUid&&user?.uid!==classroomUid){++epoch;busy=false;subjects=[];subjectsState="idle";resetSubjectSearch();clearAgenda();renderSubjects();el("classroomSchoolContext").textContent="";el("classroomRefresh").disabled=false;say("Account changed. Refresh after signing in.",true);}
  classroomUid=user?.uid;
});
function say(message,error=false){
  el("classroomStatus").textContent=message;
  el("classroomStatus").className="text-sm mt-3 "+(error?"text-rose-700":"text-slate-600");
}
async function scoped(api,action){
  const lease=picker.scope.lease();
  if(auth.currentUser?.uid!==lease.uid)throw Error("Account changed.");
  const result=(await api({schoolId:lease.schoolId,action,...(action==="list_student"?{includeChoiceQuestions:false}:{})})).data;
  picker.scope.assertLease(lease);if(auth.currentUser?.uid!==lease.uid)throw Error("Account changed.");return result;
}
async function refresh(){
  const context=picker?.scope.current;
  if(!context||context.uid!==auth.currentUser?.uid||!context.roles.includes("student")||context.platformOverride||busy)return;
  void officerPanel.discover(context.schoolId);
  const sequence=++epoch,lease=picker.scope.lease();busy=true;subjects=[];subjectsState="loading";clearAgenda();renderSubjects();
  el("classroomSchoolContext").textContent=context.name||context.schoolId;
  endSubjectsLoading=beginContentLoading(el("classroomSubjects"),{count:3});
  el("classroomRefresh").disabled=true;say("Loading your active subjects…");
  try{
    const [profile,tasks]=await Promise.all([
      scoped(profileApi,"my_profile"),
      scoped(assessmentsApi,"list_student").catch(()=>null)
    ]);
    if(sequence!==epoch||auth.currentUser?.uid!==lease.uid)return;
    picker.scope.assertLease(lease);
    if(!Array.isArray(profile?.classes))throw Error("Student profile returned no verified classroom list.");
    const assignmentList=Array.isArray(tasks?.assignments)?tasks.assignments:null;
    subjects=groupSubjects(profile,assignmentList);subjectsState="ready";
    renderSubjects();
    const message=subjects.length===0?"No active school subjects found. Ask your adviser to check enrollment.":subjects.length===1?subjects[0].subject+" is your active classroom.":subjects.length+" active classrooms are available.";
    say(message+(assignmentList?"":" Assignment counts are temporarily unavailable."),!assignmentList||!subjects.length);
    if(!subjects.length)return;
    agenda={...projectAgenda(profile.classes,[],assignmentList||[]),scheduleAvailable:false,scheduleLoading:true,deadlineAvailable:assignmentList!==null,timezone:null,schoolId:lease.schoolId,uid:lease.uid};
    renderAgenda();
    const schedule=await scoped(schedulesApi,"my_student_schedule").catch(()=>null);
    if(sequence!==epoch||auth.currentUser?.uid!==lease.uid)return;
    picker.scope.assertLease(lease);
    if(subjects.length){
      const valid=schedule?.schoolId===lease.schoolId&&Array.isArray(schedule.schedules);
      agenda={...projectAgenda(profile.classes,valid?schedule.schedules:[],assignmentList||[]),scheduleAvailable:valid,deadlineAvailable:assignmentList!==null,timezone:valid?schedule.timezone:null,schoolId:lease.schoolId,uid:lease.uid};
      renderAgenda();
    }
  }catch(error){
    if(sequence!==epoch)return;
    subjects=[];subjectsState="error";clearAgenda();renderSubjects();
    say("Verified school subjects could not be loaded: "+(error?.message||"retry later")+". Refresh to retry.",true);
  }finally{
    if(sequence===epoch){endSubjectsLoading();endSubjectsLoading=()=>{};busy=false;el("classroomRefresh").disabled=false;}
  }
}
renderSubjects();
picker=createTenantSchoolPicker({
  host:el("classroomSchoolSwitcher"),status:null,
  onBeforeChange:async()=>{
    if(busy||officerPanel.isOpen()||officerPanel.isBusy())throw new Error("Finish the current Classroom operation before switching schools.");
    officerPanel.clear();++epoch;subjects=[];subjectsState="idle";resetSubjectSearch();clearAgenda();renderSubjects();el("classroomSchoolContext").textContent="";
  },
  onReady:scope=>{if(scope.current?.roles.includes("student")&&!scope.current.platformOverride)void refresh();else say("Verified student enrollment is required.",true);}
});
el("classroomRefresh").addEventListener("click",()=>void refresh());
el("classroomSubjectSearch").addEventListener("input",()=>{if(subjectsState==="ready")renderSubjects();});
el("classroomSubjectClear").addEventListener("click",()=>{resetSubjectSearch();renderSubjects();el("classroomSubjectSearch").focus();});
try{
  const state=await picker.load();
  if(!auth.currentUser)say("Sign in with your student account to load school subjects.",true);
  else if(state?.state==="no_school"){
    // Keep the confirmed no-school compatibility entry, never fabricate an
    // official offering or show it after a failed school lookup.
    const explicitSchool=new URLSearchParams(location.search).get("schoolId");
    const nav=el("adminerva-nav");
    const allow=!explicitSchool&&state.legacyCompatibilityAllowed!==false&&nav?.dataset.v4OnlyStudent!=="true"&&nav?.dataset.schoolStudent!=="true";
    subjects=allow?[fallback]:[];subjectsState=allow?"ready":"idle";renderSubjects();
    say(allow?"Historical classroom access is available separately from verified school classrooms.":"No verified school enrollment. Ask your school administrator to check access.",!allow);
  }else if(state?.state==="choose_school")say("Choose your active school to load its classrooms.");
}catch(error){
  subjects=[];subjectsState="error";clearAgenda();renderSubjects();say("Verified school classrooms are temporarily unavailable. Reload to retry.",true);
}