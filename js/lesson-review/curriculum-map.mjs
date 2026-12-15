import {competencyLines,parseCompetencies,validateDraft,summarizeDraft,encodeExchange,decodeExchange,filterAcademicOptions,prepareRollover,parseCurriculumCsv,CSV_COLUMNS} from "./curriculum-exchange.mjs?v=20261215-4";
import {mountPacingControl} from "./curriculum-pacing.mjs?v=20261207-1";
/** Shared curriculum editor/reader. All official wording is entered by authorized staff, not invented by AI. */
const node=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const label=(name,input)=>{const l=node("label",name,"block text-sm font-semibold");l.append(input);return l;};
const box=(value="",area=false)=>{const e=node(area?"textarea":"input","","block w-full border rounded-lg p-2 mt-1 min-h-11 font-normal");e.value=value;if(area)e.rows=3;return e;};
const btn=(text,run)=>{const e=node("button",text,"av-secondary-button min-h-11");e.type="button";e.onclick=run;return e;};
function downloadFile(value,filename,type){
 const url=URL.createObjectURL(new Blob([value],{type}));
 try{const link=document.createElement("a");link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();}
 finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
function downloadMap(content,context,filename){downloadFile(encodeExchange(content,context),filename,"application/json");}
function printMap(content,context,state){
 const popup=window.open("","_blank");
 if(!popup)throw Error("Allow the print window in your browser and try again.");
 popup.opener=null;
 const doc=popup.document;doc.title="Curriculum map · "+state;
 const style=doc.createElement("style");style.textContent="body{font:11pt Arial,sans-serif;color:#111;margin:24px;line-height:1.45}h1{font-size:20pt}h2{font-size:14pt;break-after:avoid}h3{font-size:12pt;break-after:avoid}p,li{white-space:pre-wrap;overflow-wrap:anywhere}li{margin-bottom:4pt}section{border-top:1px solid #aaa;margin-top:14pt}button{padding:8px 12px}@media print{button{display:none}body{margin:0}@page{margin:15mm}}";doc.head.append(style);
 const add=(parent,tag,value)=>{const e=doc.createElement(tag);e.textContent=value;parent.append(e);return e;};
 const print=add(doc.body,"button","Print / save as PDF");print.onclick=()=>popup.print();
 add(doc.body,"h1",content.title);add(doc.body,"p",state+" · "+context);add(doc.body,"p","Source: "+(content.source||"Not supplied"));add(doc.body,"p","First pacing week: "+(content.pacingStartWeek??1));
 for(const unit of content.units){const section=add(doc.body,"section","");add(section,"h2","Week "+unit.week+" · "+unit.title);if(unit.targetDate)add(section,"p","Explicit target: "+unit.targetDate);if(unit.contentStandard)add(section,"p","Content standard: "+unit.contentStandard);if(unit.performanceStandard)add(section,"p","Performance standard: "+unit.performanceStandard);add(section,"h3","Learning competencies");const list=add(section,"ul","");for(const c of unit.competencies)add(list,"li",c.code+" — "+c.description);}
}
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
export function mountCurriculumMap({host,call,isCurrent,offeringId,scope="teacher",alignmentEditor=null,curriculumSources=[]}){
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
  if(model.published?.content)published.append(btn("Export published map",()=>{try{downloadMap(model.published.content,context.textContent,"curriculum-published-v"+model.publishedVersion+".json");}catch(e){report(e.message);}}),btn("Print published map",()=>{try{printMap(model.published.content,context.textContent,"Published version "+model.publishedVersion);}catch(e){report(e.message);}}));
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
  const mark=()=>{dirty=true;readiness.textContent="Draft changed. Check publication readiness before saving or publishing.";report(needsRefresh?"Local edits retained · refresh the official record before saving again.":"Unsaved curriculum draft · published version is unchanged.");publish.disabled=true;};
  form.append(node("h4","Working curriculum draft","font-bold"),label("Map title",title),label("Official source / school curriculum reference",source),label("Week number at start of this academic period",anchor),node("p","Default unit targets are calendar week-end dates from the period start. Set individual target dates when the school adjusts pacing.","text-xs text-slate-600"),units);
  const rows=[],unitCount=node("p","","text-sm text-slate-600"),readiness=node("p","","text-sm break-words");
  const savedReady=()=>{try{validateDraft(model.draft,{publish:true});return true;}catch{return false;}};
  units.before(unitCount);
  const updateCount=()=>{unitCount.textContent=rows.length+" / 60 units · expand a unit to edit its details.";};
  const lock=flag=>{for(const control of form.querySelectorAll("input,textarea,button"))control.disabled=flag;refresh.disabled=flag;if(!flag){save.disabled=needsRefresh;apply.disabled=!pending||needsRefresh;publish.disabled=needsRefresh||dirty||!model?.revision||model.publishedFromRevision===model.revision||!savedReady();}};
  function add(unit){
   const card=node("details","","rounded-lg border p-3 space-y-2"),week=box(String(unit.week)),name=box(unit.title),cs=box(unit.contentStandard,true),ps=box(unit.performanceStandard,true),competencies=box(competencyLines(unit.competencies||[]),true);
   week.type="number";week.min="1";week.max="60";name.maxLength=180;cs.maxLength=4000;ps.maxLength=4000;competencies.placeholder="School or official code | Exact competency wording";
   const target=box(unit.targetDate||"");target.type="date";
   const row={unitId:unit.unitId,week,name,cs,ps,competencies,card,target,original:unit.competencies||[]};rows.push(row);
   const heading=node("summary","","font-semibold cursor-pointer break-words min-h-11");const summarize=()=>{heading.textContent="Week "+(week.value||"—")+" · "+(name.value.trim()||"Untitled unit");};summarize();week.addEventListener("input",summarize);name.addEventListener("input",summarize);card.open=!unit.title;
   card.append(heading,label("Week",week),label("Target date override (optional)",target),label("Unit / topic",name),label("Content standard",cs),label("Performance standard",ps),label("Learning competencies — paste two spreadsheet columns or one code | wording per line",competencies),btn("Remove unit",()=>{if(!confirm("Remove this unit from the working draft? Published versions will remain unchanged."))return;rows.splice(rows.indexOf(row),1);card.remove();updateCount();mark();}));
   units.append(card);updateCount();
  }
  for(const unit of draft.units)add(unit);updateCount();
  const addUnit=btn("Add unit / week",()=>{if(rows.length>=60){report("Maximum 60 units.");return;}add({unitId:crypto.randomUUID(),week:Math.min(60,Math.max(0,...rows.map(r=>Number(r.week.value)||0))+1),title:"",contentStandard:"",performanceStandard:"",competencies:[]});mark();});
  function readDraft(){
   return validateDraft({title:title.value,source:source.value,pacingStartWeek:Number(anchor.value),units:rows.map(r=>{
    let parsed;try{parsed=parseCompetencies(r.competencies.value,r.original);}catch(e){r.card.open=true;throw Error("Week "+r.week.value+": "+e.message);}
    return {unitId:r.unitId,week:Number(r.week.value),targetDate:r.target.value||null,title:r.name.value,contentStandard:r.cs.value,performanceStandard:r.ps.value,competencies:parsed};
   })});
  }
  function checkReadiness(){
   try{const content=readDraft(),counts=summarizeDraft(content);
    try{validateDraft(content,{publish:true});readiness.textContent=counts.units+" units · "+counts.occurrences+" competency occurrences · "+counts.uniqueCodes+" distinct codes. Local publication checks passed. Academic-period dates, current revision and authority are still verified by the server.";}
    catch(e){readiness.textContent="Not ready for publication: "+e.message;}
   }catch(e){readiness.textContent="Draft needs attention: "+e.message;}
  }
  const save=btn("Save curriculum draft",async()=>{
   if(busy||loading||needsRefresh||!current())return;
   let content;
   try{content=readDraft();}catch(e){report(e.message);checkReadiness();return;}
   busy=true;lock(true);report("Saving curriculum draft…");
   try{
    await api("save_curriculum_map",{expectedRevision:model.revision,content});
    needsRefresh=true;
    if(current()){if(await load())report("Curriculum draft saved. Published curriculum is unchanged.");else report("Draft save acknowledged, but refresh failed. Local content retained; refresh before another save or publication.");}
   }catch(e){const validation=["invalid-argument","functions/invalid-argument"].includes(e.code);needsRefresh=!validation;report(validation?(e.message||"Check the draft fields."):"Save not verified. "+(e.message||"Request failed.")+" Local content retained; refresh before trying again.");}finally{busy=false;lock(false);}
  });
  const publish=btn("Publish saved draft",async()=>{
   if(busy||loading||needsRefresh||dirty||!savedReady()||!current()||!confirm("Publish this saved curriculum as the official version? Previous published versions remain available."))return;
   busy=true;lock(true);
   try{await api("publish_curriculum_map",{expectedRevision:model.revision});needsRefresh=true;if(current()){if(await load())report("Official curriculum published · version "+model.publishedVersion+".");else report("Publication acknowledged, but refresh failed. Refresh to verify the official version.");}}catch(e){const validation=["invalid-argument","functions/invalid-argument"].includes(e.code);needsRefresh=!validation;report(validation?(e.message||"Check publication requirements."):"Publication not verified. "+(e.message||"Request failed.")+" Refresh before trying again.");}finally{busy=false;lock(false);}
  });
  publish.hidden=!model.canPublish;publish.disabled=!model.revision||model.publishedFromRevision===model.revision||!savedReady();
  readiness.setAttribute("role","status");
  const exchange=node("details","","border rounded-lg p-3 space-y-2"),file=node("input","","block w-full min-w-0 text-sm"),preview=node("div","","space-y-2"),exchangeStatus=node("p","","text-sm break-words");
  file.type="file";file.accept=".json,.csv,application/json,text/csv";file.setAttribute("aria-label","Import curriculum JSON or CSV");
  exchangeStatus.setAttribute("role","status");
  let importSerial=0,pending=null;
  const keepDates=node("input");keepDates.type="checkbox";keepDates.checked=false;
  const dateChoice=node("label","","flex items-start gap-2 text-sm");dateChoice.append(keepDates,node("span","Keep explicit target dates (only if valid for the destination academic period).","min-w-0"));
  const apply=btn("Replace working draft with preview",()=>{
   if(!pending||busy||loading||needsRefresh||!current())return;
   if(!confirm("Replace the local working draft with this preview? The official publication and previous versions are unchanged. Review the target context before saving."))return;
   const {content,removedDates}=prepareRollover(pending.content,{clearDates:!keepDates.checked});
   title.value=content.title;source.value=content.source;anchor.value=String(content.pacingStartWeek);rows.splice(0);units.replaceChildren();
   for(const unit of content.units)add(unit);updateCount();pending=null;file.value="";preview.replaceChildren();apply.disabled=true;
   mark();checkReadiness();exchangeStatus.textContent="Imported into the local working draft only. "+removedDates+" explicit target date(s) cleared. Review and save explicitly.";
  });
  apply.disabled=true;
  function showImportPreview(){
   if(!pending)return;
   const result=prepareRollover(pending.content,{clearDates:!keepDates.checked}),c=summarizeDraft(result.content);
   preview.replaceChildren(node("p","Source context: "+(pending.context||"Not supplied")+" · target: "+context.textContent,"text-sm break-words"),node("p",c.units+" units · "+c.occurrences+" competency occurrences · "+c.uniqueCodes+" distinct codes. This replaces "+rows.length+" local unit(s). "+result.removedDates+" explicit date(s) will be cleared.","text-sm"),renderMap(result.content));
  }
  keepDates.onchange=showImportPreview;
  file.onchange=async()=>{
   const run=++importSerial;pending=null;apply.disabled=true;preview.replaceChildren();const selected=file.files?.[0];
   if(!selected){exchangeStatus.textContent="";return;}
   if(selected.size>1000000){exchangeStatus.textContent="Choose a JSON file no larger than 1 MB.";return;}
   exchangeStatus.textContent="Validating import…";
   try{const metadata={title:title.value,source:source.value,pacingStartWeek:Number(anchor.value)};const value=await selected.text();const result=/\.csv$/i.test(selected.name)?{context:"CSV · current draft title, source and pacing start",content:parseCurriculumCsv(value,metadata)}:decodeExchange(value);if(!current()||run!==importSerial||!file.isConnected)return;
    pending=result;keepDates.checked=false;showImportPreview();
    exchangeStatus.textContent="Preview validated locally. No school data has been changed.";apply.disabled=busy||loading||needsRefresh;
   }catch(e){if(current()&&run===importSerial)exchangeStatus.textContent=e.message;}
  };
  const csvTemplate=btn("Download CSV template",()=>downloadFile(CSV_COLUMNS.join(",")+"\r\nunit-1,1,Unit title,,,,,\r\n","curriculum-template.csv","text/csv;charset=utf-8"));
  const printDraft=btn("Print working draft",()=>{try{printMap(readDraft(),context.textContent,"WORKING DRAFT · NOT PUBLISHED");}catch(e){report(e.message);}});
  const template=btn("Download JSON template",()=>{try{downloadMap({title:"Curriculum title",source:"",pacingStartWeek:1,units:[{unitId:"unit-1",week:1,title:"Unit title",contentStandard:"",performanceStandard:"",competencies:[]}]},context.textContent,"curriculum-template.json");}catch(e){report(e.message);}});
  const exportDraft=btn("Export working draft",()=>{try{downloadMap(readDraft(),context.textContent,"curriculum-working-draft.json");}catch(e){report(e.message);}});
  exchange.append(node("summary","Import / export curriculum","font-semibold cursor-pointer min-h-11"),node("p","Use the versioned JSON or CSV template, or export an existing map. CSV imports use the current draft title, source and first pacing week; enter these before preview. Import previews content only; it cannot change school, permissions, grades or published versions. For academic-year rollover, export the old map and import it into the new eligible context. Explicit target dates are cleared by default; the destination calendar determines new default targets.","text-sm"),template,csvTemplate,exportDraft,printDraft,file,dateChoice,exchangeStatus,preview,apply);
  if(scope==="school"&&curriculumSources.some(o=>o.offeringId!==offeringId)){
   const sourceSearch=node("input","","block w-full border rounded p-2 min-h-11"),sourceSelect=node("select","","block w-full border rounded p-2 min-h-11");
   sourceSearch.type="search";sourceSearch.placeholder="Search source subject, year or period";sourceSearch.setAttribute("aria-label","Search source curriculum");sourceSelect.setAttribute("aria-label","Choose source curriculum");
   const filterSources=()=>{const list=filterAcademicOptions(curriculumSources.filter(o=>o.offeringId!==offeringId),sourceSearch.value);sourceSelect.replaceChildren(new Option("Choose an eligible source map",""),...list.map(o=>new Option(o.label,o.offeringId)));};
   sourceSearch.oninput=filterSources;filterSources();
   const fetchSource=btn("Preview published source",async()=>{
    if(busy||loading||needsRefresh||!current()||!sourceSelect.value)return;
    const sourceId=sourceSelect.value,run=++importSerial;pending=null;apply.disabled=true;preview.replaceChildren();file.value="";fetchSource.disabled=true;exchangeStatus.textContent="Loading published source…";
    try{const data=await api("get_curriculum_map",{offeringId:sourceId});if(!current()||run!==importSerial||!exchange.isConnected)return;
     if(!data.published?.content)throw Error("The selected source has no published curriculum.");
     if(data.schoolId!==model.schoolId||data.mapId===model.mapId)throw Error("Choose a different curriculum context in this school.");
     pending={context:[data.programName,data.scope.gradeLevel,data.subjectName,data.yearName,data.termName,"Published version "+data.publishedVersion].filter(Boolean).join(" · "),content:validateDraft(data.published.content)};
     keepDates.checked=false;showImportPreview();exchangeStatus.textContent="Published source preview loaded. No school data changed.";apply.disabled=busy||loading||needsRefresh;
    }catch(e){if(current()&&run===importSerial)exchangeStatus.textContent=e.message;}finally{fetchSource.disabled=false;}
   });
   const sourceTools=node("div","","border rounded p-2 space-y-2");sourceTools.append(node("h5","Reuse a published curriculum in this school","font-semibold text-sm"),sourceSearch,sourceSelect,fetchSource);exchange.append(sourceTools);
   form.addEventListener("input",event=>{if(event?.target===sourceSearch||event?.target===sourceSelect)event.stopImmediatePropagation?.();});
  }
  form.addEventListener("input",event=>{if(event?.target===file||event?.target===keepDates)return;mark();});
  
  const actions=node("div","","flex flex-wrap gap-2");actions.append(addUnit,save,publish);form.append(exchange,btn("Check publication readiness",checkReadiness),readiness,actions);body.append(form);checkReadiness();
 }
 void load();return {dispose:()=>{alive=false;++serial;host.replaceChildren();},isBusy:()=>busy||loading,hasUnsaved:()=>dirty||busy||loading||needsRefresh};
}
export function mountCurriculumChooser({host,call,isCurrent,scope,options}){
 let active=true,editor=null,selected="";
 const select=node("select","","w-full border rounded-lg min-h-11"),search=node("input","","w-full border rounded-lg p-2 min-h-11"),matches=node("p","","text-sm text-slate-600"),body=node("div","","mt-3 space-y-3");
 select.setAttribute("aria-label","Curriculum academic scope");
 search.type="search";search.placeholder="Search subject, grade or period";search.setAttribute("aria-label","Search academic scope");matches.setAttribute("role","status");
 const filter=()=>{const list=filterAcademicOptions(options,search.value,selected);select.replaceChildren(new Option("Select curriculum scope",""),...list.map(item=>new Option(item.label,item.offeringId)));select.value=selected;matches.textContent=list.length+" / "+options.length+" eligible contexts"+(selected&&search.value?" · current selection retained":"");};search.oninput=filter;filter();
 select.onchange=()=>{
  if(editor?.isBusy()){select.value=selected;return;}
  if(editor?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?")){select.value=selected;return;}
  editor?.dispose();editor=null;selected=select.value;if(selected)editor=mountCurriculumMap({host:body,call,isCurrent:()=>active&&isCurrent(),scope,offeringId:selected});
 };
 host.replaceChildren(search,matches,select,body);
 if(options.length===1){select.value=options[0].offeringId;select.onchange();}
 if(!options.length)body.textContent="No eligible class contexts are configured.";
 return {dispose:()=>{active=false;editor?.dispose();host.replaceChildren();},hasUnsaved:()=>Boolean(editor?.hasUnsaved())};
}
