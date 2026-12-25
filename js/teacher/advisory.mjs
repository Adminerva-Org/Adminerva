import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {buildTabularXlsx} from "../core/tabular-xlsx.mjs?v=20261207-1";
import {captureSchoolDocumentExport,saveSchoolDocument,schoolDocumentStatus} from "../core/native-document-export.mjs?v=20261207-school-bound-export1";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";

import {createAdvisoryClassTv} from "./advisory-class-tv.mjs?v=20261214-poster2";

const el=id=>document.getElementById(id);
const functions=getFunctions(app,"asia-southeast1");
const api=httpsCallable(functions,"schoolAcademics");
const attendanceApi=httpsCallable(functions,"schoolAttendance");
const classTvApi=httpsCallable(functions,"schoolClassTv");
const tvDialog=el("advisoryClassTvDialog");
const classTv=createAdvisoryClassTv({
 host:el("advisoryClassTv"),launch:el("advisoryClassTvOpen"),dialog:tvDialog,status:el("advisoryClassTvStatus"),
 body:el("advisoryClassTvBody"),pinOutput:el("advisoryClassTvPin"),noticeHost:el("advisoryClassTvNotices"),availability:el("advisoryClassTvAvailability"),
 async call(scope,action,details={}){
  const uid=auth.currentUser?.uid;
  if(!uid||!picker?.scope.current)throw Error("Choose a verified school first.");
  const lease=picker.scope.lease();
  if(lease.schoolId!==scope.schoolId||current?.sectionId!==scope.sectionId||current?.yearId!==scope.yearId)
   throw Error("Class TV section changed.");
  const result=(await classTvApi({...details,...scope,action})).data;
  picker.scope.assertLease(lease);
  if(uid!==auth.currentUser?.uid||current?.sectionId!==scope.sectionId||current?.yearId!==scope.yearId)
   throw Error("Class TV section changed.");
  return result;
 }
});
el("advisoryClassTvReload").addEventListener("click",classTv.refresh);
el("advisoryClassTvClose").addEventListener("click",()=>{if(!classTv.isBusy())tvDialog.close();});
tvDialog.addEventListener("cancel",event=>{if(classTv.isBusy())event.preventDefault();});
const select=el("advisorySection"),status=el("advisoryStatus");
let picker=null,sections=[],current=null,busy=false,epoch=0,attendanceRevision=0,attendanceDirty=false,attendanceRows=new Map(),loadedAttendance=null;

