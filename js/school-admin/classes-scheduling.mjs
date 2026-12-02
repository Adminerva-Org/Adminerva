import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.1";

const el=id=>document.getElementById(id);
const functions=getFunctions(app,"asia-southeast1");
const api=httpsCallable(functions,"schoolAcademics");
const scheduleApi=httpsCallable(functions,"schoolSchedules");
const enrollmentApi=httpsCallable(functions,"schoolEnrollment");
const params=new URLSearchParams(location.search);
let picker=null,busy=false,epoch=0,view=["classes","teachers","sections","schedule"].includes(params.get("view"))?params.get("view"):"classes";
let model={teachers:[],offerings:[],advisories:[],sectionCatalog:null,schedules:new Map()},selectedId=String(params.get("offeringId")||""),roster=null;
let detailTab=["team","schedule","roster"].includes(params.get("panel"))?params.get("panel"):"team";
let focusedTeacherUid=view==="teachers"?String(params.get("teacherUid")||""):"";
function adminLink(route){const url=new URL(route,location.href);if(picker?.scope.current?.schoolId)url.searchParams.set("schoolId",picker.scope.current.schoolId);return url.pathname.split("/").pop()+url.search+url.hash;}
function personRoute(personId,move=false){return adminLink("people-access.html?kind=student&personId="+encodeURIComponent(personId)+(move?"&action=move":"")+"#people");}
let scheduleDraft=[],scheduleRevision=0,scheduleDirty=false,studentSearchResults=[];

