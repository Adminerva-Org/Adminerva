import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {createDeliberationPanel} from "./deliberation-panel.mjs?v=20261214-conduct-attendance-evidence1";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolClassRecord");
const academics=httpsCallable(getFunctions(app,"asia-southeast1"),"schoolAcademics");
const labels={sac:"Subject Area Coordinator",shs_coordinator:"SHS Coordinator",principal:"Principal",registrar:"Registrar",recording:"Registrar recording readiness",application:"Registrar correction application",reconciliation:"Registrar corrected-grade reconciliation"};
const date=value=>Number.isFinite(value)&&value>0?new Date(value).toLocaleString():"Unavailable";
const controlClass="block w-full border rounded-lg p-2 mt-1 text-sm";
const buttonClass="rounded-lg border px-3 py-2 font-bold text-sm bg-white text-slate-900";
function node(tag,text="",className=""){const n=document.createElement(tag);n.textContent=text;n.className=className;return n;}
function button(text,action){const b=node("button",text,buttonClass);b.type="button";b.addEventListener("click",action);return b;}
function field(parent,label,input){const l=node("label",label,"block text-sm font-bold min-w-0");input.className=controlClass;l.append(input);parent.append(l);return input;}
function option(select,value,label){select.add(new Option(label,value));}
export function createGradeApprovalPanel(host,{allowPolicy=false}={}){
  if(!host)return {setScope(){},clear(){},isBusy(){return false;}};
  let context=null,generation=0,busy=false,reviewRun=0,cursor=null,review=null,queueMode="grades";
  const title=node("h2","Grade approvals","text-lg font-extrabold");
  const status=node("p","","text-sm text-slate-600 break-words");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
  const queue=node("div","","grid gap-2 mt-3");
  const bar=node("div","","flex gap-2 flex-wrap mt-3");
  const load=button("Review my queue",()=>void loadQueue(false)),more=button("Continue scanning queue",()=>void(queueMode==="corrections"?loadCorrections(true):loadQueue(true)));
  const corrections=button("Review grade corrections",()=>void loadCorrections(false));
  more.hidden=true;bar.append(load,corrections,more);
  const detail=node("section","","border rounded-xl p-3 mt-3 min-w-0");detail.hidden=true;
  const policy=node("details","","border rounded-xl p-3 mt-4");policy.hidden=true;
  const summary=node("summary","Configure grade submission policy","font-bold cursor-pointer");policy.append(summary);
  const explanation=node("p","Initial configuration only. Confirm the official program and SHS applicability. Late submissions are flagged; existing releases and unconfigured receipts are unchanged. Existing policies cannot yet be amended.","text-sm text-slate-600 mt-2");policy.append(explanation);
  const form=node("form","","grid gap-3 mt-3");form.hidden=true;
  const program=field(form,"Academic program",node("select")),term=field(form,"Academic period",node("select"));
  const shs=field(form,"SHS coordination applies?",node("select"));option(shs,"","Choose explicitly");option(shs,"yes","Yes — include SHS Coordinator");option(shs,"no","No — omit SHS Coordinator");
  const opens=field(form,"Submission opens (local date and time)",node("input"));opens.type="datetime-local";
  const due=field(form,"Submission due (local date and time)",node("input"));due.type="datetime-local";
  const reason=field(form,"School policy reason",node("textarea"));reason.maxLength=500;reason.minLength=8;reason.rows=2;
  const confirmation=node("label"," I confirm this is the school-approved chain and submission window.","flex gap-2 items-start text-sm");const checkbox=node("input");checkbox.type="checkbox";checkbox.required=true;confirmation.prepend(checkbox);form.append(confirmation);
  const save=node("button","Configure approval policy",buttonClass);save.type="submit";form.append(save);
  const policyStatus=node("p","","text-sm text-slate-600 break-words mt-2");policyStatus.setAttribute("role","status");
  const catalogLoad=button("Load program and period options",()=>void loadCatalog());policy.append(catalogLoad,policyStatus,form);
  const deliberationHost=node("details","","border rounded-xl p-3 mt-4 grid gap-3"),deliberation=createDeliberationPanel(deliberationHost);
  host.replaceChildren(title,status,bar,queue,detail,policy,deliberationHost);host.hidden=true;
  let terms=[],policyTurn=0,verifiedSelection=null;
  function current(c=context,g=generation){return !!c&&c===context&&g===generation&&auth.currentUser?.uid===c.uid&&c.isCurrent();}
  async function call(action,payload={},c=context,g=generation,client=api){
    if(!current(c,g))throw Error("School access changed.");
    const data=(await client({schoolId:c.schoolId,action,...payload})).data;
    if(!current(c,g)||data?.schoolId&&data.schoolId!==c.schoolId)throw Error("School access changed.");
    return data;
  }
  function clear(){
    deliberation.clear();++generation;++reviewRun;++policyTurn;context=null;busy=false;review=null;cursor=null;terms=[];verifiedSelection=null;
    queueMode="grades";corrections.disabled=false;queue.replaceChildren();detail.replaceChildren();detail.hidden=true;more.hidden=true;status.textContent="";policyStatus.textContent="";
    program.replaceChildren();term.replaceChildren();form.reset();form.querySelectorAll("input,select,textarea").forEach(x=>x.disabled=false);form.hidden=true;policy.open=false;policy.hidden=true;host.hidden=true;load.disabled=false;catalogLoad.disabled=false;save.disabled=false;
  }
  function setScope(c){
    clear();if(!c||!c.roles?.some(r=>["teacher","registrar","school_admin"].includes(r))||c.platformOverride)return;
    context=c;deliberation.setScope(c);host.hidden=false;policy.hidden=!(allowPolicy&&c.roles.includes("school_admin"));status.textContent="Open your queue to see grades awaiting your assigned authority.";
  }
  async function loadQueue(append){
    if(busy||!current())return;const c=context,g=generation;busy=true;load.disabled=true;more.disabled=true;
    if(!append){queueMode="grades";++reviewRun;review=null;detail.hidden=true;detail.replaceChildren();queue.replaceChildren();cursor=null;}
    status.textContent="Checking current reviewer authority…";
    try{
      const data=await call("list_grade_approval_queue",{cursor:append?cursor:null},c,g);
      if(!current(c,g))return;cursor=data.nextCursor;more.hidden=!cursor;
      if(!data.eligible){status.textContent="No active grade approval assignment for this account.";return;}
      for(const row of data.rows||[]){
        const card=node("article","","border rounded-lg p-3 min-w-0 break-words");
        card.append(node("strong",row.subjectName+" · "+row.sectionName,"block"),node("p",[row.programName,row.termName,labels[row.stage],"Revision "+row.finalizationRevision].join(" · "),"text-sm text-slate-600"),
          node("p","Submitted "+date(row.submittedAt)+(row.late?" · Late":"")+(row.stale?" · Source changed; reconciliation required":""),"text-sm mt-1"));
        const open=button(row.stage==="recording"?"Check recording readiness":"Review frozen grades",()=>void openReview(row));open.disabled=row.stale===true;card.append(open);queue.append(card);
      }
      status.textContent=queue.children.length?queue.children.length+" authorized review(s) loaded."+(cursor?" More records may need scanning.":""):cursor?"No authorized reviews on this page. Continue scanning.":"No pending reviews in your authorized scope.";
    }catch(e){if(current(c,g))status.textContent=(e?.message||"Queue could not be loaded.")+" Retry using Review my queue.";}
    finally{if(current(c,g)){busy=false;load.disabled=false;more.disabled=false;}}
  }
  async function loadCorrections(append){
    if(busy||!current())return;const c=context,g=generation;busy=true;load.disabled=true;corrections.disabled=true;more.disabled=true;
    if(!append){queueMode="corrections";++reviewRun;review=null;detail.hidden=true;detail.replaceChildren();queue.replaceChildren();cursor=null;}
    status.textContent="Checking correction review authority…";
    try{
      const data=await call("list_grade_corrections",{mode:"review",cursor:append?cursor:null},c,g);
      if(!current(c,g))return;cursor=data.nextCursor;more.hidden=!cursor;
      if(!data.eligible){status.textContent="No active correction approval authority.";return;}
      for(const row of data.rows||[]){
        const card=node("article","","border rounded-lg p-3 min-w-0 break-words");
        card.append(node("strong",(row.subjectName||"Class")+" · "+(row.sectionName||"Section"),"block"),node("p",(row.studentName||"Student")+" · "+labels[row.currentStage]+" · Official revision "+row.officialRevision,"text-sm"));
        card.append(button("Review correction",()=>void openCorrection(row)));queue.append(card);
      }
      status.textContent=queue.children.length?queue.children.length+" authorized corrections loaded.":cursor?"No authorized requests on this page. Continue scanning.":"No pending corrections in your scope.";
    }catch(e){if(current(c,g))status.textContent=e?.message||"Correction queue unavailable.";}
    finally{if(current(c,g)){busy=false;load.disabled=false;corrections.disabled=false;more.disabled=false;}}
  }
  async function openCorrection(row){
    if(busy||!current())return;const c=context,g=generation,turn=++reviewRun;busy=true;detail.hidden=false;detail.replaceChildren(node("p","Loading official correction evidence…"));
    const scope={offeringId:row.offeringId,personId:row.personId,officialRevision:row.officialRevision};
    try{
      const result=await call(row.currentStage==="reconciliation"?"review_corrected_grade_release":"review_grade_correction",scope,c,g);
      if(!current(c,g)||turn!==reviewRun)return;
      if(row.currentStage==="reconciliation"){
        if(result?.schoolId!==c.schoolId||result.caseId!==row.caseId||result.offeringId!==row.offeringId||result.personId!==row.personId||result.officialRevision!==row.officialRevision||
           result.state!=="verified_pending_reconciliation"||typeof result.canRelease!=="boolean"||result.appliedRevision!==row.officialRevision+1||
           (result.canRelease&&(!/^[a-f0-9]{64}$/.test(result.releaseDigest||"")||!Array.isArray(result.releaseBlockers)||result.releaseBlockers.length))||
           !Number.isSafeInteger(result.originalFinalGrade)||!Number.isSafeInteger(result.correctedFinalGrade))throw Error("Correction reconciliation context changed. Refresh the queue.");
        detail.replaceChildren(node("h3","Corrected grade reconciliation","font-extrabold"),node("p","Original "+result.originalFinalGrade+" → corrected "+result.correctedFinalGrade,"font-bold"),
          node("p","Original revision "+result.officialRevision+" · replacement revision "+result.appliedRevision+" · released revision "+(result.releasedRevision||"none"),"text-sm"),
          node("p",result.studentCount+" grade records verified · deliberation: "+result.deliberationState,"text-sm"),
          node("p","Original approval, correction audit, immutable roster and live computation verified. "+(result.canRelease?"Explicit Registrar confirmation is required.":"Release remains blocked."),"text-sm font-bold"));
        if(Array.isArray(result.releaseBlockers))for(const blocker of result.releaseBlockers)detail.append(node("p",String(blocker),"text-sm"));
        if(result.previousClosedRevision)detail.append(node("p","Previous deliberation closure revision: "+result.previousClosedRevision+" (retained)","text-sm"));
        if(result.canRelease){
          const reason=field(detail,"Release authorization reason",node("textarea"));reason.maxLength=500;
          const confirm=field(detail,"I reviewed this exact corrected revision and release basis.",node("input"));confirm.type="checkbox";
          const release=button("Release corrected final grades",async()=>{
            if(busy||!current(c,g)||turn!==reviewRun)return;
            if(!confirm.checked||reason.value.trim().length<8){status.textContent="Confirm review and document the authorization reason.";return;}
            busy=true;release.disabled=true;
            try{
              const response=await call("release_corrected_grade",{...scope,expectedReleaseDigest:result.releaseDigest,confirmReviewed:true,reason:reason.value.trim()},c,g);
              if(!current(c,g)||turn!==reviewRun)return;
              if(response?.schoolId!==c.schoolId||response.offeringId!==row.offeringId||response.personId!==row.personId||response.caseId!==row.caseId||response.releasedRevision!==result.appliedRevision||response.releaseDigest!==result.releaseDigest||response.state!=="released")throw Error("Release receipt not verified. Refresh before retrying.");
              detail.replaceChildren(node("p","Corrected grade revision released. Related deliberation and academic records require current evidence review.","font-bold"));queue.replaceChildren();cursor=null;more.hidden=true;status.textContent="Release recorded. Refresh the correction queue.";
            }catch(error){if(current(c,g)&&turn===reviewRun)status.textContent=(error?.message||"Release not confirmed.")+" Refresh and review again before retrying.";}
            finally{if(current(c,g))busy=false;}
          });detail.append(release);
        }
        status.textContent="Read-only reconciliation completed. No grades or release pointers changed.";return;
      }
      const data=result.case;
      if(data.caseId!==row.caseId||data.officialRevision!==row.officialRevision||data.currentStage!==row.currentStage)throw Error("Correction stage changed. Refresh the queue.");
      detail.replaceChildren(node("h3",result.studentName+" · Grade correction","font-extrabold break-words"),
        node("p","Official grade "+data.originalFinalGrade+" → proposed "+data.proposedFinalGrade+" (not applied)","font-bold"),
        node("p",data.reasonCategory.replaceAll("_"," ")+": "+data.reason,"text-sm break-words"),
        node("p","Supporting evidence: "+data.evidence.label+(data.evidence.kind==="official_grade"?" · Official grade "+data.evidence.finalGrade:" · "+data.evidence.score+"/"+data.evidence.maxPoints)+" · Source revision "+data.evidence.sourceRevision,"text-sm break-words"),
        node("p",data.evidenceNote,"text-sm break-words"));
      if(data.applicationProposal?.kind==="manual")detail.append(node("p","Corrected manual score: "+data.applicationProposal.proposedManualScore+" / "+data.evidence.maxPoints+" · Recomputed final grade: "+data.proposedFinalGrade,"text-sm font-bold"));
      if(data.applicationProposal?.kind==="encoding")detail.append(node("p","Verified recomputed final grade: "+data.applicationProposal.verifiedFinalGrade+" · No raw score changes.","text-sm font-bold"));
      if(result.stale)detail.append(node("p","Source evidence changed. Application or approval is blocked.","text-sm font-bold"));
      if(data.currentStage==="application"&&!result.applicationEnabled){detail.append(node("p","Application is disabled or this proposal requires further source reconciliation. Official grades remain unchanged.","text-sm"));return;}
      const blockedApproval=result.stale||(data.currentStage==="registrar"&&!result.applicationSupported);
      if(data.currentStage==="registrar"&&!result.applicationSupported)detail.append(node("p","No verified application method is available for this request. Return for reconciliation or reject; the original grade remains unchanged.","text-sm font-bold"));
      const reason=field(detail,"Review rationale (required for return/rejection)",node("textarea"));reason.maxLength=500;
      const confirm=field(detail,"I reviewed this exact correction and evidence.",node("input"));confirm.type="checkbox";confirm.className="w-auto";
      const actions=node("div","","flex flex-wrap gap-2 mt-3");
      for(const [decision,label] of data.currentStage==="application"?[["apply","Apply approved correction"]]:[["approve","Approve"],["return","Return for correction"],["reject","Reject"]]){
        const control=button(label,async()=>{
          if(busy||!current(c,g)||turn!==reviewRun)return;
          if(!confirm.checked){status.textContent="Confirm review first.";return;}
          busy=true;const buttons=[...actions.querySelectorAll("button")];buttons.forEach(x=>x.disabled=true);
          try{
            const response=await call(decision==="apply"?"apply_grade_correction":"decide_grade_correction",{...scope,expectedRevision:data.revision,expectedStage:data.currentStage,decision,reason:reason.value,expectedApplicationDigest:data.applicationProposal?.sourceDigest||null,confirmReviewed:true},c,g);
            if(!current(c,g)||turn!==reviewRun)return;
            detail.hidden=true;detail.replaceChildren();queue.replaceChildren();cursor=null;more.hidden=true;
            status.textContent=response.case.state==="applied"?"Correction applied to a new official revision. Student release and academic record reconciliation remain pending.":response.case.state==="approved_pending_application"?"All stages approved; pending formal application. Official grade unchanged.":"Decision recorded: "+response.case.state.replaceAll("_"," ")+". Refresh correction queue.";
          }catch(e){if(current(c,g)&&turn===reviewRun){status.textContent=e?.message||"Decision unavailable.";buttons.forEach(x=>x.disabled=false);if(blockedApproval)actions.firstElementChild.disabled=true;}}
          finally{if(current(c,g))busy=false;}
        });control.disabled=decision==="approve"&&blockedApproval;actions.append(control);
      }
      detail.append(actions);status.textContent="Review the request, supporting evidence and proposed outcome. Approval does not alter official grades.";
    }catch(e){if(current(c,g)&&turn===reviewRun)detail.replaceChildren(node("p",e?.message||"Correction review unavailable.","text-sm break-words"));}
    finally{if(current(c,g))busy=false;}
  }
  async function openReview(row){
    if(busy||!current())return;const c=context,g=generation,turn=++reviewRun;review=null;detail.hidden=false;detail.replaceChildren(node("p","Loading exact frozen grade revision…"));busy=true;load.disabled=true;more.disabled=true;
    try{
      const data=await call("review_grade_approval",{offeringId:row.offeringId,finalizationRevision:row.finalizationRevision},c,g);
      if(!current(c,g)||turn!==reviewRun)return;
      if(data.offeringId!==row.offeringId||data.finalizationRevision!==row.finalizationRevision||data.stage!==row.stage)throw Error("Review stage changed. Refresh the queue.");
      review=data;
      detail.replaceChildren(node("h3",row.subjectName+" · "+row.sectionName,"font-extrabold break-words"),node("p",labels[data.stage]+" · Frozen revision "+data.finalizationRevision+" · "+data.studentCount+" students. "+(data.stage==="recording"?"Canonical live evidence and approval history verified in a read-only transaction. "+(data.recordingEnabled?"Recording locks this revision and does not release grades.":"Official recording is not enabled; this check does not lock or release grades."):"Approval does not officially record or release grades."),"text-sm text-slate-600 mt-2"));
      const list=node("div","","grid gap-1 max-h-80 overflow-auto my-3");
      for(const grade of data.grades||[]){const line=node("div","","flex justify-between gap-3 border-b py-2 text-sm");line.append(node("span",grade.name,"break-words min-w-0"),node("strong",String(grade.finalGrade),"shrink-0"));list.append(line);}
      detail.append(list);
      if(data.stage==="recording"&&!data.recordingEnabled){
        detail.append(button("Close readiness review",()=>{++reviewRun;review=null;detail.hidden=true;detail.replaceChildren();}));return;
      }
      const rationale=field(detail,"Reason (required for return or rejection)",node("textarea"));rationale.maxLength=500;rationale.rows=3;
      const check=node("input");check.type="checkbox";
      const checkLabel=node("label"," I reviewed the entire frozen grade revision.","flex gap-2 items-start text-sm my-3");checkLabel.prepend(check);detail.append(checkLabel);
      const decisions=node("div","","flex flex-wrap gap-2");
      for(const [decision,label] of data.stage==="recording"?[["record","Record official grades"]]:[["approve","Approve stage"],["return","Return for correction"],["reject","Reject"]]){
        const b=button(label,()=>void decide(decision,rationale.value,check.checked));decisions.append(b);
      }
      decisions.append(button("Close review",()=>{++reviewRun;review=null;detail.hidden=true;detail.replaceChildren();}));detail.append(decisions);
    }catch(e){if(current(c,g)&&turn===reviewRun)detail.replaceChildren(node("p",e?.message||"Review unavailable.","text-sm break-words"));}
    finally{if(current(c,g)){busy=false;load.disabled=false;more.disabled=false;}}
  }
  async function decide(decision,reason,confirmed){
    if(busy||!review||!current())return;
    if(!confirmed||(!["approve","record"].includes(decision)&&reason.trim().length<8)){status.textContent="Confirm the review and provide at least eight characters for a return or rejection.";return;}
    const c=context,g=generation,receipt=review;busy=true;const controls=[...detail.querySelectorAll("button,input,textarea")];controls.forEach(x=>x.disabled=true);
    try{
      const result=await call(decision==="record"?"record_official_grade":"decide_grade_approval",{offeringId:receipt.offeringId,finalizationRevision:receipt.finalizationRevision,expectedRevision:receipt.revision,expectedStage:receipt.stage,expectedSourceDigest:receipt.sourceDigest,decision,reason,confirmReviewed:true},c,g);
      if(!current(c,g)||review!==receipt)return;
      if(result.submissionId!==receipt.submissionId||result.revision!==receipt.revision+1)throw Error("Decision receipt could not be verified.");
      review=null;detail.hidden=true;detail.replaceChildren();queue.replaceChildren();cursor=null;more.hidden=true;
      status.textContent=result.nextStage?"Decision recorded. Next: "+labels[result.nextStage]+". Refresh the queue.":result.state==="officially_recorded"?"Official grades recorded and locked. Student release is separate.":result.state==="approval_chain_complete"?"Approval chain complete. Refresh the queue to check recording readiness.":result.state==="returned_for_correction"?"Returned for correction. Refresh the queue.":"Rejection recorded. Refresh the queue.";
    }catch(e){if(current(c,g)){review=null;detail.replaceChildren(node("p",(e?.message||"Decision could not be confirmed.")+" Refresh the queue and reopen the revision before retrying.","text-sm break-words"));}}
    finally{if(current(c,g)){busy=false;load.disabled=false;more.disabled=false;}}
  }
  function resetPolicy(){++policyTurn;verifiedSelection=null;save.disabled=true;checkbox.checked=false;shs.value="";opens.value="";due.value="";reason.value="";}
  function fillTerms(){resetPolicy();term.replaceChildren(new Option("Choose a period…",""));for(const t of terms.filter(t=>t.programId===program.value))option(term,t.id,t.name);policyStatus.textContent="Select a program and period to check for an existing policy.";}
  async function loadCatalog(){
    if(busy||!current())return;const c=context,g=generation;busy=true;catalogLoad.disabled=true;form.hidden=true;resetPolicy();
    try{
      const [p,t]=await Promise.all([call("list_catalog",{kind:"academic_programs"},c,g,academics),call("list_catalog",{kind:"terms"},c,g,academics)]);
      if(!current(c,g))return;
      const items=data=>(data.items||[]).filter(x=>x.status==="active"&&typeof x.id==="string");
      program.replaceChildren(new Option("Choose a program…",""));for(const item of items(p))option(program,item.id,item.name);
      terms=items(t);fillTerms();form.hidden=false;
      if(p.truncated||t.truncated)policyStatus.textContent+=" Catalog results are limited.";
    }catch(e){if(current(c,g))policyStatus.textContent=e?.message||"Catalog could not be loaded.";}
    finally{if(current(c,g)){busy=false;catalogLoad.disabled=false;}}
  }
  program.addEventListener("change",fillTerms);
  term.addEventListener("change",()=>void(async()=>{
    resetPolicy();const c=context,g=generation,turn=policyTurn,programId=program.value,termId=term.value;
    if(!programId||!termId||!current(c,g))return;
    policyStatus.textContent="Checking current policy…";
    try{
      const result=await call("get_grade_approval_policy",{programId,termId},c,g);
      if(!current(c,g)||turn!==policyTurn||result.programId!==programId||result.termId!==termId)return;
      if(result.policy){policyStatus.textContent="Configured revision "+result.policy.revision+" · "+result.policy.stages.map(s=>labels[s]).join(" → ")+" · Opens "+date(result.policy.opensAt)+" · Due "+date(result.policy.dueAt)+". Amendment is not yet available.";return;}
      verifiedSelection={programId,termId};save.disabled=false;policyStatus.textContent="No policy configured for this period. Review the chain before saving.";
    }catch(e){if(current(c,g)&&turn===policyTurn)policyStatus.textContent=e?.message||"Policy status unavailable.";}
  })());
  form.addEventListener("submit",event=>{event.preventDefault();void(async()=>{
    if(busy||!current()||!verifiedSelection||verifiedSelection.programId!==program.value||verifiedSelection.termId!==term.value)return;
    const c=context,g=generation,selection=verifiedSelection,opensAt=Date.parse(opens.value),dueAt=Date.parse(due.value);
    if(!["yes","no"].includes(shs.value)||!Number.isFinite(opensAt)||!Number.isFinite(dueAt)||dueAt<=opensAt||reason.value.trim().length<8||!checkbox.checked){policyStatus.textContent="Select SHS applicability, valid dates, a reason and confirmation.";return;}
    busy=true;save.disabled=true;const controls=[...form.querySelectorAll("input,select,textarea")];controls.forEach(x=>x.disabled=true);
    try{
      const result=await call("configure_grade_approval",{...selection,requiresShsCoordinator:shs.value==="yes",opensAt,dueAt,reason:reason.value.trim(),expectedRevision:0,confirmReviewed:true},c,g);
      if(!current(c,g))return;
      if(result.programId!==selection.programId||result.termId!==selection.termId||result.revision!==1)throw Error("Policy receipt could not be verified.");
      verifiedSelection=null;policyStatus.textContent="Policy configured: "+result.stages.map(s=>labels[s]).join(" → ")+". This initial policy is frozen; official release is unchanged.";
    }catch(e){if(current(c,g)){verifiedSelection=null;policyStatus.textContent=(e?.message||"Policy could not be confirmed.")+" Reselect the period to check current status.";}}
    finally{if(current(c,g)){busy=false;controls.forEach(x=>x.disabled=false);}}
  })();});
  auth.onAuthStateChanged(user=>{if(context&&user?.uid!==context.uid)clear();});
  window.addEventListener("pagehide",clear);
  return {setScope,clear,isBusy:()=>busy||deliberation.isBusy()};
}
export function pickerApprovalScope(scope){
  if(!scope.current)return null;
  const c=scope.current,lease=scope.lease();
  return {...c,isCurrent:()=>{try{return scope.assertLease(lease)&&auth.currentUser?.uid===lease.uid;}catch{return false;}}};
}
export function mountTeacherApprovalPanel(host){
  const panel=createGradeApprovalPanel(host),nav=document.getElementById("adminerva-nav");let key="";
  const mount=()=>{
    const uid=auth.currentUser?.uid,schoolId=nav?.dataset.verifiedSchoolId;
    const eligible=uid&&nav?.dataset.verifiedAccountUid===uid&&schoolId&&nav.dataset.verifiedRole==="teacher"&&nav.dataset.schoolTeacher==="true"&&!nav.dataset.platformViewSchool;
    const next=eligible?uid+"|"+schoolId:"";
    if(next===key)return;key=next;panel.clear();
    if(eligible)panel.setScope({uid,schoolId,roles:["teacher"],isCurrent:()=>auth.currentUser?.uid===uid&&nav.dataset.verifiedAccountUid===uid&&nav.dataset.verifiedSchoolId===schoolId&&nav.dataset.verifiedRole==="teacher"&&!nav.dataset.platformViewSchool});
  };
  document.addEventListener("adminerva:role-ready",mount);
  document.addEventListener("adminerva:context-changed",()=>{key="";panel.clear();});
  if(nav)new MutationObserver(mount).observe(nav,{attributes:true,attributeFilter:["data-verified-account-uid","data-verified-school-id","data-verified-role","data-school-teacher","data-platform-view-school"]});
  auth.onAuthStateChanged(mount);mount();
}
