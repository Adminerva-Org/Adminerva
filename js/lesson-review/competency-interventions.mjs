/** Optional instructional follow-up actions in the existing class competency panel. */
const n=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const btn=(label,run)=>{const b=n("button",label,"av-secondary-button min-h-11");b.type="button";b.onclick=run;return b;};
const field=(label,control)=>{const l=n("label",label,"block text-sm font-semibold");control.className="block w-full min-h-11 border rounded p-2 mt-1 font-normal";l.append(control);return l;};
const types={evidence_check:"Collect / verify evidence",reteach:"Reteach",guided_practice:"Guided practice",individual_support:"Individual support",enrichment:"Enrichment"};
const states={not_assessed:"No eligible evidence",evidence_only:"Policy disabled",insufficient_evidence:"Insufficient recent evidence",below_target:"Consistently below target",mixed_evidence:"Mixed performance",consistent_at_target:"Consistently at target"};
const statuses={planned:"Planned",delivered:"Delivered · review pending",closed:"Closed",cancelled:"Cancelled"};
function planFields(existing={}){
 const type=n("select"),activity=n("textarea"),date=n("input"),frequency=n("input");frequency.type="text";frequency.maxLength=160;frequency.value=existing.frequency||"";for(const [value,label] of Object.entries(types))type.add(new Option(label,value));type.value=existing.type||"evidence_check";
 activity.rows=2;activity.maxLength=600;activity.value=existing.activity||"";date.type="date";date.value=existing.targetDate||"";
 const host=n("div","","space-y-2");host.append(field("Instructional action",type),field("Learning activity / support plan",activity),field("Frequency / timeframe (optional)",frequency),field("Follow-up date (optional)",date),n("p","Instructional details only. Do not enter health, guidance, discipline or unrelated personal information.","text-xs text-slate-600"));
 return {host,type,activity,date,value:()=>({type:type.value,activity:activity.value,targetDate:date.value||null,frequency:frequency.value})};
}
export function mountRemediationGroup({host,api,current,competency,onSaved}){
 let serial=0,busy=false,model=null;const status=n("p","","text-sm"),body=n("div","","space-y-2");status.setAttribute("role","status");
 const load=btn("Load learner groups",async()=>{
  if(busy)return;const run=++serial;load.disabled=true;body.replaceChildren();status.textContent="Reading current evidence…";
  try{const data=await api("get_remediation_group",{unitId:competency.unitId,code:competency.code});if(!current()||!host.isConnected||run!==serial)return;model=data;render();}
  catch(e){if(current()&&run===serial)status.textContent=e.message;}finally{load.disabled=false;}
 });host.replaceChildren(n("p","Temporary instructional groups, not permanent ability labels. Review the evidence and choose learners before planning support.","text-xs text-slate-600"),load,status,body);
 function render(){
  body.replaceChildren();
  if(model.limited||!model.learners){status.textContent="Group report unavailable or exceeds current capacity.";return;}
  status.textContent=model.learners.length+" current learners · curriculum v"+model.publishedVersion;
  const groups=n("select");groups.add(new Option("All learners","all"));for(const [key,label] of Object.entries(states))groups.add(new Option(label,key));
  const list=n("div","","space-y-2"),fields=planFields(),checked=new Map(),controls=new Map();
  function eligible(row){return !row.existing||row.existing.owned&&!["planned","delivered"].includes(row.existing.status);}
  function renderLearners(){
   list.replaceChildren();controls.clear();
   const visible=model.learners.filter(row=>groups.value==="all"||row.status===groups.value);
   for(const row of visible){
    const line=n("label","","flex gap-2 items-start border rounded p-2 text-sm"),check=n("input");check.type="checkbox";check.checked=checked.has(row.personId);check.disabled=!eligible(row);
    check.onchange=()=>{if(check.checked){if(checked.size>=30){check.checked=false;status.textContent="Select up to 30 learners per group.";return;}checked.set(row.personId,row);}else checked.delete(row.personId);status.textContent=checked.size+" selected";};
    controls.set(row.personId,check);
    const meta=n("span","","min-w-0 break-words");meta.append(n("strong",row.name,"block"),n("span",states[row.status]+" · "+row.assessmentCount+" distinct recent result(s)"+(row.average===null?"":" · "+row.average.toFixed(1)+"%"),"block text-xs"),n("span",row.recommendation.label+" — "+row.recommendation.reason,"block text-xs"));
    if(row.existing)meta.append(n("span",(statuses[row.existing.status]||row.existing.status)+(row.existing.owned?"":" · owned by another teacher"),"block text-xs"));line.append(check,meta);list.append(line);
   }
   if(!visible.length)list.append(n("p","No learners match this evidence state.","text-sm"));
  }
  groups.onchange=renderLearners;
  const selectVisible=btn("Select visible eligible learners",()=>{for(const row of model.learners.filter(r=>groups.value==="all"||r.status===groups.value))if(eligible(row)&&checked.size<30)checked.set(row.personId,row);renderLearners();status.textContent=checked.size+" selected (maximum 30)";});
  const clear=btn("Clear selection",()=>{checked.clear();renderLearners();status.textContent="No learners selected.";});
  const useSuggested=btn("Use suggested action for selected learners",()=>{const selected=[...checked.values()];if(!selected.length){status.textContent="Select learners first.";return;}const distinct=new Set(selected.map(r=>r.recommendation.type));if(distinct.size!==1){status.textContent="Selected learners have different suggestions. Choose an action appropriate for them.";return;}fields.type.value=[...distinct][0];});
  const save=btn("Save instructional follow-up",async()=>{
   if(busy||!current())return;
   if(!checked.size||!fields.activity.value.trim()){status.textContent="Select learners and describe the learning activity.";return;}
   const payload={...fields.value(),unitId:competency.unitId,code:competency.code,expectedVersion:model.publishedVersion,expectedPolicyRevision:model.policy.revision,learners:[...checked.values()].map(r=>({personId:r.personId,signature:r.signature,expectedRevision:r.existing?.revision||0}))};
   busy=true;const all=[load,...body.querySelectorAll("input,select,textarea,button")];all.forEach(e=>e.disabled=true);
   try{const result=await api("plan_interventions",payload);if(!current()||!host.isConnected)return;if(result.limited||!result.results)throw Error("Plan unavailable. Refresh and retry.");status.textContent=result.results.length+" follow-up record(s) saved. No grades or student assignments changed.";body.replaceChildren();onSaved?.();}
   catch(e){if(current())status.textContent=e.message;}finally{busy=false;all.forEach(e=>e.disabled=false);for(const row of model.learners)if(controls.has(row.personId))controls.get(row.personId).disabled=!eligible(row);}
  });
  body.append(field("Filter learners by evidence",groups),n("div","","flex flex-wrap gap-2"),list,fields.host,useSuggested,save);body.children[1].append(selectVisible,clear);renderLearners();
 }
 return ()=>{++serial;host.replaceChildren();};
}
export function mountInterventionLedger({host,api,current,scope}){
 let serial=0,busy=false,rows=[],version=0;const status=n("p","","text-sm"),list=n("div","","space-y-2"),filter=n("select");
 status.setAttribute("role","status");for(const [key,label] of Object.entries({open:"Active follow-ups",all:"All visible records",planned:"Planned",delivered:"Awaiting review",closed:"Closed",cancelled:"Cancelled"}))filter.add(new Option(label,key));
 const refresh=btn("Load follow-up records",()=>load());host.replaceChildren(n("p","Teacher-confirmed plans, delivery and review. No student notification, assessment or score is created automatically.","text-xs text-slate-600"),refresh,status,list);
 if(scope==="teacher"){host.insertBefore(field("Filter records",filter),list);filter.onchange=render;}
 async function load(){
  if(busy)return;const run=++serial;refresh.disabled=true;status.textContent="Loading instructional follow-up…";list.replaceChildren();
  try{const data=await api("list_interventions");if(!current()||!host.isConnected||run!==serial)return;if(data.limited){status.textContent="Report exceeds current capacity.";return;}
   version=data.publishedVersion;rows=data.records||[];const c=data.summary;status.textContent=[c.planned+" planned",c.delivered+" awaiting review",c.closed+" closed",c.cancelled+" cancelled",c.olderVersion+" older publication"].join(" · ")+(scope==="teacher"&&data.unavailableCount?" · "+data.unavailableCount+" record(s) outside your current ownership/roster":"");if(scope==="teacher")render();
  }catch(e){if(current()&&run===serial)status.textContent=e.message;}finally{refresh.disabled=false;}
 }
 function render(){
  list.replaceChildren();
  for(const row of rows.filter(r=>filter.value==="all"||filter.value==="open"&&["planned","delivered"].includes(r.status)||filter.value===r.status)){
   const card=n("article","","border rounded-lg p-3 space-y-2"),editor=n("div","","space-y-2");
   card.append(n("h5",row.studentName+" · "+row.code,"font-semibold text-sm break-words"),n("p",row.description,"text-xs break-words"),n("p",(statuses[row.status]||row.status)+" · cycle "+row.cycle+" · r"+row.revision+" · curriculum v"+row.version+(row.version!==version?" (older)":"")+(row.targetDate?" · follow-up "+row.targetDate:""),"text-sm"),n("p",types[row.type]+" — "+row.activity,"text-sm whitespace-pre-wrap break-words"),n("p","Baseline: "+(states[row.baseline?.status]||"Unavailable")+" · "+(row.baseline?.assessmentCount||0)+" recent distinct result(s) · policy r"+(row.baseline?.policyRevision||0),"text-xs"));
   if(row.frequency)card.append(n("p","Frequency / timeframe: "+row.frequency,"text-sm whitespace-pre-wrap break-words"));
   if(row.deliveryNote)card.append(n("p","Delivery narrative: "+row.deliveryNote,"text-sm whitespace-pre-wrap break-words"));
   if(row.closureType)card.append(n("p",row.closureType==="reviewed_with_later_publication"?"Reviewed with later published evidence":"Closed without later eligible evidence","text-xs"));
   if(row.reviewNote)card.append(n("p",row.reviewNote,"text-sm whitespace-pre-wrap break-words"));
   async function update(transition,fields={}){
    if(busy||!current())return;busy=true;const controls=[refresh,filter,...list.querySelectorAll("button,input,textarea,select")];controls.forEach(e=>e.disabled=true);
    try{const result=await api("update_intervention",{interventionId:row.interventionId,expectedRevision:row.revision,transition,...fields});if(!result.revision)throw Error("Follow-up could not be updated; refresh before retrying.");busy=false;await load();}
    catch(e){if(current())status.textContent=e.message;}finally{busy=false;controls.forEach(e=>e.disabled=false);}
   }
   const actions=n("div","","flex flex-wrap gap-2");
   if(row.status==="planned"&&row.version===version){
    actions.append(btn("Edit plan",()=>{const fields=planFields(row);editor.replaceChildren(fields.host,btn("Save changes",()=>update("edit",fields.value())));}),btn("Record delivery",()=>{const note=n("textarea");note.rows=3;note.maxLength=600;editor.replaceChildren(field("Brief instructional delivery narrative (optional)",note),btn("Confirm delivery",()=>update("delivered",{deliveryNote:note.value})));}));
   }
   if(row.status==="delivered"&&row.version===version)actions.append(btn("Review and close",()=>{
    const note=n("textarea"),check=n("input");note.rows=2;note.maxLength=600;check.type="checkbox";const l=n("label","","flex gap-2 text-sm");l.append(check,n("span","Allow closure without later eligible published evidence (if none is available)."));
    editor.replaceChildren(n("p","The server checks later eligible published results. A later publication does not prove learning occurred after intervention. Record your instructional conclusion.","text-xs"),field("Review conclusion",note),l,btn("Close follow-up",()=>update("close",{note:note.value,confirmWithoutEvidence:check.checked})));
   }));
   if(["planned","delivered"].includes(row.status))actions.append(btn("Cancel",()=>{const note=n("textarea");note.rows=2;note.maxLength=600;editor.replaceChildren(field("Cancellation reason",note),btn("Confirm cancellation",()=>update("cancel",{note:note.value})));}));
   actions.append(btn("History",async()=>{editor.textContent="Loading history…";try{const result=await api("intervention_history",{interventionId:row.interventionId});if(!current()||!editor.isConnected)return;editor.replaceChildren();if(result.limited){editor.textContent="History exceeds current capacity.";return;}if(!result.entries.length)editor.textContent="No previous revisions.";for(const old of result.entries)editor.append(n("p","r"+old.revision+" · cycle "+old.cycle+" · "+statuses[old.status]+" · "+old.activity+(old.frequency?" · "+old.frequency:"")+(old.deliveryNote?" · "+old.deliveryNote:"")+(old.reviewNote?" · "+old.reviewNote:""),"text-sm break-words"));}catch(e){if(current())editor.textContent=e.message;}}));
   card.append(actions,editor);list.append(card);
  }
  if(!list.children.length)list.append(n("p","No records match this filter.","text-sm"));
 }
 return {refresh:load,dispose:()=>{++serial;host.replaceChildren();}};
}
