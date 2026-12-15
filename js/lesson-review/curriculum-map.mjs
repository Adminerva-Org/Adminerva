import {mountPacingControl} from "./curriculum-pacing.mjs?v=20261207-1";
/** Shared curriculum editor/reader. All official wording is entered by authorized staff, not invented by AI. */
const node=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const label=(name,input)=>{const l=node("label",name,"block text-sm font-semibold");l.append(input);return l;};
const box=(value="",area=false)=>{const e=node(area?"textarea":"input","","block w-full border rounded-lg p-2 mt-1 min-h-11 font-normal");e.value=value;if(area)e.rows=3;return e;};
const btn=(text,run)=>{const e=node("button",text,"av-secondary-button min-h-11");e.type="button";e.onclick=run;return e;};
function renderMap(content){
 const view=node("div","","space-y-3");
 if(!content){view.append(node("p","No published curriculum map for this class yet.","text-sm text-slate-600"));return view;}
 view.append(node("h4",content.title,"font-bold"),node("p","Source: "+(content.source||"Not supplied"),"text-sm break-words whitespace-pre-wrap"));
 for(const unit of content.units||[]){
  const card=node("article","","rounded-lg border p-3 space-y-2");
  card.append(node("h5","Week "+unit.week+" · "+unit.title,"font-bold break-words"));
  if(unit.targetDate)card.append(node("p","Explicit pacing target: "+unit.targetDate,"text-xs"));
  if(unit.contentStandard)card.append(node("p","Content standard: "+unit.contentStandard,"text-sm whitespace-pre-wrap break-words"));
  if(unit.performanceStandard)card.append(node("p","Performance standard: "+unit.performanceStandard,"text-sm whitespace-pre-wrap break-words"));
  const list=node("ul","","list-disc pl-5 text-sm space-y-1");
  for(const c of unit.competencies||[])list.append(node("li",c.code+" — "+c.description,"break-words whitespace-pre-wrap"));
  card.append(list);view.append(card);
 }
 return view;
}
export function mountCurriculumMap({host,call,isCurrent,offeringId,scope="teacher",alignmentEditor=null}){
 let alive=true,serial=0,model=null,busy=false,dirty=false,needsRefresh=false,loading=false;
 const current=()=>alive&&isCurrent(),status=node("p","","text-sm text-slate-600"),context=node("p","","text-sm font-semibold break-words"),body=node("div","","space-y-3");
 status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const report=msg=>{if(current())status.textContent=msg;},edit=scope!=="teacher";
 const api=(action,fields={})=>call(action,{scope,offeringId,...fields});
 const refresh=btn("Refresh curriculum",async()=>{if(busy||loading||dirty&&!confirm("Reload the official record? Unsaved local edits will be replaced only if the refresh succeeds."))return;await load();});
 host.replaceChildren(context,status,refresh,body);
 async function load(){
  const run=++serial;loading=true;body.inert=true;refresh.disabled=true;report("Loading official curriculum…");
  try{const result=await api("get_curriculum_map");if(!current()||run!==serial)return false;model=result;dirty=false;needsRefresh=false;render();return true;}
  catch(error){if(current()&&run===serial)report("Refresh failed. "+(error.message||"Curriculum unavailable.")+(model?" Existing content is retained.":""));return false;}
  finally{if(current()&&run===serial){loading=false;body.inert=false;refresh.disabled=busy;}}
 }
 function render(){
  if(!current())return;body.replaceChildren();
  context.textContent=[model.programName,model.scope.gradeLevel,model.subjectName,model.yearName,model.termName].filter(Boolean).join(" · ");
  report(edit?"Official map shared by sections in this academic scope. Draft edits do not change published instruction.":"Official published curriculum for the selected class.");
  const published=node("details","","border rounded-lg p-3");published.open=!edit;
  published.append(node("summary",model.publishedVersion?"Published version "+model.publishedVersion:"No published version","font-semibold cursor-pointer"),renderMap(model.published?.content));
  if(model.publishedVersion>1){
   const v=node("input","","border rounded p-2 w-24 min-h-11");v.type="number";v.min="1";v.max=String(model.publishedVersion);v.value=String(model.publishedVersion);v.setAttribute("aria-label","Published version number");
   const past=node("div","","space-y-2");
   const open=btn("View version",async()=>{open.disabled=true;try{const data=await api("get_curriculum_version",{version:Number(v.value)});if(current()&&past.isConnected)past.replaceChildren(node("h4","Version "+data.published.version,"font-bold"),renderMap(data.published.content));}catch(e){report(e.message);}finally{open.disabled=false;}});
   published.append(v,open,past);
  }
  body.append(published);
  if(model.publishedVersion){
   const coverage=node("section","","rounded-lg border p-3 space-y-2"),result=node("p","","text-sm whitespace-pre-wrap"),loadCoverage=btn("Check planned coverage",async()=>{
    loadCoverage.disabled=true;result.textContent="Loading submitted-plan alignment…";
    try{
     const data=await api("get_curriculum_planning_coverage");
     if(!current()||!coverage.isConnected)return;
     if(data.publishedVersion!==model.publishedVersion){result.textContent="A new curriculum version was published. Refresh curriculum.";return;}
     if(data.limited){result.textContent="Review volume exceeds the current reporting limit. No incomplete counts are shown.";return;}
     const c=data.planned;if(!c){result.textContent="No published curriculum available.";return;}
     result.textContent=(data.scope==="own_class"?"Your submitted plans for this class:":"Across submitted plans in this curriculum scope (not coverage of every section):")+"\n"+c.approvedOccurrences+" of "+c.totalOccurrences+" planned competency occurrences in approved latest submissions; "+c.pendingOccurrences+" additional pending review; "+c.olderVersionSubmissions+" latest submissions linked to older publications. "+c.representedClasses+" class context(s) represented.\nThis measures planned alignment only—not actual teaching or student mastery.";
    }catch(e){if(current())result.textContent=e.message;}finally{loadCoverage.disabled=false;}
   });
   result.setAttribute("role","status");coverage.append(node("h4","Planned alignment coverage","font-semibold"),loadCoverage,result);body.append(coverage);
   if(edit){const compare=node("section","","rounded-lg border p-3 space-y-2");compare.append(node("h4","Section pacing comparison","font-semibold"));mountPacingControl({host:compare,api,current,compare:true,expectedVersion:model.publishedVersion});body.append(compare);}
  }
  if(!edit){if(alignmentEditor)alignmentEditor({host:body,model,api,current});return;}
  const draft=model.draft||{title:model.subjectName+" · "+model.scope.gradeLevel,source:"",units:[]};
  const form=node("div","","space-y-3"),title=box(draft.title),source=box(draft.source,true),units=node("div","","space-y-3");
  const anchor=box(String(draft.pacingStartWeek??1));anchor.type="number";anchor.min="1";anchor.max="60";title.maxLength=180;source.maxLength=1000;
  const mark=()=>{dirty=true;report(needsRefresh?"Local edits retained · refresh the official record before saving again.":"Unsaved curriculum draft · published version is unchanged.");publish.disabled=true;};
  form.append(node("h4","Working curriculum draft","font-bold"),label("Map title",title),label("Official source / school curriculum reference",source),label("Week number at start of this academic period",anchor),node("p","Default unit targets are calendar week-end dates from the period start. Set individual target dates when the school adjusts pacing.","text-xs text-slate-600"),units);
  const rows=[],unitCount=node("p","","text-sm text-slate-600");
  units.before(unitCount);
  const updateCount=()=>{unitCount.textContent=rows.length+" / 60 units · expand a unit to edit its details.";};
  const lock=flag=>{for(const control of form.querySelectorAll("input,textarea,button"))control.disabled=flag;refresh.disabled=flag;if(!flag){save.disabled=needsRefresh;publish.disabled=needsRefresh||dirty||!model?.revision||model.publishedFromRevision===model.revision;}};
  function add(unit){
   const card=node("details","","rounded-lg border p-3 space-y-2"),week=box(String(unit.week)),name=box(unit.title),cs=box(unit.contentStandard,true),ps=box(unit.performanceStandard,true),competencies=box((unit.competencies||[]).map(c=>c.code+" | "+c.description.replace(/\n/g," ")).join("\n"),true);
   week.type="number";week.min="1";week.max="60";name.maxLength=180;cs.maxLength=4000;ps.maxLength=4000;competencies.placeholder="School or official code | Exact competency wording";
   const target=box(unit.targetDate||"");target.type="date";
   const row={unitId:unit.unitId,week,name,cs,ps,competencies,card,target,original:unit.competencies||[]};rows.push(row);
   const heading=node("summary","","font-semibold cursor-pointer break-words min-h-11");const summarize=()=>{heading.textContent="Week "+(week.value||"—")+" · "+(name.value.trim()||"Untitled unit");};summarize();week.addEventListener("input",summarize);name.addEventListener("input",summarize);card.open=!unit.title;
   card.append(heading,label("Week",week),label("Target date override (optional)",target),label("Unit / topic",name),label("Content standard",cs),label("Performance standard",ps),label("Learning competencies — one code | wording per line",competencies),btn("Remove unit",()=>{if(!confirm("Remove this unit from the working draft? Published versions will remain unchanged."))return;rows.splice(rows.indexOf(row),1);card.remove();updateCount();mark();}));
   units.append(card);updateCount();
  }
  for(const unit of draft.units)add(unit);updateCount();
  const addUnit=btn("Add unit / week",()=>{if(rows.length>=60){report("Maximum 60 units.");return;}add({unitId:crypto.randomUUID(),week:Math.min(60,Math.max(0,...rows.map(r=>Number(r.week.value)||0))+1),title:"",contentStandard:"",performanceStandard:"",competencies:[]});mark();});
  const save=btn("Save curriculum draft",async()=>{
   if(busy||loading||needsRefresh||!current())return;
   let content;
   try{
    content={title:title.value,source:source.value,pacingStartWeek:Number(anchor.value),units:rows.map(r=>({unitId:r.unitId,week:Number(r.week.value),targetDate:r.target.value||null,title:r.name.value,contentStandard:r.cs.value,performanceStandard:r.ps.value,competencies:r.competencies.value.split("\n").filter(line=>line.trim()).map(line=>{const i=line.indexOf("|");if(i<1){r.card.open=true;throw Error("Week "+r.week.value+": enter each competency as code | wording.");}const code=line.slice(0,i).trim(),description=line.slice(i+1).trim();if(!code||!description){r.card.open=true;throw Error("Week "+r.week.value+": enter both a competency code and wording.");}const original=r.original.find(c=>c.code===code&&c.description.replace(/\n/g," ")===description);return {code,description:original?original.description:description};})}))};
    if(!content.title.trim())throw Error("Enter a curriculum title.");
    if(!Number.isInteger(content.pacingStartWeek)||content.pacingStartWeek<1||content.pacingStartWeek>60)throw Error("Enter a first pacing week from 1 to 60.");
    for(const [index,unit] of content.units.entries()){if(!unit.title.trim()||!Number.isInteger(unit.week)||unit.week<1||unit.week>60){rows[index].card.open=true;throw Error("Unit "+(index+1)+": enter a title and week from 1 to 60.");}}
   }catch(e){report(e.message);return;}
   busy=true;lock(true);report("Saving curriculum draft…");
   try{
    await api("save_curriculum_map",{expectedRevision:model.revision,content});
    needsRefresh=true;
    if(current()){if(await load())report("Curriculum draft saved. Published curriculum is unchanged.");else report("Draft save acknowledged, but refresh failed. Local content retained; refresh before another save or publication.");}
   }catch(e){const validation=["invalid-argument","functions/invalid-argument"].includes(e.code);needsRefresh=!validation;report(validation?(e.message||"Check the draft fields."):"Save not verified. "+(e.message||"Request failed.")+" Local content retained; refresh before trying again.");}finally{busy=false;lock(false);}
  });
  const publish=btn("Publish saved draft",async()=>{
   if(busy||loading||needsRefresh||dirty||!current()||!confirm("Publish this saved curriculum as the official version? Previous published versions remain available."))return;
   busy=true;lock(true);
   try{await api("publish_curriculum_map",{expectedRevision:model.revision});needsRefresh=true;if(current()){if(await load())report("Official curriculum published · version "+model.publishedVersion+".");else report("Publication acknowledged, but refresh failed. Refresh to verify the official version.");}}catch(e){const validation=["invalid-argument","functions/invalid-argument"].includes(e.code);needsRefresh=!validation;report(validation?(e.message||"Check publication requirements."):"Publication not verified. "+(e.message||"Request failed.")+" Refresh before trying again.");}finally{busy=false;lock(false);}
  });
  publish.hidden=!model.canPublish;publish.disabled=!model.revision||model.publishedFromRevision===model.revision;
  form.addEventListener("input",mark);
  const actions=node("div","","flex flex-wrap gap-2");actions.append(addUnit,save,publish);form.append(actions);body.append(form);
 }
 void load();return {dispose:()=>{alive=false;++serial;host.replaceChildren();},isBusy:()=>busy||loading,hasUnsaved:()=>dirty||busy||loading||needsRefresh};
}
export function mountCurriculumChooser({host,call,isCurrent,scope,options}){
 let active=true,editor=null,selected="";
 const select=node("select","","w-full border rounded-lg min-h-11"),body=node("div","","mt-3 space-y-3");
 select.setAttribute("aria-label","Curriculum academic scope");
 select.add(new Option("Select curriculum scope",""));
 for(const item of options)select.add(new Option(item.label,item.offeringId));
 select.onchange=()=>{
  if(editor?.isBusy()){select.value=selected;return;}
  if(editor?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?")){select.value=selected;return;}
  editor?.dispose();editor=null;selected=select.value;if(selected)editor=mountCurriculumMap({host:body,call,isCurrent:()=>active&&isCurrent(),scope,offeringId:selected});
 };
 host.replaceChildren(select,body);
 if(options.length===1){select.value=options[0].offeringId;select.onchange();}
 if(!options.length)body.textContent="No eligible class contexts are configured.";
 return {dispose:()=>{active=false;editor?.dispose();host.replaceChildren();},hasUnsaved:()=>Boolean(editor?.hasUnsaved())};
}
