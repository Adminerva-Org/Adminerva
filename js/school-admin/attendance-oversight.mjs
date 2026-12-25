import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";

const functions=getFunctions(app,"asia-southeast1"),
  el=id=>document.getElementById(id),
  api=httpsCallable(functions,"schoolAttendance"),
  profileApi=httpsCallable(functions,"schoolProfile");
let picker=null,rows=[],busy=false,epoch=0,dateTouched=false,loadedDate=null,detailRun=0,calendar=null,calendarEditable=false,correction=null,correctionBusy=false,schedule=null,schoolToday=null;
function localDate(){const now=new Date(),local=new Date(now.getTime()-now.getTimezoneOffset()*60000);return local.toISOString().slice(0,10);}
function dateInTimeZone(timeZone){
  const parts=new Intl.DateTimeFormat("en-US",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"})
    .formatToParts(new Date()),values=Object.fromEntries(parts.filter(part=>part.type!=="literal").map(part=>[part.type,part.value]));
  return values.year+"-"+values.month+"-"+values.day;
}
function make(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;}
function say(message,error=false){el("attendanceStatus").textContent=message;el("attendanceStatus").className="text-sm mt-3 "+(error?"text-rose-700":"text-slate-600");}
function platformMode(){try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?"assist":undefined;}catch{return undefined;}}
async function scoped(action,details={}){
 if(!picker?.scope.current)throw Error("Choose a verified school first.");
 const lease=picker.scope.lease(),mode=platformMode();
 const result=(await api({schoolId:lease.schoolId,action,...details,...(mode?{platformMode:mode}:{})})).data;
 picker.scope.assertLease(lease);return result;
}
async function initializeSchoolDate(){
 if(!picker?.scope.current)return;
 const lease=picker.scope.lease(),mode=platformMode();
 try{
  const result=(await profileApi({schoolId:lease.schoolId,action:"get",...(mode?{platformMode:mode}:{})})).data;
  picker.scope.assertLease(lease);
  const timeZone=String(result?.profile?.timezone||"").trim();
  if(timeZone){
    if(!dateTouched)el("attendanceDate").value=dateInTimeZone(timeZone);
    el("attendanceTimezone").textContent="School timezone · "+timeZone;
    return;
  }
 }catch(error){
  try{picker.scope.assertLease(lease);}catch{return;}
 }
 if(!dateTouched)el("attendanceDate").value=localDate();
 el("attendanceTimezone").textContent="School timezone unavailable · using this device's local date.";
}
function calendarChoice(){return calendar?.specialInstruction?"special":calendar?.type||"instruction";}
const weekdays=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
function selectedWeekdays(){return [...el("attendanceWeekDays").querySelectorAll("input:checked")].map(node=>Number(node.value));}
function scheduleVersionAt(date){return [...(schedule?.versions||[])].reverse().find(row=>row.effectiveFrom<=date);}
function populateWeekdays(){
 const date=el("attendanceWeekStart").value,version=scheduleVersionAt(date);
 for(const box of el("attendanceWeekDays").querySelectorAll("input"))box.checked=Boolean(version?.weekdays.includes(Number(box.value)));
}
function renderSchedule(){
 const enabled=!!(schedule&&calendarEditable&&!busy&&schoolToday),date=el("attendanceWeekStart");
 date.disabled=!enabled;el("attendanceWeekDays").disabled=!enabled;
 el("attendanceWeekSave").disabled=!enabled||!date.value||date.value<schoolToday||!selectedWeekdays().length;
}
function showSchedule(){
 const date=el("attendanceWeekStart");date.min=schoolToday||"";date.value=schoolToday||"";
 populateWeekdays();
 const host=el("attendanceWeekHistory");host.replaceChildren();
 for(const version of schedule?.versions||[])host.append(make("p","","From "+version.effectiveFrom+" · "+version.weekdays.map(day=>weekdays[day]).join(", ")));
 el("attendanceWeekStatus").textContent=schedule?.versions.length?"Schedule revision "+schedule.revision+" · dates before first configuration remain unknown.":"No recurring schedule configured. Choose weekdays and an effective date to start.";
 renderSchedule();
}
async function saveSchedule(){
 if(busy||!schedule||!calendarEditable||!schoolToday)return;
 const date=el("attendanceWeekStart").value,weekdays=selectedWeekdays();
 if(!date||date<schoolToday||!weekdays.length)return;
 if(!confirm("Apply these recurring instructional weekdays from "+date+"? Earlier dates and saved attendance remain unchanged."))return;
 busy=true;renderCalendar();el("attendanceDate").disabled=true;el("attendanceRefresh").disabled=true;
 el("attendanceWeekStatus").textContent="Saving recurring schedule…";
 try{
  const result=await scoped("save_weekly_schedule",{date,weekdays,expectedRevision:schedule.revision});
  if(result.schoolId!==picker.scope.current?.schoolId||result.schedule?.revision!==schedule.revision+1)throw Error("Schedule response could not be verified.");
  busy=false;await load();el("attendanceWeekStatus").textContent="Recurring schedule saved.";
 }catch(error){schedule=null;el("attendanceWeekStatus").textContent=(error?.message||"Schedule save failed.")+" Reload before retrying.";}
 finally{busy=false;el("attendanceDate").disabled=false;el("attendanceRefresh").disabled=false;renderCalendar();}
}
function renderCalendar(){
 const field=el("attendanceCalendarType"),button=el("attendanceCalendarSave");field.disabled=busy||!calendar||!calendarEditable;button.disabled=field.disabled||field.value===calendarChoice();renderSchedule();
}
async function saveCalendar(){
 if(busy||!calendarEditable||!calendar||!loadedDate||loadedDate!==el("attendanceDate").value)return;
 const choice=el("attendanceCalendarType").value,date=loadedDate;if(choice===calendarChoice())return;
 const specialInstruction=choice==="special",type=specialInstruction?"instruction":choice;
 if(!confirm("Change the school-wide attendance calendar for "+date+" to "+(specialInstruction?"special instructional day":type==="instruction"?"regular / no school-wide closure":type)+"? This affects all advisory sections."))return;
 busy=true;renderCalendar();el("attendanceDate").disabled=true;el("attendanceRefresh").disabled=true;el("attendanceCalendarStatus").textContent="Saving school calendar…";
 try{const result=await scoped("save_calendar_day",{date,dayType:type,specialInstruction,expectedRevision:calendar.revision});if(result.schoolId!==picker.scope.current?.schoolId||result.date!==date||result.calendar?.type!==type||Boolean(result.calendar.specialInstruction)!==specialInstruction)throw Error("Calendar response could not be verified.");busy=false;await load();el("attendanceCalendarStatus").textContent="School calendar saved.";}catch(error){el("attendanceCalendarStatus").textContent=(error?.message||"Calendar save failed.")+" Reload the date before retrying.";calendar=null;}finally{busy=false;el("attendanceDate").disabled=false;el("attendanceRefresh").disabled=false;renderCalendar();}
}
function counts(){
 const submitted=rows.filter(row=>dayLabel(row)==="Complete").length,nonInstruction=rows.filter(row=>!row.dataUnavailable&&!row.calendarConflict&&["holiday","suspension"].includes(row.calendarType||row.dayType)).length;
 const notExpected=rows.filter(row=>dayLabel(row)==="Not scheduled").length,unknown=rows.filter(row=>dayLabel(row)==="Schedule unknown").length,future=rows.filter(row=>dayLabel(row)==="Upcoming").length;
 return {sections:rows.length,submitted,nonInstruction,notExpected,unknown,future,missing:rows.length-submitted-nonInstruction-notExpected-unknown-future,
  concern:rows.reduce((sum,row)=>sum+(row.calendarType||row.dataUnavailable?0:Number(row.counts?.absent||0)+Number(row.counts?.late||0)),0)};
}
function renderSummary(){
 const c=counts();
 el("attendanceSectionCount").textContent=loadedDate?c.sections.toLocaleString():"—";
 el("attendanceSubmittedCount").textContent=loadedDate?c.submitted.toLocaleString():"—";
 el("attendanceMissingCount").textContent=loadedDate?c.missing.toLocaleString():"—";
 el("attendanceConcernCount").textContent=loadedDate&&!rows.some(row=>row.dataUnavailable)?c.concern.toLocaleString():"—";
}
function dayLabel(row){return row.dataUnavailable?"Unavailable":row.calendarConflict?"Calendar conflict":row.calendarType==="holiday"?"School holiday":row.calendarType==="suspension"?"School suspension":row.submitted&&row.dayType==="holiday"?"Holiday":row.submitted&&row.dayType==="suspension"?"Suspension":!row.submitted?(row.future?"Upcoming":row.expectation==="not_expected"?"Not scheduled":row.expectation==="unknown"?"Schedule unknown":row.assignmentConflict?"Adviser review":"Missing"):Number(row.counts?.unmarked)>0||!Object.values(row.counts||{}).some(n=>Number(n)>0)?"Saved · incomplete":"Complete";}
function renderTable(){
 const body=el("attendanceTable"),cards=el("attendanceCards"),empty=el("attendanceEmpty"),q=el("attendanceSearch").value.trim().toLocaleLowerCase();
 body.replaceChildren();cards?.replaceChildren();
 const visible=rows.filter(row=>!q||[row.sectionName,row.teacherName,row.yearName].some(value=>String(value||"").toLocaleLowerCase().includes(q)));
 empty.hidden=visible.length>0;
 for(const row of visible){
  const tr=make("tr","border-b border-slate-100 align-middle");
  tr.append(make("td","px-4 py-3 font-semibold",row.sectionName+" · "+row.yearName),
    make("td","px-4 py-3",row.teacherName+(row.historicalOnly?" · Historical":"")));
  const status=make("td","px-4 py-3");
  status.append(make("span","rounded-full px-2 py-1 text-xs font-bold "+(dayLabel(row)==="Complete"?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-800"),
    dayLabel(row)+(row.submitted?" · rev "+row.revision:"")));
  tr.append(status);
  for(const key of ["present","late","absent","excused","unmarked"])
   tr.append(make("td","px-4 py-3 text-center "+(key==="absent"&&Number(row.counts?.[key])>0?"font-extrabold text-rose-700":key==="late"&&Number(row.counts?.[key])>0?"font-bold text-amber-700":"text-slate-600"),row.submitted&&!row.dataUnavailable&&!row.calendarType&&(!row.dayType||row.dayType==="instruction")?Number(row.counts?.[key]||0).toLocaleString():"—"));
  const action=make("td","px-4 py-3");
  if(row.submitted&&!row.dataUnavailable){
   const button=make("button","rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold","Review");
   button.type="button";button.addEventListener("click",()=>void openDetail(row));action.append(button);
  }else action.append(make("span","text-xs text-slate-400",row.dataUnavailable?"Record needs review":row.calendarType?"School calendar":row.assignmentConflict?"Review adviser assignment":"Awaiting adviser"));
  tr.append(action);body.append(tr);

  if(cards){
   const card=make("article","rounded-xl border border-slate-200 bg-white p-4");
   const top=make("div","flex items-start justify-between gap-3"),info=make("div","min-w-0");
   info.append(make("h3","font-extrabold text-slate-900",row.sectionName),make("p","text-xs text-slate-500 mt-1",row.teacherName+" · "+row.yearName+(row.historicalOnly?" · Historical":"")));
   const badge=make("span","shrink-0 rounded-full px-2 py-1 text-[11px] font-bold "+(dayLabel(row)==="Complete"?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-800"),dayLabel(row));
   top.append(info,badge);card.append(top);
   const metrics=make("div","grid grid-cols-5 gap-1 mt-3 text-center");
   for(const [key,label] of [["present","P"],["late","L"],["absent","A"],["excused","E"],["unmarked","—"]]){
    const box=make("div","rounded-lg bg-slate-50 px-1.5 py-2"),value=make("strong","block text-base",row.submitted&&!row.dataUnavailable&&!row.calendarType&&(!row.dayType||row.dayType==="instruction")?Number(row.counts?.[key]||0).toLocaleString():"—");
    if(key==="absent"&&Number(row.counts?.[key])>0)value.className+=" text-rose-700";
    if(key==="late"&&Number(row.counts?.[key])>0)value.className+=" text-amber-700";
    box.append(make("span","block text-[10px] font-bold uppercase text-slate-500",label),value);metrics.append(box);
   }
   card.append(metrics);
   if(row.submitted&&!row.dataUnavailable){
    const review=make("button","mt-3 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold","Review saved roster");
    review.type="button";review.addEventListener("click",()=>void openDetail(row));card.append(review);
   }else card.append(make("p","mt-3 text-xs font-bold text-amber-700",row.dataUnavailable?"Record needs review":row.assignmentConflict?"Review adviser assignment":"Awaiting adviser submission"));
   cards.append(card);
  }
 }
}
const correctionLabels={present:"Present",late:"Tardy",absent:"Absent",excused:"Excused",unmarked:"Unmarked"};
function resetCorrection(){
 correction=null;el("attendanceCorrectionPanel").hidden=true;el("attendanceCorrectionForm").hidden=true;
 el("attendanceCorrectionEdit").hidden=false;el("attendanceCorrectionReason").value="";
}
function renderCorrectionEditors(){
 const host=el("attendanceDetailRows");host.replaceChildren();
 for(const student of correction.students){
  const item=make("div","rounded-lg border p-3 space-y-2");
  item.append(make("strong","block text-sm",student.name),make("p","text-xs text-slate-600",student.studentNumber||""));
  const label=make("label","block text-xs font-bold","Attendance"),field=make("select","block w-full min-h-[44px] rounded border p-2 text-base");
  for(const [key,value] of Object.entries(correctionLabels))field.add(new Option(value,key));
  field.value=student.status;label.append(field);
  const noteLabel=make("label","block text-xs font-bold","Optional attendance note"),note=make("textarea","block w-full rounded border p-2 text-base");
  note.maxLength=240;note.rows=2;note.value=student.note||"";noteLabel.append(note);
  const excusalLabel=make("label","block text-xs font-bold","Excusal classification"),excusal=make("select","block w-full min-h-[44px] rounded border p-2 text-base");
  for(const [value,title] of [["","Unknown"],["excused","Excused"],["unexcused","Unexcused"]])excusal.add(new Option(title,value));
  excusal.value=student.excusal||"";excusalLabel.append(excusal);
  const refresh=()=>{excusalLabel.hidden=!["absent","late"].includes(field.value);};refresh();
  const update=()=>correction.edits.set(student.personId,{personId:student.personId,status:field.value,note:note.value,...(["absent","late"].includes(field.value)?{excusal:excusal.value||null}:{})});
  field.addEventListener("change",()=>{excusal.value="";refresh();update();});note.addEventListener("input",update);excusal.addEventListener("change",update);
  item.append(label,excusalLabel,noteLabel);host.append(item);
 }
}
function startCorrection(){
 if(!correction||correctionBusy||!el("attendanceDetailDialog").open)return;
 correction.edits=new Map();el("attendanceCorrectionEdit").hidden=true;el("attendanceCorrectionForm").hidden=false;
 el("attendanceCorrectionReason").value="";renderCorrectionEditors();
 el("attendanceDetailStatus").textContent="Editing saved revision "+correction.revision+" · original roster retained";
}
async function saveCorrection(){
 if(!correction||correctionBusy||!el("attendanceDetailDialog").open||correction.date!==loadedDate)return;
 const saved=correction,reason=el("attendanceCorrectionReason").value.trim(),changes=[...saved.edits.values()].filter(row=>{
  const old=saved.students.find(student=>student.personId===row.personId);
  return old&&(row.status!==old.status||row.note.trim()!==(old.note||"")||(row.excusal??null)!==(old.excusal??null));
 });
 if(!reason||!changes.length){el("attendanceDetailStatus").textContent="Change at least one entry and enter a correction reason.";return;}
 correctionBusy=true;
 for(const field of el("attendanceDetailDialog").querySelectorAll("button,select,textarea"))field.disabled=true;
 el("attendanceDetailStatus").textContent="Saving audited correction…";
 try{
  const result=await scoped("correct_saved_day",{sectionId:saved.sectionId,yearId:saved.yearId,date:saved.date,expectedRevision:saved.revision,changes,reason});
  if(result.schoolId!==picker.scope.current?.schoolId||result.sectionId!==saved.sectionId||result.yearId!==saved.yearId||result.date!==saved.date||result.revision!==saved.revision+1)throw Error("Correction response could not be verified.");
  resetCorrection();el("attendanceDetailDialog").close();await load();say("Attendance correction saved · revision "+result.revision+".");
 }catch(error){
  el("attendanceDetailStatus").textContent=(error?.message||"Correction save failed.")+" Reload the saved day before retrying.";
  resetCorrection();el("attendanceDetailRows").replaceChildren(make("p","text-sm text-slate-600","Close and reopen the saved record to verify its current revision."));
 }finally{
  correctionBusy=false;for(const field of el("attendanceDetailDialog").querySelectorAll("button,select,textarea"))field.disabled=false;
 }
}
async function openDetail(row){
 if(busy||!row.submitted||row.dataUnavailable||!loadedDate||loadedDate!==el("attendanceDate").value)return;
 const dialog=el("attendanceDetailDialog"),host=el("attendanceDetailRows"),run=++detailRun,date=loadedDate;
 resetCorrection();host.replaceChildren();el("attendanceDetailTitle").textContent=row.sectionName;
 el("attendanceDetailMeta").textContent=row.teacherName+" · "+row.yearName+" · "+loadedDate;
 el("attendanceDetailStatus").textContent="Loading exact saved roster…";dialog.showModal();
 try{
  const result=await scoped("section_day",{sectionId:row.sectionId,yearId:row.yearId,date});
  if(run!==detailRun||!dialog.open||loadedDate!==date)return;
  if(result.schoolId!==picker.scope.current?.schoolId||result.sectionId!==row.sectionId||result.yearId!==row.yearId||result.date!==date||!Array.isArray(result.students))throw Error("Saved attendance scope could not be verified.");
  el("attendanceDetailStatus").textContent="Revision "+result.revision+" · saved roster";
  if(result.correctionAllowed===true&&Number.isInteger(result.revision)&&result.revision>0&&result.students.length){correction={sectionId:row.sectionId,yearId:row.yearId,date,revision:result.revision,students:result.students,edits:new Map(),row};el("attendanceCorrectionPanel").hidden=false;}
  if(["holiday","suspension"].includes(result.dayType)){host.append(make("p","text-sm text-slate-600",(result.dayType==="holiday"?"Holiday":"Suspension")+" recorded for this section. No student attendance counted."));return;}
  for(const student of result.students||[]){
   const item=make("div","grid sm:grid-cols-[minmax(0,1fr)_120px] gap-2 rounded-xl border border-slate-200 p-3");
   const info=make("div","min-w-0");info.append(make("strong","block text-sm",student.name),
    make("span","block text-xs text-slate-500 mt-1",[student.studentNumber,["absent","late"].includes(student.status)?student.excusal||"Excusal unknown":null,student.note].filter(Boolean).join(" · ")||"No note"));
   const tone={present:"bg-emerald-50 text-emerald-800",late:"bg-amber-50 text-amber-800",absent:"bg-rose-50 text-rose-800",excused:"bg-blue-50 text-blue-800",unmarked:"bg-slate-50 text-slate-700"}[student.status]||"bg-slate-50 text-slate-700";
   const state=make("span","self-center justify-self-start sm:justify-self-end rounded-full px-2.5 py-1 text-xs font-bold "+tone,
    ({present:"Present",late:"Late",absent:"Absent",excused:"Excused",unmarked:"Unmarked"})[student.status]||"Unmarked");
   item.append(info,state);host.append(item);
  }
  if(!host.children.length)host.append(make("p","text-sm text-slate-500","No students are in this attendance roster."));
 }catch(error){if(run===detailRun&&dialog.open)el("attendanceDetailStatus").textContent=error?.message||"Attendance detail could not load.";}
}
async function load(){
 if(!picker?.scope.current||busy)return;const turn=++epoch,date=el("attendanceDate").value;if(!date)return;
 loadedDate=null;rows=[];calendar=null;calendarEditable=false;schedule=null;schoolToday=null;renderSummary();renderTable();busy=true;renderCalendar();el("attendanceCalendarStatus").textContent="";el("attendanceDate").disabled=true;el("attendanceRefresh").disabled=true;say("Loading official attendance for "+date+"…");
 try{
  const result=await scoped("admin_overview",{date});if(turn!==epoch)return;
  if(result.schoolId!==picker.scope.current?.schoolId||result.date!==date||!Array.isArray(result.sections))throw Error("Attendance scope changed. Reload the selected day.");
  loadedDate=date;rows=result.sections||[];calendar=result.calendar||null;calendarEditable=Boolean(result.calendarEditable);schedule=result.schedule||null;schoolToday=result.today||null;showSchedule();el("attendanceCalendarType").value=calendarChoice();el("attendanceCalendarStatus").textContent=calendar?("Current: "+(calendar.specialInstruction?"Special instructional day":calendar.type==="instruction"?"Regular / no school-wide closure":calendar.type)+" · Revision "+calendar.revision+(calendarEditable?"":" · Read only")):"School calendar unavailable.";renderSummary();renderTable();
  const c=counts();say(c.sections?
   c.submitted+" completed · "+c.nonInstruction+" holiday/suspension · "+c.notExpected+" not scheduled · "+c.unknown+" schedule unknown · "+c.future+" upcoming · "+c.missing+" missing or incomplete for "+date+".":
   "No active advisory sections apply to this date.");
 }catch(error){if(turn===epoch){rows=[];renderSummary();renderTable();say(error?.message||"Attendance oversight could not load.",true);}}
 finally{if(turn===epoch){busy=false;el("attendanceDate").disabled=false;el("attendanceRefresh").disabled=false;renderCalendar();}}
}
el("attendanceDate").value=localDate();
el("attendanceDate").addEventListener("change",()=>{dateTouched=true;void load();});
el("attendanceRefresh").addEventListener("click",()=>void load());
el("attendanceCalendarType").addEventListener("change",renderCalendar);
el("attendanceCalendarSave").addEventListener("click",()=>void saveCalendar());
el("attendanceWeekStart").addEventListener("change",()=>{populateWeekdays();renderSchedule();});
el("attendanceWeekDays").addEventListener("change",renderSchedule);
el("attendanceWeekSave").addEventListener("click",()=>void saveSchedule());
el("attendanceSearch").addEventListener("input",renderTable);
el("attendanceDetailClose").addEventListener("click",()=>{if(!correctionBusy&&(!correction?.edits.size||confirm("Discard unsaved corrections?")))el("attendanceDetailDialog").close();});
el("attendanceDetailDialog").addEventListener("cancel",event=>{if(correctionBusy||correction?.edits.size&&!confirm("Discard unsaved corrections?"))event.preventDefault();});
el("attendanceDetailDialog").addEventListener("close",()=>{++detailRun;resetCorrection();el("attendanceDetailRows").replaceChildren();});
el("attendanceCorrectionEdit").addEventListener("click",startCorrection);
el("attendanceCorrectionCancel").addEventListener("click",()=>{if(!correctionBusy&&correction){const row=correction.row;resetCorrection();el("attendanceDetailDialog").addEventListener("close",()=>void openDetail(row),{once:true});el("attendanceDetailDialog").close();}});
el("attendanceCorrectionSave").addEventListener("click",()=>void saveCorrection());
picker=createTenantSchoolPicker({
 host:el("attendanceSchoolSwitcher"),status:null,
 onBeforeChange:async()=>{
  if(busy||correctionBusy||el("attendanceDetailDialog").open)throw Error("Finish the attendance review before switching schools.");
  ++epoch;++detailRun;el("attendanceDetailDialog").close();rows=[];loadedDate=null;calendar=null;calendarEditable=false;schedule=null;schoolToday=null;dateTouched=false;el("attendanceWeekHistory").replaceChildren();el("attendanceWeekStatus").textContent="";renderCalendar();renderSummary();renderTable();el("attendanceCalendarStatus").textContent="";
  el("attendanceTimezone").textContent="Loading school timezone…";
 },
 onReady:scope=>{
  if(scope.current?.roles.includes("school_admin")||platformMode()==="assist")
    void initializeSchoolDate().then(()=>load());
  else say("School Administrator access is required.",true);
 }
});
renderCalendar();renderSummary();renderTable();
await auth.authStateReady();
try{
 const state=await picker.load();
 if(!auth.currentUser)say("Sign in with a verified School Administrator account.",true);
 else if(state?.state==="choose_school")say("Choose the school whose advisory attendance you want to review.");
}catch(error){say(error?.message||"Verified school access is unavailable.",true);}
