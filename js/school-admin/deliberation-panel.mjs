import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const functions=getFunctions(app,"asia-southeast1"),api=httpsCallable(functions,"schoolClassRecord"),academics=httpsCallable(functions,"schoolAcademics");
const el=(tag,text="",cls="")=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n;};
const field=(host,label,tag="input")=>{const l=el("label",label,"block min-w-0 text-sm font-semibold"),n=el(tag,"","block w-full border rounded-lg p-2 mt-1");l.append(n);host.append(l);return n;};
const button=(label,fn)=>{const b=el("button",label,"rounded-lg border px-3 py-2 text-sm font-bold");b.type="button";b.addEventListener("click",fn);return b;};
const choices=(s,rows)=>{s.replaceChildren(new Option("Choose…",""));for(const r of rows)s.add(new Option(r.name,r.id));};
const selectValues=(s,values)=>{for(const [v,n] of values)s.add(new Option(n,v));};
const time=v=>new Date(v).toLocaleString();
export function createDeliberationPanel(host){
  let context=null,generation=0,busy=false;
  const status=el("p","","text-sm break-words");status.setAttribute("role","status");
  const body=el("div","","grid gap-3"),bar=el("div","","flex flex-wrap gap-2"),list=button("My sessions",()=>void run(load)),configure=button("Schedule session",()=>void run(configureForm)),policyButton=button("Honors & awards policy",()=>void run(configureAwards)),conductButton=button("Conduct policy",()=>void run(configureConduct));
  bar.append(list,configure,policyButton,conductButton);host.replaceChildren(el("summary","Academic deliberation","font-bold cursor-pointer"),bar,status,body);host.hidden=true;
  const current=(c,g)=>c&&c===context&&g===generation&&c.isCurrent()&&auth.currentUser?.uid===c.uid;
  async function call(action,payload={},client=api,c=context,g=generation){if(!current(c,g))throw Error("School access changed.");const r=(await client({schoolId:c.schoolId,action,...payload})).data;if(!current(c,g)||(r.schoolId&&r.schoolId!==c.schoolId))throw Error("School access changed.");return r;}
  async function run(fn){if(busy||!current(context,generation))return;const c=context,g=generation;busy=true;list.disabled=configure.disabled=conductButton.disabled=policyButton.disabled=true;const controls=[...body.querySelectorAll("button,input,select,textarea")].filter(x=>!x.disabled);controls.forEach(x=>x.disabled=true);status.textContent="Checking current session authority…";try{await fn(c,g);}catch(e){if(current(c,g))status.textContent=e?.message||"Deliberation unavailable.";}finally{if(current(c,g)){busy=false;list.disabled=configure.disabled=conductButton.disabled=policyButton.disabled=false;controls.filter(x=>x.isConnected).forEach(x=>x.disabled=false);}}}
  function clear(){++generation;context=null;busy=false;host.hidden=true;host.open=false;body.replaceChildren();status.textContent="";list.disabled=configure.disabled=conductButton.disabled=policyButton.disabled=false;}
  function setScope(c){clear();if(!c||c.platformOverride||!c.roles?.some(r=>["teacher","school_admin","registrar"].includes(r)))return;context=c;host.hidden=false;configure.hidden=conductButton.hidden=policyButton.hidden=!c.roles.includes("school_admin");status.textContent="Open a designated session to review official grade evidence.";}
  async function load(c,g){
    const data=await call("list_deliberations",{},api,c,g);if(!current(c,g))return;body.replaceChildren();
    for(const r of data.rows||[]){const row=el("article","","border rounded-lg p-3 min-w-0");row.append(el("strong",r.label),el("p",r.state+" · "+time(r.opensAt)+" – "+time(r.closesAt),"text-sm"),button("Open session",()=>void run((cc,gg)=>open(r,cc,gg))));body.append(row);}
    status.textContent=data.rows?.length?data.rows.length+" session(s).":"No sessions assigned or configured.";
  }
  async function configureAwards(c,g){
    const [programData,termData]=await Promise.all(["academic_programs","terms"].map(kind=>call("list_catalog",{kind},academics,c,g)));if(!current(c,g))return;
    const programs=(programData.items||[]).filter(x=>x.status==="active"),terms=(termData.items||[]).filter(x=>x.status==="active");
    body.replaceChildren();body.append(el("h3","School honors & awards policy","font-bold"),el("p","Define award categories once for a program and period. Changes apply to future sessions only; scheduled sessions retain their pinned revision.","text-sm"));
    const form=el("div","","grid gap-2");body.append(form);const program=field(form,"Program","select"),term=field(form,"Academic period","select");choices(program,programs);choices(term,[]);
    const editor=el("div","","grid gap-3");form.append(editor);
    program.addEventListener("change",()=>{choices(term,terms.filter(t=>t.programId===program.value));editor.replaceChildren();});term.addEventListener("change",()=>editor.replaceChildren());
    form.append(button("Load current policy",()=>void run(async(cc,gg)=>{
      const t=terms.find(x=>x.id===term.value&&x.programId===program.value);if(!t)throw Error("Select an academic program and period.");
      const scope={yearId:t.yearId,programId:program.value,termId:t.id};
      const [result,staff]=await Promise.all([call("get_academic_award_policy",scope,api,cc,gg),call("list_academic_award_approvers",scope,api,cc,gg)]);
      if(!current(cc,gg))return;editor.replaceChildren();const prior=result.policy;editor.append(el("p",prior?"Current policy revision "+prior.revision:"No award policy configured.","text-sm font-bold"));
      const approver=field(editor,"Independent award approver","select");choices(approver,staff.candidates.map(x=>({id:x.personId,name:x.name+" · "+x.authority.replaceAll("_"," ")})));approver.value=prior?.approverPersonId||"";
      const method=field(editor,"Award average calculation","select");selectValues(method,[["","Choose explicitly"],["equal_subject_unrounded_v1","Equal subject weight, compare unrounded average"]]);method.value=prior?.averageMethod||"";
      editor.append(el("p","Initial recognition policy selects one award per student per period. This average method is not a claim about the official report-card average.","text-sm"));
      const entries=el("div","","grid gap-2");editor.append(entries);let rows=[];
      const add=(a={})=>{if(rows.length>=10)return;const box=el("div","","grid gap-2 border rounded-lg p-3");entries.append(box);
        const name=field(box,"Award name"),average=field(box,"Minimum average"),minimum=field(box,"Minimum subject grade"),ratings=field(box,"Permitted approved conduct ratings (optional, one per line)","textarea"),conductMinimum=field(box,"Minimum numeric conduct grade (optional)"),absences=field(box,"Maximum absences (optional)"),lates=field(box,"Maximum late days (optional)");
        name.maxLength=80;ratings.maxLength=500;for(const [control,max,step] of [[average,100,"0.01"],[minimum,100,"1"],[conductMinimum,100,"1"],[absences,366,"1"],[lates,366,"1"]]){control.type="number";control.min="0";control.max=String(max);control.step=step;}
        name.value=a.name||"";average.value=a.minimumAverage??"";minimum.value=a.minimumSubjectGrade??"";ratings.value=(a.acceptableConductRatings||[]).join("\n");conductMinimum.value=a.minimumConductGrade??"";absences.value=a.maximumAbsences??"";lates.value=a.maximumLateDays??"";
        const row={name,average,minimum,ratings,conductMinimum,absences,lates};rows.push(row);box.append(button("Remove award",()=>{rows=rows.filter(r=>r!==row);box.remove();}));
      };for(const a of prior?.awards||[])add(a);if(!rows.length)add();editor.append(button("Add award category",()=>add()));
      const reason=field(editor,"Institutional reason for policy configuration","textarea");reason.maxLength=500;const confirm=field(editor,"I confirm these are the school-approved criteria and approver");confirm.type="checkbox";confirm.className="w-auto";
      editor.append(button("Save policy revision",()=>void run(async(c2,g2)=>{
        if(program.value!==scope.programId||term.value!==scope.termId||!approver.value||!method.value||!confirm.checked||reason.value.trim().length<8||!rows.length||rows.some(r=>!r.name.value.trim()||!r.average.value||!r.minimum.value))throw Error("Complete and confirm all required policy fields.");
        const awards=rows.map(r=>({name:r.name.value.trim(),minimumAverage:Number(r.average.value),minimumSubjectGrade:Number(r.minimum.value),minimumConductGrade:r.conductMinimum.value===""?null:Number(r.conductMinimum.value),acceptableConductRatings:r.ratings.value.split("\n").map(x=>x.trim()).filter(Boolean),maximumAbsences:r.absences.value===""?null:Number(r.absences.value),maximumLateDays:r.lates.value===""?null:Number(r.lates.value)}));
        const saved=await call("save_academic_award_policy",{...scope,expectedRevision:prior?.revision||0,averageMethod:method.value,selectionMode:"one_per_period",approverPersonId:approver.value,awards,reason:reason.value,confirmReviewed:true},api,c2,g2);
        editor.replaceChildren(el("p","Saved school award policy revision "+saved.policy.revision+". Reload the policy to amend or schedule a new session.","text-sm font-bold"));status.textContent="Policy saved. Existing sessions retain their original criteria.";
      })));status.textContent="Configure the school's approved eligibility requirements.";
    })));status.textContent="Select a program and period to configure awards.";
  }
  async function configureConduct(c,g){
    const [programData,termData]=await Promise.all(["academic_programs","terms"].map(kind=>call("list_catalog",{kind},academics,c,g)));if(!current(c,g))return;
    const programs=(programData.items||[]).filter(x=>x.status==="active"),terms=(termData.items||[]).filter(x=>x.status==="active");
    body.replaceChildren();body.append(el("h3","School conduct policy","font-bold"),el("p","Create a reviewed draft for a program and period. An approved revision is pinned to new sessions; count-based rubrics remain drafts until attendance classification is supported.","text-sm"));
    const form=el("div","","grid gap-2");body.append(form);const program=field(form,"Program","select"),term=field(form,"Academic period","select");choices(program,programs);choices(term,[]);
    const editor=el("div","","grid gap-2");form.append(editor);program.addEventListener("change",()=>{choices(term,terms.filter(t=>t.programId===program.value));editor.replaceChildren();});term.addEventListener("change",()=>editor.replaceChildren());
    form.append(button("Load conduct policy",()=>void run(async(cc,gg)=>{
      const t=terms.find(x=>x.id===term.value&&x.programId===program.value);if(!t)throw Error("Select a program and period.");
      const scope={yearId:t.yearId,programId:program.value,termId:t.id};const data=await call("get_conduct_policy",scope,api,cc,gg);if(!current(cc,gg))return;
      editor.replaceChildren();editor.append(el("p","Draft: "+(data.draft?.revision||"None")+" · Approved: "+(data.active?.revision||"None"),"font-bold text-sm"));
      const source=field(editor,"School-approved reference and edition");source.maxLength=300;source.value=data.draft?.source||"";
      const rule=field(editor,"Zero-count interpretation","select");selectValues(rule,[["","Choose explicitly"],["zero_unexcused","Zero unexcused events"],["perfect_attendance","Perfect attendance / punctuality"]]);rule.value=data.draft?.zeroCountRule||"";
      const entries=el("div","","grid gap-2");editor.append(entries);let rows=[];
      const add=(prior={})=>{
        if(rows.length>=12)return;
        const box=el("div","","grid gap-2 border rounded-lg p-3 min-w-0");entries.append(box);
        const label=field(box,"Criterion label"),key=field(box,"Stable criterion ID"),kind=field(box,"Evidence type","select"),max=field(box,"Maximum points");label.value=prior.label||"";key.value=prior.id||"";max.type="number";max.min="1";max.max="100";max.value=prior.maximumPoints??"";selectValues(kind,[["observed_indicators","Observed indicators"],["verified_count","Verified attendance count"]]);kind.value=prior.kind||"observed_indicators";
        const indicatorBox=el("div","","grid gap-2"),countBox=el("div","","grid gap-2");box.append(indicatorBox,countBox);
        const indicators=field(indicatorBox,"Indicators (one per line: stable ID | description)","textarea"),points=field(indicatorBox,"Points for 0, 1, 2… demonstrated indicators (comma separated)");
        indicators.value=(prior.indicators||[]).map(i=>i.id+" | "+i.label).join("\n");points.value=(prior.pointsByDemonstratedCount||[]).join(", ");
        const metric=field(countBox,"Verified metric","select");selectValues(metric,[["unexcused_absences","Unexcused absences"],["unexcused_tardiness","Unexcused tardiness"]]);metric.value=prior.metric||"unexcused_absences";
        const bands=field(countBox,"Count bands (one per line: minimum count | points)","textarea");bands.value=(prior.bands||[]).map(b=>b.minimumCount+" | "+b.points).join("\n");
        const refresh=()=>{indicatorBox.hidden=kind.value!=="observed_indicators";countBox.hidden=kind.value!=="verified_count";};kind.addEventListener("change",refresh);refresh();
        const row={label,key,kind,max,indicators,points,metric,bands};rows.push(row);box.append(button("Remove criterion",()=>{rows=rows.filter(x=>x!==row);box.remove();}));
      };
      for(const r of data.draft?.rubric?.criteria||[])add(r);if(!rows.length)add();editor.append(button("Add criterion",()=>add()));
      const lookup=field(editor,"Exact transmutation, score 0 upward (comma separated integer grades)","textarea");lookup.value=(data.draft?.rubric?.gradeByScore||[]).join(", ");lookup.maxLength=5000;
      const letters=field(editor,"Letter bands (one per line: minimum grade | code | descriptor)","textarea");letters.value=(data.draft?.rubric?.letterBands||[]).map(b=>[b.minimumGrade,b.code,b.label].join(" | ")).join("\n");letters.maxLength=2000;
      const lines=v=>v.split("\n").map(x=>x.trim()).filter(Boolean).map(x=>x.split("|").map(y=>y.trim()));
      const integer=v=>{if(!/^\d+$/.test(String(v).trim()))throw Error("Enter whole-number scores and thresholds.");return Number(v);};
      const integers=v=>v.split(",").map(integer);
      const reason=field(editor,"Institutional decision and source verification","textarea");reason.maxLength=500;const confirm=field(editor,"I reviewed the exact policy and scope");confirm.type="checkbox";confirm.className="w-auto";
      const checked=()=>{if(program.value!==scope.programId||term.value!==scope.termId||!confirm.checked||reason.value.trim().length<8)throw Error("Confirm the exact policy scope and decision.");};
      editor.append(button("Save draft",()=>void run(async(c2,g2)=>{checked();
        const criteria=rows.map(r=>({id:r.key.value.trim(),label:r.label.value.trim(),kind:r.kind.value,maximumPoints:integer(r.max.value),...(r.kind.value==="observed_indicators"?{indicators:lines(r.indicators.value).map(([id,label])=>({id,label})),pointsByDemonstratedCount:integers(r.points.value)}:{metric:r.metric.value,bands:lines(r.bands.value).map(([minimumCount,points])=>({minimumCount:integer(minimumCount),points:integer(points)}))})}));
        const policy={source:source.value,zeroCountRule:rule.value,rubric:{criteria,gradeByScore:integers(lookup.value),letterBands:lines(letters.value).map(([minimumGrade,code,label])=>({minimumGrade:integer(minimumGrade),code,label}))}};
        await call("save_conduct_policy_draft",{...scope,expectedRevision:data.revision,confirmReviewed:true,reason:reason.value,policy},api,c2,g2);editor.replaceChildren(el("p","Draft saved. Reload the policy to review its exact saved revision before approval.","text-sm font-bold"));status.textContent="Conduct draft saved.";
      })));
      if(data.draft&&data.draft.revision!==data.active?.revision){const countBased=data.draft.rubric.criteria.some(r=>r.kind==="verified_count");const approve=button("Approve saved revision "+data.draft.revision,()=>void run(async(c2,g2)=>{checked();if(edited)throw Error("Save and reload the modified draft before approval.");await call("approve_conduct_policy",{...scope,expectedRevision:data.revision,expectedDraftRevision:data.draft.revision,confirmReviewed:true,reason:reason.value},api,c2,g2);editor.replaceChildren(el("p","Approved saved revision. Future sessions will pin it.","text-sm font-bold"));status.textContent="Conduct policy approved.";}));approve.disabled=countBased;let edited=false;const disableApproval=e=>{if(e.target===reason||e.target===confirm)return;edited=true;approve.disabled=true;};editor.addEventListener("input",disableApproval);editor.addEventListener("change",disableApproval);entries.addEventListener("click",e=>{if(e.target.tagName==="BUTTON"){edited=true;approve.disabled=true;}});const addButton=[...editor.querySelectorAll("button")].find(b=>b.textContent==="Add criterion");addButton?.addEventListener("click",()=>{edited=true;approve.disabled=true;});editor.append(el("p",countBased?"Approval blocked: verified attendance classification is not available.":"Approval applies to the saved draft revision, not unsaved edits. Reload after changes.","text-sm"),approve);}
      status.textContent="Review the school's exact rubric and lookup.";
    })));status.textContent="Select the policy scope.";
  }
  async function configureForm(c,g){
    const catalogs=await Promise.all(["academic_programs","terms","sections"].map(kind=>call("list_catalog",{kind},academics,c,g)));if(!current(c,g))return;
    const [programs,terms,sections]=catalogs.map(r=>(r.items||[]).filter(x=>x.status==="active"));
    body.replaceChildren();const form=el("div","","grid gap-2");body.append(form);
    const program=field(form,"Program","select"),term=field(form,"Academic period","select"),section=field(form,"Section","select");
    const rest=el("div","","grid gap-2");form.append(rest);
    choices(program,programs);function reset(){choices(term,terms.filter(x=>x.programId===program.value));choices(section,sections.filter(x=>x.programId===program.value));rest.replaceChildren();}program.addEventListener("change",reset);term.addEventListener("change",()=>rest.replaceChildren());section.addEventListener("change",()=>rest.replaceChildren());reset();
    form.append(button("Check selected section",()=>void run(async(cc,gg)=>{
      const t=terms.find(x=>x.id===term.value),scope={yearId:t?.yearId,programId:program.value,termId:term.value,sectionId:section.value};
      if(!Object.values(scope).every(Boolean))throw Error("Select program, period and section.");
      const r=await call("get_deliberation",scope,api,cc,gg);if(r.session){await open(scope,cc,gg);return;}
      const [data,policyData,conductData]=await Promise.all([call("list_deliberation_participants",scope,api,cc,gg),call("get_academic_award_policy",scope,api,cc,gg),call("get_conduct_policy",scope,api,cc,gg)]);if(!current(cc,gg))return;
      const awardPolicy=policyData.policy,conductPolicy=conductData.active;
      rest.replaceChildren();
      const leader=field(rest,"Designated leader","select");choices(leader,data.candidates.filter(x=>x.canLead&&x.personId!==awardPolicy?.approverPersonId).map(x=>({id:x.personId,name:x.name})));
      const participants=el("fieldset","","grid gap-1");participants.append(el("legend","Additional designated participants","text-sm font-bold"));rest.append(participants);
      const checks=[];for(const x of data.candidates){const label=el("label",x.name,"flex items-center gap-2 text-sm"),check=el("input");check.type="checkbox";check.value=x.personId;if(x.personId===awardPolicy?.approverPersonId){check.checked=true;check.disabled=true;label.append(document.createTextNode(" (required award approver)"));}label.prepend(check);participants.append(label);checks.push(check);}
      const opens=field(rest,"Opens (local time)"),closes=field(rest,"Closes (local time)");opens.type=closes.type="datetime-local";
      const passing=field(rest,"School-approved passing grade"),borderline=field(rest,"School-approved upper borderline grade");for(const v of [passing,borderline]){v.type="number";v.min="0";v.max="100";v.step="1";}
      const values=field(rest,"School-approved conduct values (one per line)","textarea");values.maxLength=1000;
      const scale=field(rest,"Conduct rating scale (two to eight ratings, one per line; optional)","textarea");scale.maxLength=500;
      if(conductPolicy){values.parentElement.hidden=scale.parentElement.hidden=true;rest.append(el("p","Pinned numeric conduct policy revision "+conductPolicy.revision,"text-sm"));}else if(conductData.draft)rest.append(el("p","Numeric conduct draft is not approved; no numeric grade will be calculated.","text-sm"));
      rest.append(el("p",awardPolicy?"Pinned school award policy revision "+awardPolicy.revision+": "+awardPolicy.awards.map(a=>a.name).join(", "):"No award policy configured. This session will not include official award nominations. Use Honors & awards policy to configure criteria.","text-sm"));
      const reason=field(rest,"Institutional reason","textarea");reason.maxLength=500;
      const confirm=field(rest,"I reviewed the school criteria, appointments and schedule");confirm.type="checkbox";confirm.className="w-auto";
      rest.append(button("Schedule deliberation",()=>void run(async(c2,g2)=>{
        if(program.value!==scope.programId||term.value!==scope.termId||section.value!==scope.sectionId||!leader.value||!passing.value||!borderline.value||!opens.value||!closes.value||!confirm.checked||reason.value.trim().length<8)throw Error("Complete and confirm the session configuration.");
        const criteria={passingGrade:Number(passing.value),borderlineGrade:Number(borderline.value),conductValues:conductPolicy?[]:values.value.split("\n").map(x=>x.trim()).filter(Boolean),conductScale:conductPolicy?[]:scale.value.split("\n").map(x=>x.trim()).filter(Boolean),awards:[]};
        await call("schedule_deliberation",{...scope,conductPolicyRevision:conductPolicy?.revision||null,awardPolicyRevision:awardPolicy?.revision||null,leaderPersonId:leader.value,participantPersonIds:checks.filter(x=>x.checked&&x.value!==leader.value).map(x=>x.value),opensAt:Date.parse(opens.value),closesAt:Date.parse(closes.value),criteria,reason:reason.value,expectedRevision:0,confirmReviewed:true},api,c2,g2);
        await open(scope,c2,g2);
      })));
      status.textContent="Select eligible staff and explicit school-approved thresholds.";
    })));
    status.textContent="Select the official academic period and section.";
  }
  async function open(scope,c,g){
    const s={yearId:scope.yearId,programId:scope.programId,termId:scope.termId,sectionId:scope.sectionId};
    const meta=await call("get_deliberation",s,api,c,g);if(!current(c,g))return;
    body.replaceChildren();if(!meta.session){status.textContent="No configured session.";return;}
    body.append(el("h3","Session · "+meta.session.state,"font-bold"),el("p",time(meta.session.opensAt)+" – "+time(meta.session.closesAt),"text-sm"));
    if(!meta.canReview){status.textContent="Session configuration only. Student reviews require a current designated appointment.";return;}
    if(["open","closed"].includes(meta.session.state))body.append(button("Assigned follow-ups",()=>void run((cc,gg)=>openFollowUps(s,cc,gg))));
    const data=await call("preview_deliberation",s,api,c,g);if(!current(c,g))return;
    const students=data.students||[],revision=data.session.revision,mutate=(action,payload)=>call(action,{...s,expectedRevision:revision,expectedEvidenceDigest:data.evidenceDigest,confirmReviewed:true,...payload},api,c,g);
    body.append(el("p",students.length+" students · "+students.filter(x=>x.review?.current).length+" current reviews · "+students.filter(x=>!x.standing.complete).length+" incomplete grade sets","text-sm font-bold"));
    if(data.attendance?.state==="available"){const a=data.attendance.coverage;body.append(el("p","Attendance through "+(data.attendance.through||"no elapsed dates")+" · "+a.recorded+" recorded expected days · "+a.missing+" missing · "+a.unknown+" schedule unknown · "+a.conflicts+" conflicts","text-sm break-words"));}else body.append(el("p","Attendance context unavailable: verify the academic period dates.","text-sm"));
    if(data.stale)body.append(el("p","Evidence changed. Current preview is not the historical session snapshot. Existing decisions are retained; reconciliation is required.","text-sm font-bold"));
    if(data.canLead&&data.complete){
      const state=data.session.state,actions=el("div","","grid gap-2 border rounded-lg p-3"),reason=field(actions,"Session decision reason","textarea");reason.maxLength=500;
      const reopen=state==="closed"||(state==="open"&&data.stale)?field(actions,"New closing time"):null;if(reopen)reopen.type="datetime-local";
      const action=state==="scheduled"?"open_deliberation":state==="open"?(data.stale?"reconcile_deliberation":"close_deliberation"):state==="closed"?"reopen_deliberation":null;
      if(action){const b=button(state==="scheduled"?"Open session":state==="open"?(data.stale?"Reconcile changed evidence":"Close session"):"Reopen session",()=>void run(async(cc,gg)=>{if(reason.value.trim().length<8)throw Error("Enter a review rationale.");await mutate(action,{reason:reason.value,...(reopen?{closesAt:Date.parse(reopen.value)}:{})});await open(s,cc,gg);}));b.disabled=data.stale&&state==="scheduled";actions.append(b);body.append(actions);}
    }
    const learner=field(body,"Student review","select");choices(learner,students.map(p=>({id:p.personId,name:p.name+(p.review?.current?" · Reviewed":"")})));
    const detail=el("div","","grid gap-2 min-w-0");body.append(detail);
    learner.addEventListener("change",()=>{
      detail.replaceChildren();const p=students.find(x=>x.personId===learner.value);if(!p)return;
      detail.append(el("strong","Average preview: "+(p.standing.average??"Incomplete")),el("p",p.standing.flags.map(x=>x.replaceAll("_"," ")).join(" · ")||"No configured academic flags","text-sm"));
      for(const grade of p.grades)detail.append(el("p",grade.subjectName+" · "+grade.finalGrade+" (revision "+grade.revision+")","text-sm"));
      for(const missing of p.missing)detail.append(el("p",missing.subjectName+" · Missing verified evidence","text-sm"));
      detail.append(el("p","Academic threshold candidates: "+(p.standing.awardCandidates.join(", ")||"None"),"text-sm"));
      for(const award of p.awardEligibility||[])detail.append(el("p",award.name+" · "+(award.eligible?"All configured eligibility checks met":award.reasons.map(r=>r.replaceAll("_"," ")).join(" · ")),"text-sm break-words"));
      if(p.awardDecision)detail.append(el("p","Recognition decision: "+p.awardDecision.awardName+" · "+p.awardDecision.state.replaceAll("_"," ")+(p.awardDecision.current?"":" · Evidence changed")+" — not issued","text-sm font-bold"));
      if(data.canDecideAward&&p.review?.current&&p.review.awardReview==="academic_eligibility_confirmed"&&!p.awardDecision){const reason=field(detail,"Independent award decision rationale","textarea");reason.maxLength=500;for(const [decision,label] of [["approve","Approve for recognition"],["reject","Reject nomination"]]){const b=button(label,()=>void run(async(cc,gg)=>{await mutate("decide_academic_award",{personId:p.personId,awardName:p.review.awardName,expectedAwardRevision:0,expectedContextDigest:p.contextDigest,decision,reason:reason.value});await open(s,cc,gg);}));b.disabled=decision==="approve"&&!p.awardEligibility?.some(a=>a.name===p.review.awardName&&a.eligible);detail.append(b);}}
      if(p.conductAttendance){const r=p.conductAttendance;detail.append(el("p","Conduct attendance readiness: "+(r.coverageReady?"Period coverage complete":"Period coverage incomplete")+" · Unexcused absences: "+(r.unexcused_absences.complete?r.unexcused_absences.value:"Unverified")+" · Unexcused tardiness: "+(r.unexcused_tardiness.complete?r.unexcused_tardiness.value:"Unverified")+" · Unknown classifications: "+(r.unknownAbsences??"—")+" absence, "+(r.unknownTardiness??"—")+" late. Preview only.","text-sm break-words"));}
      if(p.attendance){const a=p.attendance;detail.append(el("p","Saved attendance: "+a.present+" present · "+a.late+" late · "+a.absent+" absent · "+a.excused+" excused · "+a.unmarked+" unmarked · "+a.notOnSavedRoster+" not on saved roster","text-sm break-words"));}
      for(const o of p.observations||[])detail.append(el("p",o.value+" · "+o.observation.replaceAll("_"," ")+" · "+o.note,"text-sm break-words"));
      if(data.canObserve){const value=field(detail,"Conduct value","select");selectValues(value,(data.session.criteria.conductValues||[]).map(v=>[v,v]));const observation=field(detail,"Observation","select");selectValues(observation,[["observed_strength","Observed strength"],["needs_support","Needs support"],["insufficient_evidence","Insufficient evidence"]]);const note=field(detail,"Specific observed evidence (avoid private health or family details)","textarea");note.maxLength=500;detail.append(button("Save my observation",()=>void run(async(cc,gg)=>{if(note.value.trim().length<8)throw Error("Enter specific observed evidence.");await mutate("save_deliberation_observation",{personId:p.personId,expectedContextDigest:p.contextDigest,value:value.value,observation:observation.value,note:note.value});await open(s,cc,gg);})) );}
      if(p.conduct){const x=p.conduct;detail.append(el("p","Conduct consolidation · "+x.state+(x.current?"":" · Evidence changed"),"text-sm font-bold"));for(const r of x.ratings||[])detail.append(el("p",r.value+" · "+r.rating,"text-sm"));if(x.result)detail.append(el("p","Computed score "+x.result.totalScore+"/"+x.result.maximumScore+" · Grade "+x.result.grade+" · "+x.result.letter,"font-bold text-sm"));if(x.decisionReason)detail.append(el("p",x.decisionReason,"text-sm break-words"));}
      if(data.canConsolidate&&(!p.conduct||!p.conduct.current||p.conduct.state==="returned")){const form=el("div","","grid gap-2 border rounded-lg p-2");form.append(el("h4","Adviser conduct consolidation","font-bold"));detail.append(form);const numeric=data.conductPolicy;const marks=[];if(numeric){for(const criterion of numeric.rubric.criteria){form.append(el("h5",criterion.label,"font-bold text-sm"));for(const i of criterion.indicators||[]){const input=field(form,i.label,"select");selectValues(input,[["","Not yet reviewed"],["demonstrated","Demonstrated"],["not_demonstrated","Not demonstrated"]]);input.value=p.conduct?.marks?.[criterion.id]?.[i.id]||"";marks.push({criterionId:criterion.id,indicatorId:i.id,input});}}}const ratings=numeric?[]:(data.session.criteria.conductValues||[]).map(v=>{const rating=field(form,v,"select");selectValues(rating,[["","Choose rating"],...data.session.criteria.conductScale.map(s=>[s,s])]);rating.value=p.conduct?.ratings?.find(r=>r.value===v)?.rating||"";return {value:v,rating};});const basis=field(form,"Observed evidence and consolidation rationale","textarea");basis.maxLength=500;form.append(button("Submit to deliberation leader",()=>void run(async(cc,gg)=>{await mutate("submit_conduct_consolidation",{personId:p.personId,expectedObservationDigest:p.observationDigest,expectedConductRevision:p.conduct?.revision||0,ratings:ratings.map(r=>({value:r.value,rating:r.rating.value})),...(numeric?{marks:Object.fromEntries(numeric.rubric.criteria.map(c=>[c.id,Object.fromEntries(marks.filter(m=>m.criterionId===c.id).map(m=>[m.indicatorId,m.input.value]))]))}:{}),reason:basis.value});await open(s,cc,gg);})) );}
      if(data.canApproveConduct&&p.conduct?.current&&p.conduct.state==="submitted"){const rationale=field(detail,"Independent conduct decision rationale","textarea");rationale.maxLength=500;for(const [decision,label] of [["approve","Approve consolidation"],["return","Return to adviser"]])detail.append(button(label,()=>void run(async(cc,gg)=>{await mutate("decide_conduct_consolidation",{personId:p.personId,expectedObservationDigest:p.observationDigest,expectedConductRevision:p.conduct.revision,decision,reason:rationale.value});await open(s,cc,gg);})) );}
      if(p.review)detail.append(el("p","Recorded outcome: "+p.review.decision.replaceAll("_"," ")+" · Conduct: "+p.review.conductReview.replaceAll("_"," ")+" · Awards: "+p.review.awardReview.replaceAll("_"," ")+(p.review.awardName?" ("+p.review.awardName+")":"")+" · "+p.review.reason+(p.review.current?"":" (previous evidence)"),"text-sm break-words"));
      if(p.review?.followUp){const f=p.review.followUp;detail.append(el("p","Assigned follow-up · Due "+time(f.dueAt)+(f.offeringId?" · Grade revision "+f.officialRevision:""),"text-sm"));if(f.offeringId){const link=el("a","Open source Class Record","underline text-sm");link.href="class-record.html?"+new URLSearchParams({offering:f.offeringId}).toString();detail.append(link);}}
      if(!data.canReview)return;
      const decision=field(detail,"Reviewed outcome","select");selectValues(decision,[["retain","Retain with justification"],["review_evidence","Review evidence"],["remediation_review","Review permitted remediation"],["correction_referral","Refer for formal correction"],["conference_preparation","Prepare conference"],["defer","Defer"]]);
      const conduct=field(detail,"Conduct / core values review status","select"),awards=field(detail,"Award review status","select");for(const x of [conduct,awards])selectValues(x,[["not_reviewed","Not reviewed"],["reviewed","Reviewed"],["follow_up_required","Follow-up required"]]);
      const eligibleAwards=data.session.awardPolicy?(p.awardEligibility||[]).filter(a=>a.eligible).map(a=>a.name):p.standing.awardCandidates;
      if(eligibleAwards.length)awards.add(new Option("Academic eligibility confirmed","academic_eligibility_confirmed"));
      const awardName=field(detail,"Verified academic candidate","select");selectValues(awardName,[["","Select award"],...eligibleAwards.map(n=>[n,n])]);const awardField=awardName.parentElement;const syncAward=()=>{awardField.hidden=awards.value!=="academic_eligibility_confirmed";};awards.addEventListener("change",syncAward);
      const follow=el("div","","grid gap-2 border rounded-lg p-2");detail.append(follow);const owner=field(follow,"Assigned follow-up owner","select");choices(owner,(data.followUpOwners||[]).map(x=>({id:x.personId,name:x.name})));const due=field(follow,"Follow-up due");due.type="datetime-local";const subject=field(follow,"Correction referral subject","select");choices(subject,p.grades.map(x=>({id:x.offeringId,name:x.subjectName})));const requiresFollow=()=>decision.value!=="retain"||conduct.value==="follow_up_required"||awards.value==="follow_up_required";const syncFollow=()=>{follow.hidden=!requiresFollow();subject.parentElement.hidden=decision.value!=="correction_referral";};for(const control of [decision,conduct,awards])control.addEventListener("change",syncFollow);
      const reason=field(detail,"Review rationale","textarea");reason.maxLength=500;
      if(p.review){decision.value=p.review.decision;conduct.value=p.review.conductReview;awards.value=p.review.awardReview;reason.value=p.review.reason;awardName.value=p.review.awardName||"";if(p.review.followUp){owner.value=p.review.followUp.ownerPersonId;subject.value=p.review.followUp.offeringId||"";const d=new Date(p.review.followUp.dueAt);due.value=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}}syncAward();syncFollow();
      detail.append(button("Record reviewed outcome",()=>void run(async(cc,gg)=>{if(reason.value.trim().length<8)throw Error("Enter a review rationale.");await mutate("review_deliberation_student",{personId:p.personId,decision:decision.value,conductReview:conduct.value,awardReview:awards.value,awardName:awards.value==="academic_eligibility_confirmed"?awardName.value:null,expectedContextDigest:p.contextDigest,followUp:requiresFollow()?{ownerPersonId:owner.value,dueAt:Date.parse(due.value),offeringId:decision.value==="correction_referral"?subject.value:null}:null,reason:reason.value});await open(s,cc,gg);})));
    });
    status.textContent=data.complete?"Official evidence complete. Deliberation does not change grades or issue awards.":"Incomplete official evidence; decisions are blocked.";
  }
  async function openFollowUps(s,c,g){
    const data=await call("list_deliberation_follow_ups",s,api,c,g);if(!current(c,g))return;body.replaceChildren();body.append(button("Back to student reviews",()=>void run((cc,gg)=>open(s,cc,gg))));
    const rows=data.rows||[];status.textContent=rows.length+" assigned follow-up(s) · "+rows.filter(r=>r.overdue).length+" overdue · "+rows.filter(r=>r.state==="resolved").length+" resolved.";
    for(const r of rows){const card=el("article","","grid gap-2 border rounded-lg p-3 min-w-0");card.append(el("strong",r.name),el("p",r.decision.replaceAll("_"," ")+" · "+r.state+(r.overdue?" · Overdue":"")+" · Due "+time(r.followUp.dueAt),"text-sm"));if(r.caseOutcome)card.append(el("p","Verified formal correction case: "+r.caseOutcome.caseState+(r.caseOutcome.appliedRevision?" · Applied revision "+r.caseOutcome.appliedRevision:""),"text-sm"));else if(r.decision==="correction_referral")card.append(el("p","Awaiting terminal formal correction outcome.","text-sm"));if(r.reportReason)card.append(el("p",r.reportReason,"text-sm break-words"));if(r.verificationReason)card.append(el("p",r.verificationReason,"text-sm break-words"));
      if(r.followUp.offeringId){const link=el("a","Open source Class Record","underline text-sm");link.href="class-record.html?"+new URLSearchParams({offering:r.followUp.offeringId}).toString();card.append(link);}
      if(r.canReport||r.canVerify){const reason=field(card,"Documented outcome / review reason","textarea");reason.maxLength=500;const actions=r.canReport?[["report_follow_up","Report completed action"]]:[["verify_follow_up","Verify resolution"],["return_follow_up","Return for follow-up"]];for(const [action,label] of actions){const b=button(label,()=>void run(async(cc,gg)=>{await call(action,{...s,personId:r.personId,expectedRevision:data.sessionRevision,expectedReviewRevision:r.reviewRevision,expectedResolutionRevision:r.resolutionRevision,confirmReviewed:true,reason:reason.value},api,cc,gg);await openFollowUps(s,cc,gg);}));b.disabled=action==="report_follow_up"&&r.decision==="correction_referral"&&!r.caseOutcome;card.append(b);}}body.append(card);}
  }
  return {setScope,clear,isBusy:()=>busy};
}
