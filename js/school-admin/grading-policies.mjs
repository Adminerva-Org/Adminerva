import {app} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
import {createTenantSchoolPicker} from "../core/tenant-school-picker.mjs?v=4.0.0";

const el=id=>document.getElementById(id);
const functions=getFunctions(app,"asia-southeast1");
const api=httpsCallable(functions,"schoolClassRecord");
const academicsApi=httpsCallable(functions,"schoolAcademics");
const list=el("gs-list"),status=el("gs-status"),dialog=el("gs-dialog"),form=el("gs-form"),
  lifecycleDialog=el("gs-lifecycle-dialog"),lifecycleForm=el("gs-lifecycle-form"),
  weights=el("gs-weights"),total=el("gs-total"),showArchived=el("gs-show-archived");
let picker=null,schemes=[],programs=[],subjects=[],sections=[],terms=[],editing=null,lifecycleChange=null,
  busy=false,draftDirty=false,loadRun=0;

function platformModePayload(){
  try{return sessionStorage.getItem("Adminerva_platform_school_mode")==="assist"?{platformMode:"assist"}:{};}catch{return {};}
}
function scoped(action,details={}){
  if(!picker?.scope.current)return Promise.reject(new Error("Choose a verified school first."));
  const lease=picker.scope.lease();
  return api({schoolId:lease.schoolId,action,...platformModePayload(),...details}).then(response=>{
    picker.scope.assertLease(lease);
    return response.data;
  });
}
function academicScoped(action,details={}){
  if(!picker?.scope.current)return Promise.reject(new Error("Choose a verified school first."));
  const lease=picker.scope.lease();
  return academicsApi({schoolId:lease.schoolId,action,...platformModePayload(),...details}).then(response=>{
    picker.scope.assertLease(lease);
    return response.data;
  });
}
function scopeName(items,id,fallback){
  return items.find(item=>item.id===id)?.name||fallback;
}
function applicabilityLabel(scheme){
  const scope=scheme.applicability||{},parts=[];
  if(scope.programId)parts.push(scopeName(programs,scope.programId,"Selected program"));
  if(scope.subjectId)parts.push(scopeName(subjects,scope.subjectId,"Selected subject"));
  if(scope.sectionId)parts.push(scopeName(sections,scope.sectionId,"Selected section"));
  if(scope.periodTypes?.length)parts.push(scope.periodTypes.map(value=>
    value.charAt(0).toUpperCase()+value.slice(1)).join("/"));
  return parts.length?parts.join(" · "):"School-wide";
}
function fillScopeOptions(){
  const program=el("gs-program"),subject=el("gs-subject"),section=el("gs-section");
  const selectedProgram=program.value,selectedSubject=subject.value,selectedSection=section.value;
  program.replaceChildren(new Option("All programs",""));
  subject.replaceChildren(new Option("All subjects",""));
  section.replaceChildren(new Option("All sections",""));
  for(const item of programs)program.add(new Option(item.name,item.id));
  for(const item of subjects)subject.add(new Option(item.name,item.id));
  const programId=programs.some(item=>item.id===selectedProgram)?selectedProgram:"";
  for(const item of sections.filter(item=>!programId||item.programId===programId))
    section.add(new Option(item.name,item.id));
  program.value=programId;
  subject.value=subjects.some(item=>item.id===selectedSubject)?selectedSubject:"";
  section.value=sections.some(item=>item.id===selectedSection&&(!programId||item.programId===programId))?selectedSection:"";
}
function button(text,classes="gs-btn"){
  const node=document.createElement("button");node.type="button";node.className=classes;node.textContent=text;return node;
}
function setBusy(value,message=""){
  busy=value;
  el("gs-new").disabled=value||!picker?.scope.current?.roles.includes("school_admin");
  el("gs-refresh").disabled=value||!picker?.scope.current?.roles.includes("school_admin");
  form.querySelectorAll("button,input,select,textarea").forEach(control=>{
    if(["gs-close","gs-cancel"].includes(control.id))return;
    control.disabled=value;
  });
  lifecycleForm.querySelectorAll("button,input,select,textarea").forEach(control=>{
    if(["gs-lifecycle-close","gs-lifecycle-cancel"].includes(control.id))return;
    control.disabled=value;
  });
  if(message)status.textContent=message;
}
function computationLabel(value){
  return value==="deped_60_100"?"Legacy linear 60–100 calculation":"Weighted grade 0–100";
}
function render(){
  list.replaceChildren();
  const visible=schemes.filter(item=>showArchived.checked||item.status==="active");
  if(!visible.length){
    const empty=document.createElement("p");empty.className="text-sm text-slate-600 py-6 text-center md:col-span-2";
    empty.textContent=showArchived.checked?"No grading policies found.":"No active grading policies yet.";
    list.append(empty);return;
  }
  for(const scheme of visible){
    const card=document.createElement("article");card.className="gs-card";
    const top=document.createElement("div");top.className="flex justify-between gap-3 items-start";
    const info=document.createElement("div");
    const title=document.createElement("h3");title.className="font-extrabold text-slate-900";title.textContent=scheme.name;info.append(title);
    const meta=document.createElement("p");meta.className="text-xs text-slate-500 mt-1";
    meta.textContent="Revision "+scheme.revision+" · "+(scheme.status==="active"?"Active":"Archived")+" · "+computationLabel(scheme.settings?.gradeComputation);
    info.append(meta);
    const scope=document.createElement("p");scope.className="text-xs font-semibold text-blue-700 mt-1";
    scope.textContent=applicabilityLabel(scheme);info.append(scope);
    if(scheme.description){const p=document.createElement("p");p.className="text-sm text-slate-600 mt-2";p.textContent=scheme.description;info.append(p);}
    top.append(info);card.append(top);
    const chips=document.createElement("div");chips.className="flex flex-wrap gap-1.5 mt-3";
    for(const row of scheme.settings?.categoryWeights||[]){
      const chip=document.createElement("span");chip.className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-700";
      chip.textContent=row.category+" · "+row.weight+"%";chips.append(chip);
    }
    card.append(chips);
    const actions=document.createElement("div");actions.className="flex flex-wrap gap-2 mt-4";
    if(scheme.status==="active"){
      const edit=button("Edit");edit.addEventListener("click",()=>openEditor(scheme));actions.append(edit);
      const exact=button("Exact table review");exact.addEventListener("click",()=>openExactCandidate(scheme));actions.append(exact);
      const archive=button("Archive");archive.addEventListener("click",()=>openLifecycle(scheme,"archive_scheme"));actions.append(archive);
    }else{
      const restore=button("Restore","gs-btn");restore.addEventListener("click",()=>openLifecycle(scheme,"restore_scheme"));actions.append(restore);
    }
    card.append(actions);list.append(card);
  }
}
function addWeightRow(category="",weight=""){
  const row=document.createElement("div");row.className="gs-row";
  const name=document.createElement("input");name.className="gs-input";name.placeholder="Category";name.maxLength=60;name.required=true;name.value=category;
  const value=document.createElement("input");value.className="gs-input";value.type="number";value.min="0";value.max="100";value.step="0.001";value.placeholder="%";value.required=true;value.value=weight;
  const remove=button("×","gs-btn");remove.title="Remove category";
  const update=()=>updateTotal();
  name.addEventListener("input",update);value.addEventListener("input",update);
  remove.addEventListener("click",()=>{row.remove();updateTotal();});
  row.append(name,value,remove);weights.append(row);updateTotal();
}
function updateTotal(){
  const rows=[...weights.querySelectorAll(".gs-row")];
  const sum=rows.reduce((value,row)=>value+(Number(row.children[1].value)||0),0);
  total.textContent="Current total: "+Math.round(sum*1000)/1000+"%"+(Math.abs(sum-100)<0.001?" · ready":" · must total 100%");
}
function openEditor(scheme=null){
  if(busy)return;
  editing=scheme;draftDirty=false;
  form.reset();weights.replaceChildren();
  el("gs-dialog-heading").textContent=scheme?"Edit grading policy":"New grading policy";
  form.elements.name.value=scheme?.name||"";
  form.elements.description.value=scheme?.description||"";
  fillScopeOptions();
  form.elements.programId.value=scheme?.applicability?.programId||"";
  form.elements.subjectId.value=scheme?.applicability?.subjectId||"";
  form.elements.sectionId.value=scheme?.applicability?.sectionId||"";
  form.elements.periodType.value=scheme?.applicability?.periodTypes?.[0]||"";
  form.elements.gradeComputation.value=scheme?.settings?.gradeComputation||"raw_weighted";
  const rows=scheme?.settings?.categoryWeights||[];
  if(rows.length)rows.forEach(row=>addWeightRow(row.category,String(row.weight)));
  else addWeightRow();
  el("gs-form-status").textContent="";
  dialog.showModal();form.elements.name.focus();
}
function discardDraft(){
  return !draftDirty||confirm("Discard the unsaved grading policy changes?");
}
function closeEditor({force=false}={}){
  if(busy||(!force&&!discardDraft()))return false;
  if(dialog.open)dialog.close();
  editing=null;draftDirty=false;
  return true;
}
// Draft and approval remain distinct from the active grading scheme.
let exactDialog=null;
function openExactCandidate(scheme){
  if(busy||exactDialog?.open)return;
  const modal=document.createElement("dialog");modal.className="gs-dialog";exactDialog=modal;
  const body=document.createElement("div");body.className="p-4 sm:p-5 bg-white grid gap-3";modal.append(body);
  const make=(tag,value,cls="")=>{const n=document.createElement(tag);n.textContent=value;n.className=cls;return n;};
  const title=make("h2","Exact transmutation candidate","text-xl font-extrabold");title.id="gs-exact-heading";modal.setAttribute("aria-labelledby",title.id);
  body.append(title,make("p",scheme.name+" · Base scheme revision "+scheme.revision,"font-semibold"),make("p","Review only. Approval does not assign this policy to a subject or change grades. Category weights are taken from the selected scheme revision.","text-sm text-slate-600"));
  const field=(label,node)=>{const wrapper=make("label",label,"grid gap-1 text-sm font-semibold");node.className="gs-input w-full";wrapper.append(node);body.append(wrapper);return node;};
  const source=field("Institutional source, edition and section",document.createElement("textarea"));source.maxLength=300;source.rows=2;
  const precision=field("Input decimal places",document.createElement("select"));for(let i=0;i<=4;i++)precision.add(new Option(String(i),String(i)));precision.value="2";
  const rounding=field("Input rounding",document.createElement("select"));for(const [label,value] of [["Choose explicitly",""],["Floor","floor"],["Half up","half_up"],["Ceiling","ceil"]])rounding.add(new Option(label,value));
  const floor=field("Minimum grade (blank = no floor)",document.createElement("input"));floor.type="number";floor.min="0";floor.max="100";floor.step="1";
  const bands=field("Table bands: lower tick, upper tick, grade (one row per line)",document.createElement("textarea"));bands.rows=8;bands.maxLength=5000;bands.spellcheck=false;
  const guide=make("p","","text-xs text-slate-600 break-words");body.append(guide);
  const showGuide=()=>{const max=100*10**Number(precision.value);guide.textContent="Use inclusive integer ticks from 0 to "+max+" without gaps or overlaps. For example, at two decimals, 59.99 is tick 5999. Enter only the school's authorized table.";};precision.addEventListener("change",showGuide);showGuide();
  const reason=field("Reason for this decision",document.createElement("textarea"));reason.rows=2;reason.maxLength=500;
  const confirmLabel=make("label","","flex items-start gap-2 text-sm");const check=document.createElement("input");check.type="checkbox";confirmLabel.append(check,document.createTextNode("I reviewed the exact institutional source, base scheme and table."));body.append(confirmLabel);
  const info=make("p","Loading candidate…","text-sm break-words");info.setAttribute("role","status");body.append(info);
  const actions=make("div","","flex flex-wrap gap-2");const save=button("Save draft","gs-btn primary"),approve=button("Approve saved draft"),close=button("Close");actions.append(save,approve,close);body.append(actions);
  document.body.append(modal);
  let state=null,pending=false,dirty=false;
  const editable=[source,precision,rounding,floor,bands],controls=[...editable,reason,check];
  function setPending(value){pending=value;controls.forEach(c=>c.disabled=value||!state);save.disabled=value||!state;approve.disabled=value||!state?.draft?.canApprove||dirty;close.disabled=value;}
  function markDirty(){dirty=true;check.checked=false;approve.disabled=true;}
  editable.forEach(c=>c.addEventListener("input",markDirty));editable.forEach(c=>c.addEventListener("change",markDirty));
  function canClose(){return !pending&&(!dirty||confirm("Discard unsaved exact table edits?"));}
  close.addEventListener("click",()=>{if(canClose())modal.close();});
  modal.addEventListener("cancel",e=>{if(!canClose())e.preventDefault();});
  modal.addEventListener("close",()=>{modal.remove();if(exactDialog===modal)exactDialog=null;});
  const alive=()=>modal.isConnected&&modal.open;
  function apply(result){
    if(result.schemeId!==scheme.schemeId||result.baseSchemeRevision!==scheme.revision)throw Error("The base scheme changed. Close this review and refresh grading policies.");
    state=result;const p=result.draft?.policy,t=p?.academicTable;
    source.value=p?.source||"";precision.value=String(t?.precision??2);rounding.value=t?.inputRounding||"";floor.value=t?.gradeFloor??"";bands.value=t?.bands.map(b=>[b.from,b.to,b.grade].join(", ")).join("\n")||"";
    reason.value="";check.checked=false;dirty=false;showGuide();
    info.textContent=(result.draft?"Draft "+result.draft.revision+(result.draft.stale?" (base scheme changed; save a new draft)":""):"No draft yet")+(result.approved?" · Approved candidate "+result.approved.revision+(result.approved.stale?" (stale)":""):"")+" · Not assignable."+(result.draft&&!result.draft.canApprove&&!result.draft.stale?" Approval requires an independent School Administrator or this draft is already approved.":"");
  }
  async function reload(){apply(await scoped("get_exact_scheme_candidate",{schemeId:scheme.schemeId}));}
  async function perform(action){
    if(pending||!state||!check.checked||reason.value.trim().length<8){info.textContent="Review the source and provide a reason and confirmation.";return;}
    if(action==="approve_exact_scheme_candidate"&&(dirty||!state.draft?.canApprove))return;
    const payload={schemeId:scheme.schemeId,expectedRevision:state.revision,expectedSchemeRevision:scheme.revision,confirmReviewed:true,reason:reason.value};
    if(action==="save_exact_scheme_candidate"){
      const rows=bands.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
      if(!rows.length||rows.length>101||rows.some(v=>!/^\d+\s*,\s*\d+\s*,\s*\d+$/.test(v))||!rounding.value||source.value.trim().length<8||!floor.checkValidity()){info.textContent="Enter an institutional source, explicit rounding, valid floor and complete integer table bands.";return;}
      payload.policy={source:source.value,academicTable:{version:1,precision:Number(precision.value),inputRounding:rounding.value,gradeFloor:floor.value===""?null:Number(floor.value),bands:rows.map(v=>{const [from,to,grade]=v.split(",").map(Number);return {from,to,grade};})}};
    }else Object.assign(payload,{expectedDraftRevision:state.draft.revision,expectedDigest:state.draft.digest});
    setPending(true);
    try{await scoped(action,payload);if(alive()){dirty=false;state=null;await reload();}}
    catch(error){if(alive()){info.textContent=(error?.message||"Candidate review failed.")+" Close and reopen to reconcile a stale or interrupted save.";}}
    finally{if(alive())setPending(false);}
  }
  save.addEventListener("click",()=>void perform("save_exact_scheme_candidate"));approve.addEventListener("click",()=>void perform("approve_exact_scheme_candidate"));
  modal.showModal();setPending(true);
  void reload().catch(error=>{if(alive())info.textContent=error?.message||"Candidate review unavailable.";}).finally(()=>{if(alive())setPending(false);});
}

