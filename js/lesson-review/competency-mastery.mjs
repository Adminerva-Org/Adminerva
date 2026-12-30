import {mountRemediationGroup,mountInterventionLedger} from "./competency-interventions.mjs?v=20261215-remediation1";
/** Read-only competency indicators and audited school-wide policy. */
const el=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const button=(label,action)=>{const b=el("button",label,"av-secondary-button min-h-11");b.type="button";b.onclick=action;return b;};
const field=(label,control)=>{const wrap=el("label",label,"block text-sm font-semibold");control.className="block w-full min-h-11 border rounded p-2 mt-1 font-normal";wrap.append(control);return wrap;};
const labels={not_assessed:"No eligible evidence",evidence_only:"Evidence available · policy disabled",insufficient_evidence:"Insufficient recent evidence",consistent_at_target:"Consistently at target",mixed_evidence:"Mixed performance",below_target:"Consistently below target"};
const pct=v=>v===null||v===undefined?"—":v.toFixed(1)+"%";
export function mountMasteryPanel({host,call,isCurrent,offeringId,scope}){
 let alive=true,serial=0,model=null,studentId="",busy=false;
 const current=()=>alive&&isCurrent()&&host.isConnected,api=(action,fields={})=>call(action,{scope,offeringId,...fields}),status=el("p","","text-sm"),body=el("div","","space-y-3");
 status.setAttribute("role","status");
 const trigger=button("Load competency indicators",()=>load());
 const follow=el("details","","border rounded-lg p-3 space-y-2"),followHost=el("div","","space-y-2");follow.append(el("summary","Instructional follow-up records","font-semibold cursor-pointer"),followHost);
 const ledger=mountInterventionLedger({host:followHost,api,current,scope});let groupDispose=null;
 host.replaceChildren(el("p","Read-only indicators from published criterion results. No change to Gradebook, Class Record or promotion decisions.","text-sm text-slate-600"),follow,trigger,status,body);
 async function load(){
  groupDispose?.();groupDispose=null;
  const run=++serial;trigger.disabled=true;body.replaceChildren();status.textContent="Loading published evidence and school policy…";
  try{const result=await api("get_class_mastery",studentId?{personId:studentId}:{});if(!current()||run!==serial)return;model=result;render();}
  catch(e){if(current()&&run===serial)status.textContent=e.message||"Competency report unavailable.";}
  finally{if(current()&&run===serial)trigger.disabled=false;}
 }
 function render(){
  if(!model||!current())return;body.replaceChildren();
  const p=model.policy,r=model.report;
  status.textContent=p.enabled?"School mastery policy r"+p.revision+" · "+p.threshold+"% target · "+p.minimumAssessments+" distinct blueprints · "+p.windowDays+" days since grade publication.":"Classification disabled. Published evidence only; no mastery threshold has been activated.";
  if(scope==="school"){
   const panel=el("details","","border rounded-lg p-3 space-y-3"),enabled=el("input"),retrospective=el("input"),threshold=el("input"),minimum=el("input"),days=el("input"),reason=el("textarea");
   enabled.type="checkbox";enabled.checked=p.enabled;retrospective.type="checkbox";retrospective.checked=p.includeRetrospective;
   const check=(control,label)=>{const l=el("label","","flex gap-2 items-start text-sm");l.append(control,el("span",label));return l;};
   for(const [input,value,min,max] of [[threshold,p.threshold,50,100],[minimum,p.minimumAssessments,2,10],[days,p.windowDays,7,366]]){input.type="number";input.min=String(min);input.max=String(max);input.step="1";input.value=String(value);}
   reason.rows=2;reason.maxLength=500;
   const save=button("Save school-wide policy",async()=>{
    if(busy||!current())return;
    if(!reason.value.trim()){status.textContent="Enter a short reason for the school-wide policy change.";reason.focus();return;}
    if(!confirm("Apply this policy to competency reports across the school? Grades will not change."))return;
    busy=true;save.disabled=true;trigger.disabled=true;
    try{await api("save_mastery_policy",{expectedRevision:p.revision,policy:{enabled:enabled.checked,threshold:Number(threshold.value),minimumAssessments:Number(minimum.value),windowDays:Number(days.value),includeRetrospective:retrospective.checked},reason:reason.value});if(current())await load();}
    catch(e){if(current())status.textContent=e.message;}finally{busy=false;save.disabled=false;trigger.disabled=false;}
   });
   panel.append(el("summary","School-wide competency indicator policy","font-semibold cursor-pointer"),check(enabled,"Enable policy-based classifications"),field("Performance target (%)",threshold),field("Minimum distinct assessment blueprints",minimum),field("Evidence window (days from grade publication)",days),check(retrospective,"Include explicitly acknowledged retrospective mappings"),field("Reason for school-wide policy change",reason),save);body.append(panel);
  }
  if(model.limited){body.append(el("p","Report exceeds current capacity. No partial classifications are shown.","text-sm"));return;}
  if(!r){body.append(el("p","No published curriculum for this class.","text-sm"));return;}
  body.append(el("p","Curriculum v"+model.publishedVersion+" · "+r.rosterCount+" verified current learners · "+r.diagnostics.eligibleTasks+" eligible mapped assessments.","text-sm"),el("p",r.diagnostics.excludedPublishedRows+" ineligible published rows · "+r.diagnostics.olderVersionTasks+" older-version mappings · "+r.diagnostics.retrospectiveTasks+" excluded retrospective mappings · "+r.diagnostics.excludedTasks+" invalid mappings · "+model.unresolvedRosterRows+" unresolved active roster rows.","text-xs text-slate-600"),el("p","Distinct blueprint IDs are a proxy for independent assessments. Latest published result per blueprint is used; percentages are averaged equally. Publication dates are not submission dates. Reports use the current curriculum version and class only.","text-xs text-slate-600"));
  if(scope==="teacher"){
   const select=el("select");select.add(new Option("Class summary",""));
   for(const student of model.students||[])select.add(new Option(student.name,student.personId));select.value=studentId;
   select.onchange=()=>{studentId=select.value;void load();};body.append(field("Current class learner",select));
   body.append(el("p","Teacher view includes assessments for which you are the current responsible reviewer; supervisors see class-level aggregates only.","text-xs"));
  }
  const filter=el("select");filter.add(new Option("All competencies","all"));filter.add(new Option("Needs evidence or instructional review","review"));filter.add(new Option("Mapped competencies only","mapped"));const list=el("div","","space-y-2");
  function renderRows(){
   groupDispose?.();groupDispose=null;list.replaceChildren();
   const rows=r.competencies.filter(c=>filter.value==="all"||filter.value==="mapped"&&c.mapped||filter.value==="review"&&(studentId?["not_assessed","insufficient_evidence","mixed_evidence","below_target"].includes(c.status):c.counts.not_assessed+c.counts.insufficient_evidence+c.counts.mixed_evidence+c.counts.below_target>0));
   for(const c of rows){
    const card=el("article","","border rounded-lg p-3 space-y-1");card.append(el("h5","Week "+c.week+" · "+c.code+" — "+c.description,"font-semibold text-sm break-words"));
    if(studentId){
     card.append(el("p",labels[c.status]+" · "+c.assessments+" distinct recent blueprint(s) · "+pct(c.average)+" mean","text-sm"));
     if(c.assessments>1)card.append(el("p","Earliest → latest recent published result: "+pct(c.earliestPercent)+" → "+pct(c.latestPercent),"text-xs"));
     if(c.evidence?.length){const detail=el("details");detail.append(el("summary","Inspect published evidence","text-sm cursor-pointer"));for(const row of c.evidence){const line=el("p","","text-sm break-words");line.textContent=row.title+" · "+pct(row.percent)+" · grade r"+row.gradeRevision+" · mapping r"+row.mappingRevision+" · published "+new Date(row.publishedAt).toLocaleDateString()+(row.retrospective?" · retrospective":"");detail.append(line);}card.append(detail);}
    }else{
     for(const [name,count] of Object.entries(c.counts))if(count)card.append(el("p",labels[name]+": "+count,"text-sm"));
    }
    if(scope==="teacher"&&!studentId){const groupHost=el("div","","space-y-2");card.append(button("Review learner groups",()=>{groupDispose?.();groupDispose=mountRemediationGroup({host:groupHost,api,current,competency:c,onSaved:()=>{follow.open=true;void ledger.refresh();}});}),groupHost);}
    if(!c.mapped)card.append(el("p","No eligible current-version criterion mapping.","text-xs"));list.append(card);
   }if(!rows.length)list.append(el("p","No competencies match this filter.","text-sm"));
  }
  filter.onchange=renderRows;body.append(field("Filter competencies",filter),list);renderRows();
 }
 return ()=>{alive=false;++serial;groupDispose?.();ledger.dispose();host.replaceChildren();};
}
