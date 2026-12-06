import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";

const el=id=>document.getElementById(id);
const functions=getFunctions(app,"asia-southeast1");
const api=httpsCallable(functions,"schoolAcademics");
const attendanceApi=httpsCallable(functions,"schoolAttendance");
const select=el("advisorySection"),status=el("advisoryStatus");
let picker=null,sections=[],current=null,busy=false,epoch=0,attendanceRevision=0,attendanceDirty=false,attendanceRows=new Map(),loadedAttendance=null;

function make(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;}
function say(message,error=false){status.textContent=message;status.className="text-sm mt-3 "+(error?"text-rose-700":"text-slate-600");}
function setBusy(value){
 busy=value;select.disabled=value||!sections.length;el("advisoryRefresh").disabled=value;
 for(const id of ["advisoryAttendanceDate","advisoryAttendanceLoad","advisoryAttendancePrevious","advisoryAttendanceToday","advisoryAttendanceNext","advisoryAttendanceAllPresent","advisoryAttendanceClear","advisoryAttendanceSave"])
  el(id).disabled=value||(["advisoryAttendanceAllPresent","advisoryAttendanceClear","advisoryAttendanceSave"].includes(id)&&(!loadedAttendance||loadedAttendance.readOnly||!loadedAttendance.students.length||loadedAttendance.date!==el("advisoryAttendanceDate").value))||(id==="advisoryAttendanceSave"&&!attendanceDirty)||(id==="advisoryAttendanceAllPresent"&&!attendanceCounts().unmarked)||(id==="advisoryAttendanceClear"&&attendanceCounts().unmarked===attendanceRows.size);
 for(const control of el("advisoryAttendanceRows").querySelectorAll("input,select"))control.disabled=value||!loadedAttendance||loadedAttendance.readOnly;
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
function navigateAttendanceDate(offset){
 if(busy||!current)return;
 const input=el("advisoryAttendanceDate");
 const date=new Date((input.value||localDate())+"T00:00:00Z");
 if(offset===0)input.value=localDate();
 else if(Number.isFinite(date.getTime())){date.setUTCDate(date.getUTCDate()+offset);input.value=date.toISOString().slice(0,10);}
 else return;
 if(input.value!==loadedAttendance?.date)void loadAttendance();
}
function applyAttendanceFilter(){
 const query=el("advisoryAttendanceSearch").value.trim().toLocaleLowerCase(),filter=el("advisoryAttendanceFilter").value;
 let visible=0;
 for(const node of el("advisoryAttendanceRows").querySelectorAll("[data-person-id]")){
  const state=attendanceRows.get(node.dataset.personId);
  const show=(!query||node.dataset.search.includes(query))&&(filter==="all"||state?.status===filter);
  node.hidden=!show;node.style.display=show?"":"none";if(show)visible++;
 }
 const total=loadedAttendance?.students.length||0;
 el("advisoryAttendanceMatches").textContent=loadedAttendance?(visible===0&&total?"No students match the current filters.":`Showing ${visible} of ${total} students`):"";
}
function resetAttendanceFilter(){
 el("advisoryAttendanceSearch").value="";el("advisoryAttendanceFilter").value="all";
}
function attendanceCounts(){
 const counts={unmarked:0,present:0,late:0,absent:0,excused:0};
 for(const row of attendanceRows.values())counts[row.status in counts?row.status:"unmarked"]++;
 return counts;
}
function markAttendanceDirty(){
 if(!loadedAttendance||loadedAttendance.readOnly)return;
 attendanceDirty=true;setBusy(busy);
 renderAttendanceSummary();
}
function renderAttendanceSummary(){
 const host=el("advisoryAttendanceSummary");host.replaceChildren();
 const counts=attendanceCounts(),tones={
  present:"bg-emerald-50 border-emerald-200 text-emerald-800",
  late:"bg-amber-50 border-amber-200 text-amber-800",
  absent:"bg-rose-50 border-rose-200 text-rose-800",
  excused:"bg-blue-50 border-blue-200 text-blue-800",
  unmarked:"bg-slate-50 border-slate-200 text-slate-700"
 };
 if(!loadedAttendance){host.append(make("span","text-sm text-slate-500","Attendance not loaded."));el("advisoryAttendanceProgress").textContent="";applyAttendanceFilter();return;}
 for(const key of ["present","late","absent","excused","unmarked"])
  host.append(make("span","rounded-full border px-2.5 py-1 text-xs font-bold "+tones[key],attendanceLabels[key]+" "+counts[key]));
 const total=loadedAttendance.students.length,marked=total-counts.unmarked;
 el("advisoryAttendanceProgress").textContent=total?`${marked} of ${total} marked · ${attendanceDirty?"Unsaved changes":attendanceRevision?"Saved revision "+attendanceRevision:"Not yet saved"}${loadedAttendance.readOnly?" · Read only":""}`:"No attendance roster available.";
 applyAttendanceFilter();
}
function renderAttendanceRows(){
 const host=el("advisoryAttendanceRows");host.replaceChildren();
 if(!current){renderAttendanceSummary();return;}
 const students=loadedAttendance?.students||[];
 if(!loadedAttendance){host.append(make("p","text-sm text-slate-500","Load a date to mark attendance."));renderAttendanceSummary();return;}
 if(!students.length){host.append(make("p","rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500","No official students are available for attendance."));renderAttendanceSummary();return;}
 for(const student of students){
  const state=attendanceRows.get(student.personId)||{status:"unmarked",note:""};
  attendanceRows.set(student.personId,state);
  const row=make("div","grid md:grid-cols-[minmax(0,1fr)_150px_minmax(0,1fr)] gap-2 items-center border-b border-slate-200 py-2");
  row.dataset.personId=student.personId;row.dataset.search=[student.name,student.studentNumber].filter(Boolean).join(" ").toLocaleLowerCase();
  const identity=make("div","min-w-0");identity.append(make("strong","block text-sm",student.name),make("span","block text-xs text-slate-500 mt-1",student.studentNumber||"No student number"));
  const statusSelect=make("select","min-w-0 w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-base");
  for(const key of ["unmarked","present","late","absent","excused"])statusSelect.add(new Option(attendanceLabels[key],key));
  statusSelect.value=state.status;statusSelect.disabled=busy;statusSelect.setAttribute("aria-label","Attendance for "+student.name);
  statusSelect.addEventListener("change",()=>{state.status=statusSelect.value;markAttendanceDirty();});
  const note=make("input","min-w-0 w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-base");note.type="text";note.maxLength=240;note.placeholder="Optional note";note.value=state.note||"";note.disabled=busy;note.setAttribute("aria-label","Attendance note for "+student.name);
  note.addEventListener("input",()=>{state.note=note.value;markAttendanceDirty();});
  row.append(identity,statusSelect,note);host.append(row);
 }
 renderAttendanceSummary();
}
async function loadAttendance({discard=false}={}){
 if(!current||busy)return;
 if(attendanceDirty&&!discard&&!confirm("Discard unsaved attendance changes and load this day?")){
  el("advisoryAttendanceDate").value=loadedAttendance?.date||"";setBusy(false);return;
 }
 const date=el("advisoryAttendanceDate").value;
 loadedAttendance=null;attendanceRows=new Map();attendanceRevision=0;attendanceDirty=false;resetAttendanceFilter();renderAttendanceRows();setBusy(false);
 if(!date){el("advisoryAttendanceStatus").textContent="Choose an attendance date.";return;}
 const token=++epoch;setBusy(true);el("advisoryAttendanceStatus").textContent="Loading official attendance…";
 try{
  const result=await scopedAttendance("section_day",{sectionId:current.sectionId,yearId:current.yearId,date});
  if(token!==epoch)return;
  if(!Array.isArray(result.students)||result.date!==date||result.sectionId!==current.sectionId||result.yearId!==current.yearId)throw Error("Attendance scope changed. Reload the day.");
  loadedAttendance={date,sectionId:result.sectionId,yearId:result.yearId,students:result.students||[],readOnly:Boolean(result.rosterChanged)};
  attendanceRevision=Number(result.revision)||0;attendanceRows=new Map((result.students||[]).map(row=>[
   row.personId,{status:row.status||"unmarked",note:row.note||""}
  ]));attendanceDirty=false;renderAttendanceRows();setBusy(false);
  el("advisoryAttendanceSave").disabled=true;
  el("advisoryAttendanceStatus").textContent=loadedAttendance.readOnly?"Read only: the saved roster differs from current placement. Historical attendance is preserved. Contact School Administration.":attendanceRevision?
   "Loaded saved attendance revision "+attendanceRevision+".":"No saved attendance for this date. The roster is based on current active placement, not reconstructed historical enrollment. Verify the students before saving.";
 }catch(error){if(token===epoch){loadedAttendance=null;attendanceRevision=0;attendanceRows=new Map();attendanceDirty=false;renderAttendanceRows();el("advisoryAttendanceStatus").textContent=error?.message||"Attendance could not load.";setBusy(false);}}
}
async function saveAttendance(){
 if(!current||busy||!attendanceDirty||!loadedAttendance||loadedAttendance.readOnly)return;
 if(loadedAttendance.date!==el("advisoryAttendanceDate").value||loadedAttendance.sectionId!==current.sectionId||loadedAttendance.yearId!==current.yearId)return;
 const date=loadedAttendance.date,entries=loadedAttendance.students.map(student=>{
  const row=attendanceRows.get(student.personId)||{status:"unmarked",note:""};
  return {personId:student.personId,status:row.status,note:row.note||""};
 });
 setBusy(true);el("advisoryAttendanceStatus").textContent="Saving revisioned advisory attendance…";
 try{
  const result=await scopedAttendance("save_section_day",{sectionId:current.sectionId,yearId:current.yearId,date,expectedRevision:attendanceRevision,entries});
  attendanceRevision=Number(result.revision)||attendanceRevision+1;attendanceDirty=false;setBusy(false);el("advisoryAttendanceSave").disabled=true;
  el("advisoryAttendanceStatus").textContent="Attendance saved · revision "+attendanceRevision+".";
  renderAttendanceSummary();
 }catch(error){if(loadedAttendance)loadedAttendance.readOnly=true;setBusy(false);renderAttendanceSummary();el("advisoryAttendanceStatus").textContent=(error?.message||"Attendance save could not be confirmed.")+" Reload this day before retrying. Your unsaved entries remain visible until you discard them.";}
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
  loadedAttendance=null;attendanceDirty=false;attendanceRows=new Map();attendanceRevision=0;renderAttendanceRows();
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
    setBusy(false);await loadAttendance({discard:true});
  }catch(error){sections=[];current=null;select.replaceChildren(new Option("Advisory unavailable",""));render();say(error?.message||"Advisory overview could not load.",true);}
  finally{setBusy(false);}
}
select.addEventListener("change",async()=>{
  if(attendanceDirty&&!confirm("Discard unsaved attendance changes and switch advisory sections?")){
    select.value=current?.advisoryId||"";return;
  }
  render();loadedAttendance=null;attendanceRevision=0;attendanceRows=new Map();attendanceDirty=false;renderAttendanceRows();
  if(!current)return;
  say("Showing "+sectionLabel(current)+".");await loadAttendance({discard:true});
});
el("advisoryStudentSearch").addEventListener("input",renderRoster);
el("advisoryRefresh").addEventListener("click",()=>void load());
el("advisoryAttendanceDate").value=localDate();
el("advisoryAttendanceLoad").addEventListener("click",()=>void loadAttendance());
el("advisoryAttendanceDate").addEventListener("change",()=>void loadAttendance());
el("advisoryAttendancePrevious").addEventListener("click",()=>navigateAttendanceDate(-1));
el("advisoryAttendanceToday").addEventListener("click",()=>navigateAttendanceDate(0));
el("advisoryAttendanceNext").addEventListener("click",()=>navigateAttendanceDate(1));
el("advisoryAttendanceSearch").addEventListener("input",applyAttendanceFilter);
el("advisoryAttendanceFilter").addEventListener("change",applyAttendanceFilter);
el("advisoryAttendanceAllPresent").addEventListener("click",()=>{
 if(!current||busy||!loadedAttendance||loadedAttendance.readOnly)return;
 for(const student of loadedAttendance.students){const row=attendanceRows.get(student.personId)||{status:"unmarked",note:""};if(row.status==="unmarked")row.status="present";attendanceRows.set(student.personId,row);}
 markAttendanceDirty();renderAttendanceRows();el("advisoryAttendanceStatus").textContent="Remaining unmarked students marked present. Existing marks and notes are unchanged. Save to commit.";
});
el("advisoryAttendanceClear").addEventListener("click",()=>{
 if(!current||busy||!loadedAttendance||loadedAttendance.readOnly)return;
 for(const student of loadedAttendance.students){const row=attendanceRows.get(student.personId)||{status:"unmarked",note:""};row.status="unmarked";attendanceRows.set(student.personId,row);}
 markAttendanceDirty();renderAttendanceRows();el("advisoryAttendanceStatus").textContent="Attendance marks reset locally. Notes are retained. Save to commit this revision.";
});
el("advisoryAttendanceSave").addEventListener("click",()=>void saveAttendance());
window.addEventListener("beforeunload",event=>{if(attendanceDirty){event.preventDefault();event.returnValue="";}});


picker=createTenantSchoolPicker({
 host:el("advisorySchoolSwitcher"),status:null,
 onBeforeChange:async()=>{
  if(busy)throw Error("Finish the current advisory operation before switching schools.");
  if(attendanceDirty)throw Error("Save or discard unsaved advisory attendance before switching schools.");
  ++epoch;sections=[];current=null;loadedAttendance=null;attendanceRows=new Map();attendanceRevision=0;select.replaceChildren();render();renderAttendanceRows();
},
 onReady:scope=>{if(scope.current?.roles.includes("teacher"))void load();else say("Teacher access is required.",true);}
});
await auth.authStateReady();
try{
 const state=await picker.load();
 if(!auth.currentUser)say("Sign in with a verified teacher account.",true);
 else if(state?.state==="choose_school")say("Choose the school whose advisory section you want to view.");
}catch(error){say(error?.message||"Verified school access is unavailable.",true);}
