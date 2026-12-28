import {stageDemoStaffSelection,DEMO_STAFF_STAGE_LIMIT,demoStaffBlockerLabels} from "./demo-staff-stage.mjs?v=20261229-atomic";
// Shared by School Registry and People & Access; same transaction and scope checks.
export function renderDemoStaffPreparation({host,button,result,schoolId,schoolRevision,actor,current,checkScope,execute,isBusy,begin,finish,buttonClass="own-button"}){
    host.replaceChildren();
    if(result.stagingAuthority!=="explicit_active"){
      const notice=document.createElement("p");notice.setAttribute("role","status");notice.textContent=result.stagingAuthority==="explicit_grant_required"?"Your registry access is recognized, but staging requires an explicit active Platform Administrator grant on your own login. No staging was attempted. Review your authority in System Users; do not grant administrator access to demo teachers.":"Staging authority could not be confirmed. The updated platformSchools backend is required before staging. No changes were made.";host.append(notice);
      const link=document.createElement("a");link.href="system-users.html#account="+encodeURIComponent(actor);link.textContent="Review my platform account";host.append(link);
      return;
    }
    if(result.completionMode!=="atomic_v1"){host.textContent="The updated onboarding backend is not available yet. No changes were made.";return;}
    if(!result.candidates.length){host.textContent="No pending staff invitations. Review prepared accounts or invite staff in People & Access.";return;}
    const candidates=result.candidates.slice().sort((a,b)=>a.displayName.localeCompare(b.displayName,undefined,{numeric:true}));
    const form=document.createElement("form");form.style.cssText="display:grid;gap:.65rem;min-width:0";
    const hint=document.createElement("p");hint.textContent="Select verified staff to prepare demo access in one operation. Ordinary school sign-in stays restricted.";
    const recovery=document.createElement("a");recovery.href="system-users.html";recovery.textContent="Review login or password recovery in System Users";
    const selectAll=document.createElement("button");selectAll.type="button";selectAll.className=buttonClass;selectAll.textContent="Select up to 12 eligible verified candidates";
    const picks=[],count=document.createElement("p");count.setAttribute("role","status");
    const list=document.createElement("div");list.style.cssText="display:grid;gap:.5rem";
    for(const item of candidates){
      const card=document.createElement("section");card.style.cssText="display:grid;gap:.35rem;border:1px solid var(--av-border,#cbd5e1);border-radius:.5rem;padding:.65rem;min-width:0;overflow-wrap:anywhere";
      const label=document.createElement("label"),pick=document.createElement("input");pick.type="checkbox";
      const title=document.createElement("strong");title.textContent=item.displayName+" · "+item.role;
      label.append(pick,document.createTextNode(" "),title);
      const email=document.createElement("span");email.textContent=item.email;
      const state=document.createElement("p"),conflict=item.reservationState==="review_required"||item.loginState!=="verified";
      const loginLabels={missing_login:"Login not created — prepare the existing invitation first.",email_unverified:"Email not verified — sign in and verify this exact email.",disabled:"Login disabled — review account recovery.",unavailable:"Login status unavailable — reload before staging."};
      state.textContent=item.loginState!=="verified"?(loginLabels[item.loginState]||"Login readiness unconfirmed — reload before staging."):item.reservationState==="review_required"?"Existing designation requires individual reconciliation.":"Verified login — ready to prepare";
      pick.disabled=conflict;pick.addEventListener("change",()=>{confirmInput.checked=false;syncSelection();});picks.push({item,pick,state,conflict});
      card.append(label,email,state);list.append(card);
    }
    function syncSelection(){
      const total=picks.filter(row=>row.pick.checked).length;
      for(const row of picks)row.pick.disabled=row.conflict||(!row.pick.checked&&total>=DEMO_STAFF_STAGE_LIMIT);
      count.textContent=total+" selected; maximum "+DEMO_STAFF_STAGE_LIMIT+".";
      submit.disabled=!total;
    }
    selectAll.addEventListener("click",()=>{if(isBusy()||!current())return;let count=picks.filter(row=>row.pick.checked).length;for(const row of picks)if(!row.conflict&&!row.pick.checked&&count<DEMO_STAFF_STAGE_LIMIT){row.pick.checked=true;count++;}confirmInput.checked=false;syncSelection();});
    const confirmLabel=document.createElement("label"),confirmInput=document.createElement("input");confirmInput.type="checkbox";confirmInput.required=true;
    confirmLabel.append(confirmInput,document.createTextNode(" I confirm these accounts are synthetic demo identities. Ordinary school sign-in stays restricted."));
    const submit=document.createElement("button");submit.type="submit";submit.className=buttonClass;submit.textContent="Prepare selected staff";
    const summary=document.createElement("p");summary.setAttribute("role","status");
    form.append(hint,recovery,selectAll,count,list,confirmLabel,submit,summary);host.append(form);syncSelection();
    form.addEventListener("submit",async event=>{
      event.preventDefault();if(isBusy()||!current()||submit.disabled||!confirmInput.checked||!form.reportValidity())return;
      const items=picks.filter(row=>row.pick.checked).map(row=>row.item);
      if(!begin())return;
      button.disabled=true;
      for(const field of form.elements)field.disabled=true;
      const labels={not_started:"Not started",review_required:"Candidate changed or login not verified — reload before action",reviewing:"Checking exact verified identity",reserving:"Reserving demo-only identity",staging:"Linking suspended membership",staged:"Staged — ordinary sign-in remains suspended",blocked:"Blocked — no write for this step",unconfirmed:"Outcome unconfirmed — reload before another operation"};
      try{
        const outcome=await stageDemoStaffSelection(items,{schoolId,schoolRevision,reason:"Review and stage selected verified synthetic staff identities for demo-only access.",checkScope,
          readCandidates:()=>execute("list_demo_staff_candidates",{schoolId}),execute,atomic:true,
          onChange:results=>{if(!current())return;for(const entry of results){const row=picks.find(value=>value.item.personId===entry.item.personId);if(row)row.state.textContent=labels[entry.state]+(entry.blocker?" · "+demoStaffBlockerLabels[entry.blocker]:"")+(entry.errorCode?" · "+entry.phase+" ("+entry.errorCode+")":"");}}});
        if(current()){
          const staged=outcome.results.filter(row=>row.state==="staged").length,blocked=outcome.results.filter(row=>row.state==="blocked"||row.state==="review_required").length,failed=outcome.results.find(row=>row.state==="unconfirmed");
          summary.textContent=staged+" staged; "+blocked+" need individual review. "+(failed?"Stopped at "+failed.item.displayName+" · "+failed.phase+" ("+failed.errorCode+"). Reload demo staff to reconcile before retrying; previous confirmed steps are retained.":"Review prepared accounts or reload candidates. Confirmed candidate blockers did not interrupt other eligible identities.");
        }
      }catch{if(current())summary.textContent="Outcome requires review. Reload candidates before retrying.";}
      finally{finish();if(current())button.disabled=false;}
    });
}
