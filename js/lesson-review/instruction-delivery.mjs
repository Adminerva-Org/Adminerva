import {mountMasteryPanel} from "./competency-mastery.mjs?v=20261208-2";
import {mountClassAssessmentAlignment} from "./assessment-curriculum.mjs?v=20261207-1";
import {mountPacingControl} from "./curriculum-pacing.mjs?v=20261207-1";
/** Class meeting ledger. Teacher attestation, not attendance or mastery. */
const n=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const button=(label,run)=>{const b=n("button",label,"av-secondary-button min-h-11");b.type="button";b.onclick=run;return b;};
const field=(label,control)=>{const l=n("label",label,"block font-semibold text-sm");control.className="block w-full border rounded-lg p-2 min-h-11 mt-1 font-normal";l.append(control);return l;};
const labels={conducted:"Conducted",partial:"Partially conducted",not_conducted:"Not conducted",rescheduled:"Rescheduled / carryover",voided:"Voided"};
const modes={in_person:"In person",asynchronous:"Asynchronous",mixed:"Mixed"};
const occurrenceKey=c=>JSON.stringify([c.unitId,c.code]);
function summary(record){return [record.date,record.startTime,labels[record.status]||record.status,modes[record.mode],record.sessionName,record.lessonTitle+" · lesson r"+record.lessonRevision,"record r"+record.revision].filter(Boolean).join(" · ");}
function addHistory(card,record,api,current){
 const host=n("div","","space-y-2");let cursor=null,loaded=false;
 const b=button("Correction history",async()=>{
  b.disabled=true;
  try{const page=await api("delivery_history",{deliveryId:record.deliveryId,cursor});if(!current()||!card.isConnected)return;
   if(!loaded&&!page.records.length)host.textContent="No previous corrections.";
   for(const row of page.records)host.append(n("p",summary(row)+(row.note?" · "+row.note:""),"text-xs break-words"));
   loaded=true;cursor=page.nextCursor;b.hidden=!cursor;b.textContent="Load more corrections";
  }catch(e){host.textContent=e.message;}finally{b.disabled=false;}
 });card.append(b,host);
}
function recordCard(record,api,current){
 const card=n("article","","border rounded-lg p-3 space-y-2");
 card.append(n("h5",summary(record),"font-semibold text-sm break-words"),n("p",(record.slot?.source==="official_current_schedule"?"Matched official timetable revision "+record.slot.scheduleRevision:"Teacher-reported unscheduled meeting")+" · "+(record.delivered?.length||0)+" explicitly reported competency occurrence(s)","text-xs text-slate-600"));
 if(record.delivered?.length)card.append(n("p","Reported covered: "+record.delivered.map(c=>c.code).join(", "),"text-sm break-words"));
 if(record.followUpDate)card.append(n("p","Proposed follow-up: "+record.followUpDate,"text-sm"));
 if(record.note)card.append(n("p",record.note,"text-sm whitespace-pre-wrap break-words"));
 addHistory(card,record,api,current);return card;
}
export function mountDeliveryLedger({host,call,isCurrent,offeringId,scope="teacher"}){
 let alive=true,serial=0,cursor=null,rows=[];
 const current=()=>alive&&isCurrent(),api=(action,fields={})=>call(action,{scope,offeringId,...fields}),status=n("p","","text-sm"),list=n("div","","space-y-2");
 status.setAttribute("role","status");
 const refresh=button("Refresh delivery records",()=>load(true)),more=button("Load more records",()=>load(false));more.hidden=true;
 const coverage=n("p","","text-sm whitespace-pre-wrap");coverage.setAttribute("role","status");
 const check=button("Check reported curriculum delivery",async()=>{check.disabled=true;coverage.textContent="Loading class-specific reported coverage…";try{const result=await api("get_curriculum_delivery_coverage");if(!current()||!coverage.isConnected)return;if(result.limited){coverage.textContent="Record volume exceeds the current reporting limit; no incomplete counts are shown.";return;}const c=result.reported;coverage.textContent=c?c.reportedOccurrences+" of "+c.totalOccurrences+" current-version competency occurrences explicitly reported covered · "+c.conductedMeetings+" conducted/partial meeting(s) · "+c.olderVersionMeetings+" older-version and "+c.unmappedMeetings+" unaligned meeting(s). Teacher attestation only, not independent verification or mastery.":"No official published curriculum for this class.";}catch(e){if(current())coverage.textContent=e.message;}finally{check.disabled=false;}});
 const pacing=n("section","","border rounded-lg p-3 space-y-2");pacing.append(n("h4","Curriculum pacing and follow-up","font-semibold"));mountPacingControl({host:pacing,api,current});
 const assessments=n("details","","border rounded-lg p-3 space-y-2"),assessmentHost=n("div","","space-y-2");assessments.append(n("summary","Assessment competency alignment","font-semibold cursor-pointer"),assessmentHost);
 const disposeAssessments=mountClassAssessmentAlignment({host:assessmentHost,call,isCurrent:current,offeringId,scope,readOnly:true});
 const mastery=n("details","","border rounded-lg p-3 space-y-2"),masteryHost=n("div","","space-y-2");mastery.append(n("summary","Competency performance and mastery indicators","font-semibold cursor-pointer"),masteryHost);
 const disposeMastery=mountMasteryPanel({host:masteryHost,call,isCurrent:current,offeringId,scope});
 host.replaceChildren(n("p","Class-specific teacher attestations. These do not prove attendance, approved curriculum coverage or student mastery.","text-sm text-slate-600"),check,coverage,pacing,assessments,mastery,refresh,status,list,more);
 async function load(reset){
  const run=++serial;refresh.disabled=true;more.disabled=true;
  try{const page=await api("list_delivery",{cursor:reset?null:cursor});if(!current()||run!==serial)return;
   rows=reset?page.records:[...rows,...page.records];cursor=page.nextCursor;list.replaceChildren(...rows.sort((a,b)=>b.date.localeCompare(a.date)||b.startTime.localeCompare(a.startTime)).map(r=>recordCard(r,api,current)));
   status.textContent=rows.length+" delivery record(s)"+(cursor?" loaded · more available":"");if(!rows.length)list.append(n("p","No instructional delivery recorded yet.","text-sm"));
   more.hidden=!cursor;
  }catch(e){if(current()&&run===serial)status.textContent=e.message;}finally{if(current()&&run===serial){refresh.disabled=false;more.disabled=false;}}
 }
 void load(true);return ()=>{alive=false;++serial;disposeMastery();disposeAssessments();host.replaceChildren();};
}
export function mountDeliveryChooser({host,call,isCurrent,scope,options}){
 let active=true,dispose=null;const select=n("select","","w-full border rounded-lg min-h-11"),area=n("div","","space-y-3");
 select.setAttribute("aria-label","Class for instructional delivery");select.add(new Option("Choose class",""));
 for(const item of options)select.add(new Option(item.label,item.offeringId));
 select.onchange=()=>{dispose?.();dispose=null;area.replaceChildren();if(select.value)dispose=mountDeliveryLedger({host:area,call,isCurrent:()=>active&&isCurrent(),scope,offeringId:select.value});};
 host.replaceChildren(select,area);if(options.length===1){select.value=options[0].offeringId;select.onchange();}if(!options.length)area.textContent="No active eligible classes.";
 return ()=>{active=false;dispose?.();host.replaceChildren();};
}
export function mountDeliveryRecorder({host,call,isCurrent,offeringId,resourceId,lessonRevision,plan,uid,initialDate=null,initialTime=null,onOpenOriginal=null}){
 let alive=true,run=0,day=null,busy=false,chosen=null;
 const current=()=>alive&&isCurrent()&&host.isConnected,api=(action,fields={})=>call(action,{offeringId,scope:"teacher",...fields}),status=n("p","","text-sm"),form=n("div","","space-y-3"),date=n("input"),slot=n("select"),details=n("div","","space-y-3"),records=n("div","","space-y-2");
 date.type="date";status.setAttribute("role","status");
 const report=message=>{if(current())status.textContent=message;};
 const start=button("Load meetings",()=>loadDay());
 form.append(field("Instructional date",date),start,details,records);host.replaceChildren(n("h5","Record instructional delivery · saved lesson r"+lessonRevision,"font-bold"),n("p","Choose the meeting that actually occurred. Approval is not required; your record is a teacher attestation.","text-sm"),status,form);
 async function initialize(){
  try{const page=await api("delivery_context");if(!current())return;date.max=page.endDate&&page.endDate<page.today?page.endDate:page.today;if(page.startDate)date.min=page.startDate;date.value=initialDate||date.max;await loadDay();}
  catch(e){report(e.message);}
 }
 async function loadDay(){
  if(busy||!current())return;
  const turn=++run;day=null;chosen=null;details.replaceChildren();records.replaceChildren();start.disabled=true;
  report("Loading official meeting slots and existing records…");
  try{const result=await api("delivery_day",{date:date.value});if(!current()||turn!==run)return;day=result;renderDay();}
  catch(e){report(e.message);}finally{start.disabled=false;}
 }
 date.onchange=()=>{if(!busy)void loadDay();};
 function renderDay(){
  if(!day||!current())return;
  details.replaceChildren();records.replaceChildren();slot.replaceChildren(new Option("Choose meeting",""));
  const choices=new Map(day.meetings.map(m=>[m.startTime,m.startTime+"–"+m.endTime+" · official timetable"]));
  for(const record of day.records)if(!choices.has(record.startTime))choices.set(record.startTime,record.startTime+" · existing record");
  for(const [time,label] of [...choices].sort())slot.add(new Option(label,time));
  slot.add(new Option("Unscheduled / asynchronous meeting","__manual"));
  const editor=n("div","","space-y-2");details.append(field("Class meeting",slot),editor);
  slot.onchange=()=>{if(busy)return;chosen=slot.value;renderEditor(editor);};
  if(initialTime&&choices.has(initialTime)){slot.value=initialTime;initialTime=null;slot.onchange();}
  else if(choices.size===1){slot.value=[...choices.keys()][0];slot.onchange();}
  else if(!choices.size){slot.value="__manual";slot.onchange();}
  report("Date "+day.date+" · "+day.meetings.length+" official slot(s). Current timetable is a suggestion; it does not certify past schedules.");
  for(const record of day.records)records.append(recordCard(record,api,current));
 }
 function renderEditor(editor){
  editor.replaceChildren();if(!chosen)return;
  const manual=chosen==="__manual",time=n("input");time.type="time";time.value=manual?"":chosen;
  const prior=manual?null:day.records.find(r=>r.startTime===chosen);
  if(prior&&(prior.recordedBy!==uid||prior.status!=="voided"&&(prior.resourceId!==resourceId||prior.lessonRevision!==lessonRevision))){
   editor.append(n("p","This slot is already linked to another teacher or saved lesson revision. Its record cannot be silently replaced.","text-sm"));
   if(prior.recordedBy===uid&&onOpenOriginal)editor.append(button("Open original saved revision to correct",()=>onOpenOriginal(prior)));return;
  }
  if(manual)editor.append(field("Actual start time",time),n("p","This is an unscheduled teacher-reported slot, not an official timetable change.","text-xs text-slate-600"));
  const session=n("select"),outcome=n("select"),mode=n("select"),note=n("textarea"),follow=n("input"),competencies=n("div","","space-y-2");
  for(const [index,s] of plan.sessions.entries())session.add(new Option([s.session_name||"Session "+(index+1),s.topic].filter(Boolean).join(" · "),String(index)));
  for(const [value,label] of Object.entries(labels))if(value!=="voided"||prior)outcome.add(new Option(label,value));
  for(const [value,label] of Object.entries(modes))mode.add(new Option(label,value));
  session.value=String(prior?.sessionIndex??0);outcome.value=prior?.status==="voided"?"conducted":prior?.status||"conducted";mode.value=prior?.mode||plan.sessions[Number(session.value)]?.delivery_mode||"in_person";if(!mode.value)mode.value="in_person";
  note.rows=2;note.maxLength=1000;note.value=prior?.note||"";follow.type="date";follow.value=prior?.followUpDate||"";
  const followField=field("Proposed follow-up date (optional)",follow),checks=[];
  competencies.append(n("p","Explicitly report competencies actually covered (optional). A conducted meeting alone does not assert all planned competencies were covered.","text-sm"));
  for(const item of plan.curriculum_alignment?.selections||[]){
   const check=n("input");check.type="checkbox";check.checked=Boolean(prior?.delivered?.some(c=>occurrenceKey(c)===occurrenceKey(item)));const label=n("label","","flex items-start gap-2 text-sm");label.append(check,n("span",item.code+" · "+item.description,"break-words"));checks.push({check,item});competencies.append(label);
  }
  if(checks.length)competencies.append(button("Mark all planned competencies covered",()=>{for(const {check} of checks)check.checked=true;}),button("Clear covered competencies",()=>{for(const {check} of checks)check.checked=false;}));
  else competencies.append(n("p","This saved lesson has no official competency link. The meeting can still be recorded.","text-xs text-slate-600"));
  function sync(){competencies.hidden=!["conducted","partial"].includes(outcome.value);followField.hidden=outcome.value!=="rescheduled";note.placeholder=outcome.value==="voided"?"Reason required to void record":"Optional note visible to academic supervisors";if(plan.sessions[Number(session.value)]?.session_name==="Session Flex")mode.value="asynchronous";}
  session.onchange=sync;outcome.onchange=sync;sync();
  const save=button(prior?"Save correction":"Record delivery",async()=>{
   if(busy||!current())return;
   if(!time.value){report("Choose the actual start time.");return;}
   if(manual&&day.records.some(r=>r.startTime===time.value)){report("Choose the existing slot to correct its record.");return;}
   if(outcome.value==="voided"&&!note.value.trim()){report("Enter a reason to void the record.");return;}
   const payload={date:day.date,startTime:time.value,unscheduled:manual,expectedRevision:prior?.revision||0,expectedScheduleRevision:day.scheduleRevision,resourceId,lessonRevision,sessionIndex:Number(session.value),status:outcome.value,mode:mode.value,note:note.value,followUpDate:outcome.value==="rescheduled"?follow.value||null:null,delivered:competencies.hidden?[]:checks.filter(c=>c.check.checked).map(({item})=>({unitId:item.unitId,code:item.code}))};
   busy=true;const controls=[...form.querySelectorAll("input,textarea,select,button")];controls.forEach(c=>c.disabled=true);
   try{await api("record_delivery",payload);if(current()){busy=false;await loadDay();report("Delivery record saved. Prior corrections are retained.");}}
   catch(e){report(e.message);}finally{busy=false;controls.forEach(c=>c.disabled=false);}
  });
  editor.append(field("Saved lesson session",session),field("Actual outcome",outcome),field("Delivery mode",mode),followField,competencies,field("Note",note),save);
 }
 void initialize();return ()=>{alive=false;++run;host.replaceChildren();};
}