function make(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;}
function say(message,error=false){status.textContent=message;status.className="text-sm mt-3 "+(error?"text-rose-700":"text-slate-600");}
let monthData=null,dayType="instruction",originalType="instruction",notePerson=null,schoolToday=null,monthTouched=false;
let expectedDraftRevision,officerBusy=false,exceptionsOnly=false;
let editing=false,undoStack=[],dailyView=window.matchMedia("(max-width: 639px)").matches;
function canEdit(){return Boolean(loadedAttendance&&!loadedAttendance.readOnly&&loadedAttendance.students.length&&!loadedAttendance.calendarType);}
function canConfirmPresent(){
 return Boolean(!editing&&!attendanceRevision&&!attendanceDirty&&!loadedAttendance?.studentDraftPending&&loadedAttendance?.date===schoolToday&&dayType==="instruction"&&monthData?.expectations?.[schoolToday]!=="not_expected"&&[...attendanceRows.values()].every(row=>["present","unmarked"].includes(row.status)));
}
function canSave(){
 return !!((editing||attendanceDirty||expectedDraftRevision!==undefined||canConfirmPresent())&&current&&loadedAttendance&&!loadedAttendance.readOnly&&loadedAttendance.students.length&&loadedAttendance.date===el("advisoryAttendanceDate").value&&(dayType!=="instruction"||loadedAttendance.date<=schoolToday)&&(attendanceDirty||!attendanceRevision||dayType==="instruction"&&[...attendanceRows.values()].some(row=>row.status==="unmarked")));
}
function setBusy(value){
 busy=value;select.disabled=value||!sections.length;el("advisoryRefresh").disabled=value;
 for(const id of ["advisoryAttendanceMonth","advisoryAttendanceDate","advisoryAttendanceLoad","advisoryAttendancePrevious","advisoryAttendanceToday","advisoryAttendanceNext"])el(id).disabled=value;
 for(const id of ["advisoryHoliday","advisorySuspension"])el(id).disabled=value||!canEdit();
 el("advisoryAttendanceSave").disabled=value||!canSave();
 el("advisoryAttendanceSave").textContent=expectedDraftRevision!==undefined?"Confirm attendance":canConfirmPresent()?"Confirm all present":dayType!=="instruction"?"Save day settings":"Save attendance";
 el("advisoryEditMode").disabled=value||!canEdit();el("advisoryUndo").disabled=value||!undoStack.length;el("advisoryExport").disabled=value||!monthData;el("advisoryExportFormat").disabled=value||!monthData;el("advisorySf2Preview").disabled=value||!monthData;el("advisoryPrint").disabled=value||!monthData;el("advisoryReports").disabled=value||!current||attendanceDirty;
 el("advisoryEditMode").textContent=editing?"Finish editing":"Edit selected day";el("advisoryEditMode").setAttribute("aria-pressed",String(editing));el("advisoryEditHint").textContent=editing?"Edit mode · selected date only":attendanceDirty?"View mode · unsaved marks retained":"View mode · scroll freely";
 for(const id of ["advisoryDailyView","advisoryMonthlyView","advisoryDaySettings","advisoryExportMenu","advisoryOfficers"])el(id).disabled=value||!monthData;
 el("advisoryDraftFilter").hidden=expectedDraftRevision===undefined||!dailyView;
 el("advisoryDraftFilter").disabled=value;el("advisoryDraftFilter").textContent=exceptionsOnly?"Show all learners":"Show exceptions only";
 el("advisoryDraftFilter").setAttribute("aria-pressed",String(exceptionsOnly));
 for(const button of el("advisoryAttendanceGrid").querySelectorAll("button,select[data-attendance-excusal]"))button.disabled=value||button.dataset.locked==="true";
}
async function scoped(action,details={}){
  if(!picker?.scope.current)throw Error("Choose a verified school first.");
  const lease=picker.scope.lease();
  const result=(await api({schoolId:lease.schoolId,action,...details})).data;
  picker.scope.assertLease(lease);return result;
}
async function scopedAttendance(action,details={}){
  if(!picker?.scope.current)throw Error("Choose a verified school first.");
  const lease=picker.scope.lease();
  const result=(await attendanceApi({schoolId:lease.schoolId,action,...details})).data;
  picker.scope.assertLease(lease);if(result?.schoolId&&result.schoolId!==lease.schoolId)throw Error("Attendance school context changed.");return result;
}
function sectionLabel(item){return [item.sectionName,item.yearName,item.gradeLevel?("Grade "+item.gradeLevel):"",item.pathway].filter(Boolean).join(" · ");}
const attendanceLabels={unmarked:"Unmarked",present:"Present",late:"Late",absent:"Absent",excused:"Excused"};
function localDate(){
 const now=new Date(),local=new Date(now.getTime()-now.getTimezoneOffset()*60000);return local.toISOString().slice(0,10);
}
function clearDay(){
 expectedDraftRevision=undefined;exceptionsOnly=false;loadedAttendance=null;attendanceRows=new Map();attendanceRevision=0;attendanceDirty=false;dayType=originalType="instruction";editing=false;undoStack=[];
}
function dateList(month){
 const cursor=new Date(month+"-01T00:00:00Z"),dates=[];
 if(!Number.isFinite(cursor.getTime()))return dates;
 while(cursor.toISOString().slice(0,7)===month){dates.push(cursor.toISOString().slice(0,10));cursor.setUTCDate(cursor.getUTCDate()+1);}
 return dates;
}
function selectedDate(){return el("advisoryAttendanceDate").value;}
function discardAllowed(){return !attendanceDirty||confirm("Discard unsaved attendance changes?");}
function navigateMonth(offset){
 if(busy||!current)return;
 const input=el("advisoryAttendanceMonth"),d=new Date(input.value+"-01T00:00:00Z");
 if(offset===0){const today=schoolToday||localDate();input.value=today.slice(0,7);if(monthData?.month===input.value&&monthData.dates.includes(today)){if(today===loadedAttendance?.date)void loadAttendance();else void chooseDate(today);return;}}
 else if(Number.isFinite(d.getTime())){d.setUTCMonth(d.getUTCMonth()+offset);input.value=d.toISOString().slice(0,7);}
 else return;
 monthTouched=true;void loadMonth();
}
function applyAttendanceFilter(){renderAttendanceRows();}
function updateDayType(){
 if(busy||!canEdit())return;
 const next=el("advisoryHoliday").checked?"holiday":el("advisorySuspension").checked?"suspension":"instruction";
 if(next===dayType)return;
 if(expectedDraftRevision!==undefined&&next!=="instruction"){
  if(attendanceDirty){el("advisoryAttendanceStatus").textContent="Undo your attendance edits before replacing the draft with a non-instruction day.";renderAttendanceSummary();return;}
  undoStack.push({type:dayType,draftRevision:expectedDraftRevision,rows:[...attendanceRows].map(([id,row])=>[id,{...row}]),exceptionsOnly});
  expectedDraftRevision=undefined;exceptionsOnly=false;attendanceRows=new Map(loadedAttendance.students.map(row=>[row.personId,{status:row.status||"unmarked",note:row.note||"",excusal:row.excusal??null}]));
  dayType=next;editing=true;attendanceDirty=true;renderAttendanceRows();setBusy(false);return;
 }
 if(next!=="instruction"&&[...attendanceRows.values()].some(row=>!["present","unmarked"].includes(row.status)||row.note)||next!=="instruction"&&attendanceRevision&&originalType==="instruction"&&loadedAttendance.students.some(row=>row.status!=="unmarked"||row.note)){
  el("advisoryAttendanceStatus").textContent="Existing student marks or notes must not be replaced by a non-instruction day. Contact School Administration for saved attendance corrections.";
  renderAttendanceSummary();return;
 }
 undoStack.push({type:dayType});dayType=next;editing=true;attendanceDirty=true;renderAttendanceRows();setBusy(false);
}
function renderAttendanceSummary(){
 const host=el("advisoryAttendanceSummary");host.replaceChildren();
 el("advisoryHoliday").checked=dayType==="holiday";el("advisorySuspension").checked=dayType==="suspension";
 if(!loadedAttendance){el("advisoryAttendanceProgress").textContent="Select an available date.";return;}
 const counts={present:0,late:0,absent:0,excused:0,unmarked:0};
 for(const row of attendanceRows.values())counts[row.status in counts?row.status:"unmarked"]++;
 if(dayType==="instruction"){
  for(const [key,label] of [["absent","Absent"],["late","Tardy"],["excused","Excused"]])host.append(make("span","rounded border bg-slate-50 px-2 py-1",label+" "+counts[key]));
  host.append(make("span","rounded border px-2 py-1", (attendanceRevision&&!editing&&!attendanceDirty?"Present ":expectedDraftRevision!==undefined?"Draft present ":"Present on save ")+(attendanceRevision&&!editing&&!attendanceDirty?counts.present:counts.present+counts.unmarked)));
 }else host.append(make("span","rounded border bg-slate-100 px-2 py-1",dayType==="holiday"?"Holiday · no attendance":"Suspension · no attendance"));
 el("advisoryAttendanceProgress").textContent=loadedAttendance.date+" · "+(attendanceDirty?"Unsaved changes":attendanceRevision?"Saved revision "+attendanceRevision:expectedDraftRevision!==undefined?"Student draft · awaiting confirmation":"Not recorded")+(loadedAttendance.readOnly?" · Read only":"");
}
function cycleStatus(status){return ({present:"absent",unmarked:"absent",absent:"late",late:"excused",excused:"present"})[status]||"absent";}
function setCell(personId,button){
 if(busy||!editing||!canEdit()||dayType!=="instruction"||loadedAttendance.date>schoolToday)return;
 const row=attendanceRows.get(personId);if(!row)return;
 undoStack.push({personId,previous:{...row}});row.status=cycleStatus(row.status);row.excusal=null;attendanceDirty=true;
 // Keep the same DOM target and focus across repeated taps; do not rebuild the register.
 paintCell(button,row,loadedAttendance.students.find(s=>s.personId===personId)?.name||"Student",loadedAttendance.date);
 const header=button.closest("tr")?.querySelector("th");if(header)renderExcusalControl(header,personId,loadedAttendance.students.find(s=>s.personId===personId)?.name||"Student");
 renderAttendanceSummary();renderSf2Preparation();setBusy(false);
}
function paintCell(button,entry,name,date){
 const value=({present:"□",unmarked:attendanceRevision?"?":"□",absent:"A",late:"T",excused:"E"})[entry.status]||"?";
 button.textContent=value;button.className="w-full min-h-[44px] min-w-[44px] font-bold focus-visible:outline focus-visible:outline-2 "+({A:"bg-rose-100 text-rose-800",T:"bg-amber-100 text-amber-900",E:"bg-blue-100 text-blue-800"}[value]||"");
 const original=loadedAttendance?.students.find(s=>s.personId===button.dataset.personId),baseline=expectedDraftRevision!==undefined?loadedAttendance?.draftMarks?.[button.dataset.personId]:original?.status,changed=original&&(baseline!==entry.status||(original.note||"")!==(entry.note||"")||(original.excusal??null)!==(entry.excusal??null));
 if(changed)button.className+=" ring-2 ring-inset ring-slate-600";
 button.setAttribute("aria-label",name+" "+date+" "+(value==="□"?"present on save":attendanceLabels[entry.status])+(changed?" · unsaved change":""));button.title=[entry.excusal,entry.note,changed?"Unsaved change":""].filter(Boolean).join(" · ");
}
function bindTap(button,handler){
 let gesture=null,blocked=false;
 const grid=el("advisoryAttendanceGrid");
 function moved(event){return !gesture||gesture.id!==event.pointerId||Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>8||grid.scrollLeft!==gesture.scrollX||grid.scrollTop!==gesture.scrollY||window.scrollX!==gesture.pageX||window.scrollY!==gesture.pageY;}
 button.addEventListener("pointerdown",event=>{
  if(!event.isPrimary||event.button!==0){blocked=true;gesture=null;return;}
  gesture={id:event.pointerId,x:event.clientX,y:event.clientY,scrollX:grid.scrollLeft,scrollY:grid.scrollTop,pageX:window.scrollX,pageY:window.scrollY,released:false};blocked=false;
 });
 button.addEventListener("pointermove",event=>{if(gesture&&moved(event))blocked=true;});
 button.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){gesture=null;blocked=false;}});
 button.addEventListener("pointercancel",()=>{blocked=true;gesture=null;});
 button.addEventListener("pointerup",event=>{if(moved(event))blocked=true;else if(gesture)gesture.released=true;});
 button.addEventListener("click",event=>{
  const valid=gesture&&gesture.released&&!blocked&&grid.scrollLeft===gesture.scrollX&&grid.scrollTop===gesture.scrollY&&window.scrollX===gesture.pageX&&window.scrollY===gesture.pageY;
  const keyboard=event.detail===0&&!event.pointerType&&!gesture&&!blocked;
  gesture=null;blocked=false;
  if(valid||keyboard)handler();
 });
}
function undoEdit(){
 if(busy||!undoStack.length)return;
 const item=undoStack.pop();if(item.personId)attendanceRows.set(item.personId,item.previous);else{dayType=item.type;if(item.rows){attendanceRows=new Map(item.rows);expectedDraftRevision=item.draftRevision;exceptionsOnly=item.exceptionsOnly;}}
 attendanceDirty=undoStack.length>0;renderAttendanceRows();setBusy(false);
}
function monthlyTotals(days,personId,calendar={}){
 const counts={present:0,absent:0,late:0,excused:0,unmarked:0};
 for(const day of days){if(day.dayType!=="instruction"||calendar[day.date])continue;const row=day.students.find(s=>s.personId===personId);if(row&&Object.hasOwn(counts,row.status))counts[row.status]++;}
 return counts;
}
function sf2Preparation(month,today){
 const days=new Map(month.days.map(day=>[day.date,day])),runs=new Map(),longest=new Map();
 const totals={expected:0,recorded:0,missing:0,incomplete:0,unknown:0,outside:0,conflict:0,excused:0,rosterChanged:0};
 const dates=month.dates.filter(date=>date<=today).sort();
 for(const date of dates){
  const day=days.get(date),expectation=month.expectations?.[date]||"unknown",closed=Boolean(month.calendar?.[date]),instruction=day?.dayType==="instruction";
  if(closed&&instruction){totals.conflict++;runs.clear();continue;}
  if(closed||day&&!instruction)continue;
  if(expectation==="unknown"){totals.unknown++;runs.clear();}
  else if(expectation==="not_expected"){if(instruction){totals.outside++;runs.clear();}continue;}
  else if(expectation==="expected"){
   totals.expected++;
   if(!day){totals.missing++;runs.clear();continue;}
   totals.recorded++;
  }else{runs.clear();continue;}
  if(!instruction)continue;
  if(day.rosterChanged)totals.rosterChanged++;
  if(day.students.some(row=>row.status==="unmarked"))totals.incomplete++;
  totals.excused+=day.students.filter(row=>row.status==="excused").length;
  // Only confirmed expected instructional dates contribute to the conservative indicator.
  if(expectation!=="expected")continue;
  const next=new Map();
  for(const student of day.students){
   if(student.status!=="absent")continue;
   const count=(runs.get(student.personId)||0)+1;next.set(student.personId,count);
   const previous=longest.get(student.personId);
   if(!previous||count>previous.count)longest.set(student.personId,{personId:student.personId,name:student.name,count,through:date});
  }
  runs.clear();for(const [id,count] of next)runs.set(id,count);
 }
 return {totals,alerts:[...longest.values()].filter(row=>row.count>=5).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name)),monthEnded:month.month<today.slice(0,7)};
}
function renderSf2Preparation(){
 const host=el("advisorySf2Status"),alerts=el("advisorySf2Alerts");host.replaceChildren();alerts.replaceChildren();
 if(!monthData||!schoolToday){host.append(make("p","text-sm text-slate-600","Load a monthly register first."));return;}
 const {totals:t,alerts:rows,monthEnded}=sf2Preparation(monthData,schoolToday);
 const checks=[
  ["Reporting month ended",monthEnded?"Yes":"Not yet"],
  ["Expected days recorded",t.recorded+" of "+t.expected+(t.missing?" · "+t.missing+" missing":"")],
  ["Incomplete instructional records",t.incomplete],
  ["Unclassified calendar dates",t.unknown],
  ["Instruction outside schedule",t.outside],
  ["Calendar conflicts",t.conflict],
  ["Saved days with changed/unavailable current roster",t.rosterChanged],
  ["Excused entries requiring official mapping review",t.excused]
 ];
 for(const [label,value] of checks){const item=make("div","flex justify-between gap-3 border-b py-1 text-xs");item.append(make("span","text-slate-600",label),make("strong","text-right",value));host.append(item);}
 if(attendanceDirty)host.append(make("p","text-xs text-amber-800","Unsaved edits are excluded. Save and reload before preparing a report."));
 if(!rows.length){alerts.append(make("p","text-xs text-slate-600","No confirmed five-day absence sequence in this month's verified expected days. This is not proof that no intervention is needed."));return;}
 for(const row of rows){const item=make("div","flex flex-wrap justify-between gap-2 rounded border p-2 text-sm");item.append(make("strong","",row.name),make("span","text-rose-800",row.count+" consecutive recorded absences · through "+row.through));alerts.append(item);}
}
function csvCell(value){
 let text=String(value??"");if(/^[\s]*[=+@-]/.test(text)||/^[\t\r\n]/.test(text))text="'"+text;
 return '"'+text.replaceAll('"','""')+'"';
}
function reportRows(){
 const dates=dateList(monthData.month),days=new Map(monthData.days.map(d=>[d.date,d])),people=new Map((current.students||[]).map(s=>[s.personId,s]));
 for(const day of monthData.days)for(const student of day.students)people.set(student.personId,student);
 const rows=[["Section",current.sectionName,"Academic year",current.yearName,"Month",monthData.month],["Saved records only; blank = present, dot = not recorded, ? = unmarked, dash = not applicable, ! = calendar conflict (excluded; contact School Administration)"],["Student","Student number",...dates.map(date=>date+(monthData.calendar?.[date]?" · School "+monthData.calendar[date]:monthData.specialDays?.includes(date)?" · Special school day":monthData.expectations?.[date]==="not_expected"?" · Not scheduled":days.get(date)?.dayType&&days.get(date).dayType!=="instruction"?" · Section "+days.get(date).dayType:"")),"Present","Absent","Tardy","Excused","Unmarked"]];
 for(const student of [...people.values()].sort((a,b)=>a.name.localeCompare(b.name))){
  const totals=monthlyTotals(monthData.days,student.personId,monthData.calendar);
  rows.push([student.name,String(student.studentNumber??""),...dates.map(date=>{const day=days.get(date);if(monthData.calendar?.[date]&&day?.dayType==="instruction")return "!";if(!monthData.dates.includes(date)||monthData.calendar?.[date]||day&&day.dayType!=="instruction")return "—";if(!day)return monthData.expectations?.[date]==="not_expected"?"—":"·";const row=day.students.find(s=>s.personId===student.personId);return row?({present:"",absent:"A",late:"T",excused:"E",unmarked:"?"}[row.status]??"?"):"—";}),...["present","absent","late","excused","unmarked"].map(k=>totals[k])]);
 }
 return rows;
}
async function saveAdvisoryRows(rows,filename,options,statusId,context){
 const node=el(statusId);
 try{
  const receipt=captureSchoolDocumentExport(picker?.scope,()=>auth.currentUser?.uid,context);
  const format=options?"xlsx":"csv";
  const blob=options
   ?new Blob([buildTabularXlsx(rows,options)],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"})
   :new Blob(["\uFEFF"+rows.map(row=>row.map(csvCell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
  node.textContent="Choose a save location…";
  const result=await saveSchoolDocument(blob,filename,format,receipt);
  if(receipt.stillCurrent())node.textContent=schoolDocumentStatus(result);
 }catch(error){node.textContent=error?.message||"Document export failed.";}
}
function advisoryExportContext(){return [current?.sectionId,current?.yearId,monthData?.month];}
async function exportMonth(){
 if(!monthData||busy)return;
 const rows=reportRows(),month=monthData.month;
 const xlsx=el("advisoryExportFormat").value==="xlsx";
 await saveAdvisoryRows(rows,"advisory-attendance-"+month,
  xlsx?{sheetName:"Monthly attendance",headerRow:3,freezeColumns:2,widths:[30,20,...dateList(month).map(()=>12),12,12,12,12,12]}:null,
  "advisoryAttendanceStatus",advisoryExportContext);
}
function printRows(rows,title,headerRow=2){
 const report=el("advisoryPrintReport");report.replaceChildren();
 report.append(make("h1","",title));for(const metadata of rows.slice(0,headerRow))report.append(make("p","",metadata.join(" · ")));
 const table=make("table"),head=make("thead"),header=make("tr");
 for(const value of rows[headerRow])header.append(make("th","",value.replace(/^\d{4}-\d{2}-(\d{2})/,"$1")));
 head.append(header);table.append(head);
 const body=make("tbody");for(const values of rows.slice(headerRow+1)){const row=make("tr");for(const value of values)row.append(make("td","",value));body.append(row);}
 table.append(body);report.append(table);
 document.body.classList.add("advisory-printing");
 try{window.print();}finally{document.body.classList.remove("advisory-printing");report.replaceChildren();}
}
function printMonth(){
 if(!monthData||busy)return;printRows(reportRows(),"Monthly advisory attendance");
}
function sf2DraftRows(month,section,today){
 const dates=month.dates,days=new Map(month.days.map(day=>[day.date,day])),people=new Map((section.students||[]).map(row=>[row.personId,row]));
 for(const day of month.days)for(const student of day.students)if(!people.has(student.personId))people.set(student.personId,student);
 const statuses=new Map(month.days.map(day=>[day.date,new Map(day.students.map(student=>[student.personId,student.status]))]));
 const cells=(id,date)=>{
  const day=days.get(date),closed=Boolean(month.calendar?.[date]),expectation=month.expectations?.[date]||"unknown";
  if(closed&&day?.dayType==="instruction")return "!";
  if(closed||day&&day.dayType!=="instruction")return "—";
  if(!day)return date>today?"Upcoming":expectation==="not_expected"?"—":"·";
  const status=statuses.get(date)?.get(id);
  return status===undefined?"N/A":({present:"",absent:"X",late:"T",excused:"E",unmarked:"?"}[status]??"?");
 };
 const ordered=[...people.values()].sort((a,b)=>a.name.localeCompare(b.name));
 const rows=[["SF2 preparation draft — NOT an official School Form 2"],["Academic year",section.yearName,"Month",month.month,"Section",section.sectionName],["Saved records only; blank = saved present; X = absent; T = tardy; E = excused (mapping pending); · = unrecorded; ? = unmarked; — = non-instruction; N/A = not in saved roster; ! = conflict"],["School ID, legal names, reporting sex, enrollment movement, denominator and signatures require Registrar verification. No official percentage or certification is generated."],["No.","Learner","Student number",...dates.map(date=>date.slice(-2)+" "+new Date(date+"T00:00:00Z").toLocaleDateString("en",{weekday:"short",timeZone:"UTC"})+(month.calendar?.[date]?" "+month.calendar[date]:"")),"Absent (X)","Tardy (T)","Excused (E)","Unmarked"]];
 ordered.forEach((student,i)=>{
  const marks=dates.map(date=>cells(student.personId,date));
  rows.push([i+1,student.name,String(student.studentNumber??""),...marks,...["X","T","E","?"].map(mark=>marks.filter(value=>value===mark).length)]);
 });
 for(const [label,mark] of [["Saved present (P only)",""],["Saved absent","X"],["Saved tardy","T"],["Saved excused (unresolved)","E"],["Saved unmarked","?"]]){
  rows.push(["",label,"",...dates.map(date=>{
   const day=days.get(date);if(!day||day.dayType!=="instruction"||month.calendar?.[date])return "—";
   return ordered.reduce((count,student)=>count+(cells(student.personId,date)===mark?1:0),0);
  })]);
 }
 const {totals}=sf2Preparation(month,today);
 rows.push(["","Expected instructional dates",totals.expected],["","Recorded expected dates",totals.recorded],["","Missing expected dates",totals.missing],["","Unclassified dates",totals.unknown],["","Registered learners at month end","Not verified"],["","Average daily attendance","Not verified"],["","Attendance percentage","Not verified"],["","Transfers / dropouts","Not verified"],["","Adviser / school head certification","Not certified"]);
 return rows;
}
function openSf2Preview(){
 if(busy||!monthData||!schoolToday)return;
 const rows=sf2DraftRows(monthData,current,schoolToday),host=el("advisorySf2PreviewRows");host.replaceChildren();
 for(const metadata of rows.slice(0,4))host.append(make("p","text-xs text-slate-600 mb-2",metadata.join(" · ")));
 host.append(reportTable(rows[4],rows.slice(5)));
 el("advisorySf2PreviewStatus").textContent=attendanceDirty?"Unsaved edits are not included.":"Saved records only. Preparation draft, not certified.";
 el("advisorySf2Dialog").showModal();
}
async function exportSf2Draft(){
 if(busy||!monthData||!schoolToday||!el("advisorySf2Dialog").open)return;
 await saveAdvisoryRows(sf2DraftRows(monthData,current,schoolToday),"sf2-preparation-"+monthData.month,
  {sheetName:"SF2 preparation",headerRow:5,freezeColumns:3,widths:[7,30,20,...monthData.dates.map(()=>12),14,14,14,14]},
  "advisorySf2PreviewStatus",()=>[...advisoryExportContext(),el("advisorySf2Dialog").open]);
}
function printSf2Draft(){
 if(busy||!monthData||!schoolToday||!el("advisorySf2Dialog").open)return;
 // Close before printing so the native modal backdrop cannot cover the printed report.
 el("advisorySf2Dialog").close();printRows(sf2DraftRows(monthData,current,schoolToday),"SF2 preparation draft",4);
}
let reportData=null,reportBusy=false;
function reportControls(value){
 reportBusy=value;
 for(const id of ["advisoryReportClose","advisoryReportPeriod","advisoryReportLoad"])el(id).disabled=value;
 el("advisoryReportExport").disabled=value||!reportData;el("advisoryReportFormat").disabled=value||!reportData;el("advisoryReportPrint").disabled=value||!reportData;
 for(const node of el("advisoryReportRows").querySelectorAll("button"))node.disabled=value;
}
function clearReport(){
 reportData=null;el("advisoryReportRows").replaceChildren();
 el("advisoryReportHistory").hidden=true;el("advisoryReportHistoryRows").replaceChildren();
 el("advisoryReportExport").disabled=true;el("advisoryReportFormat").disabled=true;el("advisoryReportPrint").disabled=true;
}
function verifyReport(result){
 if(!current||result.schoolId!==picker.scope.current?.schoolId||result.sectionId!==current.sectionId||result.yearId!==current.yearId)throw Error("Attendance report scope changed.");
}
async function openReports(){
 if(busy||reportBusy||!current||attendanceDirty)return;
 const dialog=el("advisoryReportDialog"),select=el("advisoryReportPeriod");clearReport();select.replaceChildren();
 el("advisoryReportContext").textContent=current.sectionName+" · "+current.yearName;
 el("advisoryReportStatus").textContent="Loading configured academic periods…";dialog.showModal();reportControls(true);
 try{
  const result=await scopedAttendance("section_report_periods",{sectionId:current.sectionId,yearId:current.yearId});verifyReport(result);
  for(const period of result.periods||[])select.add(new Option(period.name+" · "+period.startDate+" to "+period.endDate,period.id));
  const active=(result.periods||[]).filter(p=>p.id!=="year"&&p.startDate<=result.today&&p.endDate>=result.today).sort((a,b)=>b.startDate.localeCompare(a.startDate));if(active.length)select.value=active[0].id;
  el("advisoryReportStatus").textContent=select.options.length?"Loading selected period…":"No academic periods with complete dates. Ask School Administration to configure academic dates.";
 }catch(error){el("advisoryReportStatus").textContent=error?.message||"Academic periods could not load.";}
 finally{reportControls(false);el("advisoryReportLoad").disabled=!select.options.length;}
 if(select.options.length&&dialog.open)await loadPeriodReport();
}
function reportTable(headers,rows){
 const table=make("table","min-w-full text-sm border-collapse"),head=make("thead"),header=make("tr");
 for(const label of headers){const th=make("th","border-b bg-slate-100 px-3 py-2 text-left",label);th.scope="col";header.append(th);}head.append(header);table.append(head);
 const body=make("tbody");for(const values of rows){const tr=make("tr");for(const value of values){const td=make("td","border-b px-3 py-2");if(typeof value==="object"&&value instanceof Node)td.append(value);else td.textContent=String(value??"");tr.append(td);}body.append(tr);}
 table.append(body);return table;
}
const reportKeys=["present","absent","late","excused","unmarked"];
async function loadPeriodReport(){
 const periodId=el("advisoryReportPeriod").value;if(reportBusy||!current||!periodId)return;
 clearReport();reportControls(true);el("advisoryReportStatus").textContent="Loading saved attendance for this period…";
 try{
  const result=await scopedAttendance("section_report",{sectionId:current.sectionId,yearId:current.yearId,periodId});verifyReport(result);
  if(result.period?.id!==periodId||!Array.isArray(result.students)||!result.coverage)throw Error("Report response could not be verified.");
  reportData=result;const c=result.coverage,e=result.expectedCoverage;
  el("advisoryReportStatus").textContent=(result.through?"Through "+result.through:"Period has not started")+" · "+c.instructionDays+" saved instructional days · "+c.incompleteDays+" incomplete · "+c.nonInstructionDays+" closures · "+c.unrecordedDates+" unrecorded calendar dates · "+c.conflictDates+" conflicts excluded."+(e?" Scheduled days "+e.expected+" · "+e.missing+" expected days unrecorded · "+e.notExpected+" not scheduled · "+e.unknown+" schedule unknown · "+e.recordedOutsideSchedule+" recorded outside schedule.":"")+(result.rosterUnavailable?" Current roster unavailable; saved identities only.":"");
  const rows=result.students.map(student=>{
   const button=make("button","min-h-[44px] rounded border px-3 text-sm font-semibold","History");button.type="button";button.addEventListener("click",()=>void openStudentHistory(student));return [student.name,student.studentNumber,...reportKeys.map(k=>student[k]),button];
  });
  el("advisoryReportRows").append(reportTable(["Student","Student no.","Present","Absent","Tardy","Excused","Unmarked",""],rows));
 }catch(error){el("advisoryReportStatus").textContent=error?.message||"Attendance report could not load.";}
 finally{reportControls(false);}
}
async function openStudentHistory(student){
 if(reportBusy||!reportData||!current)return;
 const periodId=reportData.period.id;reportControls(true);const host=el("advisoryReportHistoryRows");host.replaceChildren(make("p","text-sm","Loading saved student history…"));
 el("advisoryReportHistory").hidden=false;el("advisoryReportHistoryTitle").textContent=student.name+" · saved history";
 try{
  const result=await scopedAttendance("section_report",{sectionId:current.sectionId,yearId:current.yearId,periodId,personId:student.personId});verifyReport(result);
  if(result.period?.id!==periodId||result.students?.length!==1||result.students[0].personId!==student.personId||!Array.isArray(result.history))throw Error("Student history scope changed.");
  host.replaceChildren(result.history.length?reportTable(["Date","Status","Note","Revision"],result.history.map(row=>[row.date,attendanceLabels[row.status]||"Unmarked",row.note,row.revision])):make("p","text-sm text-slate-600","No saved instructional entries for this student in the selected period."));
  el("advisoryReportHistory").scrollIntoView({block:"nearest"});
 }catch(error){host.replaceChildren(make("p","text-sm text-rose-700",error?.message||"Student history unavailable."));}
 finally{reportControls(false);}
}
function periodReportRows(){
 const {period,students,coverage,expectedCoverage:e,through,rosterUnavailable}=reportData;
 return [["Section",current.sectionName,"Academic year",current.yearName,"Period",period.name,"Start",period.startDate,"End",period.endDate,"Through",through||"Not started"],["Saved instructional days",coverage.instructionDays,"Incomplete",coverage.incompleteDays,"Closures",coverage.nonInstructionDays,"Unrecorded calendar dates",coverage.unrecordedDates,"Calendar conflicts excluded",coverage.conflictDates,"Current roster unavailable",rosterUnavailable?"Yes":"No"],["Scheduled days",e?.expected??"Unknown","Expected days unrecorded",e?.missing??"Unknown","Not scheduled",e?.notExpected??"Unknown","Schedule unknown",e?.unknown??"Unknown","Recorded outside schedule",e?.recordedOutsideSchedule??"Unknown"],["Saved records only; unrecorded calendar dates are not absences."],["Student","Student number","Present","Absent","Tardy","Excused","Unmarked"],...students.map(row=>[row.name,String(row.studentNumber??""),...reportKeys.map(k=>row[k])])];
}
function printPeriodReport(){
 if(reportBusy||!reportData)return;
 const rows=periodReportRows();el("advisoryReportDialog").close();printRows(rows,"Academic period attendance summary",4);
}
async function exportPeriodReport(){
 if(reportBusy||!reportData)return;
 const {period}=reportData,rows=periodReportRows(),xlsx=el("advisoryReportFormat").value==="xlsx";
 await saveAdvisoryRows(rows,"advisory-period-"+period.startDate+"-"+period.endDate,
  xlsx?{sheetName:"Period summary",headerRow:5,freezeColumns:2,widths:[32,20,14,14,14,14,14]}:null,
  "advisoryReportStatus",()=>[current?.sectionId,current?.yearId,reportData,el("advisoryReportDialog").open]);
}
function editNote(personId){
 if(busy||!editing||!canEdit()||dayType!=="instruction"||loadedAttendance.date>schoolToday)return;
 const row=attendanceRows.get(personId);if(!row)return;
 notePerson=personId;el("advisoryNoteTitle").textContent="Attendance note · "+(loadedAttendance.students.find(s=>s.personId===personId)?.name||"Student");el("advisoryNoteValue").value=row.note||"";el("advisoryNoteDialog").showModal();
}
function renderExcusalControl(host,personId,name){
 host.querySelector("[data-attendance-excusal]")?.remove();
 const entry=attendanceRows.get(personId);
 if(!loadedAttendance||!entry||!["absent","late"].includes(entry.status)||dayType!=="instruction")return;
 if(editing&&!loadedAttendance.readOnly&&loadedAttendance.date<=schoolToday){
  const classification=make("select","block w-full max-w-full rounded border p-1 text-xs mt-1");
  classification.dataset.attendanceExcusal="true";
  for(const [value,label] of [["","Excusal unknown"],["excused","Excused"],["unexcused","Unexcused"]])classification.add(new Option(label,value));
  classification.value=entry.excusal||"";classification.setAttribute("aria-label","Excusal classification for "+name);classification.disabled=busy;
  classification.addEventListener("change",()=>{if(busy||!editing||!canEdit())return;const row=attendanceRows.get(personId);if(!row||!["absent","late"].includes(row.status))return;undoStack.push({personId,previous:{...row}});row.excusal=classification.value||null;attendanceDirty=true;renderAttendanceSummary();setBusy(false);});host.append(classification);
 }else{const value=make("span","block text-xs text-slate-500",entry.excusal||"Excusal unknown");value.dataset.attendanceExcusal="true";host.append(value);}
}
function renderAttendanceRows(){
 const host=el("advisoryAttendanceGrid"),scroll=host.scrollLeft,scrollY=host.scrollTop;host.replaceChildren();renderAttendanceSummary();
 if(!monthData){el("advisoryAttendanceMatches").textContent="";renderSf2Preparation();return;}
 const dates=dailyView?(loadedAttendance?[loadedAttendance.date]:[]):dateList(monthData.month),available=new Set(monthData.dates),days=new Map(monthData.days.map(day=>[day.date,day]));
 const people=new Map((current?.students||[]).map(student=>[student.personId,student]));
 for(const day of monthData.days)for(const student of day.students)if(!people.has(student.personId))people.set(student.personId,student);
 for(const student of loadedAttendance?.students||[])people.set(student.personId,student);
 const q=el("advisoryAttendanceSearch").value.trim().toLocaleLowerCase(),rows=(dailyView?(loadedAttendance?.students||[]):[...people.values()]).filter(s=>!dailyView||!exceptionsOnly||expectedDraftRevision===undefined||["absent","late","excused"].includes(attendanceRows.get(s.personId)?.status)).filter(s=>!q||[s.name,s.studentNumber].some(v=>String(v||"").toLocaleLowerCase().includes(q))).sort((a,b)=>a.name.localeCompare(b.name));
 el("advisoryDailyView").setAttribute("aria-pressed",String(dailyView));el("advisoryMonthlyView").setAttribute("aria-pressed",String(!dailyView));
 if(dailyView&&!loadedAttendance){el("advisoryAttendanceMatches").textContent="";host.append(make("p","p-4 text-sm text-slate-600","Select a date to view its verified roster."));renderSf2Preparation();return;}
 const table=make("table","text-xs border-separate border-spacing-0 "+(dailyView?"w-full":"w-max min-w-full")),head=make("thead"),tr=make("tr");
 const sticky="sticky left-0 z-10 bg-white border-b border-r p-2 text-left min-w-[132px] max-w-[180px] break-words";
 tr.append(make("th",sticky+" top-0 !z-30","Student"));
 const headerClass="sticky top-0 z-20 border-b border-r text-center align-middle min-w-[46px]";
 for(const date of dates){
  const saved=days.get(date),active=loadedAttendance?.date===date,type=monthData.calendar?.[date]||(active?dayType:saved?.dayType),conflict=Boolean(monthData.calendar?.[date]&&saved?.dayType==="instruction"),th=make("th",headerClass+(active?" bg-amber-100":" bg-slate-50"));
  const button=make("button","block w-full min-h-[44px] px-1 font-bold disabled:opacity-50",date.slice(-2)+" "+new Date(date+"T00:00:00Z").toLocaleDateString("en",{weekday:"short",timeZone:"UTC"}).slice(0,2));
  button.type="button";button.dataset.locked=String(!available.has(date));button.disabled=busy||!available.has(date);
  button.setAttribute("aria-label",date+(saved?" saved":" not recorded")+(type&&type!=="instruction"?" "+type:""));button.setAttribute("aria-pressed",String(active));bindTap(button,()=>void chooseDate(date));
  th.append(button,make("span","block pb-1 text-[10px] font-normal",conflict?"!":type==="holiday"?"H":type==="suspension"?"S":active&&(attendanceDirty||expectedDraftRevision!==undefined)?"Draft":saved?"Saved":monthData.specialDays?.includes(date)?"School":monthData.expectations?.[date]==="not_expected"?"Off":available.has(date)?"·":"—"));tr.append(th);
 }
 if(!dailyView)for(const label of ["P","A","T","E","?"])tr.append(make("th",headerClass+" bg-slate-100",label));
 head.append(tr);table.append(head);
 const body=make("tbody"),savedMaps=new Map(monthData.days.map(day=>[day.date,new Map(day.students.map(s=>[s.personId,s]))]));
 for(const student of rows){
  const row=make("tr"),name=make("th",sticky,student.name);
  name.scope="row";if(editing&&loadedAttendance&&attendanceRows.has(student.personId)&&dayType==="instruction"&&!loadedAttendance.readOnly&&loadedAttendance.date<=schoolToday){
   const note=make("button","inline-flex ml-1 items-center justify-center min-w-[44px] min-h-[44px] text-slate-600",attendanceRows.get(student.personId).note?"●":"✎");
   note.type="button";note.setAttribute("aria-label","Attendance note for "+student.name);note.title=attendanceRows.get(student.personId).note?"Edit note":"Add note";bindTap(note,()=>editNote(student.personId));name.append(note);
  }
  renderExcusalControl(name,student.personId,student.name);
  row.append(name);
  for(const date of dates){
   const active=loadedAttendance?.date===date,saved=days.get(date),type=monthData.calendar?.[date]||(active?dayType:saved?.dayType),entry=active?attendanceRows.get(student.personId):savedMaps.get(date)?.get(student.personId);
   const editable=editing&&active&&entry&&!loadedAttendance.readOnly&&type==="instruction"&&date<=schoolToday;
   const value=monthData.calendar?.[date]&&saved?.dayType==="instruction"?"!":!available.has(date)||type==="holiday"||type==="suspension"?"—":!saved&&monthData.expectations?.[date]==="not_expected"&&!(active&&(editing||attendanceDirty||expectedDraftRevision!==undefined))?"—":active&&!attendanceRevision&&!editing&&!attendanceDirty&&expectedDraftRevision===undefined?"·":entry?({present:"",absent:"A",late:"T",excused:"E",unmarked:active&&!attendanceRevision?(date<=schoolToday&&!loadedAttendance.readOnly?"":"·"):"?"}[entry.status]??"?"):saved?"—":"·";
   const tone={A:"bg-rose-100 text-rose-800",T:"bg-amber-100 text-amber-900",E:"bg-blue-100 text-blue-800",H:"bg-slate-100 text-slate-600",S:"bg-slate-100 text-slate-600"}[value]||"";
   const td=make("td","border-b border-r text-center "+(active?" bg-amber-50":""));
   if(editable){
    const cell=make("button","w-full min-h-[44px] min-w-[44px] font-bold focus-visible:outline focus-visible:outline-2 "+tone,value);
    cell.type="button";cell.dataset.personId=student.personId;paintCell(cell,entry,student.name,date);bindTap(cell,()=>setCell(student.personId,cell));td.append(cell);
   }else td.append(make("span","flex min-h-[44px] items-center justify-center font-semibold "+tone,value));
   row.append(td);
  }
  const totals=monthlyTotals(monthData.days,student.personId,monthData.calendar);if(!dailyView)for(const key of ["present","absent","late","excused","unmarked"])row.append(make("td","border-b border-r text-center bg-slate-50 font-semibold",totals[key]));
  body.append(row);
 }
 table.append(body);host.append(table);if(!rows.length&&dailyView&&exceptionsOnly&&!q)host.append(make("p","p-4 text-sm font-semibold text-emerald-800","No attendance exceptions. Review the total and confirm, or show all learners."));host.scrollLeft=scroll;host.scrollTop=scrollY;
 el("advisoryAttendanceMatches").textContent="Showing "+rows.length+" of "+(dailyView?loadedAttendance.students.length:people.size)+" learners"+(dailyView?" on selected date.":", including saved historical roster members.");
 renderSf2Preparation();
}
async function loadMonth({discard=false,auto=false}={}){
 if(!current||busy)return;
 const month=el("advisoryAttendanceMonth").value;
 if(!discard&&!discardAllowed()){el("advisoryAttendanceMonth").value=monthData?.month||month;return;}
 clearDay();monthData=null;renderAttendanceRows();
 if(!month)return;
 const token=++epoch;setBusy(true);el("advisoryAttendanceStatus").textContent="Loading monthly attendance…";
 try{
  const result=await scopedAttendance("section_month",{sectionId:current.sectionId,yearId:current.yearId,month});
  if(token!==epoch)return;
  if(result.month!==month||result.sectionId!==current.sectionId||result.yearId!==current.yearId||!Array.isArray(result.days)||!Array.isArray(result.dates))throw Error("Monthly attendance scope changed.");
  schoolToday=result.today;monthData=result;
  if(auto&&!monthTouched&&schoolToday.slice(0,7)!==month){el("advisoryAttendanceMonth").value=schoolToday.slice(0,7);setBusy(false);await loadMonth({discard:true});return;}
  const date=result.dates.find(d=>d===selectedDate())||(result.dates.includes(schoolToday)?schoolToday:result.dates.find(d=>d<=schoolToday)||result.dates[0]||"");
  el("advisoryAttendanceDate").value=date;renderAttendanceRows();setBusy(false);
  if(date)await loadAttendance({discard:true});
  else el("advisoryAttendanceStatus").textContent="No dates in this month fall within the selected academic year.";
 }catch(error){if(token===epoch){clearDay();monthData=null;renderAttendanceRows();el("advisoryAttendanceStatus").textContent=error?.message||"Monthly attendance could not load.";setBusy(false);}}
}
async function chooseDate(date){
 if(busy||!monthData?.dates.includes(date)||date===loadedAttendance?.date)return;
 el("advisoryAttendanceDate").value=date;await loadAttendance();
}
async function loadAttendance({discard=false}={}){
 if(!current||busy||!monthData)return;
 if(!discard&&!discardAllowed()){el("advisoryAttendanceDate").value=loadedAttendance?.date||"";return;}
 const date=el("advisoryAttendanceDate").value;
 if(!monthData.dates.includes(date)){el("advisoryAttendanceDate").value=loadedAttendance?.date||"";el("advisoryAttendanceStatus").textContent="Choose a date within the displayed academic month.";return;}
 clearDay();renderAttendanceRows();
 const token=++epoch;setBusy(true);el("advisoryAttendanceStatus").textContent="Loading verified day…";
 try{
  const result=await scopedAttendance("section_day",{sectionId:current.sectionId,yearId:current.yearId,date});
  if(token!==epoch)return;
  if(!Array.isArray(result.students)||result.date!==date||result.sectionId!==current.sectionId||result.yearId!==current.yearId)throw Error("Attendance scope changed. Reload the day.");
  loadedAttendance={date,sectionId:result.sectionId,yearId:result.yearId,students:result.students,studentDraftPending:Boolean(result.studentDraftPending),draftPendingRevision:result.draftPendingRevision||0,calendarType:result.calendarType,readOnly:Boolean(result.rosterChanged||result.rosterUnavailable||result.calendarType)};
  attendanceRevision=Number(result.revision)||0;dayType=originalType=result.calendarType||result.dayType||"instruction";
  monthData.calendar??={};if(result.calendarType)monthData.calendar[date]=result.calendarType;else delete monthData.calendar[date];
  monthData.specialDays=(monthData.specialDays||[]).filter(d=>d!==date);if(result.specialInstruction)monthData.specialDays.push(date);
  monthData.expectations??={};monthData.expectations[date]=result.expectation||"unknown";
  attendanceRows=new Map(result.students.map(row=>[row.personId,{status:row.status||"unmarked",note:row.note||"",excusal:row.excusal??null}]));
  // Refresh the selected day's snapshot so the grid never displays an older revision.
  monthData.days=monthData.days.filter(d=>d.date!==date);
  if(attendanceRevision)monthData.days.push({date,revision:attendanceRevision,dayType:result.dayType||"instruction",students:result.students,rosterChanged:Boolean(result.rosterChanged||result.rosterUnavailable)});
  const draftLoaded=applySubmittedDraft(result.studentDraft);
  renderAttendanceRows();setBusy(false);
  el("advisoryAttendanceStatus").textContent=draftLoaded?"Student draft received. Review exceptions and confirm attendance, or edit if corrections are needed.":loadedAttendance.calendarType?"School-wide "+loadedAttendance.calendarType+" · declared by School Administration.":loadedAttendance.readOnly?"Read only: saved roster differs from current placement. Historical records are preserved.":date>schoolToday?"Future date: only a section holiday or suspension can be saved.":result.specialInstruction?"Special instructional day declared by School Administration. Mark attendance normally.":result.expectation==="not_expected"?"Not a scheduled school day. Verify any exceptional instruction before recording; saved attendance remains valid.":attendanceRevision?"Select exceptions to correct this saved day.":loadedAttendance.studentDraftPending?"Submitted draft cannot be applied to the verified roster. Mark attendance yourself; the draft remains in history.":"Mark exceptions or confirm all present for today. Past unsaved days are not reconstructed.";
  const index=dateList(monthData.month).indexOf(date),grid=el("advisoryAttendanceGrid");grid.scrollLeft=dailyView?0:Math.max(0,index*46-grid.clientWidth/2+132);
 }catch(error){if(token===epoch){clearDay();renderAttendanceRows();el("advisoryAttendanceStatus").textContent=error?.message||"Attendance could not load.";setBusy(false);}}
}
async function saveAttendance(){
 if(busy||!canSave())return;
 if(loadedAttendance.date!==el("advisoryAttendanceDate").value||loadedAttendance.sectionId!==current.sectionId||loadedAttendance.yearId!==current.yearId)return;
 const date=loadedAttendance.date,entries=loadedAttendance.students.map(student=>{
  const row=attendanceRows.get(student.personId)||{status:"unmarked",note:""};
  return {personId:student.personId,status:dayType!=="instruction"?"unmarked":row.status==="unmarked"?"present":row.status,note:dayType==="instruction"?row.note||"":"",...(dayType==="instruction"&&["absent","late"].includes(row.status)?{excusal:row.excusal??null}:{})};
 });
 const cautions=[];
 const superseding=!attendanceRevision&&loadedAttendance.studentDraftPending&&expectedDraftRevision===undefined;
 if(superseding)cautions.push("This replaces the pending student draft with your own official record. The draft remains in history.");
 if(!attendanceRevision&&dayType==="instruction"&&monthData.expectations?.[date]==="not_expected")cautions.push("This date is outside the recurring school schedule. Verify instruction actually took place.");
 if(date<schoolToday&&!attendanceRevision&&dayType==="instruction"&&expectedDraftRevision===undefined)cautions.push("This past day uses the current official roster; historical placement has not been reconstructed.");
 if(cautions.length&&!confirm(cautions.join("\n\n")+"\n\nContinue saving?"))return;
 setBusy(true);el("advisoryAttendanceStatus").textContent="Saving selected day…";
 try{
  const result=await scopedAttendance("save_section_day",{sectionId:current.sectionId,yearId:current.yearId,date,dayType,expectedRevision:attendanceRevision,entries,...(expectedDraftRevision===undefined?{}:{expectedDraftRevision}),...(superseding?{acknowledgedDraftRevision:loadedAttendance.draftPendingRevision}:{})});
  if(result.date!==date||result.sectionId!==current.sectionId||result.yearId!==current.yearId||result.dayType!==dayType)throw Error("Save response could not be verified.");
  expectedDraftRevision=undefined;exceptionsOnly=false;loadedAttendance.studentDraftPending=false;loadedAttendance.draftPendingRevision=0;attendanceRevision=Number(result.revision);attendanceDirty=false;originalType=dayType;editing=false;undoStack=[];
  const students=loadedAttendance.students.map(student=>({...student,...entries.find(e=>e.personId===student.personId)}));loadedAttendance.students=students;
  attendanceRows=new Map(students.map(row=>[row.personId,{status:row.status,note:row.note,excusal:row.excusal??null}]));
  monthData.days=monthData.days.filter(d=>d.date!==date);monthData.days.push({date,revision:attendanceRevision,dayType,students});
  renderAttendanceRows();setBusy(false);el("advisoryAttendanceStatus").textContent="Saved "+date+" · revision "+attendanceRevision+".";
 }catch(error){const code=String(error?.code||"").split("/").pop(),retryable=["unavailable","deadline-exceeded","internal","unknown","cancelled"].includes(code)||!code;loadedAttendance.readOnly=!retryable;renderAttendanceRows();setBusy(false);el("advisoryAttendanceStatus").textContent=retryable?"Save could not be confirmed. Your marks remain here; retry Save or reload if a newer revision exists.":(error?.message||"Save could not be confirmed.")+" Reload before retrying; local edits remain visible.";}
}
function filterOfficers(){const query=el("advisoryOfficerSearch").value.trim().toLocaleLowerCase();for(const row of el("advisoryOfficerRows").children){const hidden=Boolean(query&&!row.dataset.officerName?.includes(query));row.hidden=hidden;row.style.display=hidden?"none":"";}}
async function loadOfficers(){
 if(officerBusy||!current||!el("advisoryOfficerDialog").open)return;
 const scope={sectionId:current.sectionId,yearId:current.yearId},host=el("advisoryOfficerRows");
 officerBusy=true;host.replaceChildren();el("advisoryOfficerStatus").textContent="Loading eligible learners…";
 try{
  const result=await scopedAttendance("officer_list",scope);
  if(result.sectionId!==scope.sectionId||result.yearId!==scope.yearId||!Array.isArray(result.students))throw Error("Officer scope changed.");
  const url=new URL("student-attendance-officer.html",location.href);url.searchParams.set("schoolId",picker.scope.current.schoolId);
  el("advisoryOfficerLink").href=url.href;
  for(const student of [...result.students].sort((a,b)=>Number(b.enabled)-Number(a.enabled)||a.name.localeCompare(b.name))){
   const row=make("label","flex items-center justify-between gap-3 py-2 min-h-[44px] text-sm");row.dataset.officerName=student.name.toLocaleLowerCase();row.append(make("span","min-w-0 break-words",student.name));
   const box=make("input","!w-5 !h-5");box.type="checkbox";box.checked=student.enabled;
   box.addEventListener("change",async()=>{
    if(officerBusy)return;officerBusy=true;
    for(const input of host.querySelectorAll("input"))input.disabled=true;
    try{const response=await scopedAttendance("officer_set",{...scope,personId:student.personId,enabled:box.checked,expectedRevision:student.revision});if(response.personId!==student.personId||response.enabled!==box.checked||response.sectionId!==scope.sectionId||response.yearId!==scope.yearId)throw Error("Permission update could not be verified.");student.revision=response.revision;el("advisoryOfficerStatus").textContent="Attendance permission saved.";}
    catch(error){box.checked=!box.checked;el("advisoryOfficerStatus").textContent=error?.message||"Permission change failed. Reload.";}
    finally{officerBusy=false;for(const input of host.querySelectorAll("input"))input.disabled=false;}
   });
   row.append(box);host.append(row);
  }
  el("advisoryOfficerStatus").textContent=result.students.length?"Select learners once. Permissions save immediately.":"No eligible linked learners.";filterOfficers();
 }catch(error){el("advisoryOfficerStatus").textContent=error?.message||"Officer permissions unavailable.";}
 finally{officerBusy=false;}
}
function applySubmittedDraft(draft){
 if(!draft||!canEdit()||attendanceRevision||dayType!=="instruction"||loadedAttendance.date>schoolToday)return false;
 const {marks,revision}=draft;
 if(!Number.isInteger(revision)||revision<1||revision!==loadedAttendance.draftPendingRevision||!marks||Object.keys(marks).length!==attendanceRows.size||[...attendanceRows.keys()].some(id=>!Object.hasOwn(marks,id)||!["present","absent","late","excused"].includes(marks[id])))return false;
 for(const [id,row] of attendanceRows){row.status=marks[id];row.excusal=null;}
 loadedAttendance.draftMarks=marks;expectedDraftRevision=revision;editing=false;attendanceDirty=false;undoStack=[];dailyView=true;exceptionsOnly=true;
 return true;
}
function renderRoster(){
  const body=el("advisoryRoster"),empty=el("advisoryRosterEmpty"),query=el("advisoryStudentSearch").value.trim().toLocaleLowerCase();
  body.replaceChildren();if(!current){empty.hidden=true;return;}
  const rows=(current.students||[]).filter(row=>!query||[row.name,row.studentNumber].some(value=>String(value||"").toLocaleLowerCase().includes(query)));
  empty.hidden=rows.length>0;empty.textContent=current.rosterUnavailable?"Current roster requires directory reconciliation. Saved attendance remains available.":"No students match the current roster.";
  for(const row of rows){
    const tr=make("tr","border-b border-slate-100");
    const name=make("td","px-4 py-3 font-semibold",row.name||"Student");
    const number=make("td","px-4 py-3 text-slate-600",row.studentNumber||"—");
    const account=make("td","px-4 py-3");
    account.append(make("span","rounded-full px-2 py-1 text-xs font-bold "+(row.accountLinked?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-800"),row.accountLinked?"Linked":"Not linked"));
    const source=make("td","px-4 py-3 text-xs text-slate-500",row.registrationSource==="registration"?"Official registration":"Active class enrollment");
    tr.append(name,number,account,source);body.append(tr);
  }
}
function renderClasses(){
  const host=el("advisoryClasses");host.replaceChildren();if(!current)return;
  const classes=current.classes||[];
  if(!classes.length){host.append(make("p","rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500","No active class offerings are attached to this advisory section for the selected school year."));return;}
  const byTerm=new Map();
  for(const row of classes){const list=byTerm.get(row.termName)||[];list.push(row);byTerm.set(row.termName,list);}
  for(const [term,rows] of byTerm){
    const group=make("section","rounded-xl border border-slate-200 overflow-hidden");
    group.append(make("h3","px-3 py-2 bg-slate-50 text-xs font-extrabold uppercase text-slate-600",term||"Academic period"));
    const list=make("div","divide-y divide-slate-100");
    for(const row of rows){
      const item=make("div","p-3"),teachers=(row.teacherNames||[]);
      item.append(make("strong","block text-sm",row.subjectName||"Subject"),
        make("span","block text-xs mt-1 "+(teachers.length?"text-slate-500":"text-amber-800 font-bold"),teachers.length?teachers.join(", "):"No active subject teacher"));
      list.append(item);
    }
    group.append(list);host.append(group);
  }
}
function render(){
  current=sections.find(row=>row.advisoryId===select.value)||sections[0]||null;
  el("advisoryWorkspace").hidden=!current;
  classTv.setScope(current?.sectionId&&current?.yearId&&picker?.scope.current?.schoolId?
    {schoolId:picker.scope.current.schoolId,sectionId:current.sectionId,yearId:current.yearId}:null);
  if(!current){
    el("advisoryStudentCount").textContent="—";el("advisoryClassCount").textContent="—";
    el("advisoryUnstaffedCount").textContent="—";el("advisoryAccountCount").textContent="—";return;
  }
  const students=current.students||[],classes=current.classes||[];
  el("advisoryStudentCount").textContent=current.rosterUnavailable?"—":students.length.toLocaleString();
  el("advisoryClassCount").textContent=classes.length.toLocaleString();
  el("advisoryUnstaffedCount").textContent=classes.filter(row=>!(row.teacherNames||[]).length).length.toLocaleString();
  el("advisoryAccountCount").textContent=current.rosterUnavailable?"—":students.filter(row=>row.accountLinked).length.toLocaleString();
  el("advisoryRosterTitle").textContent=current.sectionName+" · "+current.yearName;
  renderRoster();renderClasses();
}
async function load(){
  if(!picker?.scope.current||busy)return;
  if(attendanceDirty&&!confirm("Discard unsaved attendance changes and refresh?"))return;
  clearDay();monthData=null;renderAttendanceRows();
  const turn=++epoch;setBusy(true);say("Loading advisory assignments…");
  try{
    const result=await scoped("my_advisory_sections");if(turn!==epoch)return;
    sections=result.sections||[];const prior=select.value;select.replaceChildren();
    if(!sections.length){
      current=null;render();select.add(new Option("No active advisory section",""));say("No active adviser / homeroom assignment is linked to this teacher account.");return;
    }
    for(const row of sections)select.add(new Option(sectionLabel(row),row.advisoryId));
    if(sections.some(row=>row.advisoryId===prior))select.value=prior;
    render();say("Advisory overview ready. Official roster placement is read-only here.");
    setBusy(false);await loadMonth({discard:true,auto:true});
  }catch(error){sections=[];current=null;select.replaceChildren(new Option("Advisory unavailable",""));render();say(error?.message||"Advisory overview could not load.",true);}
  finally{setBusy(false);}
}
select.addEventListener("change",async()=>{
 if(!discardAllowed()){select.value=current?.advisoryId||"";return;}
 render();clearDay();monthData=null;renderAttendanceRows();
 if(current)await loadMonth({discard:true});
});
el("advisoryStudentSearch").addEventListener("input",renderRoster);
el("advisoryRefresh").addEventListener("click",()=>void load());
el("advisoryAttendanceMonth").value=localDate().slice(0,7);
el("advisoryAttendanceMonth").addEventListener("change",()=>{monthTouched=true;void loadMonth();});
el("advisoryAttendanceLoad").addEventListener("click",()=>{if(monthData?.month===el("advisoryAttendanceMonth").value&&loadedAttendance)void loadAttendance();else void loadMonth();});
el("advisoryAttendanceDate").addEventListener("change",()=>void loadAttendance());
el("advisoryAttendancePrevious").addEventListener("click",()=>navigateMonth(-1));
el("advisoryAttendanceToday").addEventListener("click",()=>navigateMonth(0));
el("advisoryAttendanceNext").addEventListener("click",()=>navigateMonth(1));
el("advisoryAttendanceSearch").addEventListener("input",applyAttendanceFilter);
el("advisoryHoliday").addEventListener("change",()=>{if(el("advisoryHoliday").checked)el("advisorySuspension").checked=false;updateDayType();});
el("advisorySuspension").addEventListener("change",()=>{if(el("advisorySuspension").checked)el("advisoryHoliday").checked=false;updateDayType();});
el("advisoryNoteApply").addEventListener("click",()=>{const row=attendanceRows.get(notePerson);if(row&&editing&&canEdit()){undoStack.push({personId:notePerson,previous:{...row}});row.note=el("advisoryNoteValue").value;attendanceDirty=true;renderAttendanceRows();setBusy(false);}});
el("advisoryEditMode").addEventListener("click",()=>{if(busy||!canEdit())return;editing=!editing;if(editing&&expectedDraftRevision!==undefined)exceptionsOnly=false;renderAttendanceRows();setBusy(false);});
el("advisoryUndo").addEventListener("click",undoEdit);
el("advisoryExport").addEventListener("click",exportMonth);
el("advisoryMonthlyView").addEventListener("click",()=>{dailyView=false;renderAttendanceRows();setBusy(false);});
el("advisoryDailyView").addEventListener("click",()=>{dailyView=true;renderAttendanceRows();el("advisoryAttendanceGrid").scrollLeft=0;setBusy(false);});
el("advisoryDaySettings").addEventListener("click",()=>el("advisoryDayDialog").showModal());
el("advisoryDayClose").addEventListener("click",()=>el("advisoryDayDialog").close());
el("advisoryOfficers").addEventListener("click",()=>{el("advisoryOfficerSearch").value="";el("advisoryOfficerDialog").showModal();void loadOfficers();});
el("advisoryOfficerSearch").addEventListener("input",filterOfficers);
el("advisoryOfficerClose").addEventListener("click",()=>{if(!officerBusy)el("advisoryOfficerDialog").close();});
el("advisoryOfficerDialog").addEventListener("cancel",event=>{if(officerBusy)event.preventDefault();});
el("advisoryDraftFilter").addEventListener("click",()=>{exceptionsOnly=!exceptionsOnly;renderAttendanceRows();setBusy(false);});
el("advisoryExportMenu").addEventListener("click",()=>el("advisoryExportDialog").showModal());
el("advisoryExportClose").addEventListener("click",()=>el("advisoryExportDialog").close());
el("advisoryPrint").addEventListener("click",()=>{el("advisoryExportDialog").close();printMonth();});
el("advisorySf2Preview").addEventListener("click",()=>{el("advisoryExportDialog").close();openSf2Preview();});
el("advisorySf2Close").addEventListener("click",()=>el("advisorySf2Dialog").close());
el("advisorySf2Dialog").addEventListener("close",()=>el("advisorySf2PreviewRows").replaceChildren());
el("advisorySf2Excel").addEventListener("click",exportSf2Draft);
el("advisorySf2Print").addEventListener("click",printSf2Draft);
el("advisoryReports").addEventListener("click",()=>{el("advisoryExportDialog").close();void openReports();});
el("advisoryReportClose").addEventListener("click",()=>{if(!reportBusy)el("advisoryReportDialog").close();});
el("advisoryReportDialog").addEventListener("cancel",event=>{if(reportBusy)event.preventDefault();});
el("advisoryReportDialog").addEventListener("close",clearReport);
el("advisoryReportPeriod").addEventListener("change",()=>void loadPeriodReport());
el("advisoryReportLoad").addEventListener("click",()=>void loadPeriodReport());
el("advisoryReportExport").addEventListener("click",exportPeriodReport);
el("advisoryReportPrint").addEventListener("click",printPeriodReport);
el("advisoryReportHistoryClose").addEventListener("click",()=>{el("advisoryReportHistory").hidden=true;el("advisoryReportHistoryRows").replaceChildren();});
el("advisoryAttendanceSave").addEventListener("click",()=>void saveAttendance());
window.addEventListener("beforeunload",event=>{if(attendanceDirty){event.preventDefault();event.returnValue="";}});
 document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&loadedAttendance?.date===schoolToday&&!busy&&!editing&&!attendanceDirty&&!reportBusy&&!officerBusy&&!document.querySelector("dialog[open]"))void loadAttendance({discard:true});});


picker=createTenantSchoolPicker({
 host:el("advisorySchoolSwitcher"),status:null,
 onBeforeChange:async()=>{
  if(busy||reportBusy||officerBusy||classTv.isBusy()||tvDialog.open||(el("advisoryReportDialog").open||el("advisorySf2Dialog").open||el("advisoryExportDialog").open||el("advisoryDayDialog").open||el("advisoryOfficerDialog").open))throw Error("Finish the current advisory operation before switching schools.");
  if(attendanceDirty)throw Error("Save or discard unsaved advisory attendance before switching schools.");
  ++epoch;sections=[];current=null;clearDay();monthData=null;schoolToday=null;monthTouched=false;el("advisoryAttendanceMonth").value=localDate().slice(0,7);select.replaceChildren();render();renderAttendanceRows();
},
 onReady:scope=>{if(scope.current?.roles.includes("teacher"))void load();else say("Teacher access is required.",true);}
});
await auth.authStateReady();
try{
 const state=await picker.load();
 if(!auth.currentUser)say("Sign in with a verified teacher account.",true);
 else if(state?.state==="choose_school")say("Choose the school whose advisory section you want to view.");
}catch(error){say(error?.message||"Verified school access is unavailable.",true);}
