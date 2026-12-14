import {reviewRosterIdentities} from "../core/roster-identity-review.mjs?v=20261214-3";
import {parseRosterReviewInput,inspectRosterCandidate,rosterPlacementCatalog,resolveRosterPlacementTarget} from "../core/roster-review-preview.mjs?v=20261214-2";
const labels={
 missing_lrn_review:"Potential missing LRN — official identity evidence required",lrn_claim_review:"LRN claim requires review",student_number_not_found:"No exact student-number match",student_number_ambiguous:"Multiple student-number records",student_number_conflict:"Student record conflict",profile_conflict:"Registrar profile conflict",existing_lrn_review:"Existing LRN must not be overwritten",
 missing_or_invalid_identifiers:"Missing or invalid identifiers",duplicate_source_identifier:"Duplicate source identifier",
 lrn_not_found:"No existing LRN match",identifier_conflict:"Student number conflicts with LRN match",
 verified_profile_required:"Verified Registrar profile required",canonical_record_review_required:"Canonical record needs review",
 identity_candidate_needs_pilot_placement_review:"Identity candidate — placement and pilot participation still need review"
};
const placementLabels={
 matching_registration_snapshot:"One matching active registration returned — verify pilot participation separately",
 different_placement:"Active registration is in a different placement",
 no_active_target_period:"No active registration returned for the selected period",
 multiple_active_placements:"Multiple active registrations in the selected period — reconcile",
 incomplete_history:"Registration history incomplete — no placement conclusion",
 inactive_person:"Inactive student record — review required",
 registration_integrity_review:"Registration identifiers or revision require review"
};
export function mountRosterReview({anchor,getScope,getUid,canOpen,read,getCatalog,onOpenStudent}){
 const el=(tag,text="",className="")=>{const n=document.createElement(tag);n.textContent=text;if(className)n.className=className;return n;};
 const btn=(text,tone="secondary")=>{const n=el("button",text,"sr-btn "+tone);n.type="button";return n;};
 const launch=btn("Review recovered roster");launch.hidden=true;anchor.after(launch);
 const dialog=el("dialog","","sr-dialog");dialog.setAttribute("aria-label","Recovered roster review");
 const body=el("div","","sr-card space-y-3"),heading=el("h2","Recovered roster review","text-lg font-extrabold");
 const intro=el("p","Read-only comparison in the current school. Copy 1–50 rows from a reviewed source: LRN, student number, and optional source name, separated by tabs. No accounts, placements or records will change.","sr-muted");
 const school=el("p","","text-sm font-bold"),label=el("label","Source rows","block text-sm font-bold");
 const input=el("textarea","","sr-input mt-1");input.rows=5;input.maxLength=20000;input.autocomplete="off";input.spellcheck=false;label.append(input);
 const targetPanel=el("div","","space-y-2"),targetIntro=el("p","Optional: compare against one reviewed source period and section. Leave both blank for identity-only review. A matching registration does not establish pilot participation.","sr-muted");
 const termLabel=el("label","Academic period","block text-sm font-bold"),sectionLabel=el("label","Section","block text-sm font-bold");
 const term=el("select","","sr-input mt-1"),section=el("select","","sr-input mt-1");
 termLabel.append(term);sectionLabel.append(section);
 const targetStatus=el("p","","sr-muted");targetStatus.setAttribute("role","status");
 targetPanel.append(targetIntro,termLabel,sectionLabel,targetStatus);
 const actions=el("div","","flex flex-wrap gap-2"),run=btn("Compare existing records",""),close=btn("Close and clear");
 const status=el("p","","sr-muted");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const results=el("div","","sr-list");actions.append(run,close);body.append(heading,intro,school,targetPanel,label,actions,status,results);dialog.append(body);document.body.append(dialog);
 let generation=0,lease=null,catalog=null;
 function fillSections(){
  section.replaceChildren(new Option("Choose section",""));
  const selected=catalog?.terms.find(t=>t.id===term.value);
  if(selected)for(const item of catalog.sections.filter(s=>s.programId===selected.programId))section.append(new Option(item.label,item.id));
 }
 function syncTargets(){term.disabled=!catalog||run.disabled;section.disabled=!catalog||!term.value||run.disabled;}
 function resetTargets(){
  catalog=null;term.replaceChildren(new Option("Identity-only review",""));fillSections();syncTargets();targetStatus.textContent="";
 }
 function leaseCurrent(expected){
  try{return lease===expected&&dialog.open&&permitted()&&getScope().assertLease(expected)===true&&expected.uid===getUid();}catch{return false;}
 }
 async function loadTargets(expected){
  targetStatus.textContent="Loading school academic catalog…";
  try{
   const data=await getCatalog(expected.schoolId);
   if(!leaseCurrent(expected))return;
   catalog=rosterPlacementCatalog(data,expected.schoolId);
   for(const item of catalog.terms)term.append(new Option(item.label,item.id));
   targetStatus.textContent=catalog.terms.length?"":"No active academic periods returned. Identity-only review is available.";
  }catch{
   if(!leaseCurrent(expected))return;
   resetTargets();targetStatus.textContent="Academic catalog unavailable. Identity-only review remains available; no placement comparison can be made.";
  }finally{if(leaseCurrent(expected))syncTargets();}
 }
 function permitted(){
  const s=getScope()?.current;
  return Boolean(s&&s.uid===getUid()&&s.platformOverride!==true&&Array.isArray(s.roles)&&s.roles.some(r=>r==="school_admin"||r==="registrar")&&canOpen());
 }
 function current(expected,runId){
  try{return generation===runId&&dialog.open&&permitted()&&getScope().assertLease(expected)===true&&expected.uid===getUid();}catch{return false;}
 }
 function clear(){
  ++generation;lease=null;input.value="";school.textContent="";status.textContent="";results.replaceChildren();input.disabled=false;run.disabled=false;
  resetTargets();if(dialog.open)dialog.close();
 }
 function refresh(){launch.hidden=!permitted();if(launch.hidden||(lease&&!leaseCurrent(lease)))clear();}
 launch.addEventListener("click",()=>{
  if(!permitted())return;clear();lease=getScope().lease();school.textContent="School: "+getScope().current.name;dialog.showModal();input.focus();void loadTargets(lease);
 });
 close.addEventListener("click",clear);dialog.addEventListener("cancel",event=>{event.preventDefault();clear();});
 dialog.addEventListener("close",()=>{if(!dialog.open&&lease)clear();});
 window.addEventListener("pagehide",clear);
 run.addEventListener("click",async()=>{
  if(!lease||run.disabled||!permitted())return;
  let rows,target;results.replaceChildren();
  try{target=resolveRosterPlacementTarget(catalog,term.value,section.value);rows=parseRosterReviewInput(input.value);}catch(e){status.textContent=e.message;return;}
  const expected=lease,runId=++generation;run.disabled=true;input.disabled=true;syncTargets();
  // Minimize visible source identifiers once the review starts; retry by repasting.
  input.value="";status.textContent="Comparing "+rows.length+" rows. Close to cancel this review.";
  try{
   const result=await reviewRosterIdentities({schoolId:expected.schoolId,rows,
    stillCurrent:()=>current(expected,runId),read:payload=>read(payload),inspectCandidate:args=>inspectRosterCandidate({...args,target}),inspectMissingLrn:true});
   if(!current(expected,runId))return;
   for(const row of result.rows){
    const card=el("article","","sr-card"),title=el("strong","Row "+row.rowIndex+" · "+(labels[row.state]||"Review required"));
    card.append(title);
    const d=row.details;
    if(d){
     if(d.lrnPreview)card.append(el("p","LRN currently: "+d.lrnPreview.current+" · Source: "+d.lrnPreview.source+" · Official evidence and pilot placement review required.","sr-muted"));
     if(d.sourceName)card.append(el("p","Source name: "+d.sourceName,"sr-muted"));
     card.append(el("p","Current name: "+d.currentName,"sr-muted"),el("p",d.nameState==="review_difference"?"Name differs — verify the official record; no correction proposed.":d.nameState==="exact"?"Exact name agreement.":"No source name supplied.","sr-muted"));
     card.append(el("p",d.accountLinked?"Account linked (login not verified).":"No linked account confirmed.","sr-muted"));
     if(!d.recordActive||d.historyPartial)card.append(el("p","Inactive record or incomplete history — review before proceeding.","sr-muted"));
     if(placementLabels[d.placementState])card.append(el("p",placementLabels[d.placementState],"text-sm font-bold"));
     if(!d.placements.length)card.append(el("p","No active registration returned.","sr-muted"));
     for(const placement of d.placements)card.append(el("p",[placement.year,placement.term,placement.section].filter(Boolean).join(" · "),"sr-muted"));
     const missing=row.state==="missing_lrn_review"&&Boolean(d.lrnPreview);
     const open=btn(missing?"Review official LRN profile":"Open current student file");open.addEventListener("click",()=>{if(current(expected,runId)){const personId=d.personId;clear();onOpenStudent(personId,missing?{view:"profile"}:{});}});card.append(open);
    }
    results.append(card);
   }
   const matches=result.rows.filter(r=>r.details?.placementState==="matching_registration_snapshot").length;
   status.textContent=result.rows.length+" rows reviewed. "+(target?matches+" matching registration snapshot(s); "+(result.rows.length-matches)+" without a confirmed snapshot match. ":"Identity-only comparison. ")+"No updates applied. Verify participation and source evidence in the official student file.";
  }catch{
   if(current(expected,runId)){results.replaceChildren();status.textContent="Review stopped. School access, network or record verification failed; no records changed. Repaste and retry after checking access.";}
  }finally{rows.length=0;if(current(expected,runId)){run.disabled=false;input.disabled=false;syncTargets();}}
 });
 function invalidateResults(){results.replaceChildren();status.textContent="";++generation;}
 input.addEventListener("input",invalidateResults);
 term.addEventListener("change",()=>{fillSections();syncTargets();invalidateResults();});
 section.addEventListener("change",invalidateResults);
 return {clear,refresh};
}
