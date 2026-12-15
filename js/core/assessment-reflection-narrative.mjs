/** Local, teacher-authored reflective report working text. No persistence or issuance. */
const fields=Object.freeze([
 ["subject","Subject",160],["period","Assessment period",160],
 ["overall","Overall analysis",2000],["competency","Competency-based analysis",2000],
 ["action","Reflective action",2000]
]);
export function buildReflectionWorkingText(summary,input){
 if(summary?.basis!=="matching_published_result_and_current_submission_version"||
    summary.gradeMutationAuthorized!==false||summary.remediationAuthorized!==false||
    summary.rosterCoverageVerified!==false||summary.competencyMasteryVerified!==false)
  throw Error("Read-only evidence summary required.");
 if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!fields.some(f=>f[0]===k)))
  throw Error("Invalid report fields.");
 const values=fields.map(([key,label,max])=>{
  const value=input[key];
  if(typeof value!=="string"||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)||!value.trim())
   throw Error("Complete "+label.toLowerCase()+" (maximum "+max+" characters).");
  if(max===160&&/[\r\n\t]/.test(value))throw Error("Use a single line for "+label.toLowerCase()+".");
  return [label,value.trim()];
 });
 const metrics=[
  ["Submission rows",summary.submissionRows],["Grade rows",summary.gradeRows],
  ["Matching published results",summary.matchedPublished],["Grade drafts",summary.draft],
  ["Submission rows without result",summary.ungradedEvidence],["Unmatched published results",summary.unverifiedPublished],
  ["Other grade states",summary.otherGradeState]
 ];
 const limit=summary.receiptRowLimit;
 if(![100,200].includes(limit)||metrics.some(([,n])=>!Number.isSafeInteger(n)||n<0||n>limit)||
    (summary.meanPublishedPercentage!==null&&(!Number.isFinite(summary.meanPublishedPercentage)||summary.meanPublishedPercentage<0||summary.meanPublishedPercentage>100)))
  throw Error("Invalid evidence summary.");
 return [
  "POST-ASSESSMENT REFLECTIVE REPORT — WORKING DRAFT, NOT ISSUED",
  ...values.slice(0,2).map(([label,value])=>label+": "+value),
  "", "Loaded result and submission snapshots (not verified full-roster coverage):",
  ...metrics.map(([label,n])=>label+": "+n),
  "Mean of matching published percentages: "+(summary.meanPublishedPercentage===null?"Unavailable":summary.meanPublishedPercentage.toFixed(2)+"%"),
  "", "Teacher-authored analysis and planned action (not verified mastery or approved remediation):",
  ...values.slice(2).flatMap(([label,value])=>["",label,value]),
  "", "No grades changed. No intervention assigned. Not an approved school record."
 ].join("\n");
}
export function mountReflectionNarrative({doc,panel,summary,isCurrent}){
 const el=(tag,text="",cls="")=>{const n=doc.createElement(tag);n.textContent=text;n.className=cls;return n;};
 const button=(text,cls="rounded-lg border px-3 py-2 text-sm font-bold")=>{const n=el("button",text,cls);n.type="button";return n;};
 const launch=button("Prepare reflective report draft","mt-3 rounded-lg border px-3 py-2 text-sm font-bold");
 const dialog=el("dialog","","w-11/12 max-w-xl max-h-[90dvh] overflow-y-auto rounded-xl p-4 text-slate-900");
 dialog.setAttribute("aria-label","Post-assessment reflective report working draft");
 const form=el("form","","grid gap-3");form.autocomplete="off";
 const heading=el("h3","Reflective report · working draft","text-lg font-bold");
 const notice=el("p","Temporary working text only. Nothing is saved to Adminerva; closing, changing context or reloading clears this text. Do not include learner names, identifiers, health or confidential case details. Copy the prepared text to an authorized school document before closing.","text-xs");
 form.append(heading,notice);
 const controls={};
 for(const [key,label,max] of fields){
  const wrap=el("label",label,"grid gap-1 text-sm font-bold");
  const n=el(max===160?"input":"textarea","","w-full min-w-0 rounded border p-2 text-sm font-normal");
  if(max===160)n.type="text";else n.rows=4;
  n.maxLength=max;n.required=true;n.autocomplete="off";n.spellcheck=false;
  controls[key]=n;wrap.append(n);form.append(wrap);
 }
 const actions=el("div","","flex flex-wrap gap-2"),prepare=button("Prepare text preview"),close=button("Close and discard");
 const status=el("p","","text-xs");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const outputLabel=el("label","Prepared draft text — select and copy manually","grid gap-1 text-sm font-bold");
 const output=el("textarea","","w-full rounded border p-2 text-xs font-normal");output.rows=8;output.readOnly=true;outputLabel.hidden=true;outputLabel.append(output);
 actions.append(prepare,close);form.append(actions,status,outputLabel);dialog.append(form);panel.append(launch,dialog);
 const current=()=>{try{return isCurrent()===true&&panel.isConnected;}catch{return false;}};
 const dirty=()=>dialog.open&&Object.values(controls).some(n=>n.value.trim());
 function clear(){for(const n of Object.values(controls))n.value="";output.value="";outputLabel.hidden=true;status.textContent="";if(dialog.open)dialog.close();}
 function requestClose(){if(!dirty()||doc.defaultView.confirm("Discard this unsaved reflective report working text?"))clear();}
 launch.addEventListener("click",()=>{if(!current()||dialog.open)return;clear();dialog.showModal();controls.subject.focus();});
 close.addEventListener("click",requestClose);
 dialog.addEventListener("cancel",event=>{event.preventDefault();requestClose();});
 dialog.addEventListener("close",()=>{if(!dialog.open)clear();});
 form.addEventListener("submit",event=>event.preventDefault());
 form.addEventListener("input",()=>{output.value="";outputLabel.hidden=true;status.textContent="";});
 prepare.addEventListener("click",()=>{
  if(!current()||!dialog.open){clear();return;}
  try{
   output.value=buildReflectionWorkingText(summary,Object.fromEntries(Object.entries(controls).map(([k,n])=>[k,n.value])));
   outputLabel.hidden=false;status.textContent="Working text prepared. Not saved, reviewed or issued.";output.focus();output.select();
  }catch(error){output.value="";outputLabel.hidden=true;status.textContent=error.message;}
 });
 return {clear,dirty};
}
