/** Assessment curriculum metadata editor; no grading writes. */
const n=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const btn=(text,run)=>{const b=n("button",text,"av-secondary-button min-h-11");b.type="button";b.onclick=run;return b;};
const field=(text,control)=>{const l=n("label",text,"block text-sm font-semibold");control.className="block w-full border rounded-lg p-2 min-h-11 mt-1 font-normal";l.append(control);return l;};
const occurrence=c=>JSON.stringify([c.unitId,c.code]);
function evidencePanel(host,api,current){
 const area=n("div","","space-y-2"),trigger=btn("View published criterion evidence",async()=>{
  trigger.disabled=true;area.textContent="Reading published Gradebook results…";
  try{
   const data=await api("get_assessment_competency_evidence");if(!current()||!area.isConnected)return;
   if(data.limited){area.textContent="Grade volume exceeds the report limit; no partial results are shown.";return;}
   if(!data.evidence){area.textContent=data.stale?"Rubric changed. Reconcile alignment before interpreting results.":"No current criterion mapping to report.";return;}
   const e=data.evidence;area.replaceChildren(n("p","Curriculum v"+data.version+" · mapping r"+data.mappingRevision+(data.retrospective?" · retrospective annotation":"")+(data.currentVersion?"":" · older publication"),"font-semibold text-sm"),n("p",e.eligibleRows+" eligible published rubric results · "+e.excludedRows+" excluded published rows · "+e.unpublishedRows+" draft rows not counted.","text-sm"),n("p","Read-only aggregate of existing published criterion scores, not independent verification of student work or a mastery decision. Historical scalar/reconstructed grades and ambiguous duplicate student rows are excluded.","text-xs text-slate-600"));
   for(const c of e.competencies){const card=n("article","","border rounded p-2 space-y-1");card.append(n("h5",c.code+" — "+c.description,"font-semibold text-sm break-words"),n("p",c.possible?(100*c.awarded/c.possible).toFixed(1)+"% of mapped criterion points · "+c.awarded.toFixed(2)+" / "+c.possible.toFixed(2):"No eligible published scores","text-sm"),n("p",c.criteria+" criterion/criteria · "+c.gradeCount+" eligible results","text-xs"));area.append(card);}
  }catch(e){if(current())area.textContent=e.message;}finally{trigger.disabled=false;}
 });host.append(trigger,area);
}
export function mountAssessmentAlignment({host,call,isCurrent,taskId,scope="teacher",readOnly=false}){
 let alive=true,run=0,busy=false,dirty=false,model=null;
 const current=()=>alive&&isCurrent()&&host.isConnected,api=(action,fields={})=>call(action,{scope,taskId,...fields}),status=n("p","","text-sm"),body=n("div","","space-y-3");
 status.setAttribute("role","status");const refresh=btn("Refresh alignment",()=>{if(!busy&&(!dirty||confirm("Discard unsaved mappings?")))void load();});
 host.replaceChildren(n("h4","Curriculum alignment","font-bold"),status,refresh,body);
 async function load(version){
  const turn=++run;status.textContent="Loading frozen rubric and official curriculum…";body.replaceChildren();
  try{const result=await api("get_assessment_alignment",version?{version}:{});if(!current()||turn!==run)return;model=result;dirty=false;render();}
  catch(e){if(current()&&turn===run)status.textContent=e.message;}
 }
 function render(){
  if(!current())return;body.replaceChildren();
  status.textContent=model.title+" · frozen blueprint revision "+(model.blueprintRevision||"unavailable")+" · alignment r"+(model.alignment?.revision||0);
  if(!model.publication){body.append(n("p","No published curriculum exists for the assigned class. Publish its official curriculum first.","text-sm"));return;}
  const p=model.publication,old=model.alignment,edit=model.canEdit&&!readOnly;
  body.append(n("p",p.content.title+" · curriculum v"+p.version+(p.version===model.publishedVersion?" (current)":" (older version)"),"font-semibold text-sm"),n("p","Link only the competency actually measured by each rubric criterion. Leave general or unrelated criteria unmapped. This does not change the rubric, student tasks or scores.","text-sm"));
  if(model.stale)body.append(n("p","The frozen rubric/content fingerprint changed. Existing links are not used for evidence until reconciled.","text-sm font-semibold"));
  if(old?.retrospective)body.append(n("p","Existing mapping is a retrospective curriculum annotation.","text-xs"));
  const versions=n("div","","flex flex-wrap gap-2");
  if(edit&&p.version!==model.publishedVersion)versions.append(btn("Select latest publication",()=>{if(!dirty||confirm("Discard unsaved mappings?"))void load(model.publishedVersion);}));
  if(edit&&old&&p.version!==old.version)versions.append(btn("Return to saved publication",()=>{if(!dirty||confirm("Discard unsaved mappings?"))void load(old.version);}));
  body.append(versions);
  const options=p.content.units.flatMap(u=>u.competencies.map(c=>({unitId:u.unitId,code:c.code,label:"Week "+u.week+" · "+c.code+" — "+c.description}))),rows=[];
  for(const criterion of model.rubric){
   const card=n("article","","border rounded-lg p-3 space-y-1"),select=n("select");
   select.add(new Option("Unmapped / not competency-specific",""));
   for(const c of options)select.add(new Option(c.label,occurrence(c)));
   const linked=old?.version===p.version&&!model.stale?old.mappings.find(m=>m.criterionIndex===criterion.index):null;
   select.value=linked?occurrence(linked):"";select.disabled=!edit;select.onchange=()=>{dirty=true;status.textContent="Unsaved curriculum alignment.";};
   card.append(n("h5",criterion.name+" · "+criterion.maximum+" pts","font-semibold text-sm break-words"),field("Official learning competency",select));body.append(card);rows.push({criterion,select});
  }
  if(edit){
   const reason=n("textarea");reason.maxLength=1000;reason.rows=2;reason.placeholder="Reason if assessment was already published or scored";
   const acknowledgement=n("input");acknowledgement.type="checkbox";const check=n("label","","flex gap-2 items-start text-sm");check.append(acknowledgement,n("span","Acknowledge retrospective annotation, if applicable. No existing scores will change."));
   const disclosure=n("details","","border rounded-lg p-3 space-y-2");disclosure.append(n("summary","Retrospective alignment (required for published/scored assessments)","font-semibold text-sm cursor-pointer"),field("Reason",reason),check);
   if(old?.retrospective||model.assessmentPublished)disclosure.open=true;body.append(disclosure);
   const save=btn("Save competency alignment",async()=>{
    if(busy||!current())return;
    const mappings=rows.filter(r=>r.select.value).map(r=>{const [unitId,code]=JSON.parse(r.select.value);return {criterionIndex:r.criterion.index,unitId,code};});
    busy=true;const controls=[...body.querySelectorAll("input,select,textarea,button")];controls.forEach(c=>c.disabled=true);refresh.disabled=true;
    try{await api("save_assessment_alignment",{version:p.version,rubricFingerprint:model.rubricFingerprint,expectedRevision:old?.revision||0,mappings,reason:reason.value,confirmRetrospective:acknowledgement.checked});if(current()){await load();status.textContent="Curriculum alignment saved. Existing grades unchanged.";}}
    catch(e){if(current()){status.textContent=e.message;if(String(e.message).toLowerCase().includes("retrospective"))disclosure.open=true;}}finally{busy=false;controls.forEach(c=>c.disabled=false);refresh.disabled=false;}
   });body.append(save);
  }
  const history=n("div","","space-y-2"),historyButton=btn("Alignment history",async()=>{
   historyButton.disabled=true;try{const data=await api("assessment_alignment_history");if(!current()||!history.isConnected)return;history.replaceChildren();
    if(data.limited){history.textContent="History exceeds the current report limit.";return;}
    if(!data.entries.length)history.textContent="No earlier mappings.";
    for(const entry of data.entries)history.append(n("p","Alignment r"+entry.revision+" · curriculum v"+entry.version+" · "+entry.mappings.length+" linked criteria"+(entry.reason?" · "+entry.reason:""),"text-sm break-words"));
   }catch(e){if(current())history.textContent=e.message;}finally{historyButton.disabled=false;}
  });
  if(old){body.append(historyButton,history);evidencePanel(body,api,current);}
 }
 void load();return {dispose:()=>{alive=false;++run;host.replaceChildren();},hasUnsaved:()=>dirty||busy};
}
export function mountClassAssessmentAlignment({host,call,isCurrent,offeringId,scope,readOnly=false}){
 let alive=true,run=0,selected=null;
 const current=()=>alive&&isCurrent()&&host.isConnected,api=(action,fields={})=>call(action,{scope,offeringId,...fields}),status=n("p","","text-sm"),list=n("div","","space-y-2");
 status.setAttribute("role","status");const load=btn("Load class assessment links",async()=>{
  const turn=++run;load.disabled=true;status.textContent="Loading deployed assessments…";selected?.dispose();selected=null;list.replaceChildren();
  try{const data=await api("list_class_assessment_alignment");if(!current()||turn!==run)return;
   if(data.limited){status.textContent="Class assessment volume exceeds the report limit.";return;}
   status.textContent=data.assessments.length+" school assessments · "+data.assessments.filter(t=>t.mappedCriteria>0).length+" linked";
   for(const task of data.assessments){const card=n("article","","border rounded-lg p-3 space-y-2"),area=n("div","","space-y-2");card.append(n("h5",task.title,"font-semibold text-sm break-words"),n("p",task.mappedCriteria+" mapped criteria"+(task.version?" · curriculum v"+task.version+(task.currentVersion?"":" (older)"):""),"text-xs"),btn("Inspect alignment",()=>{
    if(selected?.hasUnsaved()&&!confirm("Discard unsaved mapping changes?"))return;selected?.dispose();selected=mountAssessmentAlignment({host:area,call,isCurrent:current,taskId:task.taskId,scope,readOnly});
   }),area);list.append(card);}
  }catch(e){if(current()&&turn===run)status.textContent=e.message;}finally{load.disabled=false;}
 });host.append(load,status,list);return ()=>{alive=false;++run;selected?.dispose();host.replaceChildren();};
}
