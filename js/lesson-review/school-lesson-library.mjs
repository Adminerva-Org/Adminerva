import {schoolPlanningCall,decodeSchoolLesson} from "./school-planning-client.mjs?v=20261207-1";
const el=id=>document.getElementById(id);
function node(tag,text="",className=""){const n=document.createElement(tag);n.textContent=text;n.className=className;return n;}
function button(text,action){const b=node("button",text,"av-secondary-button min-h-11");b.type="button";b.addEventListener("click",async()=>{b.disabled=true;try{await action();}catch(error){alert(error.message||"Lesson action failed.");}finally{b.disabled=false;}});return b;}
export async function renderSchoolLessonLibrary({lease,container,summary,isCurrent}){
 const filter=el("modalSyFilter"),selection=filter.value||"__all__";
 for(const id of ["modalOwnerControl","teacherLessonRecoveryPanel","lessonArchiveBtn"])if(el(id))el(id).hidden=true;
 el("savedPlanRecoveryLink")?.classList.add("hidden");
 el("savedPlanIdentity").textContent="Your school lesson library";
 el("savedPlanScope").textContent="Private school preparation · archived lessons remain recoverable.";
 const records=[];let cursor=null,expanded=null;
 async function next(){
  const page=await schoolPlanningCall(lease,"list_owned_lessons",{cursor});
  if(!isCurrent())return;
  records.push(...page.resources);cursor=page.nextCursor;render();
 }
 function render(){
  if(!isCurrent())return;
  const current=filter.value||selection,years=[...new Set(records.map(r=>r.lesson.school_year).filter(Boolean))].sort().reverse();
  filter.replaceChildren(new Option("All school years","__all__"),...years.map(y=>new Option(y,y)));
  filter.value=years.includes(current)?current:"__all__";filter.disabled=!years.length;
  container.replaceChildren();
  const visible=records.filter(r=>filter.value==="__all__"||r.lesson.school_year===filter.value);
  if(summary)summary.textContent=visible.length+" school lessons"+(cursor?" · more available":"")+" · includes archived";
  if(!visible.length)container.append(node("p",cursor?"No lessons on this page. Load more to continue.":"No saved school lessons yet. Create or save a private school lesson.","p-4 text-sm text-slate-600"));
  for(const record of visible){
   const card=node("article","","rounded-lg border p-3 space-y-2"),head=node("h4",record.title||"Lesson","font-bold break-words"),
    info=node("p",[record.lesson.school_year,record.lesson.academic_term,record.lesson.date_range,"Revision "+record.revision,record.status==="archived"?"Archived":""].filter(Boolean).join(" · "),"text-xs text-slate-600"),
    actions=node("div","","flex flex-wrap gap-2");
   card.append(head,info,actions);
   if(record.status==="archived"){
    actions.append(button("Restore",async()=>{await schoolPlanningCall(lease,"restore",{resourceId:record.resourceId,expectedRevision:record.revision});if(isCurrent())await window.openLoadPlanModal();}));
   }else{
    actions.append(button("Open",async()=>{
     const resource=await schoolPlanningCall(lease,"get",{resourceId:record.resourceId});
     if(isCurrent())window.loadSpecificPlan(decodeSchoolLesson(resource,lease.schoolId));
    }),button("History",async()=>{
     const result=await schoolPlanningCall(lease,"history",{resourceId:record.resourceId});
     if(!isCurrent())return;
     expanded?.remove();
     const panel=node("div","","border-t pt-3 space-y-2");expanded=panel;
     panel.append(node("h5","Previous content revisions","text-sm font-bold"));
     if(!result.revisions.length)panel.append(node("p","No earlier content revisions.","text-xs"));
     for(const entry of result.revisions){
      const row=node("div","","flex flex-wrap gap-2 items-center");
      row.append(node("span","Revision "+entry.revision,"text-sm"),button("Load as draft",async()=>{
       if(!confirm("Open this earlier content in the editor? Saving will create a new revision, not rewrite history."))return;
       const historical=await schoolPlanningCall(lease,"get_revision",{resourceId:record.resourceId,revision:entry.revision});
       if(!isCurrent())return;
       if(historical.status!=="active")throw Error("Restore the archived lesson first.");
       if(window.loadSpecificPlan(decodeSchoolLesson(historical,lease.schoolId)))window.markRestoredLessonDraft?.();
      }));panel.append(row);
     }
     card.append(panel);
    }),button("Archive",async()=>{
     if(!confirm("Archive this school lesson? Saved revisions and submitted reviews will remain available."))return;
     await schoolPlanningCall(lease,"archive",{resourceId:record.resourceId,expectedRevision:record.revision});
     if(isCurrent())await window.openLoadPlanModal();
    }));
   }
   container.append(card);
  }
  if(cursor)container.append(button("Load more lessons",next));
 }
 filter.onchange=render;
 container.textContent="Loading private school lessons…";
 await next();
}