let assignmentTurn=0;
function mountSubjectAssignment(){
  document.getElementById("gs-subject-assignment")?.remove();
  if(!picker?.scope.current?.roles.includes("school_admin"))return;
  const section=document.createElement("section");section.id="gs-subject-assignment";section.className="rounded-xl border border-slate-200 p-4 mt-4 grid gap-3";
  const text=(tag,value,cls="")=>{const n=document.createElement(tag);n.textContent=value;n.className=cls;return n;};
  section.append(text("h3","Subject grading policy assignment","font-extrabold"),text("p","Pin one grading scheme revision to an official subject and academic period. Later edits to the reusable scheme do not alter the assignment. Existing unassigned subjects retain their previous policy until deliberately migrated.","text-sm text-slate-600"));
  const field=(label,control)=>{const l=text("label",label,"grid gap-1 text-sm font-semibold");control.className="gs-input w-full";l.append(control);section.append(l);return control;};
  const subject=field("Subject",document.createElement("select")),term=field("Academic period",document.createElement("select")),scheme=field("Active grading scheme revision",document.createElement("select"));
  subject.add(new Option("Choose subject",""));for(const item of subjects)subject.add(new Option(item.name,item.id));
  term.add(new Option("Choose period",""));for(const item of terms)term.add(new Option([item.name,scopeName(programs,item.programId,""),item.yearId].filter(Boolean).join(" · "),item.id));
  scheme.add(new Option("Choose scheme",""));for(const item of schemes.filter(x=>x.status==="active"))scheme.add(new Option(item.name+" · Revision "+item.revision,item.schemeId));
  const reason=field("Assignment reason",document.createElement("textarea"));reason.minLength=8;reason.maxLength=500;
  const confirmation=document.createElement("label");confirmation.className="flex gap-2 items-start text-sm";const check=document.createElement("input");check.type="checkbox";confirmation.append(check,document.createTextNode("I confirm the school-approved subject policy and understand that this assignment is pinned."));section.append(confirmation);
  const info=text("p","","text-sm break-words");info.setAttribute("role","status");section.append(info);
  const actions=document.createElement("div");actions.className="flex flex-wrap gap-2";const review=text("button","Review policy impact","gs-btn"),exactReview=text("button","Preview approved exact table","gs-btn"),save=text("button","Assign pinned policy","gs-btn primary");review.type=exactReview.type=save.type="button";save.disabled=true;actions.append(review,exactReview,save);section.append(actions);list.before(section);
  let verified=null,pending=false;
  const current=()=>section.isConnected&&picker?.scope.current?.roles.includes("school_admin");
  function reset(){++assignmentTurn;verified=null;save.disabled=true;save.textContent="Assign pinned policy";check.checked=false;info.textContent="Select a subject, period and scheme, then review the impact before assigning.";}
  subject.addEventListener("change",reset);term.addEventListener("change",reset);scheme.addEventListener("change",reset);reset();
  async function reviewImpact(exact=false){
    if(pending||!current()||!subject.value||!term.value)return;
    const selected={subjectId:subject.value,termId:term.value},turn=++assignmentTurn;verified=null;save.disabled=true;save.textContent="Assign pinned policy";check.checked=false;pending=true;review.disabled=exactReview.disabled=true;
    try{
      const response=await scoped("get_subject_grading_policy",selected);
      if(!current()||turn!==assignmentTurn||response.subjectId!==selected.subjectId||response.termId!==selected.termId)return;
      if(response.assignment&&!exact){info.textContent="Pinned: "+response.assignment.schemeName+" · Scheme revision "+response.assignment.schemeRevision+". Amendment requires a reviewed policy handoff.";return;}
      const chosen=schemes.find(x=>x.schemeId===scheme.value&&x.status==="active");
      if(!chosen){info.textContent="No pinned assignment. Select a grading scheme and review its impact.";return;}
      const payload={...selected,schemeId:chosen.schemeId,expectedSchemeRevision:chosen.revision};
      let impact;
      if(exact){
        const candidate=await scoped("get_exact_scheme_candidate",{schemeId:chosen.schemeId});
        if(!current()||turn!==assignmentTurn)return;
        if(!candidate.approved||candidate.approved.stale||candidate.baseSchemeRevision!==chosen.revision){info.textContent="Review and independently approve a current exact table candidate before previewing this subject.";return;}
        impact=await scoped("preview_exact_subject_grading_policy",{...payload,expectedCandidateRevision:candidate.approved.revision,expectedCandidateDigest:candidate.approved.digest});
      }else impact=await scoped("preview_subject_grading_policy",payload);
      if(!current()||turn!==assignmentTurn||impact.subjectId!==selected.subjectId||impact.termId!==selected.termId)return;
      const summary=impact.impact;
      if(exact){
        const labels={existing_pinned_assignment_requires_amendment:"Existing assignment requires a reviewed amendment.",historical_finalizations_require_reconciliation:"Historical finalizations require reconciliation.",archived_classes_require_reconciliation:"Archived classes require reconciliation.",no_class_offerings:"No class offerings.",exact_policy_activation_disabled:"Activation remains disabled."};
        info.textContent="Exact candidate revision "+impact.candidateRevision+" · "+summary.offeringCount+" affected classes · "+summary.finalizedCount+" finalized · "+impact.archivedCount+" archived. "+impact.blockers.map(b=>labels[b]||b).join(" ")+" No active assignment or grades changed. "+(impact.stagedState==="review_current_inactive"?"Staged review remains current. ":impact.stagedState==="restaging_required"?"Previous staged review requires restaging. ":"No staged review. ")+(impact.stageable?"You may stage this reviewed candidate for future activation.":"Resolve protected class conflicts before staging.");
        if(impact.authorizedCurrent){info.textContent+=impact.activationPreparation?.state==="prepared_inactive"&&impact.activationPreparation.assignmentRevision===impact.proposedAssignmentRevision?" Independent authorization verified. Canonical assignment revision "+impact.activationPreparation.assignmentRevision+" prepared but inactive. Official activation remains disabled.":" Independent authorization recorded. Activation preparation requires verification."; }else if(impact.canAuthorize===true){info.textContent+=" Independent authorization is available for proposed assignment revision "+impact.proposedAssignmentRevision+".";verified={...payload,expectedCandidateRevision:impact.candidateRevision,expectedCandidateDigest:impact.candidateDigest,expectedImpactDigest:impact.impactDigest,expectedHandoffRevision:impact.expectedHandoffRevision,expectedAuthorizationDigest:impact.authorizationDigest,exactAuthorize:true};save.textContent="Authorize inactive handoff";save.disabled=false;}else if(impact.stageable===true&&!impact.stagedCurrent){verified={...payload,expectedCandidateRevision:impact.candidateRevision,expectedCandidateDigest:impact.candidateDigest,expectedImpactDigest:impact.impactDigest,expectedHandoffRevision:impact.expectedHandoffRevision,exactStage:true};save.textContent="Stage inactive policy";save.disabled=false;}else if(impact.stagedCurrent){info.textContent+=" A different School Administrator must authorize the staged handoff.";}
        return;
      }
      info.textContent=summary.offeringCount+" affected classes · "+summary.finalizedCount+" finalized · "+summary.changedCount+" policy changes · "+summary.blockedCount+" protected conflicts. "+(summary.blockedCount?"Resolve finalized-class conflicts before assignment.":"Review and confirm the proposed assignment.");
      if(summary.blockedCount)return;
      verified={...selected,schemeId:chosen.schemeId,expectedSchemeRevision:chosen.revision,expectedImpactDigest:impact.impactDigest};save.disabled=false;
    }catch(error){if(current()&&turn===assignmentTurn)info.textContent=error?.message||"Assignment check failed.";}
    finally{if(current()){pending=false;review.disabled=exactReview.disabled=false;}}
  }
  review.addEventListener("click",()=>void reviewImpact());exactReview.addEventListener("click",()=>void reviewImpact(true));
  save.addEventListener("click",async()=>{
    const selected=schemes.find(x=>x.schemeId===scheme.value&&x.status==="active");
    if(pending||!current()||!verified||verified.subjectId!==subject.value||verified.termId!==term.value||!selected||verified.schemeId!==selected.schemeId||verified.expectedSchemeRevision!==selected.revision||!check.checked||reason.value.trim().length<8){info.textContent="Review the assignment, choose an active scheme, and provide the reason and confirmation.";return;}
    const turn=++assignmentTurn;pending=true;review.disabled=exactReview.disabled=save.disabled=true;const controls=[subject,term,scheme,reason,check];controls.forEach(x=>x.disabled=true);
    try{
      const {exactStage,exactAuthorize,...reviewed}=verified;
      const result=await scoped(exactAuthorize?"authorize_exact_subject_grading_policy":exactStage?"stage_exact_subject_grading_policy":"assign_subject_grading_policy",{...reviewed,schemeId:selected.schemeId,expectedSchemeRevision:selected.revision,expectedRevision:0,reason:reason.value,confirmReviewed:true});
      if(!current()||turn!==assignmentTurn)return;
      verified=null;info.textContent=exactAuthorize?"Proposed assignment revision "+result.proposedAssignmentRevision+" authorized but inactive. No grades or active policy changed.":exactStage?"Inactive handoff revision "+result.handoffRevision+" staged. The current policy and grades are unchanged.":"Assigned "+result.assignment.schemeName+" · Revision "+result.assignment.schemeRevision+". This period is pinned.";
    }catch(error){if(current()&&turn===assignmentTurn){verified=null;info.textContent=(error?.message||"Assignment unavailable.")+" Review policy impact again before retrying.";}}
    finally{if(current()){pending=false;review.disabled=exactReview.disabled=false;controls.forEach(x=>x.disabled=false);}}
  });
}
async function load(){
  const run=++loadRun;
  setBusy(true,"Loading school grading policies…");
  try{
    const [schemeResult,programResult,subjectResult,sectionResult,termResult]=await Promise.all([
      scoped("list_schemes",{includeArchived:true}),
      academicScoped("list_catalog",{kind:"academic_programs"}),
      academicScoped("list_catalog",{kind:"subjects"}),
      academicScoped("list_catalog",{kind:"sections"}),academicScoped("list_catalog",{kind:"terms"})
    ]);
    if(run!==loadRun)return false;
    schemes=schemeResult.schemes||[];
    programs=(programResult.items||[]).filter(item=>item.status==="active")
      .sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
    subjects=(subjectResult.items||[]).filter(item=>item.status==="active")
      .sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
    sections=(sectionResult.items||[]).filter(item=>item.status==="active")
      .sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:"base"}));
    terms=(termResult.items||[]).filter(item=>item.status==="active").sort((a,b)=>a.name.localeCompare(b.name));
    fillScopeOptions();render();mountSubjectAssignment();
    status.textContent=schemes.length+" grading policy"+(schemes.length===1?"":"s")+" loaded.";
    return true;
  }catch(error){
    if(run!==loadRun)return false;
    schemes=[];programs=[];subjects=[];sections=[];terms=[];document.getElementById("gs-subject-assignment")?.remove();render();
    status.textContent=error?.message||"Grading policies could not be loaded.";
    return false;
  }finally{if(run===loadRun)setBusy(false);}
}
function openLifecycle(scheme,action){
  if(busy)return;
  const restoring=action==="restore_scheme";
  lifecycleChange={scheme,action};lifecycleForm.reset();
  el("gs-lifecycle-heading").textContent=restoring?"Restore grading policy":"Archive grading policy";
  el("gs-lifecycle-target").textContent=scheme.name+" · revision "+scheme.revision;
  el("gs-lifecycle-help").textContent=restoring
    ?"Restore this policy for future matching Class Records. Existing Class Record snapshots are unchanged; current scope dependencies and overlap will be revalidated."
    :"Archive this policy from future Class Record resolution. Existing Class Records keep the grading-policy snapshot they already use.";
  el("gs-lifecycle-confirm").textContent=restoring?"Restore policy":"Archive policy";
  el("gs-lifecycle-status").textContent="";
  lifecycleDialog.showModal();
}
function closeLifecycle(){
  if(busy)return false;
  lifecycleChange=null;if(lifecycleDialog.open)lifecycleDialog.close();return true;
}
lifecycleForm.addEventListener("submit",event=>{
  event.preventDefault();
  if(busy||!lifecycleChange||!lifecycleForm.reportValidity())return;
  const {scheme,action}=lifecycleChange,reason=String(new FormData(lifecycleForm).get("reason")||"").trim(),
    restoring=action==="restore_scheme";
  void (async()=>{
    setBusy(true,(restoring?"Restoring ":"Archiving ")+scheme.name+"…");
    try{
      await scoped(action,{schemeId:scheme.schemeId,expectedRevision:scheme.revision,reason});
      lifecycleChange=null;lifecycleDialog.close();
      await load();
      status.textContent=scheme.name+(restoring?" restored.":" archived.")+" Historical Class Record snapshots were unchanged.";
    }catch(error){
      el("gs-lifecycle-status").textContent=error?.message||"Grading policy status was not changed.";
    }finally{setBusy(false);}
  })();
});
el("gs-lifecycle-close").addEventListener("click",closeLifecycle);
el("gs-lifecycle-cancel").addEventListener("click",closeLifecycle);
lifecycleDialog.addEventListener("cancel",event=>{if(busy)event.preventDefault();else lifecycleChange=null;});

