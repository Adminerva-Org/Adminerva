import {reviewRosterIdentities} from "../core/roster-identity-review.mjs?v=20261214-3";
import {parseRosterReviewInput,inspectRosterCandidate} from "../core/roster-review-preview.mjs?v=20261214-1";
const labels={
 missing_lrn_review:"Potential missing LRN — official identity evidence required",lrn_claim_review:"LRN claim requires review",student_number_not_found:"No exact student-number match",student_number_ambiguous:"Multiple student-number records",student_number_conflict:"Student record conflict",profile_conflict:"Registrar profile conflict",existing_lrn_review:"Existing LRN must not be overwritten",
 missing_or_invalid_identifiers:"Missing or invalid identifiers",duplicate_source_identifier:"Duplicate source identifier",
 lrn_not_found:"No existing LRN match",identifier_conflict:"Student number conflicts with LRN match",
 verified_profile_required:"Verified Registrar profile required",canonical_record_review_required:"Canonical record needs review",
 identity_candidate_needs_pilot_placement_review:"Identity candidate — placement and pilot participation still need review"
};
export function mountRosterReview({anchor,getScope,getUid,canOpen,read,onOpenStudent}){
 const el=(tag,text="",className="")=>{const n=document.createElement(tag);n.textContent=text;if(className)n.className=className;return n;};
 const btn=(text,tone="secondary")=>{const n=el("button",text,"sr-btn "+tone);n.type="button";return n;};
 const launch=btn("Review recovered roster");launch.hidden=true;anchor.after(launch);
 const dialog=el("dialog","","sr-dialog");dialog.setAttribute("aria-label","Recovered roster review");
 const body=el("div","","sr-card space-y-3"),heading=el("h2","Recovered roster review","text-lg font-extrabold");
 const intro=el("p","Read-only comparison in the current school. Copy 1–50 rows from a reviewed source: LRN, student number, and optional source name, separated by tabs. No accounts, placements or records will change.","sr-muted");
 const school=el("p","","text-sm font-bold"),label=el("label","Source rows","block text-sm font-bold");
 const input=el("textarea","","sr-input mt-1");input.rows=5;input.maxLength=20000;input.autocomplete="off";input.spellcheck=false;label.append(input);
 const actions=el("div","","flex flex-wrap gap-2"),run=btn("Compare existing records",""),close=btn("Close and clear");
 const status=el("p","","sr-muted");status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const results=el("div","","sr-list");actions.append(run,close);body.append(heading,intro,school,label,actions,status,results);dialog.append(body);document.body.append(dialog);
 let generation=0,lease=null;
 function permitted(){
  const s=getScope()?.current;
  return Boolean(s&&s.uid===getUid()&&s.platformOverride!==true&&Array.isArray(s.roles)&&s.roles.some(r=>r==="school_admin"||r==="registrar")&&canOpen());
 }
 function current(expected,runId){
  try{return generation===runId&&dialog.open&&permitted()&&getScope().assertLease(expected)===true&&expected.uid===getUid();}catch{return false;}
 }
 function clear(){
  ++generation;lease=null;input.value="";school.textContent="";status.textContent="";results.replaceChildren();input.disabled=false;run.disabled=false;
  if(dialog.open)dialog.close();
 }
 function refresh(){launch.hidden=!permitted();if(launch.hidden)clear();}
 launch.addEventListener("click",()=>{
  if(!permitted())return;clear();lease=getScope().lease();school.textContent="School: "+getScope().current.name;dialog.showModal();input.focus();
 });
 close.addEventListener("click",clear);dialog.addEventListener("cancel",event=>{event.preventDefault();clear();});
 dialog.addEventListener("close",()=>{if(!dialog.open&&lease)clear();});
 window.addEventListener("pagehide",clear);
 run.addEventListener("click",async()=>{
  if(!lease||run.disabled||!permitted())return;
  let rows;results.replaceChildren();
  try{rows=parseRosterReviewInput(input.value);}catch(e){status.textContent=e.message;return;}
  const expected=lease,runId=++generation;run.disabled=true;input.disabled=true;
  // Minimize visible source identifiers once the review starts; retry by repasting.
  input.value="";status.textContent="Comparing "+rows.length+" rows. Close to cancel this review.";
  try{
   const result=await reviewRosterIdentities({schoolId:expected.schoolId,rows,
    stillCurrent:()=>current(expected,runId),read:payload=>read(payload),inspectCandidate:inspectRosterCandidate,inspectMissingLrn:true});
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
     if(!d.placements.length)card.append(el("p","No active registration returned.","sr-muted"));
     for(const placement of d.placements)card.append(el("p",[placement.year,placement.term,placement.section].filter(Boolean).join(" · "),"sr-muted"));
     const open=btn("Open current student file");open.addEventListener("click",()=>{if(current(expected,runId)){const personId=d.personId;clear();onOpenStudent(personId);}});card.append(open);
    }
    results.append(card);
   }
   status.textContent=result.rows.length+" rows reviewed. No updates applied. Review identity differences and current registrations in the official student file.";
  }catch{
   if(current(expected,runId)){results.replaceChildren();status.textContent="Review stopped. School access, network or record verification failed; no records changed. Repaste and retry after checking access.";}
  }finally{rows.length=0;if(current(expected,runId)){run.disabled=false;input.disabled=false;}}
 });
 input.addEventListener("input",()=>{results.replaceChildren();status.textContent="";++generation;});
 return {clear,refresh};
}
