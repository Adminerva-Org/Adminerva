import {mountDeliveryRecorder} from "./instruction-delivery.mjs?v=20261207-3";
import {createLessonReviewQueue,lessonReviewPreview} from "./lesson-review-queue.mjs?v=20261207-3";
import {schoolPlanningCall,decodeSchoolLesson} from "./school-planning-client.mjs?v=20261207-2";
const el=id=>document.getElementById(id);
function node(tag,text="",className=""){const n=document.createElement(tag);n.textContent=text;n.className=className;return n;}
function button(text,action){const b=node("button",text,"av-secondary-button min-h-11");b.type="button";b.addEventListener("click",async()=>{b.disabled=true;try{await action();}catch(error){alert(error.message||"Lesson action failed.");}finally{b.disabled=false;}});return b;}
export async function renderSchoolLessonLibrary({lease,container,summary,isCurrent,deliveryTarget=null}){
 const filter=el("modalSyFilter"),selection=filter.value||"__all__";
 for(const id of ["modalOwnerControl","teacherLessonRecoveryPanel","lessonArchiveBtn"])if(el(id))el(id).hidden=true;
 el("savedPlanRecoveryLink")?.classList.add("hidden");
 el("savedPlanIdentity").textContent="Your school lesson library";
 el("savedPlanScope").textContent="Private school preparation · archived lessons remain recoverable.";
 const records=[];let cursor=null,expanded=null,queueActive=false;
 const call=(action,fields)=>schoolPlanningCall(lease,action,fields);
 async function openDelivery(target){
  let resource;
  try{resource=await call("get",{resourceId:target.resourceId});}catch(error){if(!target.lessonRevision)throw error;}
  if(target.lessonRevision&&resource?.revision!==target.lessonRevision)resource=await call("get_revision",{resourceId:target.resourceId,revision:target.lessonRevision});
  if(!isCurrent())return;
  const plan=decodeSchoolLesson(resource,lease.schoolId),offeringId=plan.offering_id,revision=resource.contentRevision||resource.revision;
  if(!offeringId||plan.class_context?.offeringId!==offeringId)throw Error("Attach this lesson to its assigned class and save before recording delivery.");
  queueActive=true;filter.disabled=true;filter.onchange=null;
  el("savedPlanScope").textContent="Record actual instruction for the saved class context. Private lesson preparation remains private.";
  if(summary)summary.textContent="Instructional delivery";
  const area=node("div","","space-y-3");container.replaceChildren(button("Back to lessons",async()=>{queueActive=false;await window.openLoadPlanModal();}),area);
  mountDeliveryRecorder({host:area,call,isCurrent:()=>queueActive&&isCurrent()&&area.isConnected,offeringId,resourceId:target.resourceId,lessonRevision:revision,plan,uid:lease.uid,initialDate:target.date,initialTime:target.startTime,onOpenOriginal:async prior=>{try{await openDelivery(prior);}catch(e){alert(e.message);}}});
 }
 function openSubmissions(){
  queueActive=true;filter.disabled=true;filter.onchange=null;
  el("savedPlanScope").textContent="My submitted revisions and review feedback.";
  if(summary)summary.textContent="My submissions";
  createLessonReviewQueue({host:container,uid:lease.uid,isCurrent:()=>queueActive&&isCurrent(),call:(action,fields)=>schoolPlanningCall(lease,action,fields),onBack:async()=>{queueActive=false;await window.openLoadPlanModal();}});
 }
 async function next(){
  const page=await schoolPlanningCall(lease,"list_owned_lessons",{cursor});
  if(!isCurrent())return;
  records.push(...page.resources);cursor=page.nextCursor;render();
 }
 function render(){
  if(!isCurrent()||queueActive)return;
  const current=filter.value||selection,years=[...new Set(records.map(r=>r.lesson.school_year).filter(Boolean))].sort().reverse();
  filter.replaceChildren(new Option("All school years","__all__"),...years.map(y=>new Option(y,y)));
  filter.value=years.includes(current)?current:"__all__";filter.disabled=!years.length;
  container.replaceChildren();
  const top=node("div","","flex flex-wrap gap-2");top.append(button("My submissions",async()=>openSubmissions()));container.append(top);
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
    }),button("Record delivery",async()=>openDelivery({resourceId:record.resourceId,lessonRevision:record.revision})),button("Submit for review",async()=>{
     const resource=await schoolPlanningCall(lease,"get",{resourceId:record.resourceId});
     if(!isCurrent()||queueActive||!card.isConnected)return;
     if(resource.revision!==record.revision)throw Error("This lesson changed. Refresh the saved-plan library before submitting.");
     const plan=decodeSchoolLesson(resource,lease.schoolId),offeringId=plan.offering_id;
     if(!offeringId||plan.class_context?.offeringId!==offeringId)throw Error("Open the lesson, choose its assigned class and save before submitting.");
     expanded?.remove();const panel=node("div","","border-t pt-3 space-y-3");expanded=panel;
     const label=[plan.class_context.subjectName,plan.class_context.sectionName,plan.class_context.termName].filter(Boolean).join(" · ");
     panel.append(node("h5","Submit revision "+record.revision,"font-bold"),node("p",label||"Assigned class "+offeringId,"text-sm"),node("p","Only this saved revision is submitted. Its complete saved preparation content, including instructions and notes, will be available to authorized school reviewers. Later edits remain private.","text-sm text-slate-700"),lessonReviewPreview(resource.content));
     panel.append(button("Confirm submission",async()=>{
      if(!isCurrent()||queueActive||!panel.isConnected)return;
      const result=await schoolPlanningCall(lease,"submit_review",{resourceId:record.resourceId,expectedRevision:record.revision,offeringId});
      if(isCurrent()&&!queueActive){alert(result.alreadySubmitted?"This revision was already submitted.":"Saved revision submitted for academic review.");openSubmissions();}
     }),button("Cancel",async()=>panel.remove()));card.append(panel);
    }),button("History",async()=>{
     const result=await schoolPlanningCall(lease,"history",{resourceId:record.resourceId});
     if(!isCurrent()||queueActive||!card.isConnected)return;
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
      }),button("Record delivery",async()=>openDelivery({resourceId:record.resourceId,lessonRevision:entry.revision})));panel.append(row);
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
 if(deliveryTarget){try{await openDelivery(deliveryTarget);return;}catch(error){if(isCurrent())container.replaceChildren(node("p",error.message,"text-sm"),button("Back to lessons",async()=>window.openLoadPlanModal()));return;}}
 await next();
}