el("gs-new").addEventListener("click",()=>openEditor());
el("gs-refresh").addEventListener("click",()=>void load());
showArchived.addEventListener("change",render);
el("gs-program").addEventListener("change",fillScopeOptions);
el("gs-add-row").addEventListener("click",()=>addWeightRow());
el("gs-close").addEventListener("click",()=>closeEditor());
el("gs-cancel").addEventListener("click",()=>closeEditor());
dialog.addEventListener("cancel",event=>{if(busy||!discardDraft())event.preventDefault();else{editing=null;draftDirty=false;}});
form.addEventListener("input",()=>{draftDirty=true;});
form.addEventListener("change",()=>{draftDirty=true;});

form.addEventListener("submit",event=>{
  event.preventDefault();
  if(!form.reportValidity()||busy)return;
  const categoryWeights=[...weights.querySelectorAll(".gs-row")].map(row=>({
    category:row.children[0].value.trim(),weight:Number(row.children[1].value)
  }));
  const categoryKeys=categoryWeights.map(row=>row.category.toLocaleLowerCase("en"));
  const sum=categoryWeights.reduce((value,row)=>value+row.weight,0);
  if(!categoryWeights.length||Math.abs(sum-100)>=0.001){
    el("gs-form-status").textContent="Category weights must total exactly 100%.";return;
  }
  if(new Set(categoryKeys).size!==categoryKeys.length){
    el("gs-form-status").textContent="Each category name may appear only once.";return;
  }
  const schemeId=editing?.schemeId||("scheme_"+crypto.randomUUID().replaceAll("-","").slice(0,20));
  const payload={
    schemeId,expectedRevision:editing?.revision||0,
    name:form.elements.name.value.trim(),
    description:form.elements.description.value.trim(),
    applicability:{
      programId:form.elements.programId.value||null,
      subjectId:form.elements.subjectId.value||null,
      sectionId:form.elements.sectionId.value||null,
      periodTypes:form.elements.periodType.value?[form.elements.periodType.value]:[]
    },
    settings:{categoryWeights,gradeComputation:form.elements.gradeComputation.value}
  };
  setBusy(true,"Saving grading policy…");el("gs-form-status").textContent="Saving…";
  void scoped("save_scheme",payload).then(async()=>{
    draftDirty=false;closeEditor({force:true});await load();
  }).catch(error=>{el("gs-form-status").textContent=error?.message||"Grading policy was not saved.";})
    .finally(()=>setBusy(false));
});

picker=createTenantSchoolPicker({
  host:el("gs-school-switcher"),
  status,
  onBeforeChange:async()=>{
    if(exactDialog?.open)throw new Error("Close the exact table candidate review before switching schools.");
    if(busy)throw new Error("Finish the current grading policy operation before switching schools.");
    if(dialog.open&&!discardDraft())throw new Error("Keep the current school open to finish the unsaved grading policy.");
    if(lifecycleDialog.open)throw new Error("Close the grading policy lifecycle review before switching schools.");
    ++loadRun;closeEditor({force:true});
    ++assignmentTurn;document.getElementById("gs-subject-assignment")?.remove();schemes=[];programs=[];subjects=[];sections=[];terms=[];editing=null;lifecycleChange=null;render();
  },
  onReady:scope=>{
    if(!scope.current?.roles.includes("school_admin")){
      status.textContent="School administrator access is required to manage grading policies.";return;
    }
    void load();
  }
});
void picker.load().catch(error=>{
  status.textContent=error?.message||"Verified school access could not be loaded.";
});