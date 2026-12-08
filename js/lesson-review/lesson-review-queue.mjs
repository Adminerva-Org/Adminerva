/** Shared submitted-revision preview and queue; never renders teacher-supplied HTML. */
const node=(tag,text="",cls="")=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n;};
const labels={submitted:"Awaiting review",endorsed:"Endorsed · awaiting final approval",approved:"Approved",changes_requested:"Changes requested"};
function textValue(value){return typeof value==="string"?value:typeof value==="number"?String(value):"";}
function action(label,run,report){
 const btn=node("button",label,"av-secondary-button min-h-11");btn.type="button";
 btn.addEventListener("click",async()=>{btn.disabled=true;try{await run();}catch(error){report(error?.message||"The action could not be completed.");}finally{btn.disabled=false;}});return btn;
}
function field(host,label,value){
 const text=textValue(value);if(!text)return;
 host.append(node("h5",label,"font-semibold text-xs text-slate-600 mt-2"),node("p",text,"text-sm whitespace-pre-wrap break-words"));
}
export function lessonReviewPreview(content){
 const p=content?.schema==="adminerva-school-lesson-v1"?content.plan:null,host=node("div","","space-y-3");
 if(!p||!Array.isArray(p.sessions)){host.append(node("p","No structured lesson preview is available.","text-sm"));return host;}
 const overview=node("section","","rounded-lg border p-3");
 overview.append(node("h4","Weekly overview","font-bold"));
 for(const [key,label] of [["teacher_name","Teacher (document name)"],["subject_title","Subject"],["grade_level","Grade"],["school_year","School year"],["academic_term","Term"],["course_week","Week"],["date_range","Dates"]])field(overview,label,p[key]);
 for(const [key,label] of [["topic","Topic"],["content_standard","Content standard"],["performance_standard","Performance standard"],["materials","Materials"]])field(overview,label,p.weekly_overview?.[key]);
 host.append(overview);
 const alignment=p.curriculum_alignment;
 if(alignment?.selections?.length){
  const section=node("section","","rounded-lg border p-3 space-y-2");
  section.append(node("h4","Planned official competencies · version "+alignment.version,"font-bold"));
  field(section,"Curriculum source",alignment.source);
  for(const item of alignment.selections)field(section,"Week "+item.week+" · "+item.code,item.description);
  section.append(node("p","Planned alignment only; not evidence of teaching or mastery.","text-xs text-slate-600"));host.append(section);
 }
 for(const session of p.sessions){
  const block=node("section","","rounded-lg border p-3");
  block.append(node("h4",textValue(session?.session_name)||"Session","font-bold"));
  for(const [key,label] of [["topic","Topic"],["competencies","Competencies"],["objectives","Objectives"],["delivery_mode","Delivery mode"],["motivation","Motivation"],["learning_activities","Activities"],["evaluation","Evaluation"],["remarks","Remarks"],["values_integration","Values integration"]])field(block,label,session?.[key]);
  host.append(block);
 }
 const extra=node("details","","rounded-lg border p-3");extra.append(node("summary","Additional submitted preparation details","font-semibold cursor-pointer"));
 field(extra,"Custom instructions",p.custom_instructions);field(extra,"Saved timetable",p.schedule);
 host.append(extra);return host;
}
export function createLessonReviewQueue({host,call,isCurrent,admin=false,coordinator=false,reviewScope={},uid,onBack}){
 let alive=true,request=0,rows=[],cursor=null,filter=coordinator?"submitted":"",selected=null;
 const reviewer=admin||coordinator,scope=coordinator?"coordinator":admin?"school":"own";
 const current=()=>alive&&isCurrent(),report=message=>{if(current())status.textContent=message;};
 const toolbar=node("div","","flex flex-wrap gap-2 items-center"),status=node("p","","text-sm text-slate-600"),list=node("div","","space-y-3");
 status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const select=node("select","","av-input min-h-11 max-w-full");select.setAttribute("aria-label","Review status");
 for(const [value,label] of [["","All statuses"],...Object.entries(labels)])select.add(new Option(label,value));
 select.value=filter;select.addEventListener("change",()=>{filter=select.value;selected=null;render();});
 toolbar.append(select,action("Refresh",()=>load(true),report));if(onBack)toolbar.append(action("Back to lessons",onBack,report));
 host.replaceChildren(toolbar,status,list);
 async function load(reset=false){
  if(!current())return;
  const run=++request;
  if(reset){rows=[];cursor=null;selected=null;list.replaceChildren();}
  report("Loading submitted lessons…");
  try{
   const page=await call("list_reviews",{...reviewScope,scope,cursor});
   if(!current()||run!==request)return;
   rows.push(...page.reviews);cursor=page.nextCursor||null;render();
  }catch(error){if(current()&&run===request)report(error?.message||"Review list unavailable.");}
 }
 function render(){
  if(!current())return;
  list.replaceChildren();
  const visible=rows.filter(r=>!filter||r.status===filter).sort((a,b)=>(b.submittedAt||0)-(a.submittedAt||0));
  report(visible.length+" matching submission"+(visible.length===1?"":"s")+" loaded"+(cursor?" · more records available":""));
  if(!visible.length)list.append(node("p",cursor?"No matches in the loaded records. Load more to continue.":"No submissions match this status.","text-sm text-slate-500"));
  for(const record of visible){
   const card=node("article","","rounded-xl border p-3 space-y-2"),actions=node("div","","flex flex-wrap gap-2");
   card.append(node("h4",record.title||"Lesson","font-bold break-words"),node("p",[reviewer?(record.ownerName||record.ownerUid):"",record.lessonSummary?.year,record.lessonSummary?.term,"Revision "+record.revision,labels[record.status]||record.status].filter(Boolean).join(" · "),"text-xs text-slate-600 break-words"));
   if(record.coordinatorDecision?.feedback)field(card,"Coordinator feedback",record.coordinatorDecision.feedback);
   if(record.feedback&&record.feedback!==record.coordinatorDecision?.feedback)field(card,"Review feedback",record.feedback);
   card.append(actions);
   actions.append(action("View submitted revision",async()=>{
    const run=request,detail=await call("get_review",{reviewId:record.reviewId,scope});
    if(!current()||run!==request||!card.isConnected)return;
    selected?.remove();const panel=node("div","","border-t pt-3 space-y-3");selected=panel;
    panel.append(node("p","Read-only submitted revision "+detail.revision,"font-semibold text-sm"),lessonReviewPreview(detail.content));
    if(detail.coordinatorDecision?.feedback)field(panel,"Coordinator feedback",detail.coordinatorDecision.feedback);
    if(detail.feedback&&detail.feedback!==detail.coordinatorDecision?.feedback)field(panel,"Review feedback",detail.feedback);
    if(reviewer&&(detail.status==="submitted"||admin&&detail.status==="endorsed")&&detail.ownerUid!==uid){
     const feedback=node("textarea","","block w-full border rounded-lg p-3");feedback.maxLength=4000;feedback.rows=4;feedback.placeholder="Feedback (required when returning for revision)";
     feedback.setAttribute("aria-label","Review feedback");
     const decisions=node("div","","flex flex-wrap gap-2");
     let deciding=false;
     const decide=async decision=>{
      if(deciding||!current())return;
      if(decision==="changes_requested"&&!feedback.value.trim()){report("Enter feedback before returning the lesson.");feedback.focus();return;}
      if(!confirm(decision==="approved"?"Approve this exact submitted revision?":decision==="endorsed"?"Endorse this revision for final school approval?":"Return this exact revision for changes?"))return;
      deciding=true;for(const b of decisions.querySelectorAll("button"))b.disabled=true;
      try{await call("decide_review",{reviewId:detail.reviewId,scope,decision,feedback:feedback.value});if(current())await load(true);}
      finally{deciding=false;for(const b of decisions.querySelectorAll("button"))b.disabled=false;}
     };
     decisions.append(action(coordinator?"Endorse revision":"Approve revision",()=>decide(coordinator?"endorsed":"approved"),report),action("Return for changes",()=>decide("changes_requested"),report));panel.append(feedback,decisions);
    }else if(reviewer&&detail.ownerUid===uid&&["submitted","endorsed"].includes(detail.status))panel.append(node("p","Another authorized reviewer must review your own lesson.","text-sm"));
    panel.append(action("Close preview",async()=>panel.remove(),report));card.append(panel);
   },report));list.append(card);
  }
  if(cursor)list.append(action("Load more submissions",()=>load(),report));
 }
 void load(true);
 return ()=>{alive=false;++request;host.replaceChildren();};
}
