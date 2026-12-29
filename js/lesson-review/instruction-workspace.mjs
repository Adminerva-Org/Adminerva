/** A shared, class-centered instruction workspace. Existing services remain authoritative. */
import {mountCurriculumMap} from "./curriculum-map.mjs?v=20261215-4";
import {filterAcademicOptions,coverageRatio,groupCurriculumContexts,READINESS_LABELS,summarizeReadiness} from "./curriculum-exchange.mjs?v=20261215-5";
import {mountDeliveryLedger,mountDeliveryReport} from "./instruction-delivery.mjs?v=20261208-3";
import {mountClassAssessmentAlignment} from "./assessment-curriculum.mjs?v=20261207-1";
import {mountMasteryPanel} from "./competency-mastery.mjs?v=20261208-2";
const el=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const button=(label,action)=>{const b=el("button",label,"av-secondary-button min-h-11");b.type="button";b.onclick=action;return b;};
/** Join read-time reports only when the exact published map and version agree. */
export function unitProgressRows(materialReport,pacingReport){
 if(!materialReport||!pacingReport||materialReport.limited||pacingReport.limited||!materialReport.mapId||
    materialReport.mapId!==pacingReport.mapId||!Number.isSafeInteger(materialReport.publishedVersion)||
    materialReport.publishedVersion<1||materialReport.publishedVersion!==pacingReport.publishedVersion)return null;
 const materials=materialReport.materials?.units,pacing=pacingReport.pacing?.units;
 if(!Array.isArray(materials)||!Array.isArray(pacing)||materials.length!==pacing.length)return null;
 const byUnit=new Map(pacing.map(u=>[u.unitId,u]));
 if(byUnit.size!==pacing.length||new Set(materials.map(u=>u.unitId)).size!==materials.length)return null;
 const rows=[];
 for(const m of materials){
  const p=byUnit.get(m.unitId);
  if(!p||!Number.isSafeInteger(m.materialCount)||m.materialCount<0||!Number.isSafeInteger(p.reported)||!Number.isSafeInteger(p.total)||p.reported<0||p.total<0||p.reported>p.total)return null;
  rows.push({unitId:m.unitId,title:m.title,week:m.week,materialCount:m.materialCount,reported:p.reported,total:p.total,targetDate:p.targetDate||null,status:p.status});
 }
 return rows;
}
function renderUnitProgress(host,materialReport,pacingReport,open){
 const rows=unitProgressRows(materialReport,pacingReport);
 host.replaceChildren(el("h4","Unit-by-unit instructional progress","font-semibold"));
 if(!rows){host.append(el("p","A consistent current-version breakdown is unavailable. Refresh the overview or inspect the source reports.","text-sm text-slate-600"));return;}
 const details=el("details","","space-y-2");
 details.append(el("summary",rows.length+" official units · curriculum v"+materialReport.publishedVersion,"cursor-pointer font-semibold text-sm"),el("p","Published resources and explicitly reported competency coverage are separate measures. No student mastery is inferred.","text-xs text-slate-600"));
 const list=el("div","","grid gap-2 sm:grid-cols-2");
 for(const row of rows){
  const card=el("article","","border rounded-lg p-3 space-y-1 min-w-0");
  card.append(el("h5","Week "+row.week+" · "+row.title,"font-semibold text-sm break-words"),el("p",row.materialCount+" current-version published material(s)","text-sm break-words"),el("p",row.reported+" / "+row.total+" competency occurrences explicitly reported covered","text-sm break-words"));
  if(row.targetDate)card.append(el("p","Target: "+row.targetDate,"text-xs text-slate-600"));
  if(row.status==="past_target")card.append(el("p","Past target · coverage report incomplete","text-xs font-semibold"));
  list.append(card);
 }
 details.append(list);host.append(details,button("Review pacing and follow-up",()=>open("pacing")));
}
function overview({host,api,current,open,scope,offeringId}){
 let alive=true,serial=0;const status=el("p","","text-sm"),grid=el("div","","grid gap-3 sm:grid-cols-2"),unitHost=el("section","","border rounded-lg p-3 space-y-2 min-w-0");status.setAttribute("role","status");
 const refresh=button("Refresh overview",()=>load());
 host.replaceChildren(el("p","Class-level indicators from official curriculum, published Classroom materials, teacher delivery attestations, assessment mappings and follow-up records. Missing evidence is not a finding of poor performance.","text-sm text-slate-600"),refresh,status,grid,unitHost);
 const cards=[
  {title:"Planned curriculum alignment",tab:"curriculum",action:"get_curriculum_planning_coverage",format:d=>{const p=d.planned;if(!p)return "No published curriculum.";return p.approvedOccurrences+" / "+p.totalOccurrences+" occurrences in approved latest submissions · "+p.pendingOccurrences+" additional pending review. "+(d.scope==="own_class"?"Your submitted plans for this class.":"Across this curriculum scope, not every section.");},ratio:d=>d.planned?coverageRatio(d.planned.approvedOccurrences,d.planned.totalOccurrences):null,ratioLabel:"Approved planned alignment"},
  {title:"Published Classroom materials",tab:"curriculum",buttonLabel:"Review official units",classroomLink:true,action:"get_curriculum_material_coverage",format:d=>{const m=d.materials;if(!m)return "No published curriculum.";return m.coveredUnits+" / "+m.totalUnits+" current-version units with published materials · "+m.activeMaterials+" active materials · "+m.olderVersionMaterials+" older-version, "+m.unlinkedMaterials+" unlinked, "+m.inconsistentMaterials+" inconsistent link(s). Publication is not evidence of delivery.";},ratio:d=>d.materials?coverageRatio(d.materials.coveredUnits,d.materials.totalUnits):null,ratioLabel:"Units with published materials"},
  {title:"Instructional pacing",tab:"pacing",action:"get_curriculum_pacing",format:d=>{const p=d.pacing;if(!p)return "No published curriculum.";return p.totals.pastDueMissing+" past-target occurrences without coverage reports · "+p.totals.reported+" / "+p.totals.total+" reported · "+p.counts.pastProposedDate+" past proposed follow-up dates with missing evidence.";},ratio:d=>d.pacing?coverageRatio(d.pacing.totals.reported,d.pacing.totals.total):null,ratioLabel:"Reported instructional coverage"},
  {title:"Assessment alignment",tab:"assessment",action:"list_class_assessment_alignment",format:d=>{const rows=d.assessments;return rows.filter(t=>t.mappedCriteria>0&&t.currentVersion).length+" / "+rows.length+" deployments linked to the current publication · "+rows.filter(t=>t.mappedCriteria>0&&!t.currentVersion).length+" linked to older versions.";},ratio:d=>coverageRatio(d.assessments.filter(t=>t.mappedCriteria>0&&t.currentVersion).length,d.assessments.length),ratioLabel:"Deployments linked to current curriculum"},
  {title:"Instructional follow-up",tab:"competency",action:"list_interventions",fields:{summaryOnly:true},format:d=>{const c=d.summary;return c.planned+" planned · "+c.delivered+" awaiting review · "+c.closed+" closed · "+c.olderVersion+" older-publication record(s).";}}
 ];
 async function load(){
  const run=++serial;refresh.disabled=true;status.textContent="Loading class indicators…";grid.replaceChildren();unitHost.replaceChildren(el("p","Loading unit-level progress…","text-sm"));let failed=0;const responses=new Map();
  const requests=cards.map(card=>{
   const section=el("article","","border rounded-lg p-3 space-y-2 min-w-0"),value=el("p","Loading…","text-sm break-words");
   section.append(el("h4",card.title,"font-semibold"),value,button(card.buttonLabel||"Open "+card.title.toLowerCase(),()=>open(card.tab)));grid.append(section);
   return api(card.action,card.fields||{}).then(data=>{if(!alive||!current()||run!==serial)return;responses.set(card.action,data);if(data.limited){failed++;value.textContent="Report exceeds current capacity; open the detailed view.";return;}value.textContent=card.format(data);if(card.classroomLink&&scope==="teacher"&&data.offeringId===offeringId&&data.schoolId){const link=el("a","Open class materials","av-secondary-button min-h-11 inline-flex items-center");link.href="teacher-classroom.html?"+new URLSearchParams({schoolId:data.schoolId,offeringId})+"#class-classwork";section.append(link);}const ratio=card.ratio?.(data);if(ratio){const meter=el("progress","","block w-full h-3");meter.max=ratio.total;meter.value=ratio.reported;meter.setAttribute("aria-label",card.ratioLabel);section.append(meter,el("p",ratio.percent+"% · "+card.ratioLabel,"text-xs font-semibold break-words"));}}).catch(error=>{if(alive&&current()&&run===serial){failed++;value.textContent=error.message||"Report unavailable.";}});});
  await Promise.allSettled(requests);
  if(alive&&current()&&run===serial){renderUnitProgress(unitHost,responses.get("get_curriculum_material_coverage"),responses.get("get_curriculum_pacing"),open);status.textContent=failed?"Some indicators are unavailable. Open a detailed view or refresh.":"Overview loaded. Planning, publication, reported instruction and assessment mapping are different measures; none is student mastery. Open a section for source records.";refresh.disabled=false;}
 }
 void load();return ()=>{alive=false;++serial;host.replaceChildren();};
}
export function mountInstructionWorkspace({host,call,isCurrent,offeringId,scope="teacher",label="",alignmentEditor=null,onOpenLibrary=null,initialView="overview",onViewChange=null,curriculumSources=[]}){
 let alive=true,active="",curriculum=null;const current=()=>alive&&isCurrent()&&host.isConnected;
 const api=(action,fields={})=>call(action,{scope,offeringId,...fields});
 const views=[["overview","Overview"],["curriculum",scope==="teacher"&&alignmentEditor?"Curriculum & lesson alignment":"Official curriculum"],["pacing","Pacing"],["delivery","Delivery records"],["assessment","Assessment alignment"],["competency","Learner support"]];
 const nav=el("div","","flex flex-wrap gap-2"),body=el("div","","mt-3 min-w-0"),panels=new Map(),buttons=new Map(),disposers=[];
 const title=el("h3",label||"Class curriculum and instruction","font-semibold text-base break-words");
 nav.setAttribute("role","group");nav.setAttribute("aria-label","Class instruction views");
 for(const [key,text] of views){const b=button(text,()=>open(key));b.setAttribute("aria-pressed","false");buttons.set(key,b);nav.append(b);}
 if(onOpenLibrary)nav.append(button("Saved lessons & reviews",onOpenLibrary));
 host.replaceChildren(title,nav,body);
 function open(key){
  if(!alive||!current()||!buttons.has(key))return;
  active=key;onViewChange?.(key);
  for(const [id,b] of buttons){b.setAttribute("aria-pressed",String(id===key));b.classList.toggle("font-bold",id===key);b.classList.toggle("ring-2",id===key);}
  for(const [id,p] of panels)p.hidden=id!==key;
  if(panels.has(key))return;
  const panel=el("section","","space-y-3 min-w-0");panels.set(key,panel);body.append(panel);
  const args={host:panel,call,isCurrent:current,offeringId,scope};
  if(key==="overview")disposers.push(overview({host:panel,api,current,open,scope,offeringId}));
  if(key==="curriculum"){curriculum=mountCurriculumMap({...args,alignmentEditor,curriculumSources});disposers.push(()=>curriculum?.dispose());}
  if(key==="pacing")disposers.push(mountDeliveryReport(args));
  if(key==="delivery"){const records=el("div","","space-y-3");if(onOpenLibrary)panel.append(button("Record delivery from a saved lesson",onOpenLibrary));panel.append(records);disposers.push(mountDeliveryLedger({...args,host:records}));}
  if(key==="assessment"){const records=el("div","","space-y-3");if(scope==="teacher"){const link=el("a","Edit criterion mappings in Assessment Studio","av-secondary-button min-h-11 inline-flex items-center");link.href="assessment-studio.html?view=deployed";panel.append(link);}panel.append(records);disposers.push(mountClassAssessmentAlignment({...args,host:records,readOnly:true}));}
  if(key==="competency")disposers.push(mountMasteryPanel(args));
 }
 open(buttons.has(initialView)?initialView:"overview");
 function refreshCurriculum(){
  if(!alive||!current()||!panels.has("curriculum")||curriculum?.hasUnsaved())return;
  curriculum?.dispose();curriculum=mountCurriculumMap({host:panels.get("curriculum"),call,isCurrent:current,offeringId,scope,alignmentEditor,curriculumSources});
 }
 return {open,refreshCurriculum,activeView:()=>active,isBusy:()=>Boolean(curriculum?.isBusy()),hasUnsaved:()=>Boolean(curriculum?.hasUnsaved()),dispose:()=>{alive=false;for(const dispose of disposers)if(typeof dispose==="function")dispose();host.replaceChildren();}};
}
export function mountInstructionChooser({host,call,isCurrent,scope,options,initialOfferingId="",initialView="overview"}){
 let alive=true,workspace=null,selected="",view=initialView;
 const select=el("select","","block w-full border rounded-lg p-2 min-h-11"),search=el("input","","block w-full border rounded-lg p-2 min-h-11"),matches=el("p","","text-sm text-slate-600"),label=el("label","Class / academic context","block font-semibold text-sm"),area=el("div","","mt-3 min-w-0");
 search.type="search";search.placeholder="Search subject, section, grade or period";search.setAttribute("aria-label","Search eligible classes");matches.setAttribute("role","status");
 const filter=()=>{const list=filterAcademicOptions(options,search.value,selected);select.replaceChildren(new Option("Choose a class",""),...list.map(item=>new Option(item.label,item.offeringId)));select.value=selected;matches.textContent=list.length+" / "+options.length+" eligible classes"+(selected&&search.value?" · current selection retained":"");};search.oninput=filter;filter();label.append(select);
 const library=el("details","","border rounded-lg p-3 space-y-2"),librarySelect=el("select","","w-full border rounded p-2 min-h-11"),librarySearch=el("input","","w-full border rounded p-2 min-h-11"),libraryStatus=el("p","","text-sm");
 const groups=scope==="school"?groupCurriculumContexts(options):[];
 librarySearch.type="search";librarySearch.placeholder="Find program, grade, subject, year or period";librarySearch.setAttribute("aria-label","Search curriculum contexts");librarySelect.setAttribute("aria-label","Curriculum map context");
 const readinessResults=new Map(),readinessFilter=el("select","","w-full border rounded p-2 min-h-11"),readinessSummary=el("div","","grid grid-cols-2 sm:grid-cols-3 gap-2"),scopeNote=el("p","","text-sm break-words");
 readinessFilter.setAttribute("aria-label","Filter curriculum publication readiness");
 readinessFilter.replaceChildren(new Option("All publication states",""),...Object.entries(READINESS_LABELS).map(([state,label])=>new Option(label,state)));
 readinessSummary.setAttribute("aria-live","polite");
 const filterLibrary=()=>{
  const previous=librarySelect.value,list=filterAcademicOptions(groups,librarySearch.value).filter(g=>!readinessFilter.value||(readinessResults.get(g.offeringId)?.state||"unchecked")===readinessFilter.value);
  librarySelect.replaceChildren(new Option("Choose curriculum context",""),...list.map(g=>new Option(g.label+" · "+g.sectionCount+" section offering(s) · "+(READINESS_LABELS[readinessResults.get(g.offeringId)?.state]||"Not checked"),g.offeringId)));
  if(list.some(g=>g.offeringId===previous))librarySelect.value=previous;
  libraryStatus.textContent=list.length+" / "+groups.length+" eligible map contexts. Readiness is a point-in-time check.";
  const group=groups.find(g=>g.offeringId===librarySelect.value);
  scopeNote.textContent=group?("Existing section pathway labels: "+(group.pathwayLabels.join(", ")||"None recorded")+". Roster modes: "+(group.rosterModes.join(", ")||"Not recorded")+". "+(group.pathwayLabels.length>1?"Multiple pathway labels share this map context; confirm whether separate curricula are needed. ":"")+"These labels do not establish an approved curriculum version, elective requirement or prerequisite."):"";
 };
 const updateReadiness=()=>{
  const counts=summarizeReadiness(groups,readinessResults);readinessSummary.replaceChildren(...Object.entries(READINESS_LABELS).map(([state,label])=>{const card=el("div","","border rounded p-2 min-w-0");card.append(el("p",String(counts[state]),"text-lg font-bold"),el("p",label,"text-xs break-words"));return card;}));filterLibrary();
 };
 const refreshReadiness=button("Check curriculum readiness",async()=>{
  if(!alive||!isCurrent()||!groups.length)return;
  refreshReadiness.disabled=true;readinessResults.clear();updateReadiness();
  try{
   for(let i=0;i<groups.length;i+=25){
    if(!alive||!isCurrent())return;
    const batch=groups.slice(i,i+25),ids=batch.map(g=>g.offeringId);
    try{
     const response=await call("get_curriculum_readiness",{scope:"school",offeringIds:ids});
     if(!alive||!isCurrent())return;
     for(const id of ids){const row=response.rows?.find(r=>r.offeringId===id);readinessResults.set(id,row&&Object.hasOwn(READINESS_LABELS,row.state)?row:{state:"unavailable"});}
    }catch{if(!alive||!isCurrent())return;for(const id of ids)readinessResults.set(id,{state:"unavailable"});}
    updateReadiness();
   }
  }finally{if(alive&&isCurrent())refreshReadiness.disabled=false;}
 });
 readinessFilter.onchange=filterLibrary;librarySelect.onchange=filterLibrary;
 librarySearch.oninput=filterLibrary;updateReadiness();
 library.append(el("summary","Curriculum library · academic contexts","font-semibold cursor-pointer min-h-11"),el("p","One map per program, grade, subject, year and period. Sections sharing these coordinates use the same map.","text-sm"),refreshReadiness,readinessSummary,readinessFilter,librarySearch,librarySelect,libraryStatus,scopeNote,button("Open curriculum map",()=>{
  if(!librarySelect.value||workspace?.isBusy())return;
  const target=librarySelect.value;
  if(target===selected){workspace?.open("curriculum");return;}
  if(workspace?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?"))return;
  search.value="";filter();select.value=target;view="curriculum";change(true);
 }));
 host.replaceChildren(...(groups.length?[library]:[]),search,matches,label,area);
 function change(confirmed=false){
  if(workspace?.isBusy()){select.value=selected;return;}
  if(confirmed!==true&&workspace?.hasUnsaved()&&!confirm("Discard unsaved curriculum changes?")){select.value=selected;return;}
  workspace?.dispose();workspace=null;selected=select.value;filter();area.replaceChildren();
  if(!selected){area.textContent="Select a class to inspect its curriculum, teaching and learner support.";return;}
  const option=options.find(o=>o.offeringId===selected);workspace=mountInstructionWorkspace({host:area,call,isCurrent:()=>alive&&isCurrent(),scope,offeringId:selected,label:option?.label,initialView:view,onViewChange:v=>{view=v;},curriculumSources:groups});
 }
 select.onchange=change;
 if(!options.length)area.textContent="No active eligible classes. Verify academic structure and assignments.";
 else if(options.some(o=>o.offeringId===initialOfferingId)||options.length===1){select.value=options.some(o=>o.offeringId===initialOfferingId)?initialOfferingId:options[0].offeringId;change();}
 else area.textContent="Choose a class to begin.";
 return {hasUnsaved:()=>Boolean(workspace?.hasUnsaved()),dispose:()=>{alive=false;workspace?.dispose();host.replaceChildren();}};
}