function platformMode(){
  try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?"assist":undefined;}catch{return undefined;}
}
function say(message,error=false){
  const node=el("csStatus");node.textContent=message;node.className="text-sm "+(error?"text-rose-700":"text-slate-600");
}
function make(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=String(text);return node;}
function teacherMap(){return new Map((model.teachers||[]).map(row=>[row.uid,row]));}
function classLabel(item){return [item.subjectName,item.sectionName].filter(Boolean).join(" · ")||item.offeringId;}
function classMeta(item){return [item.termName,item.yearName,item.programName].filter(Boolean).join(" · ");}
const dayNames={mon:"Monday",tue:"Tuesday",wed:"Wednesday",thu:"Thursday",fri:"Friday",sat:"Saturday"};
function minutes(value){const match=/^([0-9]{2}):([0-9]{2})$/.exec(String(value||""));return match?Number(match[1])*60+Number(match[2]):null;}
function scheduleFor(item){return item?model.schedules.get(item.offeringId)||null:null;}
function scheduleMinutes(item){
  return (scheduleFor(item)?.meetings||[]).reduce((sum,row)=>{
    const start=minutes(row.startTime),end=minutes(row.endTime);return sum+(start!==null&&end!==null&&end>start?end-start:0);
  },0);
}
function meetingText(row){return [dayNames[row.day]||row.day,row.startTime+"–"+row.endTime,row.room||""].filter(Boolean).join(" · ");}
function selected(){return (model.offerings||[]).find(row=>row.offeringId===selectedId)||null;}
function currentAdviser(item=selected()){
  if(!item)return null;
  return (model.advisories||[]).find(row=>row.status==="active"&&row.sectionId===item.sectionId&&row.yearId===item.yearId)||null;
}
function enrollmentRoute(){
  const school=picker?.scope?.current;
  return adminLink(school?.enrollmentMode==="canonical"?"school-enrollment.html":"people-access.html?kind=student#people");
}
async function scoped(action,details={}){
  if(!picker?.scope.current)throw Error("Choose a verified school first.");
  const lease=picker.scope.lease(),mode=platformMode();
  const response=await api({schoolId:lease.schoolId,action,...details,...(mode?{platformMode:mode}:{})});
  picker.scope.assertLease(lease);return response.data;
}
async function scopedSchedule(action,details={}){
  if(!picker?.scope.current)throw Error("Choose a verified school first.");
  const lease=picker.scope.lease(),mode=platformMode();
  const response=await scheduleApi({schoolId:lease.schoolId,action,...details,...(mode?{platformMode:mode}:{})});
  picker.scope.assertLease(lease);return response.data;
}
function setBusy(value){
  busy=value;
  for(const node of document.querySelectorAll("button,select,input,textarea"))if(node.id!=="csSearch")node.disabled=value;
}
function filterOptions(field){
  const idField=field==="yearName"?"yearId":"termId",catalog=field==="yearName"?model.sectionCatalog?.years:model.sectionCatalog?.terms;
  const year=field==="termName"?el("csYearFilter").value:"";
  const options=new Map((catalog||[]).filter(row=>!year||row.yearId===year).map(row=>[row.id,row.name]));
  for(const row of model.offerings||[])if((!year||row.yearId===year)&&row[idField]&&!options.has(row[idField]))options.set(row[idField],row[field]||row[idField]);
  return [...options].sort((a,b)=>String(a[1]).localeCompare(String(b[1]))||a[0].localeCompare(b[0]));
}
function fillFilters(){
  const pairs=[["csYearFilter","yearName"],["csTermFilter","termName"]];
  for(const [id,field] of pairs){
    const node=el(id),current=node.value,first=node.options[0]?.textContent||"All";
    node.replaceChildren(new Option(first,""));
    for(const [id,label] of filterOptions(field))node.add(new Option(label,id));
    if([...node.options].some(option=>option.value===current))node.value=current;
  }
}
function filterOfferings(){
  const search=el("csSearch").value.trim().toLowerCase(),year=el("csYearFilter").value,term=el("csTermFilter").value,teachers=teacherMap();
  return (model.offerings||[]).filter(row=>{
    if(year&&row.yearId!==year)return false;if(term&&row.termId!==term)return false;
    if(!search)return true;
    const staff=(row.teacherUids||[]).map(uid=>teachers.get(uid)?.name||uid).join(" ");
    return [row.subjectName,row.sectionName,row.termName,row.yearName,row.programName,staff].some(value=>String(value||"").toLowerCase().includes(search));
  });
}
function renderSummary(){
  const classes=model.offerings||[];
  el("csClassCount").textContent=classes.length.toLocaleString();
  el("csUnstaffedCount").textContent=classes.filter(row=>!(row.teacherUids||[]).length).length.toLocaleString();
  el("csTeacherCount").textContent=(model.teachers||[]).length.toLocaleString();
  el("csScheduledCount").textContent=classes.filter(row=>(scheduleFor(row)?.meetings||[]).length).length.toLocaleString();
}
function setView(next,{replace=false}={}){
  if(view!==next)el("csAttentionOnly").checked=false;
  view=next;
  el("csPopulationLoad").hidden=view!=="sections";
  if(view!=="teachers")focusedTeacherUid="";
  for(const button of document.querySelectorAll("[data-cs-view]")){
    const active=button.dataset.csView===view;
    button.className="cs-view rounded-lg px-4 py-2.5 text-sm font-"+(active?"extrabold bg-blue-600 text-white":"bold border border-slate-300 bg-white text-slate-800");
    button.setAttribute("aria-selected",String(active));
  }
  const copy={
    classes:["Class offerings","Classes","Each row is one subject taught to one section in one academic period."],
    teachers:["Derived workload","Teachers","Teacher load is calculated from active class assignments. It is not maintained as a separate record."],
    sections:["Section coverage","Sections","See every class attached to a section and which teachers currently cover it."],
    schedule:["Official timetable","Schedule","School-owned meeting times and rooms for each class offering. Conflicts are rejected before saving."]
  }[view];
  el("csViewEyebrow").textContent=copy[0];el("csViewTitle").textContent=copy[1];el("csViewHelp").textContent=copy[2];
  const url=new URL(location.href);if(view==="classes")url.searchParams.delete("view");else url.searchParams.set("view",view);
  if(focusedTeacherUid)url.searchParams.set("teacherUid",focusedTeacherUid);else url.searchParams.delete("teacherUid");
  history[replace?"replaceState":"pushState"]({},"",url);renderList();
}
function setDetailTab(next,{replace=false}={}){
  if(!["team","schedule","roster"].includes(next))next="team";
  detailTab=next;
  for(const node of document.querySelectorAll("[data-cs-detail-tab]")){
    const active=node.dataset.csDetailTab===detailTab;
    node.setAttribute("aria-selected",String(active));
    node.className="rounded-lg px-3 py-2 text-sm whitespace-nowrap "+(active?
      "bg-slate-900 text-white font-extrabold":"border border-slate-300 bg-white text-slate-800 font-bold");
  }
  for(const panel of document.querySelectorAll("[data-cs-detail-panel]"))
    panel.hidden=panel.dataset.csDetailPanel!==detailTab;
  const url=new URL(location.href);
  if(detailTab==="team")url.searchParams.delete("panel");else url.searchParams.set("panel",detailTab);
  history[replace?"replaceState":"pushState"]({},"",url);
}
function button(text,handler,cls="border border-slate-300 bg-white text-slate-800"){
  const node=make("button","rounded-lg px-3 py-2 text-xs font-bold "+cls,text);node.type="button";node.addEventListener("click",handler);return node;
}
function empty(message){return make("div","rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600",message);}
let reasonResolver=null;
function closeReasonDialog(value=null){
  const resolver=reasonResolver;reasonResolver=null;
  const dialog=el("csReasonDialog");if(dialog?.open)dialog.close();
  if(resolver)resolver(value);
}
function askReason({title,help,defaultValue=""}){
  if(reasonResolver)closeReasonDialog(null);
  const dialog=el("csReasonDialog"),value=el("csReasonValue");
  el("csReasonTitle").textContent=title;el("csReasonHelp").textContent=help;
  el("csReasonStatus").textContent="At least 12 characters. The reason is retained in the school audit trail.";
  value.value=defaultValue;
  return new Promise(resolve=>{
    reasonResolver=resolve;dialog.showModal();requestAnimationFrame(()=>{value.focus();value.select();});
  });
}
function renderClasses(rows){
  const host=el("csList");host.replaceChildren();if(!rows.length){host.append(empty("No classes match these filters."));return;}
  const teachers=teacherMap(),cards=make("div","grid gap-3 md:hidden"),
    wrap=make("div","hidden md:block overflow-x-auto"),table=make("table","w-full text-sm"),
    thead=make("thead","bg-slate-50 text-left text-xs uppercase text-slate-500"),tr=make("tr");
  for(const label of ["Class","Period","Teacher(s)","Roster","Schedule","Status",""])tr.append(make("th","px-3 py-3 font-extrabold",label));
  thead.append(tr);table.append(thead);
  const body=make("tbody","divide-y divide-slate-200");
  for(const row of rows){
    const names=(row.teacherUids||[]).map(uid=>{
      const name=teachers.get(uid)?.name||("Teacher "+uid.slice(0,8));
      return name+(uid===row.primaryTeacherUid?" (Primary)":" (Co-teacher)");
    });
    const rosterLabels={section:"Official section",selective:"Selective",legacy:"Legacy / review"},
      rosterLabel=rosterLabels[row.rosterMode]||"Legacy / review",meetings=scheduleFor(row)?.meetings||[],
      statusText=row.invalidGrantCount?row.invalidGrantCount+" assignment issue"+(row.invalidGrantCount===1?"":"s"):
        row.primaryNeedsReview?"Primary teacher needs review":"Ready";
    const r=make("tr","align-top hover:bg-slate-50");
    const title=make("td","px-3 py-3");title.append(make("strong","block text-slate-900",classLabel(row)),make("span","block text-xs text-slate-500 mt-1",row.programName||""));
    const period=make("td","px-3 py-3 text-slate-600",[row.termName,row.yearName].filter(Boolean).join(" · "));
    const staff=make("td","px-3 py-3",names.length?names.join(", "):"Unassigned");if(!names.length)staff.className+=" font-bold text-amber-700";
    const roster=make("td","px-3 py-3 font-bold",rosterLabel);
    roster.className+=" "+(row.rosterMode==="section"?"text-emerald-700":row.rosterMode==="selective"?"text-blue-700":"text-amber-700");
    const schedule=make("td","px-3 py-3",meetings.length?meetings.length+" meeting"+(meetings.length===1?"":"s"):"Unscheduled");
    schedule.className+=" "+(meetings.length?"text-violet-700 font-bold":"text-slate-500");
    const status=make("td","px-3 py-3",statusText);
    status.className+=" "+(row.invalidGrantCount?"text-rose-700 font-bold":row.primaryNeedsReview?"text-amber-700 font-bold":"text-emerald-700");
    const action=make("td","px-3 py-3 text-right");action.append(button("Manage",()=>void openClass(row.offeringId),"bg-blue-700 text-white"));
    r.append(title,period,staff,roster,schedule,status,action);body.append(r);

    const card=make("article","rounded-xl border border-slate-200 bg-white p-4");
    card.append(make("h3","font-extrabold text-slate-900",classLabel(row)),make("p","text-xs text-slate-500 mt-1",classMeta(row)));
    const facts=make("dl","grid grid-cols-2 gap-x-3 gap-y-2 mt-3 text-xs");
    for(const [label,value,tone] of [
      ["Teachers",names.length?names.join(", "):"Unassigned",names.length?"text-slate-700":"text-amber-700 font-bold"],
      ["Roster",rosterLabel,row.rosterMode==="legacy"?"text-amber-700 font-bold":"text-slate-700"],
      ["Schedule",meetings.length?meetings.length+" meeting"+(meetings.length===1?"":"s"):"Unscheduled",meetings.length?"text-slate-700":"text-amber-700 font-bold"],
      ["Status",statusText,statusText==="Ready"?"text-emerald-700 font-bold":"text-amber-700 font-bold"]
    ]){
      const box=make("div","min-w-0"),dt=make("dt","font-bold uppercase tracking-wide text-slate-500",label),dd=make("dd","mt-0.5 "+tone,value);
      box.append(dt,dd);facts.append(box);
    }
    card.append(facts);
    const manage=button("Manage class",()=>void openClass(row.offeringId),"mt-4 w-full bg-blue-700 text-white");
    manage.className+=" min-h-11";card.append(manage);cards.append(card);
  }
  table.append(body);wrap.append(table);host.append(cards,wrap);
}
function renderTeachers(rows){
  const host=el("csList");host.replaceChildren();const visibleIds=new Set(rows.flatMap(row=>row.teacherUids||[]));
  const teachers=(model.teachers||[]).filter(teacher=>!focusedTeacherUid||teacher.uid===focusedTeacherUid).map(teacher=>({teacher,classes:rows.filter(row=>(row.teacherUids||[]).includes(teacher.uid))}))
    .filter(item=>!el("csSearch").value.trim()||visibleIds.has(item.teacher.uid)||item.teacher.name.toLowerCase().includes(el("csSearch").value.trim().toLowerCase()))
    .filter(item=>!el("csAttentionOnly").checked||!item.classes.length||item.classes.some(row=>!(scheduleFor(row)?.meetings||[]).length))
    .sort((a,b)=>b.classes.length-a.classes.length||a.teacher.name.localeCompare(b.teacher.name));
  if(focusedTeacherUid){const clear=button("Show all teachers",()=>{focusedTeacherUid="";setView("teachers",{replace:true});});clear.classList.add("mb-3");host.append(clear);}
  if(!teachers.length){host.append(empty("No active teachers match these filters."));return;}
  const grid=make("div","grid md:grid-cols-2 gap-3");
  for(const item of teachers){
    const card=make("article","rounded-xl border border-slate-200 p-4");
    const weekly=item.classes.reduce((sum,row)=>sum+scheduleMinutes(row),0);
    card.append(make("h3","font-extrabold",item.teacher.name),make("p","text-xs text-slate-500 mt-1",
      item.classes.length+" active class"+(item.classes.length===1?"":"es")+" · "+Math.floor(weekly/60)+"h "+weekly%60+"m "+(new Set(item.classes.map(row=>row.termId)).size>1?"scheduled across periods":"scheduled/week")));
    const details=make("details","mt-2");details.open=Boolean(focusedTeacherUid);details.append(make("summary","text-sm font-bold","Assignments ("+item.classes.length+")"));
    const list=make("div","mt-2 space-y-2");
    if(!item.classes.length)list.append(make("p","text-sm text-slate-500","No active classes in the selected period."));
    const advisories=(model.advisories||[]).filter(row=>row.teacherUid===item.teacher.uid);
    for(const advisory of advisories){
      const course=(model.offerings||[]).find(row=>row.sectionId===advisory.sectionId&&row.yearId===advisory.yearId);
      const section=model.sectionCatalog?.sections.find(row=>row.id===advisory.sectionId),year=model.sectionCatalog?.years.find(row=>row.id===advisory.yearId);
      if((course||section&&year)&&(!el("csYearFilter").value||el("csYearFilter").value===advisory.yearId)){const link=button("Adviser · "+(section?.name||course.sectionName)+" · "+(year?.name||course.yearName),()=>void openAdviser(advisory.sectionId,advisory.yearId));link.classList.add("w-full","text-left","border-emerald-200","text-emerald-800");list.append(link);}
    }
    for(const row of item.classes){
      const link=make("button","block w-full text-left rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm","");link.type="button";
      const role=row.primaryTeacherUid===item.teacher.uid?"Primary Teacher":"Co-teacher";
      link.append(make("strong","block",classLabel(row)),make("span","block text-xs text-slate-500",role+" · "+classMeta(row)));link.addEventListener("click",()=>void openClass(row.offeringId));list.append(link);
    }
    details.append(list);card.append(details,button("Assign classes",()=>openTeacherBatch(item.teacher.uid),"border border-slate-300 bg-white text-blue-800"));grid.append(card);
  }host.append(grid);
}
// Use the existing section batch transaction, grouped by exact period and
// section. A failed/uncertain group stops later writes; no blind retry.
const TEACHER_BATCH_LIMIT=20;
let teacherBatchUid="",teacherBatchSelected=new Set(),teacherBatchWriting=false,teacherBatchLocked=false;
function teacherBatchRows(){
 const period=el("csTeacherBatchPeriod").value;
 return model.offerings.filter(row=>JSON.stringify([row.yearId,row.termId])===period&&!(row.teacherUids||[]).includes(teacherBatchUid));
}
function visibleTeacherBatchRows(){
 const q=el("csTeacherBatchSearch").value.trim().toLowerCase();
 return teacherBatchRows().filter(row=>!q||[row.subjectName,row.sectionName,row.programName].some(value=>String(value||"").toLowerCase().includes(q)));
}
function teacherBatchSelection(){return teacherBatchRows().filter(row=>teacherBatchSelected.has(row.offeringId));}
function updateTeacherBatchControls(){
 const selected=teacherBatchSelection(),locked=teacherBatchWriting||teacherBatchLocked;
 el("csTeacherBatchCount").textContent=selected.length+" selected · max "+TEACHER_BATCH_LIMIT;
 el("csTeacherBatchCommit").hidden=!selected.length;
 el("csTeacherBatchSave").disabled=locked||!selected.length||el("csTeacherBatchReason").value.trim().length<12;
 el("csTeacherBatchClear").disabled=locked||!selected.length;
 el("csTeacherBatchSelect").disabled=locked||!visibleTeacherBatchRows().length;
}
function renderTeacherBatch(){
 const host=el("csTeacherBatchList"),rows=visibleTeacherBatchRows();host.replaceChildren();
 if(!rows.length)host.append(make("p","p-3 text-sm text-slate-600",el("csTeacherBatchPeriod").value?"No additional classes match.":"Choose an academic period."));
 for(const row of rows){
  const label=make("label","flex gap-3 items-center p-3 cursor-pointer"),check=make("input","shrink-0");
  check.type="checkbox";check.checked=teacherBatchSelected.has(row.offeringId);check.disabled=teacherBatchWriting||teacherBatchLocked;
  check.addEventListener("change",()=>{
   if(check.checked&&teacherBatchSelected.size>=TEACHER_BATCH_LIMIT){check.checked=false;el("csTeacherBatchStatus").textContent="Select at most "+TEACHER_BATCH_LIMIT+" classes.";return;}
   if(check.checked)teacherBatchSelected.add(row.offeringId);else teacherBatchSelected.delete(row.offeringId);updateTeacherBatchControls();
  });
  const info=make("span","min-w-0 break-words");info.append(make("strong","block text-sm",classLabel(row)),make("span","block text-xs text-slate-600",[(row.teacherUids||[]).length?"Add as co-teacher":"No current teacher",row.programName].filter(Boolean).join(" · ")));
  label.append(check,info);host.append(label);
 }
 updateTeacherBatchControls();
}
function openTeacherBatch(uid){
 if(busy||sectionWriting||adviserWriting||teacherBatchWriting||!picker?.scope.current)return;
 if(scheduleDirty){say("Save or discard the open schedule before assigning classes.",true);return;}
 const teacher=teacherMap().get(uid);if(!teacher)return;
 teacherBatchUid=uid;teacherBatchSelected.clear();teacherBatchLocked=false;
 el("csTeacherBatchForm").reset();el("csTeacherBatchName").textContent=teacher.name;el("csTeacherBatchResults").replaceChildren();el("csTeacherBatchStatus").textContent="";
 const select=el("csTeacherBatchPeriod");select.replaceChildren(new Option("Choose period",""));
 const periods=new Map(model.offerings.map(row=>[JSON.stringify([row.yearId,row.termId]),[row.yearName,row.termName,row.programName].filter(Boolean).join(" · ")]));
 for(const [value,label] of [...periods].sort((a,b)=>a[1].localeCompare(b[1])))select.add(new Option(label,value));
 const preferred=[...periods.keys()].filter(value=>{const [year,term]=JSON.parse(value);return (!el("csYearFilter").value||year===el("csYearFilter").value)&&(!el("csTermFilter").value||term===el("csTermFilter").value)});
 if(preferred.length===1)select.value=preferred[0];
 for(const node of el("csTeacherBatchDialog").querySelectorAll("input,select,button"))node.disabled=false;
 el("csTeacherBatchDialog").showModal();renderTeacherBatch();
}
async function saveTeacherBatch(event){
 event.preventDefault();if(teacherBatchWriting||teacherBatchLocked||busy||!teacherBatchUid||!event.currentTarget.reportValidity())return;
 const selected=teacherBatchSelection(),reason=el("csTeacherBatchReason").value.trim();
 if(!selected.length||selected.length>TEACHER_BATCH_LIMIT||reason.length<12||reason.length>140)return;
 const teacherUid=teacherBatchUid,[yearId,termId]=JSON.parse(el("csTeacherBatchPeriod").value),groups=new Map();
 for(const row of selected){if(!groups.has(row.sectionId))groups.set(row.sectionId,[]);groups.get(row.sectionId).push(row);}
 if(!confirm("Assign "+selected.length+" class(es) to "+(teacherMap().get(teacherUid)?.name||"this teacher")+"? Each section is saved separately; a failure stops the batch."))return;
 teacherBatchWriting=true;teacherBatchLocked=true;const dialog=el("csTeacherBatchDialog"),status=el("csTeacherBatchStatus"),results=el("csTeacherBatchResults");
 const controls=[...dialog.querySelectorAll("input,select,button")];controls.forEach(node=>node.disabled=true);results.replaceChildren();
 let added=0,existing=0,history=0,unconfirmed=0,notAttempted=0,processed=0;
 try{
  for(const [sectionId,rows] of groups){
   status.textContent="Saving "+(processed+1)+"–"+(processed+rows.length)+" of "+selected.length+"…";
   try{
    const result=await scoped("assign_teacher_section",{teacherUid,sectionId,yearId,termId,reason,offeringIds:rows.map(row=>row.offeringId),reviewedOfferings:rows.map(row=>({offeringId:row.offeringId,expectedRevision:Number(row.revision)||1}))});
    if(!Array.isArray(result.outcomes)||result.outcomes.length!==rows.length||rows.some(row=>result.outcomes.filter(item=>item.offeringId===row.offeringId).length!==1))throw Error("Incomplete confirmation; refresh before retrying.");
    for(const row of rows){
     const outcome=result.outcomes.find(item=>item.offeringId===row.offeringId);
     if(!["created","already_active","history_exists"].includes(outcome.status))throw Error("Unknown assignment outcome.");
    }
    for(const row of rows){
     const outcome=result.outcomes.find(item=>item.offeringId===row.offeringId);
     if(outcome.status==="created")added++;else if(outcome.status==="already_active")existing++;else history++;
     results.append(make("p","break-words text-sm "+(outcome.status==="history_exists"?"text-amber-800":"text-slate-700"),classLabel(row)+" — "+(outcome.status==="created"?"assigned":outcome.status==="already_active"?"already assigned":"ended history; restore from the class")));
    }
    processed+=rows.length;
   }catch(error){
    unconfirmed=rows.length;notAttempted=selected.length-processed-rows.length;
    for(const row of rows)results.append(make("p","text-sm text-rose-800 break-words",classLabel(row)+" — not confirmed"));
    results.append(make("p","text-sm text-rose-800 break-words",error?.message||"Assignment not confirmed."));
    break;
   }
  }
 }finally{
  teacherBatchSelected.clear();
  status.textContent=added+" assigned · "+existing+" already assigned · "+history+" history requires review"+(unconfirmed?" · "+unconfirmed+" not confirmed · "+notAttempted+" not attempted":"");
  el("csTeacherBatchCommit").hidden=true;
  try{await loadOverview({preserveSelection:true});}
  finally{teacherBatchWriting=false;el("csTeacherBatchClose").disabled=false;}
  status.textContent+=". Close and reopen to review current assignments before another batch.";
 }
}
el("csTeacherBatchClose").addEventListener("click",()=>{if(!teacherBatchWriting)el("csTeacherBatchDialog").close();});
el("csTeacherBatchDialog").addEventListener("cancel",event=>{if(teacherBatchWriting)event.preventDefault();});
el("csTeacherBatchDialog").addEventListener("close",()=>{if(!el("csTeacherBatchDialog").open){teacherBatchUid="";teacherBatchSelected.clear();}});
el("csTeacherBatchPeriod").addEventListener("change",()=>{teacherBatchSelected.clear();renderTeacherBatch();});
el("csTeacherBatchSearch").addEventListener("input",renderTeacherBatch);
el("csTeacherBatchReason").addEventListener("input",updateTeacherBatchControls);
el("csTeacherBatchSelect").addEventListener("click",()=>{if(teacherBatchWriting||teacherBatchLocked)return;for(const row of visibleTeacherBatchRows()){if(teacherBatchSelected.size>=TEACHER_BATCH_LIMIT)break;teacherBatchSelected.add(row.offeringId);}renderTeacherBatch();});
el("csTeacherBatchClear").addEventListener("click",()=>{if(teacherBatchWriting||teacherBatchLocked)return;teacherBatchSelected.clear();renderTeacherBatch();});
el("csTeacherBatchForm").addEventListener("submit",event=>void saveTeacherBatch(event));

