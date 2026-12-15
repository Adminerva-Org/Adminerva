/** Explicit teacher-selected planned competencies; never infers delivery or mastery. */
const n=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const button=(text,run)=>{const e=n("button",text,"av-secondary-button min-h-11");e.type="button";e.onclick=run;return e;};
const key=(unit,code)=>JSON.stringify([unit,code]);
export function currentAlignment(){
 const value=window.currentCurriculumAlignment;
 return value&&value.schoolId===window.currentPlannerSchoolId&&value.offeringId===window.currentPlannerOfferingId?value:null;
}
export function alignmentPrompt(){
 const value=currentAlignment();
 if(!value)return "No official competencies explicitly selected for this lesson.";
 return JSON.stringify({title:value.title,source:value.source,version:value.version,selections:value.selections.map(({week,unitTitle,code,description})=>({week,unitTitle,code,description}))});
}
export function mountAlignmentEditor({host,model,api,current}){
 const panel=n("section","","rounded-lg border p-3 space-y-3"),status=n("p","","text-sm"),list=n("div","","space-y-2");
 status.setAttribute("role","status");
 panel.append(n("h4","Planned competency alignment","font-bold"),n("p","Select what this lesson intends to teach. This does not record actual delivery or student mastery.","text-sm"),status,list);
 host.append(panel);
 let version=model.published,chosen=new Set(),run=0,weekFilter=null,query="",initializing=true;
 const offeringId=window.currentPlannerOfferingId,active=()=>current()&&panel.isConnected&&window.currentPlannerOfferingId===offeringId&&window.currentPlannerSchoolId===model.schoolId;
 const selectionStatus=n("p","","text-sm font-semibold");selectionStatus.setAttribute("role","status");panel.insertBefore(selectionStatus,list);
 const updateCount=()=>{selectionStatus.textContent=chosen.size+" / 80 selected competency occurrences (including hidden selections).";};
 const saved=currentAlignment();
 function showStatus(){
  const a=window.currentCurriculumAlignment;
  status.textContent=a?((a.schoolId===model.schoolId&&a.offeringId===window.currentPlannerOfferingId)?"Linked to publication "+a.version+" · "+a.selections.length+" competency occurrence(s).":"An existing alignment belongs to another class. Select matching competencies or remove it before saving."):"No competencies linked yet.";
 }
 function commit(value){
  if(!active())return;
  window.currentCurriculumAlignment=value;window.protectPlannerDraft?.();showStatus();
 }
 function render(){
  if(!active())return;
  list.replaceChildren();updateCount();
  if(!version){list.append(n("p","No published curriculum is available for selection.","text-sm"));return;}
  const weeks=[...new Set(version.content.units.map(u=>u.week))].sort((a,b)=>a-b);
  const select=n("select","","block w-full border rounded p-2 min-h-11");select.setAttribute("aria-label","Curriculum week");
  select.add(new Option("All weeks",""));for(const w of weeks)select.add(new Option("Week "+w,String(w)));
  select.value=weekFilter==null?"":String(weekFilter);select.onchange=()=>{weekFilter=select.value?Number(select.value):null;render();};list.append(select);
  const search=n("input","","block w-full border rounded p-2 min-h-11");search.type="search";search.value=query;search.placeholder="Search code, competency or topic";search.setAttribute("aria-label","Search published competencies");
  search.onkeydown=event=>{if(event.key==="Enter"){event.preventDefault();query=search.value;render();}};list.append(search,button("Filter competencies",()=>{query=search.value;render();}));
  const tokens=query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean),visible=[];
  for(const unit of version.content.units){
   if(weekFilter!==null&&unit.week!==weekFilter)continue;
   const matches=unit.competencies.filter(c=>tokens.every(t=>[unit.title,c.code,c.description].join(" ").toLocaleLowerCase().includes(t)));if(!matches.length)continue;
   const group=n("fieldset","","border rounded p-3 space-y-2");group.append(n("legend","Week "+unit.week+" · "+unit.title,"font-semibold text-sm"));
   if(unit.contentStandard)group.append(n("p","Content standard: "+unit.contentStandard,"text-xs break-words whitespace-pre-wrap"));
   if(unit.performanceStandard)group.append(n("p","Performance standard: "+unit.performanceStandard,"text-xs break-words whitespace-pre-wrap"));
   for(const c of matches){
    const label=n("label","","flex items-start gap-2 text-sm break-words"),check=n("input","","mt-1 shrink-0");check.type="checkbox";const id=key(unit.unitId,c.code);check.checked=chosen.has(id);visible.push(id);
    check.onchange=()=>{if(check.checked){if(chosen.size>=80){check.checked=false;status.textContent="Maximum 80 competency occurrences.";return;}chosen.add(id);}else chosen.delete(id);updateCount();};
    label.append(check,n("span",c.code+" — "+c.description,"min-w-0"));group.append(label);
   }
   list.append(group);
  }
  if(!visible.length)list.append(n("p","No competencies match these filters.","text-sm"));
  const bulk=n("div","","flex flex-wrap gap-2");bulk.append(button("Select visible competencies",()=>{if(new Set([...chosen,...visible]).size>80){status.textContent="Narrow the filter to stay within 80 competency occurrences.";return;}for(const id of visible)chosen.add(id);render();}),button("Clear visible selections",()=>{for(const id of visible)chosen.delete(id);render();}));list.append(bulk);
  list.append(button("Use selected competencies",()=>{
   if(!active()||initializing)return;
   if(!chosen.size){status.textContent="Select at least one competency, or remove the alignment.";return;}
   const selections=version.content.units.flatMap(u=>u.competencies.filter(c=>chosen.has(key(u.unitId,c.code))).map(c=>({unitId:u.unitId,code:c.code,description:c.description,week:u.week,unitTitle:u.title})));
   if(window.loadedPersonalPlan&&!window.loadedPersonalPlan.schoolId&&!window.plannerCanonicalRequested&&!confirm("Linking official curriculum will save this preparation to the private school lesson library. The old personal plan stays unchanged. Continue?"))return;
   window.plannerCanonicalRequested=true;window.plannerDraftSchoolId=model.schoolId;
   commit({mapId:model.mapId,version:version.version,schoolId:model.schoolId,offeringId,title:version.content.title,source:version.content.source,selections});
   document.dispatchEvent(new Event("adminerva:lesson-storage-changed"));
  }));
 }
 const clear=button("Remove alignment",()=>{if(!active()||initializing)return;if(window.currentCurriculumAlignment&&!confirm("Remove the competency link from the editable lesson? Previously submitted revisions are unchanged."))return;chosen.clear();commit(null);render();document.dispatchEvent(new Event("adminerva:lesson-storage-changed"));});
 const latest=button("Select from latest version",()=>{if(!active())return;if(initializing||!version||version.version!==model.published?.version){if(chosen.size&&!confirm("Clear these selections and choose from the latest publication? The saved lesson link stays unchanged until you apply."))return;++run;initializing=false;chosen.clear();version=model.published;weekFilter=null;query="";render();showStatus();}});
 panel.append(clear,latest);
 async function initialize(){
  if(saved?.mapId===model.mapId&&saved.version!==model.publishedVersion){
   const turn=++run;try{const result=await api("get_curriculum_version",{version:saved.version});if(!active()||turn!==run)return;version=result.published;}
   catch(error){if(active()&&turn===run){initializing=false;version=null;status.textContent="Earlier publication could not be loaded. "+error.message;}return;}
  }
  if(saved?.mapId===model.mapId&&saved.version===version?.version)chosen=new Set(saved.selections.map(s=>key(s.unitId,s.code)));
  else if(version){const match=String(document.getElementById("lpCourseWeek")?.value||"").match(/\bweek\s*(\d+)/i);if(match&&version.content.units.some(u=>u.week===Number(match[1])))weekFilter=Number(match[1]);}
  initializing=false;showStatus();render();
 }
 showStatus();void initialize();
}
