import {app} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const academics=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
const n=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const key=r=>JSON.stringify([r.subjectId,r.yearId,r.termId]);
export function mountCoordinatorAppointments({host,call,isCurrent,schoolId}){
 let active=true,generation=0,rows=[],cursor=null,scopes=[],teachers=[],busy=false;
 const current=()=>active&&isCurrent(),status=n("p","","text-sm"),list=n("div","","space-y-2"),form=n("div","","grid gap-2 sm:grid-cols-2"),scope=n("select","","w-full border rounded-lg min-h-11"),teacher=n("select","","w-full border rounded-lg min-h-11"),save=n("button","Appoint coordinator","av-primary-button min-h-11"),more=n("button","Load more appointments","av-secondary-button min-h-11");
 status.setAttribute("role","status");scope.setAttribute("aria-label","Subject and academic period");teacher.setAttribute("aria-label","Coordinator teacher");
 function report(msg){if(current())status.textContent=msg;}
 function controls(){const prior=rows.find(r=>key(r)===scope.value);save.disabled=busy||!scope.value||!teacher.value||Boolean(prior?.status==="active")||Boolean(cursor&&!prior);}
 function render(){
  if(!current())return;
  list.replaceChildren();
  for(const row of rows){
   const card=n("article","","rounded-lg border p-3 space-y-2"),expired=row.expiresAtMs<=Date.now();
   card.append(n("strong",[row.subjectName,row.yearName,row.termName].join(" · "),"block break-words"),n("p",row.coordinatorName+" · "+(row.status==="ended"?"Ended":expired?"Expired":"Active")+" · through "+new Date(row.expiresAtMs-1).toISOString().slice(0,10)+" (UTC)","text-sm"));
   if(row.status==="active"){
    const end=n("button","End appointment","av-secondary-button min-h-11");
    end.onclick=async()=>{if(busy||!current()||!confirm("End this coordinator appointment? Previous endorsements and appointment history are retained."))return;busy=true;controls();end.disabled=true;try{await call("end_coordinator_appointment",{subjectId:row.subjectId,yearId:row.yearId,termId:row.termId,expectedRevision:row.revision});await refresh();}catch(e){report(e.message);}finally{busy=false;controls();end.disabled=false;}};
    card.append(end);
   }
   list.append(card);
  }
  if(!rows.length)list.append(n("p","No coordinator appointments recorded.","text-sm text-slate-600"));
  more.hidden=!cursor;controls();
 }
 async function page(reset=false){
  const run=++generation;
  const result=await call("list_coordinator_appointments",{cursor:reset?null:cursor});
  if(!current()||run!==generation)return;
  rows=reset?result.appointments:[...rows,...result.appointments];cursor=result.nextCursor;render();
 }
 async function refresh(){await page(true);}
 async function initialize(){
  report("Loading eligible teachers and academic scope…");save.disabled=true;
  try{
   const [directory,options]=await Promise.all([call("coordinator_options",{}),academics({schoolId,action:"planning_options"})]);
   if(!current())return;
   teachers=directory.teachers;
   scopes=[...new Map((options.data.offerings||[]).filter(r=>r.subjectId&&r.yearId&&r.termId).map(r=>[key(r),r])).values()];
   scope.replaceChildren(new Option("Choose subject and academic period",""),...scopes.map(r=>new Option([r.subjectName,r.yearName,r.termName,r.programName].filter(Boolean).join(" · "),key(r))));
   teacher.replaceChildren(new Option("Choose active teacher",""),...teachers.map(r=>new Option(r.name,r.uid)));
   await refresh();report("One coordinator per subject and academic period. Configure the period end date before appointing. End an appointment before reassigning.");
  }catch(e){report(e.message);}
 }
 const retry=n("button","Refresh appointments","av-secondary-button min-h-11");retry.onclick=()=>{if(!busy)void initialize();};
 more.onclick=async()=>{more.disabled=true;try{await page();}catch(e){report(e.message);}finally{more.disabled=false;}};
 scope.onchange=controls;teacher.onchange=controls;
 save.onclick=async()=>{
  if(!current()||busy||save.disabled)return;
  const selected=scopes.find(r=>key(r)===scope.value),prior=rows.find(r=>key(r)===scope.value);
  if(!selected)return;
  busy=true;controls();
  try{await call("set_coordinator_appointment",{subjectId:selected.subjectId,yearId:selected.yearId,termId:selected.termId,coordinatorUid:teacher.value,expectedRevision:prior?.revision||0});await refresh();report("Coordinator appointed.");}
  catch(e){report(e.message);}finally{busy=false;controls();}
 };
 form.append(scope,teacher,save,retry);host.replaceChildren(status,form,list,more);more.hidden=true;void initialize();
 return ()=>{active=false;++generation;host.replaceChildren();};
}