function renderSections(rows){
  const host=el("csList"),groups=new Map(),teachers=teacherMap();host.replaceChildren();
  for(const row of rows){const key=JSON.stringify([row.sectionId,row.yearId]),entry=groups.get(key)||{name:row.sectionName||"Unspecified section",yearName:row.yearName||"",sectionId:row.sectionId,yearId:row.yearId,classes:[]};entry.classes.push(row);groups.set(key,entry);}
  const catalog=model.sectionCatalog,yearFilter=el("csYearFilter").value||"",termFilter=el("csTermFilter").value||"",query=(el("csSearch").value||"").trim().toLowerCase();
  if(catalog){
    const years=new Map(catalog.years.map(row=>[row.id,row])),teacherNames=teachers;
    for(const section of catalog.sections){
      const periods=catalog.terms.filter(term=>term.programId===section.programId&&years.has(term.yearId)&&(!section.yearId||section.yearId===term.yearId)&&
        (!yearFilter||term.yearId===yearFilter)&&(!termFilter||term.id===termFilter));
      const yearIds=[...new Set(periods.map(term=>term.yearId))];
      // A section with no configured period can still be inspected and edited,
      // but no year-specific roster/adviser action is invented for it.
      if(!yearIds.length&&!yearFilter&&!termFilter&&!catalog.terms.some(term=>term.programId===section.programId&&years.has(term.yearId)&&(!section.yearId||section.yearId===term.yearId)))yearIds.push("");
      for(const yearId of yearIds){
        const key=JSON.stringify([section.id,yearId]);
        if(groups.has(key))continue;
        const yearName=years.get(yearId)?.name||"",adviser=(model.advisories||[]).find(row=>row.sectionId===section.id&&row.yearId===yearId&&row.status==="active");
        if(query&&![section.name,yearName,section.gradeLevel,teacherNames.get(adviser?.teacherUid)?.name].some(value=>String(value||"").toLowerCase().includes(query)))continue;
        const allInScope=(model.offerings||[]).filter(row=>row.sectionId===section.id&&row.yearId===yearId&&(!termFilter||row.termId===termFilter));
        // Search must not relabel an existing section with hidden classes as empty.
        if(query&&allInScope.length)continue;
        groups.set(key,{name:section.name,yearName,sectionId:section.id,yearId,classes:[],catalogOnly:true});
      }
    }
  }
  if(!groups.size){host.append(empty("No sections match these filters."));return;}
  const grid=make("div","grid lg:grid-cols-2 gap-3");
  const entries=[...groups.values()].filter(entry=>{
    const snapshot=model.population,pop=snapshot&&snapshot.yearId===entry.yearId&&snapshot.termId===termFilter?snapshot.sections.find(row=>row.sectionId===entry.sectionId):null;
    return !el("csAttentionOnly").checked||!entry.classes.length||entry.classes.some(row=>!(row.teacherUids||[]).length)||!(model.advisories||[]).some(row=>row.sectionId===entry.sectionId&&row.yearId===entry.yearId&&row.status==="active"&&row.teacherActive!==false)||Boolean(pop&&(pop.reviewCount||pop.plannedCapacity&&Number.isInteger(pop.population)&&pop.population>pop.plannedCapacity));
  });
  if(!entries.length){host.append(empty("No sections need attention in these filters."));return;}
  for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name)||a.yearName.localeCompare(b.yearName))){
    const card=make("article","rounded-xl border border-slate-200 p-4");card.append(make("h3","font-extrabold",entry.name),make("p","text-xs text-slate-500 mt-1",entry.classes.length?entry.classes.length+" class"+(entry.classes.length===1?"":"es")+" in the selected scope":"No subject classes in this scope"));
    const adviser=(model.advisories||[]).find(row=>row.sectionId===entry.sectionId&&row.yearId===entry.yearId&&row.status==="active");
    const adviserName=adviser?(teachers.get(adviser.teacherUid)?.name||(adviser.teacherActive===false?"Assigned · access inactive":"Assigned adviser")):"Not assigned";
    card.append(make("p","mt-2 text-xs font-bold text-slate-700",entry.yearId?entry.yearName+" · Adviser: "+adviserName:"No academic period configured"));
    const snapshot=model.population,placement=snapshot&&snapshot.yearId===entry.yearId&&snapshot.termId===termFilter?snapshot.sections.find(row=>row.sectionId===entry.sectionId):null;
    const capacity=placement?.plannedCapacity??catalog?.sections.find(row=>row.id===entry.sectionId)?.plannedCapacity;
    if(placement||capacity){
      const count=placement?.population;
      const text=(Number.isInteger(count)?count+" "+(snapshot.mode==="canonical"?"registered":"derived")+" students":placement?"Population unverified":"Population not loaded")+(capacity?" / "+capacity+" planned":"")+(placement?.reviewCount?" · "+placement.reviewCount+" need review":"");
      const over=Number.isInteger(count)&&capacity&&count>capacity;
      card.append(make("p","mt-1 text-xs "+(over?"text-amber-800 font-bold":"text-slate-600"),text+(over?" · over planned capacity":"")));
    }
    const controls=make("div","mt-3 flex flex-wrap gap-2");
    if(entry.yearId)controls.append(button("Students",()=>void openSectionRoster(entry.sectionId,entry.yearId),"bg-blue-700 text-white"),button("Adviser",()=>void openAdviser(entry.sectionId,entry.yearId)));
    if(!entry.classes.length){const setup=make("a","rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold","Configure classes");setup.href=adminLink("school-academic-configuration.html");controls.append(setup);}
    const catalogLink=make("a","rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold","Edit section details");catalogLink.href=adminLink("school-academic-structure.html?kind=sections&recordId="+encodeURIComponent(entry.sectionId));controls.append(catalogLink);card.append(controls);
    if(!entry.classes.length){grid.append(card);continue;}
    const details=make("details","mt-2");details.append(make("summary","text-sm font-bold","Subject classes ("+entry.classes.length+")"));
    const list=make("div","mt-1 divide-y divide-slate-100");
    for(const row of entry.classes.sort((a,b)=>String(a.subjectName).localeCompare(String(b.subjectName)))){
      const line=make("button","w-full py-2 text-left text-sm","");line.type="button";
      const names=(row.teacherUids||[]).map(uid=>{
        const name=teachers.get(uid)?.name||uid.slice(0,8);
        return name+(uid===row.primaryTeacherUid?" · Primary":" · Co-teacher");
      }).join(", ")||"Unassigned";
      line.append(make("strong","block",row.subjectName||row.subjectId),make("span","block text-xs "+(names==="Unassigned"?"text-amber-700 font-bold":"text-slate-500"),names+" · "+(row.termName||"")));
      line.addEventListener("click",()=>void openClass(row.offeringId));list.append(line);
    }details.append(list);card.append(details);grid.append(card);
  }host.append(grid);
}
// Population is an on-demand read of the exact period, never a stored counter.
let populationRun=0,populationLoading=false;
function invalidatePopulation(){++populationRun;populationLoading=false;model.population=null;el("csPopulationLoad").disabled=false;el("csSectionPopulationLoad").disabled=false;}
async function loadPopulation(yearId,termId,{dialog=false}={}){
 if(populationLoading||busy||sectionWriting||!picker?.scope.current)return;
 if(!yearId||!termId){if(dialog)sectionStatus("Choose an academic period first.",true);else say("Choose one academic period to compare populations.",true);return;}
 const run=++populationRun;populationLoading=true;el("csPopulationLoad").disabled=true;el("csSectionPopulationLoad").disabled=true;
 const activeSectionRun=sectionRun;
 if(dialog)sectionStatus("Loading section populations…");else say("Loading section populations…");
 try{
  const result=await scoped("section_population",{yearId,termId});
  if(run!==populationRun)return;
  if(result.yearId!==yearId||result.termId!==termId||!Array.isArray(result.sections))throw Error("Population context changed.");
  model.population=result;
  if(dialog&&activeSectionRun===sectionRun&&sectionRoster?.termId===termId&&sectionRoster.yearId===yearId){renderSectionDestinations();updateSectionMovePreview();sectionStatus(result.mode==="canonical"?"Official registration counts loaded.":"Derived placement counts loaded; conflicts require review.");}
  if(el("csTermFilter").value===termId&&view==="sections")renderList();
  if(!dialog)say(result.mode==="canonical"?"Official registration counts loaded.":"Derived placement counts loaded; conflicts require review.");
 }catch(error){if(run===populationRun){if(dialog&&activeSectionRun===sectionRun)sectionStatus(error?.message||"Population comparison unavailable.",true);else if(!dialog)say(error?.message||"Population comparison unavailable.",true);}}
 finally{if(run===populationRun){populationLoading=false;el("csPopulationLoad").disabled=false;el("csSectionPopulationLoad").disabled=false;}}
}
el("csPopulationLoad").addEventListener("click",()=>{
 const termId=el("csTermFilter").value,term=model.sectionCatalog?.terms.find(row=>row.id===termId),offering=model.offerings.find(row=>row.termId===termId);
 void loadPopulation(term?.yearId||offering?.yearId||"",termId);
});
el("csSectionPopulationLoad").addEventListener("click",()=>{if(sectionRoster)void loadPopulation(sectionRoster.yearId,sectionRoster.termId,{dialog:true});});
// A batch is a bounded sequence of existing per-student atomic moves. Never
// infer success from a timeout or retry a write automatically.
const SECTION_BATCH_LIMIT=20;
let sectionScope=null,sectionRoster=null,sectionSelected=new Set(),sectionRun=0,sectionWriting=false,sectionSelecting=false;
function sectionStatus(message,error=false){
 const node=el("csSectionRosterStatus");node.textContent=message;node.className="mt-3 text-sm break-words "+(error?"text-rose-700":"text-slate-700");
}
function sectionMoveSelection(){return (sectionRoster?.students||[]).filter(row=>!row.blocker&&sectionSelected.has(row.personId));}
function visibleSectionStudents(){
 const q=el("csSectionRosterSearch").value.trim().toLowerCase();
 return (sectionRoster?.students||[]).filter(row=>!q||[row.name,row.studentNumber].some(value=>String(value||"").toLowerCase().includes(q)));
}
function updateSectionMovePreview(){
 const selected=sectionMoveSelection(),target=sectionRoster?.destinations?.find(row=>row.sectionId===el("csSectionMoveTarget").value);
 const count=sectionRoster?.students?.length||0,unverified=sectionRoster?.mode==="compatibility"&&!sectionRoster.courseCount;
 el("csSectionRosterCount").textContent=(unverified?"Population unverified":count+" students"+(sectionRoster?.plannedCapacity?" / "+sectionRoster.plannedCapacity+" planned":""))+(sectionSelecting?" · "+selected.length+" selected":"");
 el("csSectionSelectionTools").hidden=!sectionSelecting;
 el("csSectionMoveForm").hidden=!sectionSelecting||(!selected.length&&!sectionWriting);
 el("csSectionSelectMode").textContent=sectionSelecting?"Cancel selection":"Move students";
 el("csSectionSelectMode").disabled=sectionWriting||!sectionRoster?.destinations?.length||!(sectionRoster?.students||[]).some(row=>!row.blocker);
 el("csSectionRosterClear").disabled=sectionWriting||!selected.length;
 const pop=model.population?.yearId===sectionRoster?.yearId&&model.population?.termId===sectionRoster?.termId?model.population?.sections.find(row=>row.sectionId===target?.sectionId):null;
 const sourcePop=model.population?.yearId===sectionRoster?.yearId&&model.population?.termId===sectionRoster?.termId?model.population?.sections?.find(row=>row.sectionId===sectionRoster?.sectionId):null;
 const projected=Number.isInteger(pop?.population)&&!pop.reviewCount&&!sourcePop?.reviewCount?pop.population+selected.length:null,capacity=pop?.plannedCapacity??target?.plannedCapacity;
 const estimate=projected!==null?" Estimated population: "+projected+(capacity?" / "+capacity+" planned":"")+(capacity&&projected>capacity?" (over capacity target).":"."):pop?.reviewCount||sourcePop?.reviewCount?" Placement conflicts prevent a reliable projection.":capacity?" Capacity target: "+capacity+"; load populations to estimate occupancy.":"";
 el("csSectionMovePreview").textContent=target&&selected.length?selected.length+" student(s) → "+target.name+" · "+target.courseCount+" destination classes. Historical work is retained."+estimate:"Select students and a destination.";
 el("csSectionMoveSubmit").disabled=sectionWriting||!selected.length||!target||el("csSectionMoveReason").value.trim().length<12;
}
function renderSectionStudents(){
 const host=el("csSectionRosterList");host.replaceChildren();
 const rows=visibleSectionStudents();
 if(!rows.length)host.append(make("p","p-3 text-sm text-slate-500","No students match this roster."));
 for(const row of rows){
  const li=make("div","flex flex-wrap items-center justify-between gap-2 p-3"),label=make("label","flex items-center gap-2 min-w-0 flex-1"),check=make("input","");
  check.type="checkbox";check.hidden=!sectionSelecting;check.checked=sectionSelected.has(row.personId);check.disabled=!sectionSelecting||sectionWriting||Boolean(row.blocker);
  check.addEventListener("change",()=>{
   if(check.checked&&sectionSelected.size>=SECTION_BATCH_LIMIT){check.checked=false;sectionStatus("Select at most "+SECTION_BATCH_LIMIT+" students per batch.");return;}
   if(check.checked)sectionSelected.add(row.personId);else sectionSelected.delete(row.personId);
   updateSectionMovePreview();
  });
  const info=make("span","min-w-0 break-words");info.append(make("strong","block text-sm",row.name),make("span","block text-xs text-slate-600",[row.studentNumber,row.blocker||(!row.accountLinked?"No linked account":"Account linked")].filter(Boolean).join(" · ")));
  label.append(check,info);li.append(label);
  const profile=make("a","rounded-lg px-3 py-2 text-sm font-bold text-blue-800","Open");profile.href=personRoute(row.personId);profile.setAttribute("aria-label","Open "+row.name);profile.hidden=sectionSelecting;profile.addEventListener("click",event=>{if(sectionWriting)event.preventDefault();});li.append(profile);host.append(li);
 }
 updateSectionMovePreview();
}
function clearSectionRoster(){
 ++sectionRun;sectionRoster=null;sectionSelecting=false;sectionSelected.clear();el("csSectionRosterContent").hidden=true;el("csSectionMoveForm").hidden=true;el("csSectionRosterRetry").hidden=true;
}
function renderSectionDestinations(){
 const target=el("csSectionMoveTarget"),prior=target.value;target.replaceChildren(new Option("Choose a destination",""));
 const snapshot=model.population?.yearId===sectionRoster?.yearId&&model.population?.termId===sectionRoster?.termId?model.population:null;
 for(const row of sectionRoster?.destinations||[]){
  const pop=snapshot?.sections.find(item=>item.sectionId===row.sectionId),capacity=pop?.plannedCapacity??row.plannedCapacity;
  const label=Number.isInteger(pop?.population)?pop.population+" students"+(capacity?" / "+capacity+" planned":""):capacity?capacity+" planned":"";
  target.add(new Option(row.name+" · "+row.courseCount+" classes"+(label?" · "+label:"")+(pop?.reviewCount?" · review placement":""),row.sectionId));
 }
 if([...target.options].some(option=>option.value===prior))target.value=prior;
}
async function loadSectionRoster(){
 if(sectionWriting||!sectionScope||!el("csSectionRosterDialog").open)return;
 clearSectionRoster();const turn=sectionRun,termId=el("csSectionRosterPeriod").value,scope={...sectionScope,termId};
 if(!termId){sectionStatus("Choose an academic period.");return;}
 sectionStatus("Loading the verified placement roster…");
 try{
  const result=await scoped("section_placement_roster",scope);
  if(turn!==sectionRun||!el("csSectionRosterDialog").open)return;
  if(result.sectionId!==scope.sectionId||result.yearId!==scope.yearId||result.termId!==scope.termId)throw Error("Roster context changed. Refresh and retry.");
  sectionRoster=result;el("csSectionMoveReturnWrap").hidden=false;el("csSectionMoveReturnWrap").open=false;el("csSectionMoveReturn").checked=false;el("csSectionRosterMeta").textContent=[result.name,result.yearName,result.termName].join(" · ");
  renderSectionDestinations();
  el("csSectionRosterContent").hidden=false;renderSectionStudents();
  sectionStatus(result.mode!=="canonical"&&!result.courseCount?"No active automatic classes. Compatibility placement cannot be verified for this period.":!result.students?.length?"No students in this section for the selected period.":!result.destinations?.length?"No eligible destination sections for this period.":"");
 }catch(error){if(turn===sectionRun){sectionStatus(error?.message||"Section roster unavailable.",true);el("csSectionRosterRetry").hidden=false;}}
}
async function openSectionRoster(sectionId,yearId){
 if(busy||sectionWriting||!picker?.scope.current)return;
 const matches=(model.offerings||[]).filter(row=>row.sectionId===sectionId&&row.yearId===yearId);
 const section=model.sectionCatalog?.sections.find(row=>row.id===sectionId),year=model.sectionCatalog?.years.find(row=>row.id===yearId);
 const catalogPeriods=(model.sectionCatalog?.terms||[]).filter(row=>row.yearId===yearId&&row.programId===section?.programId);
 const periods=[...new Map([...catalogPeriods.map(row=>[row.id,row.name]),...matches.filter(row=>row.termId).map(row=>[row.termId,row.termName||row.termId])]).entries()];
 sectionScope={sectionId,yearId};clearSectionRoster();el("csSectionMoveResults").replaceChildren();el("csSectionMoveForm").reset();el("csSectionRosterSearch").value="";
 el("csSectionRosterTitle").textContent=(section?.name||matches[0]?.sectionName||"Section")+" · Students";
 el("csSectionRosterMeta").textContent=year?.name||matches[0]?.yearName||"";
 const select=el("csSectionRosterPeriod");select.replaceChildren(new Option("Choose academic period",""));
 for(const [id,name] of periods)select.add(new Option(name,id));
 const filtered=el("csTermFilter").value,matching=periods.filter(([id])=>id===filtered);
 if(matching.length===1)select.value=matching[0][0];else if(periods.length===1)select.value=periods[0][0];
 el("csSectionRosterPeriodWrap").hidden=periods.length===1;
 if(!el("csSectionRosterDialog").open)el("csSectionRosterDialog").showModal();
 await loadSectionRoster();
}
async function moveSectionStudents(event){
 event.preventDefault();if(sectionWriting||busy||!sectionSelecting||!sectionRoster||!event.currentTarget.reportValidity())return;
 const roster=sectionRoster,students=sectionMoveSelection(),target=roster.destinations.find(row=>row.sectionId===el("csSectionMoveTarget").value),reason=el("csSectionMoveReason").value.trim();
 if(!students.length||students.length>SECTION_BATCH_LIMIT||!target||reason.length<12||reason.length>140)return;
 if(!confirm("Move "+students.length+" selected student(s) from "+roster.name+" to "+target.name+"? Each student's move is atomic. Some may fail independently; review the results before retrying."))return;
 const allowReturn=el("csSectionMoveReturn").checked;
 const lease=picker.scope.lease(),results=el("csSectionMoveResults"),report=make("details","rounded-lg border border-slate-200 p-3"),reportTitle=make("summary","text-sm font-bold","Transfer results");report.append(reportTitle);results.replaceChildren(report);report.open=true;
 sectionWriting=true;const controls=[...el("csSectionRosterDialog").querySelectorAll("input,select,button")],disabled=controls.map(node=>node.disabled);
 controls.forEach(node=>node.disabled=true);
 let moved=0,unconfirmed=0,notAttempted=0;
 try{
  for(let index=0;index<students.length;index++){
   const row=students[index];sectionStatus("Moving "+(index+1)+" of "+students.length+"…");
   try{
    picker.scope.assertLease(lease);
    if(roster.mode==="canonical"){
     const mode=platformMode();await enrollmentApi({schoolId:lease.schoolId,action:"change_registration_section",registrationId:row.registrationId,
      expectedRevision:row.expectedRevision,sectionId:target.sectionId,reason,allowReturn,...(mode?{platformMode:mode}:{})});
     picker.scope.assertLease(lease);
    }else await scoped("move_student_section_placement",{personId:row.personId,sourceSectionId:roster.sectionId,sectionId:target.sectionId,
      yearId:roster.yearId,termId:roster.termId,enrollments:row.enrollments,reason,allowReturn});
    moved++;report.append(make("p","text-sm text-emerald-800",row.name+" — moved"));
   }catch(error){
    unconfirmed++;report.append(make("p","text-sm text-rose-800",row.name+" — not confirmed: "+(error?.message||"Review current placement.")));
    // Stop after a failure. A transport failure may follow a committed write;
    // remaining students are deliberately not attempted.
    notAttempted=students.length-index-1;
    for(const pending of students.slice(index+1))report.append(make("p","text-sm text-slate-600",pending.name+" — not attempted"));
    break;
   }
  }
 }finally{
  sectionWriting=false;controls.forEach((node,index)=>node.disabled=disabled[index]);
  invalidatePopulation();renderList();sectionSelected.clear();el("csSectionMoveForm").reset();
  await loadSectionRoster();
  reportTitle.textContent=moved+" moved"+(unconfirmed?" · "+unconfirmed+" not confirmed":"")+(notAttempted?" · "+notAttempted+" not attempted":"");report.open=Boolean(unconfirmed||notAttempted);
  if(unconfirmed)report.append(make("p","text-sm font-bold text-slate-700","Review the refreshed placement before retrying."));
 }
}
el("csSectionRosterClose").addEventListener("click",()=>{if(!sectionWriting)el("csSectionRosterDialog").close();});
el("csSectionRosterDialog").addEventListener("cancel",event=>{if(sectionWriting)event.preventDefault();});
el("csSectionRosterDialog").addEventListener("close",()=>{if(!el("csSectionRosterDialog").open){clearSectionRoster();sectionScope=null;}});
el("csSectionRosterPeriod").addEventListener("change",()=>{el("csSectionMoveResults").replaceChildren();void loadSectionRoster();});
el("csSectionRosterRefresh").addEventListener("click",()=>void loadSectionRoster());
el("csSectionRosterRetry").addEventListener("click",()=>void loadSectionRoster());
el("csSectionSelectMode").addEventListener("click",()=>{if(sectionWriting||!sectionRoster)return;sectionSelecting=!sectionSelecting;sectionSelected.clear();el("csSectionMoveForm").reset();el("csSectionMoveReturnWrap").open=false;renderSectionStudents();});
el("csSectionRosterSearch").addEventListener("input",renderSectionStudents);
el("csSectionRosterSelect").addEventListener("click",()=>{if(!sectionSelecting||sectionWriting)return;for(const row of visibleSectionStudents()){if(sectionSelected.size>=SECTION_BATCH_LIMIT)break;if(!row.blocker)sectionSelected.add(row.personId);}renderSectionStudents();});
el("csSectionRosterClear").addEventListener("click",()=>{if(sectionWriting)return;sectionSelected.clear();renderSectionStudents();});
el("csSectionMoveTarget").addEventListener("change",updateSectionMovePreview);
el("csSectionMoveReason").addEventListener("input",updateSectionMovePreview);
el("csSectionMoveForm").addEventListener("submit",event=>void moveSectionStudents(event));

