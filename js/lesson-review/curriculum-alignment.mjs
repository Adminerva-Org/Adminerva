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
 let version=model.published,chosen=new Set(),run=0,weekFilter=null;
 const saved=currentAlignment();
 function showStatus(){
  const a=window.currentCurriculumAlignment;
  status.textContent=a?((a.schoolId===model.schoolId&&a.offeringId===window.currentPlannerOfferingId)?"Linked to publication "+a.version+" · "+a.selections.length+" competency occurrence(s).":"An existing alignment belongs to another class. Select matching competencies or remove it before saving."):"No competencies linked yet.";
 }
 function commit(value){
  if(!current())return;
  window.currentCurriculumAlignment=value;window.protectPlannerDraft?.();showStatus();
 }
 function render(){
  if(!current())return;
  list.replaceChildren();
  if(!version){list.append(n("p","No published curriculum is available for selection.","text-sm"));return;}
  const weeks=[...new Set(version.content.units.map(u=>u.week))].sort((a,b)=>a-b);
  const select=n("select","","block w-full border rounded p-2 min-h-11");select.setAttribute("aria-label","Curriculum week");
  select.add(new Option("All weeks",""));for(const w of weeks)select.add(new Option("Week "+w,String(w)));
  select.value=weekFilter==null?"":String(weekFilter);select.onchange=()=>{weekFilter=select.value?Number(select.value):null;render();};list.append(select);
  for(const unit of version.content.units){
   if(weekFilter!==null&&unit.week!==weekFilter)continue;
   const group=n("fieldset","","border rounded p-3 space-y-2");group.append(n("legend","Week "+unit.week+" · "+unit.title,"font-semibold text-sm"));
   for(const c of unit.competencies){
    const label=n("label","","flex items-start gap-2 text-sm break-words"),check=n("input","","mt-1 shrink-0");check.type="checkbox";const id=key(unit.unitId,c.code);check.checked=chosen.has(id);
    check.onchange=()=>{if(check.checked){if(chosen.size>=80){check.checked=false;status.textContent="Maximum 80 competency occurrences.";return;}chosen.add(id);}else chosen.delete(id);};
    label.append(check,n("span",c.code+" — "+c.description,"min-w-0"));group.append(label);
   }
   list.append(group);
  }
  list.append(button("Use selected competencies",()=>{
   if(!chosen.size){status.textContent="Select at least one competency, or remove the alignment.";return;}
   const selections=version.content.units.flatMap(u=>u.competencies.filter(c=>chosen.has(key(u.unitId,c.code))).map(c=>({unitId:u.unitId,code:c.code,description:c.description,week:u.week,unitTitle:u.title})));
   if(window.loadedPersonalPlan&&!window.loadedPersonalPlan.schoolId&&!window.plannerCanonicalRequested&&!confirm("Linking official curriculum will save this preparation to the private school lesson library. The old personal plan stays unchanged. Continue?"))return;
   window.plannerCanonicalRequested=true;window.plannerDraftSchoolId=model.schoolId;
   commit({mapId:model.mapId,version:version.version,schoolId:model.schoolId,offeringId:window.currentPlannerOfferingId,title:version.content.title,source:version.content.source,selections});
   document.dispatchEvent(new Event("adminerva:lesson-storage-changed"));
  }));
 }
 const clear=button("Remove alignment",()=>{if(window.currentCurriculumAlignment&&!confirm("Remove the competency link from the editable lesson? Previously submitted revisions are unchanged."))return;chosen.clear();commit(null);document.dispatchEvent(new Event("adminerva:lesson-storage-changed"));});
 const latest=button("Select from latest version",()=>{if(!version||version.version!==model.published?.version){chosen.clear();version=model.published;weekFilter=null;render();}});
 panel.append(clear,latest);
 async function initialize(){
  if(saved?.mapId===model.mapId&&saved.version!==model.publishedVersion){
   const turn=++run;try{const result=await api("get_curriculum_version",{version:saved.version});if(!current()||turn!==run)return;version=result.published;}
   catch(error){if(current())status.textContent=error.message;return;}
  }
  if(saved?.mapId===model.mapId&&saved.version===version?.version)chosen=new Set(saved.selections.map(s=>key(s.unitId,s.code)));
  else if(version){const match=String(document.getElementById("lpCourseWeek")?.value||"").match(/\bweek\s*(\d+)/i);if(match&&version.content.units.some(u=>u.week===Number(match[1])))weekFilter=Number(match[1]);}
  showStatus();render();
 }
 showStatus();void initialize();
}