function renderSchedules(rows){
  const host=el("csList");host.replaceChildren();
  if(!rows.length){host.append(empty("No classes match these schedule filters."));return;}
  const grid=make("div","grid lg:grid-cols-2 gap-3"),teachers=teacherMap();
  for(const row of rows){
    const schedule=scheduleFor(row),meetings=schedule?.meetings||[],card=make("article","rounded-xl border border-slate-200 p-4");
    const top=make("div","flex items-start justify-between gap-3"),text=make("div","min-w-0");
    text.append(make("h3","font-extrabold",classLabel(row)),make("p","text-xs text-slate-500 mt-1",classMeta(row)));
    const manage=button(meetings.length?"Edit schedule":"Schedule class",()=>void openClass(row.offeringId),"bg-violet-700 text-white");
    top.append(text,manage);card.append(top);
    const staff=(row.teacherUids||[]).map(uid=>{
      const name=teachers.get(uid)?.name||("Teacher "+uid.slice(0,8));
      return name+(uid===row.primaryTeacherUid?" · Primary":" · Co-teacher");
    }).join(", ")||"Unassigned teacher";
    card.append(make("p","text-xs text-slate-600 mt-3",staff));
    if(!meetings.length)card.append(make("p","mt-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-sm text-slate-500","No official meeting times."));
    else{
      const list=make("div","mt-3 space-y-1");
      for(const meeting of meetings)list.append(make("p","rounded-lg bg-violet-50 border border-violet-100 px-3 py-2 text-xs font-bold text-violet-900",meetingText(meeting)));
      card.append(list);
    }
    grid.append(card);
  }host.append(grid);
}
function renderList(){
  let rows=filterOfferings();const attention=el("csAttentionOnly").checked;
  if(attention&&view==="classes")rows=rows.filter(row=>!(row.teacherUids||[]).length||row.primaryNeedsReview||row.invalidGrantCount);
  if(attention&&view==="schedule")rows=rows.filter(row=>!(scheduleFor(row)?.meetings||[]).length);
  if(view==="teachers")renderTeachers(rows);else if(view==="sections")renderSections(rows);else if(view==="schedule")renderSchedules(rows);else renderClasses(rows);
}
function renderTeacherSelectors(){
  const active=new Set((roster?.teachers||[]).filter(row=>row.status==="active").map(row=>row.teacherUid));
  const assign=el("csAssignTeacher");assign.replaceChildren(new Option("Choose teacher…",""));
  const handoverTo=el("csHandoverTo");handoverTo.replaceChildren(new Option("Choose replacement…",""));
  for(const row of model.teachers||[]){
    if(!active.has(row.uid))assign.add(new Option(row.name,row.uid));
    handoverTo.add(new Option(row.name,row.uid));
  }
  const from=el("csHandoverFrom");from.replaceChildren(new Option("Current teacher…",""));
  for(const row of (roster?.teachers||[]).filter(row=>row.status==="active"))
    from.add(new Option(row.name+(row.role==="primary"?" · Primary":" · Co-teacher"),row.teacherUid));
  if(roster?.primaryTeacherUid&&[...from.options].some(option=>option.value===roster.primaryTeacherUid))
    from.value=roster.primaryTeacherUid;
  el("csAssignForm").hidden=assign.options.length<=1;
  el("csHandoverDetails").hidden=from.options.length<=1||handoverTo.options.length<=1;
}
function resetScheduleDraft(item=selected()){
  const saved=scheduleFor(item);scheduleDraft=structuredClone(saved?.meetings||[]);
  scheduleRevision=Number(saved?.revision)||0;scheduleDirty=false;
}
function renderScheduleEditor(){
  const item=selected(),host=el("csScheduleMeetings"),status=el("csScheduleStatus");
  host.replaceChildren();
  if(!item){status.textContent="";return;}
  el("csScheduleRevision").textContent=scheduleRevision?"Revision "+scheduleRevision:"Not scheduled";
  if(!scheduleDraft.length)host.append(make("p","rounded-lg border border-dashed border-violet-200 bg-white/70 p-3 text-xs text-violet-900","No official meetings yet."));
  scheduleDraft.forEach((meeting,index)=>{
    const row=make("div","flex items-center justify-between gap-2 rounded-lg border border-violet-100 bg-white p-2"),
      label=make("span","text-xs font-bold text-violet-950",meetingText(meeting)),
      remove=button("Remove",()=>{scheduleDraft.splice(index,1);scheduleDirty=true;renderScheduleEditor();},"border border-rose-200 bg-white text-rose-700");
    row.append(label,remove);host.append(row);
  });
  status.textContent=scheduleDirty?"Unsaved official schedule changes.":"Official schedule changes are audited and checked for teacher, section and room conflicts.";
}
function renderStudentSearchResults(){
  const host=el("csStudentSearchResults");if(!host)return;host.replaceChildren();
  const item=selected();if(!item||item.rosterMode!=="selective"){studentSearchResults=[];return;}
  const existing=new Set((roster?.students||[]).map(row=>row.personId));
  const available=studentSearchResults.filter(row=>!existing.has(row.personId));
  if(!studentSearchResults.length)return;
  if(!available.length){
    host.append(make("p","rounded-lg border border-blue-200 bg-white p-3 text-xs text-blue-900","All matching students already have active or historical enrollment in this class. Restore ended history from the roster instead of creating a duplicate."));
    return;
  }
  for(const row of available){
    const card=make("div","flex items-center justify-between gap-3 rounded-lg border border-blue-100 bg-white p-3"),
      info=make("div","min-w-0");
    info.append(make("strong","block text-sm truncate",row.name),
      make("span","block text-[11px] text-slate-500 mt-1",[row.studentNumber||"No student number",row.accountLinked?"account linked":"no linked account"].join(" · ")));
    const add=button("Add to class",()=>void addSelectiveStudent(row),"bg-blue-700 text-white");
    card.append(info,add);host.append(card);
  }
}
async function searchStudents(){
  const item=selected(),query=el("csStudentSearchQuery").value.trim();
  if(!item||item.rosterMode!=="selective"||busy)return;
  if(query.length<2){el("csStudentSearchStatus").textContent="Enter at least 2 characters.";return;}
  setBusy(true);el("csStudentSearchStatus").textContent="Searching active students…";
  try{
    const result=await scoped("search_students",{query});studentSearchResults=result.students||[];
    renderStudentSearchResults();el("csStudentSearchStatus").textContent=studentSearchResults.length?
      studentSearchResults.length+" matching active student"+(studentSearchResults.length===1?"":"s")+".":"No matching active students.";
  }catch(error){studentSearchResults=[];renderStudentSearchResults();el("csStudentSearchStatus").textContent=error?.message||"Student search failed.";}
  finally{setBusy(false);}
}
async function addSelectiveStudent(row){
  const item=selected();if(!item||item.rosterMode!=="selective"||busy)return;
  setBusy(true);say("Adding "+row.name+" to this selective class…");
  try{
    await scoped("enroll_student",{personId:row.personId,offeringId:item.offeringId});
    studentSearchResults=[];el("csStudentSearchQuery").value="";el("csStudentSearchStatus").textContent="";
    await openClass(item.offeringId);say(row.name+" added to this selective class. Official section placement was not changed.");
  }catch(error){say(error?.message||"The student could not be added to this class.",true);}
  finally{setBusy(false);}
}
async function changeSelectiveEnrollment(row,action){
  const item=selected();if(!item||item.rosterMode!=="selective"||busy)return;
  const restoring=action==="restore_enrollment",reason=await askReason({
    title:restoring?"Restore selective enrollment":"End selective enrollment",
    help:(restoring?"Restore ":"Remove ")+row.name+" "+(restoring?"to":"from")+" this selective class while preserving enrollment history.",
    defaultValue:restoring?"Selective class enrollment restored":"Selective class enrollment ended"
  });
  if(reason===null)return;
  setBusy(true);say(restoring?"Restoring class enrollment…":"Ending class enrollment…");
  try{
    await scoped(action,{enrollmentId:row.enrollmentId,expectedRevision:Number(row.revision)||1,reason});
    await openClass(item.offeringId);
    say(restoring?row.name+" restored to this selective class.":row.name+" removed from the active class roster; enrollment history was preserved.");
  }catch(error){say(error?.message||"The class enrollment could not be changed.",true);}
  finally{setBusy(false);}
}
function renderDetail(){
  const item=selected();el("csWorkspaceGrid").dataset.detailOpen=String(Boolean(item));if(!item){el("csDetail").hidden=true;el("csDetailEmpty").hidden=false;return;}
  el("csDetailTitle").textContent=classLabel(item);el("csDetailMeta").textContent=classMeta(item);
  el("csDetailEmpty").hidden=Boolean(roster);el("csDetail").hidden=!roster;
  if(!roster)return;
  const staff=el("csStaffList"),teacherRows=roster.teachers||[],
    active=teacherRows.filter(row=>row.status==="active"),endedTeachers=teacherRows.filter(row=>row.status==="ended");
  staff.replaceChildren();
  el("csStaffCount").textContent=active.length+" active"+(roster?.primaryTeacherUid?" · Primary set":"")+
    (endedTeachers.length?" · "+endedTeachers.length+" ended":"");
  if(!active.length)staff.append(empty("No active teacher is assigned to this class."));
  if(roster?.primaryNeedsReview&&active.length){
    staff.append(make("p","rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-900",
      "This class has multiple active teachers but no valid explicit Primary Teacher. Choose Make primary before relying on class-lead ownership."));
  }
  for(const row of active){
    const card=make("div","flex items-center justify-between gap-3 rounded-lg border p-3 "+(row.role==="primary"?"border-emerald-200 bg-emerald-50/50":"border-slate-200"));
    const text=make("div","min-w-0");
    text.append(make("strong","block truncate",row.name),
      make("span","block text-xs mt-1 "+(row.role==="primary"?"font-bold text-emerald-800":"text-slate-500"),
        row.role==="primary"?"Primary Teacher":"Co-teacher · shared class access; assessment reviews remain explicitly assigned"));
    const actions=make("div","flex flex-wrap justify-end gap-2");
    if(row.role!=="primary")actions.append(button("Make primary",()=>void setPrimaryTeacher(row),"border border-emerald-200 bg-white text-emerald-700"));
    actions.append(button("Remove",()=>void endAssignment(row),"border border-rose-200 bg-white text-rose-700"));
    card.append(text,actions);staff.append(card);
  }
  if(endedTeachers.length){
    staff.append(make("p","mt-2 text-xs font-extrabold uppercase tracking-wider text-slate-500","Ended teaching assignment history"));
    for(const row of endedTeachers.sort((a,b)=>String(a.name).localeCompare(String(b.name)))){
      const card=make("div","flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3"),
        text=make("div","min-w-0");
      text.append(make("strong","block truncate text-slate-700",row.name),
        make("span","block text-xs mt-1 text-slate-500","Ended assignment · history preserved"));
      card.append(text,button("Restore",()=>void restoreAssignment(row),"border border-emerald-200 bg-white text-emerald-700"));
      staff.append(card);
    }
  }
  const allStudents=roster?.students||[],students=allStudents.filter(row=>row.status==="active"),
    endedStudents=allStudents.filter(row=>row.status==="ended"),rosterHost=el("csRoster"),
    selective=item.rosterMode==="selective";
  rosterHost.replaceChildren();el("csStudentCount").textContent=students.length+" active";
  el("csSelectiveRosterTools").hidden=!selective;
  el("csRosterAuthorityHelp").textContent=selective?
    "This class intentionally uses a selective roster. Add/remove class enrollment here; official section placement is unchanged.":
    item.rosterMode==="section"?
      "This class follows official section placement. Change the student's official registration through Enrollment & Registration.":
      "Classify the roster source above before using the canonical roster workflow.";
  if(!students.length&&!endedStudents.length)rosterHost.append(make("p","p-4 text-sm text-slate-500","No student enrollment exists for this class."));
  else{
    const list=make("div","divide-y divide-slate-100");
    const ordered=[...students].sort((a,b)=>String(a.name).localeCompare(String(b.name)));
    ordered.forEach((row,index)=>{
      const li=make("div","flex items-center justify-between gap-3 px-3 py-2 text-sm"),
        info=make("div","min-w-0 flex gap-3 items-start");
      info.append(make("span","text-slate-400 w-6 text-right",index+1));
      const label=make("div","min-w-0");label.append(make("span","block font-medium truncate",row.name),
        make("span","block text-[11px] text-slate-500 mt-0.5",[row.studentNumber||"",row.accountLinked?"account linked":"no linked account"].filter(Boolean).join(" · ")));
      info.append(label);li.append(info);
      const actions=make("div","flex flex-wrap justify-end gap-2 shrink-0");
      if(row.personId){const profile=make("a","rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold","Student");profile.href=personRoute(row.personId);actions.append(profile);
        const move=make("a","rounded-lg border border-blue-200 bg-white text-blue-800 px-3 py-2 text-xs font-bold","Move / place");move.href=picker.scope.current?.enrollmentMode==="canonical"?adminLink("school-enrollment.html?personId="+encodeURIComponent(row.personId)+"&action=move"):personRoute(row.personId,true);actions.append(move);}
      if(selective){
        const end=button("Remove",()=>void changeSelectiveEnrollment(row,"end_enrollment"),"border border-rose-200 bg-white text-rose-700");
        actions.append(end);
      }
      li.classList.add("flex-wrap");li.append(actions);list.append(li);
    });
    if(selective&&endedStudents.length){
      const history=make("div","bg-slate-50 px-3 py-2 text-xs font-extrabold uppercase text-slate-500","Ended enrollment history");
      list.append(history);
      for(const row of [...endedStudents].sort((a,b)=>String(a.name).localeCompare(String(b.name)))){
        const li=make("div","flex items-center justify-between gap-3 px-3 py-2 text-sm bg-slate-50/50"),
          info=make("div","min-w-0");
        info.append(make("span","block font-medium text-slate-600 truncate",row.name),
          make("span","block text-[11px] text-slate-500 mt-0.5","Ended class enrollment · history preserved"));
        const restore=button("Restore",()=>void changeSelectiveEnrollment(row,"restore_enrollment"),"border border-emerald-200 bg-white text-emerald-700");
        li.append(info,restore);list.append(li);
      }
    }
    rosterHost.append(list);
  }
  renderStudentSearchResults();
  renderTeacherSelectors();
  const adviser=currentAdviser(item),teacherById=teacherMap();
  el("csAdviserCurrent").textContent=adviser?"Adviser: "+(teacherById.get(adviser.teacherUid)?.name||"Assigned"):"Section adviser";
  renderScheduleEditor();
  const rosterMode=item.rosterMode||"legacy",modeSelect=el("csRosterMode"),modeButton=el("csRosterModeSave");
  if(rosterMode==="selective")modeSelect.value="selective";else modeSelect.value="section";
  el("csRosterModeCurrent").textContent=rosterMode==="section"?
    "Official section placement · automatic synchronization":
    rosterMode==="selective"?"Selective / manual roster":"Legacy roster behavior · not yet explicitly classified";
  el("csRosterModeHelp").textContent=rosterMode==="section"?
    "Saving Official section placement again performs a safe synchronization of missing active official placements. Ended enrollment history is never silently restored.":
    rosterMode==="selective"?
      "New section registrations are not automatically added to this class. Switching modes does not remove current students.":
      "Existing classes keep their current behavior. Adopt Official section placement to reconcile the current official section roster, or choose Selective for an intentional exception.";
  modeButton.textContent=rosterMode==="section"&&modeSelect.value==="section"?"Synchronize official roster":"Apply roster source";
  el("csRecordLink").href="school-class-records.html?offeringId="+encodeURIComponent(item.offeringId);
  el("csEnrollmentClassLink").href=enrollmentRoute();
  setDetailTab(detailTab,{replace:true});
}
async function openClass(offeringId){
  if(busy&&!roster&&offeringId!==selectedId)return;
  if(scheduleDirty&&offeringId!==selectedId&&!confirm("Discard unsaved official schedule changes before opening another class?"))return;
  if(offeringId!==selectedId)for(const id of ["csHandoverDetails","csRosterSourceDetails"])el(id).open=false;
  selectedId=offeringId;roster=null;studentSearchResults=[];if(el("csStudentSearchQuery"))el("csStudentSearchQuery").value="";if(el("csStudentSearchStatus"))el("csStudentSearchStatus").textContent="";
  resetScheduleDraft();el("csDetailLoadMessage").textContent="Loading class roster…";el("csDetailRetry").hidden=true;renderDetail();say("Loading class roster…");
  if(window.matchMedia("(max-width:1279px)").matches)requestAnimationFrame(()=>{
    const behavior=window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth";
    el("csDetailPanel")?.scrollIntoView({behavior,block:"start"});
  });
  const url=new URL(location.href);url.searchParams.set("offeringId",offeringId);history.replaceState({},"",url);
  const turn=++epoch;
  try{const result=await scoped("class_roster",{offeringId});if(turn!==epoch||selectedId!==offeringId)return;roster=result;renderDetail();say("Class ready: "+classLabel(selected())+".");}
  catch(error){if(turn===epoch){const message=error?.message||"Class roster could not load.";say(message,true);el("csDetailLoadMessage").textContent=message;el("csDetailRetry").hidden=false;renderDetail();}}
}
async function mutate(action,details,success){
  if(busy||!selected()||!roster)return;setBusy(true);say("Saving class assignment…");
  try{
    await scoped(action,details);
    await loadOverview({preserveSelection:true,force:true});
    say(success);
  }catch(error){say(error?.message||"The class assignment could not be changed.",true);}
  finally{setBusy(false);}
}
async function setPrimaryTeacher(row){
  const item=selected();if(!item||!roster||busy||row.role==="primary")return;
  const reason=await askReason({
    title:"Make Primary Teacher",
    help:"Make "+row.name+" the class lead. Existing assessment-review ownership will not be silently reassigned.",
    defaultValue:"Primary teaching responsibility updated"
  });
  if(reason===null)return;
  setBusy(true);say("Updating class primary teacher…");
  try{
    const result=await scoped("set_primary_teacher",{
      offeringId:item.offeringId,teacherUid:row.teacherUid,expectedRevision:Number(item.revision)||1,reason
    });
    await loadOverview({preserveSelection:true,force:true});
    say(result.alreadyCurrent?row.name+" is already the Primary Teacher.":
      row.name+" is now the Primary Teacher. Existing assessment review ownership was not changed.");
  }catch(error){say(error?.message||"The Primary Teacher could not be changed.",true);}
  finally{setBusy(false);}
}
async function endAssignment(row){
  const reason=await askReason({
    title:"End teaching assignment",
    help:"Remove "+row.name+" from this class while preserving historical teaching and assessment records.",
    defaultValue:"Teaching assignment ended"
  });
  if(reason===null)return;
  await mutate("end_teacher_assignment",{teacherUid:row.teacherUid,offeringId:selectedId,
    expectedRevision:Number(row.revision)||1,reason},"Teacher removed from this class.");
}
async function restoreAssignment(row){
  const reason=await askReason({
    title:"Restore teaching assignment",
    help:"Restore "+row.name+" to this class. Adminerva will re-check the teacher account and official timetable before reactivating the assignment.",
    defaultValue:"Teaching assignment restored"
  });
  if(reason===null)return;
  await mutate("restore_teacher_assignment",{teacherUid:row.teacherUid,offeringId:selectedId,
    expectedRevision:Number(row.revision)||1,reason},"Teacher assignment restored. Current schedule conflicts were rechecked.");
}
async function loadOverview({preserveSelection=false,force=false}={}){
  if(!picker?.scope.current||(busy&&!force))return;invalidatePopulation();const turn=++epoch;say("Loading classes and teaching assignments…");
  try{
    const [result,scheduleResult]=await Promise.all([
      scoped("faculty_workload"),scopedSchedule("admin_overview")
    ]);if(turn!==epoch)return;
    model={teachers:result.teachers||[],offerings:result.offerings||[],advisories:result.advisories||[],sectionCatalog:result.sectionCatalog||null,
      schedules:new Map((scheduleResult.schedules||[]).map(row=>[row.offeringId,row]))};
    renderSummary();fillFilters();renderList();
    const enroll=enrollmentRoute();el("csEnrollmentLink").href=enroll;el("csEnrollmentClassLink").href=enroll;
    const requested=selectedId&&model.offerings.some(row=>row.offeringId===selectedId)?selectedId:"";
    selectedId=requested;roster=null;resetScheduleDraft();renderDetail();
    if(selectedId)await openClass(selectedId);else say(!model.sectionCatalog?"Section catalog incomplete or unavailable. Only configured classes are shown.":model.offerings.length?"":"No active classes. Configure subjects and sections in Academic Configuration.");
  }catch(error){if(turn===epoch){model={teachers:[],offerings:[],advisories:[],sectionCatalog:null,schedules:new Map()};renderSummary();renderList();say(error?.message||"Classes & Scheduling could not load.",true);}}
}
el("csStudentSearchButton").addEventListener("click",()=>void searchStudents());
el("csStudentSearchQuery").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();void searchStudents();}});
el("csScheduleAdd").addEventListener("click",()=>{
  const item=selected();if(!item||busy)return;
  const day=el("csScheduleDay").value,startTime=el("csScheduleStart").value,endTime=el("csScheduleEnd").value,
    room=el("csScheduleRoom").value.trim(),start=minutes(startTime),end=minutes(endTime);
  if(start===null||end===null||start>=end){say("Choose a valid meeting start and later end time.",true);return;}
  const overlap=scheduleDraft.some(row=>row.day===day&&start<minutes(row.endTime)&&minutes(row.startTime)<end);
  if(overlap){say("This class already has an overlapping meeting on "+(dayNames[day]||day)+".",true);return;}
  scheduleDraft.push({day,startTime,endTime,room});
  scheduleDraft.sort((a,b)=>Object.keys(dayNames).indexOf(a.day)-Object.keys(dayNames).indexOf(b.day)||minutes(a.startTime)-minutes(b.startTime));
  scheduleDirty=true;el("csScheduleRoom").value="";renderScheduleEditor();say("Meeting added locally. Save the official schedule to commit it.");
});
el("csScheduleForm").addEventListener("submit",event=>{
  event.preventDefault();const item=selected(),reason=el("csScheduleReason").value.trim();if(!item||busy)return;
  if(reason.length<12){say("Explain the official schedule change in at least 12 characters.",true);return;}
  void (async()=>{
    setBusy(true);say("Checking conflicts and saving the official class schedule…");
    try{
      const saved=await scopedSchedule("save_class_schedule",{offeringId:item.offeringId,meetings:scheduleDraft,
        expectedRevision:scheduleRevision,reason});
      model.schedules.set(item.offeringId,{...saved,yearId:item.yearId,termId:item.termId,programId:item.programId,
        sectionId:item.sectionId,subjectId:item.subjectId});
      scheduleRevision=saved.revision;scheduleDirty=false;el("csScheduleReason").value="";
      renderSummary();renderList();renderScheduleEditor();say("Official class schedule saved. Teacher, section and room conflicts were checked.");
    }catch(error){say(error?.message||"The official class schedule could not be saved.",true);}
    finally{setBusy(false);renderScheduleEditor();}
  })();
});
el("csRosterMode").addEventListener("change",()=>{
  const item=selected();if(!item)return;
  el("csRosterModeSave").textContent=item.rosterMode==="section"&&el("csRosterMode").value==="section"?
    "Synchronize official roster":"Apply roster source";
});
el("csRosterModeForm").addEventListener("submit",event=>{
  event.preventDefault();const item=selected(),rosterMode=el("csRosterMode").value,
    reason=el("csRosterModeReason").value.trim();if(!item||busy)return;
  if(reason.length<12){say("Explain the roster-source change or synchronization in at least 12 characters.",true);return;}
  void (async()=>{
    setBusy(true);say(rosterMode==="section"?"Synchronizing official section placement with this class…":"Saving selective roster mode…");
    try{
      const result=await scoped("set_offering_roster_mode",{
        offeringId:item.offeringId,rosterMode,expectedRevision:Number(item.revision)||1,reason
      });
      el("csRosterModeReason").value="";
      await loadOverview({preserveSelection:true,force:true});
      const added=Number(result.added)||0;
      say(rosterMode==="section"?
        "Official section roster active. "+added+" missing student"+(added===1?" was":"s were")+" added; ended history was not restored.":
        "Selective/manual roster active. Existing enrollments were preserved; future section registrations will not be auto-added.");
    }catch(error){say(error?.message||"Roster source could not be changed.",true);}
    finally{setBusy(false);}
  })();
});
let adviserScope=null,adviserContext=null,adviserRun=0,adviserWriting=false;
function adviserStatus(text,error=false){const node=el("csAdviserStatus");node.textContent=text;node.className="mt-3 text-sm break-words "+(error?"text-rose-700":"text-slate-600");}
async function loadAdviser(){
  if(!adviserScope||adviserWriting||!el("csAdviserDialog").open)return;
  const turn=++adviserRun,scope={...adviserScope};
  adviserContext=null;el("csAdviserForm").hidden=true;el("csAdviserRetry").hidden=true;adviserStatus("Loading adviser…");
  try{
    const context=await scoped("section_adviser_context",scope);
    if(turn!==adviserRun||!el("csAdviserDialog").open)return;
    if(context.sectionId!==scope.sectionId||context.yearId!==scope.yearId)throw Error("Adviser context changed.");
    adviserContext=context;el("csAdviserContext").textContent=context.sectionName+" · "+context.yearName;
    const select=el("csAdviserTeacher");select.replaceChildren(new Option("Choose teacher",""));
    for(const teacher of context.teachers.sort((a,b)=>a.name.localeCompare(b.name)))select.add(new Option(teacher.name,teacher.uid));
    if(context.adviser?.active)select.value=context.adviser.teacherUid;
    el("csAdviserAssigned").textContent=context.adviser?"Current: "+context.adviser.name+(context.adviser.active?"":" (access inactive)"):"No adviser assigned";
    el("csAdviserRemove").hidden=!context.adviser;el("csAdviserSave").disabled=!context.teachers.length;
    el("csAdviserForm").hidden=false;adviserStatus("");
  }catch(error){if(turn===adviserRun){adviserStatus(error?.message||"Adviser unavailable.",true);el("csAdviserRetry").hidden=false;}}
}
async function openAdviser(sectionId,yearId){
  if(busy||adviserWriting||sectionWriting||!picker?.scope.current)return;
  adviserScope={sectionId,yearId};el("csAdviserForm").reset();el("csAdviserContext").textContent="";
  if(!el("csAdviserDialog").open)el("csAdviserDialog").showModal();
  await loadAdviser();
}
async function saveAdviser(ending=false){
  const item=adviserContext,existing=item?.adviser,adviser=existing;
  if(adviserWriting||busy||!item||(!ending&&!el("csAdviserTeacher").value)||(ending&&!adviser))return;
  const teacherUid=el("csAdviserTeacher").value,reason=el("csAdviserReason").value.trim();
  if(reason.length<12||reason.length>140){adviserStatus("Enter a reason of 12–140 characters.",true);el("csAdviserReason").focus();return;}
  if(!confirm(ending?"Remove this section adviser? Subject teachers remain unchanged.":"Save this section adviser for "+item.yearName+"?"))return;
  adviserWriting=true;const controls=[...el("csAdviserDialog").querySelectorAll("button,input,select")],disabled=controls.map(node=>node.disabled);controls.forEach(node=>node.disabled=true);adviserStatus("Saving…");
  try{
    if(ending)await scoped("end_section_adviser",{sectionId:item.sectionId,yearId:item.yearId,expectedRevision:Number(adviser.revision)||1,expectedAdvisoryId:adviser.advisoryId,reason});
    else await scoped("set_section_adviser",{teacherUid,sectionId:item.sectionId,yearId:item.yearId,expectedRevision:Number(existing?.revision)||0,expectedAdvisoryId:existing?.advisoryId||null,reason});
    const changed={sectionId:item.sectionId,yearId:item.yearId};
    // Refresh this relationship only. Do not discard another class's schedule draft.
    let fresh=null;
    try{fresh=await scoped("section_adviser_context",changed);}catch{}
    model.advisories=(model.advisories||[]).filter(row=>row.sectionId!==item.sectionId||row.yearId!==item.yearId);
    const current=fresh?.adviser||(!fresh&&!ending?{teacherUid,active:true}:null);
    if(current)model.advisories.push({...changed,...current,status:"active",teacherActive:current.active});
    const activeClass=selected();
    if(activeClass){const active=currentAdviser(activeClass);el("csAdviserCurrent").textContent=active?"Adviser: "+(teacherMap().get(active.teacherUid)?.name||"Assigned"):"Section adviser";}
    renderList();el("csAdviserDialog").close();adviserScope=null;adviserContext=null;el("csAdviserForm").reset();
    say((ending?"Section adviser removed.":"Section adviser saved.")+(!fresh?" Refresh to verify the latest assignment.":""));
  }catch(error){adviserStatus(error?.message||"Adviser change not confirmed. Refresh before retrying.",true);adviserContext=null;el("csAdviserRetry").hidden=false;}
  finally{adviserWriting=false;controls.forEach((node,index)=>node.disabled=disabled[index]);if(!adviserContext){el("csAdviserSave").disabled=true;el("csAdviserRemove").disabled=true;}}
}
el("csAdviserOpen").addEventListener("click",()=>{const item=selected();if(item)void openAdviser(item.sectionId,item.yearId);});
el("csAdviserClose").addEventListener("click",()=>{if(!adviserWriting)el("csAdviserDialog").close();});
el("csAdviserDialog").addEventListener("cancel",event=>{if(adviserWriting)event.preventDefault();});
el("csAdviserDialog").addEventListener("close",()=>{if(!el("csAdviserDialog").open){++adviserRun;adviserScope=null;adviserContext=null;}});
el("csAdviserRetry").addEventListener("click",()=>void loadAdviser());
el("csAdviserForm").addEventListener("submit",event=>{event.preventDefault();if(event.currentTarget.reportValidity())void saveAdviser();});
el("csAdviserRemove").addEventListener("click",()=>void saveAdviser(true));
el("csAssignForm").addEventListener("submit",event=>{
  event.preventDefault();const teacherUid=el("csAssignTeacher").value;if(!teacherUid||!selectedId)return;
  void (async()=>{
    if(busy)return;setBusy(true);say("Adding teacher to class…");
    try{
      const result=await scoped("assign_teacher",{teacherUid,offeringId:selectedId});
      await loadOverview({preserveSelection:true,force:true});
      say(result.role==="primary"?"Teacher assigned as Primary Teacher. Their teaching load now includes this class.":
        "Teacher added as Co-teacher. Their teaching load includes this class; existing assessment reviews were not reassigned.");
    }catch(error){say(error?.message||"The teacher could not be added to this class.",true);}
    finally{setBusy(false);}
  })();
});
el("csHandoverForm").addEventListener("submit",event=>{
  event.preventDefault();const fromTeacherUid=el("csHandoverFrom").value,toTeacherUid=el("csHandoverTo").value,reason=el("csHandoverReason").value.trim();
  if(!fromTeacherUid||!toTeacherUid){say("Choose both the current and replacement teacher.",true);return;}
  if(fromTeacherUid===toTeacherUid){say("Choose a different replacement teacher.",true);return;}
  if(reason.length<12){say("Explain the teacher change in at least 12 characters.",true);return;}
  void (async()=>{
    if(busy)return;setBusy(true);say("Handing over teaching responsibility…");
    try{
      const fromAssignment=(roster?.teachers||[]).find(row=>row.teacherUid===fromTeacherUid)||null,
        toAssignment=(roster?.teachers||[]).find(row=>row.teacherUid===toTeacherUid)||null;
      if(!fromAssignment){say("The current teaching assignment is no longer in this class. Refresh before handover.",true);return;}
      const result=await scoped("handover_offering",{offeringId:selectedId,fromTeacherUid,toTeacherUid,
        expectedOfferingRevision:Number(selected()?.revision)||1,
        expectedFromRevision:Number(fromAssignment.revision)||1,
        expectedToRevision:toAssignment?(Number(toAssignment.revision)||1):0,reason});
      await loadOverview({preserveSelection:true,force:true});
      say("Teaching assignment handed over. "+result.assessmentCount+" assessment review"+(result.assessmentCount===1?"":"s")+
        " transferred."+(result.primaryTransferred?" Primary Teacher leadership also moved to the replacement.":" Class primary leadership was unchanged."));
    }catch(error){say(error?.message||"Teaching responsibility could not be handed over.",true);}
    finally{setBusy(false);}
  })();
});
el("csReasonForm").addEventListener("submit",event=>{
  event.preventDefault();const value=el("csReasonValue").value.trim();
  if(value.length<12){el("csReasonStatus").textContent="Explain the change in at least 12 characters.";el("csReasonValue").focus();return;}
  closeReasonDialog(value);
});
for(const id of ["csReasonClose","csReasonCancel"])el(id).addEventListener("click",()=>closeReasonDialog(null));
el("csReasonDialog").addEventListener("cancel",event=>{event.preventDefault();closeReasonDialog(null);});
for(const node of [el("csSearch"),el("csTermFilter"),el("csAttentionOnly")])node.addEventListener(node.type==="search"?"input":"change",renderList);
el("csYearFilter").addEventListener("change",()=>{fillFilters();renderList();});
for(const node of document.querySelectorAll("[data-cs-view]"))node.addEventListener("click",()=>setView(node.dataset.csView));
for(const node of document.querySelectorAll("[data-cs-detail-tab]"))node.addEventListener("click",()=>setDetailTab(node.dataset.csDetailTab));
el("csRefresh").addEventListener("click",()=>{if(scheduleDirty&&!confirm("Discard unsaved schedule changes before refreshing?"))return;void loadOverview({preserveSelection:true});});
el("csDetailRetry").addEventListener("click",()=>{if(selectedId&&!busy)void openClass(selectedId);});
el("csDetailClose").addEventListener("click",()=>{if(busy)return;if(scheduleDirty&&!confirm("Discard unsaved schedule changes?"))return;++epoch;selectedId="";roster=null;resetScheduleDraft();const url=new URL(location.href);url.searchParams.delete("offeringId");url.searchParams.delete("panel");history.replaceState({},"",url);renderDetail();});
window.addEventListener("popstate",()=>{
  const query=new URLSearchParams(location.search),next=query.get("view"),panel=query.get("panel");
  focusedTeacherUid=next==="teachers"?String(query.get("teacherUid")||""):"";
  setView(["teachers","sections","schedule"].includes(next)?next:"classes",{replace:true});
  setDetailTab(["team","schedule","roster"].includes(panel)?panel:"team",{replace:true});
});

picker=createTenantSchoolPicker({host:el("csSchoolSwitcher"),status:null,onBeforeChange:async()=>{
  if(busy||sectionWriting||adviserWriting||teacherBatchWriting||scheduleDirty)throw Error("Finish the current administrative change or discard unsaved schedule changes before switching schools.");
  if(el("csSectionRosterDialog").open)el("csSectionRosterDialog").close();clearSectionRoster();sectionScope=null;
  if(el("csAdviserDialog").open)el("csAdviserDialog").close();++adviserRun;adviserScope=null;adviserContext=null;
  if(el("csTeacherBatchDialog").open)el("csTeacherBatchDialog").close();teacherBatchUid="";teacherBatchSelected.clear();
  invalidatePopulation();++epoch;focusedTeacherUid="";el("csAttentionOnly").checked=false;el("csSearch").value="";el("csYearFilter").value="";el("csTermFilter").value="";model={teachers:[],offerings:[],advisories:[],sectionCatalog:null,schedules:new Map()};selectedId="";roster=null;studentSearchResults=[];resetScheduleDraft();renderSummary();renderList();renderDetail();
},onReady:scope=>{if(scope.current?.roles.includes("school_admin")||platformMode()==="assist"){
  const url=new URL(location.href),requestedSchool=url.searchParams.get("schoolId");
  if(requestedSchool&&requestedSchool!==scope.current.schoolId){selectedId="";focusedTeacherUid="";url.searchParams.delete("offeringId");url.searchParams.delete("teacherUid");url.searchParams.delete("panel");}
  url.searchParams.set("schoolId",scope.current.schoolId);history.replaceState({},"",url);void loadOverview();
}else say("School Administrator access is required.",true);}});
window.addEventListener("beforeunload",event=>{if(scheduleDirty||sectionWriting||adviserWriting||teacherBatchWriting){event.preventDefault();event.returnValue="";}});
setView(view,{replace:true});renderSummary();renderDetail();
await auth.authStateReady();
try{const state=await picker.load();if(!auth.currentUser)say("Sign in with a verified School Administrator account.",true);else if(state?.state==="choose_school")say("Choose the school whose classes you want to manage.");}
catch(error){say(error?.message||"Verified school access is unavailable.",true);}
