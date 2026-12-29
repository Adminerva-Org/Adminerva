/** Pacing presentation shared by existing curriculum and class-delivery panels. */
const el=(tag,text="",cls="")=>{const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;};
const button=(label,run)=>{const b=el("button",label,"av-secondary-button min-h-11");b.type="button";b.onclick=run;return b;};
function counts(report){
 const t=report.totals,c=report.counts;
 return t.pastDueMissing+" past-target occurrences without reported coverage · "+t.dueTodayMissing+" due today without reported coverage · "+t.reported+" / "+t.total+" total reported · "+c.unreportedFollowUps+" interrupted meetings with linked competencies not subsequently reported.";
}
function renderReport(host,r){
 host.replaceChildren(el("p","As of "+r.asOf+" · current publication · "+r.recordCount+" nonvoided meeting record(s).","text-sm font-semibold"),el("p",counts(r),"text-sm break-words"),el("p",r.totals.unscheduled+" occurrences without a valid pacing target · "+r.olderVersionMeetings+" older-version and "+r.unmappedMeetings+" unaligned meeting(s).","text-sm"));
 if(!r.recordCount)host.append(el("p","No delivery records available. Missing reported coverage is not proof that instruction was missed.","text-sm font-semibold"));
 if(!r.periodStart||!r.periodEnd)host.append(el("p","Configure academic period start/end dates to calculate pacing targets.","text-sm"));
 host.append(el("p","Calendar targets use seven-day weeks from the period start, starting at published week "+r.pacingStartWeek+". Explicit unit dates override them; holidays are not automatically subtracted. These are teacher reports, not mastery.","text-xs text-slate-600"));
 const units=el("details","","border rounded-lg p-3 space-y-2");units.append(el("summary","Unit targets and missing competency evidence","font-semibold cursor-pointer"));
 const priority={past_target:0,due_today:1,no_target:2,upcoming:3,reported:4},labels={past_target:"Past target · missing report",due_today:"Due today · missing report",no_target:"No valid target",upcoming:"Upcoming",reported:"Reported"};
 for(const u of [...r.units].sort((a,b)=>priority[a.status]-priority[b.status]||a.week-b.week)){
  const card=el("article","","border rounded-lg p-2 space-y-1");card.append(el("h5","Week "+u.week+" · "+u.title,"font-semibold text-sm break-words"),el("p",labels[u.status]+" · "+(u.targetDate||"No date")+" · "+u.reported+"/"+u.total+" reported","text-xs"));
  if(u.missingCompetencies?.length&&u.status!=="upcoming"){
   const detail=el("details");detail.append(el("summary","View "+u.missing+" unreported occurrence(s)","text-sm cursor-pointer"));
   for(const c of u.missingCompetencies)detail.append(el("p",c.code+" — "+c.description,"text-sm break-words"));card.append(detail);
  }units.append(card);
 }host.append(units);
 const follow=el("details","","border rounded-lg p-3 space-y-2");
 follow.append(el("summary","Interrupted instruction and follow-up evidence ("+r.counts.interruptions+")","font-semibold cursor-pointer"),el("p",r.counts.pastProposedDate+" past proposed follow-up dates with unreported linked competencies; "+r.counts.unlinkedInterruptions+" interruptions cannot be reconciled to the current publication. Later reports are evidence of coverage, not formal closure of the meeting.","text-xs text-slate-600"));
 const states={unlinked_or_older_version:"Cannot determine competency follow-up",not_yet_reported:"Linked competencies not subsequently reported",subsequently_reported:"Linked competencies subsequently reported",no_unreported_linked_competencies:"No missing linked competency evidence"};
 for(const f of r.followUps){const row=el("article","","border rounded p-2 space-y-1");row.append(el("p",[f.date,f.startTime,f.status.replaceAll("_"," "),f.followUpDate?"Proposed "+f.followUpDate:""].filter(Boolean).join(" · "),"font-semibold text-sm"),el("p",states[f.state]+(f.outstandingCodes.length?" · "+f.outstandingCodes.join(", "):""),"text-sm break-words"));follow.append(row);}
 if(r.followUpsLimited)follow.append(el("p","Showing latest 100 interrupted meetings; totals include all records.","text-xs"));host.append(follow);
}
export function mountPacingControl({host,api,current,compare=false,expectedVersion=null}){
 const body=el("div","","space-y-2"),trigger=button(compare?"Compare section pacing":"Check curriculum pacing",async()=>{
  trigger.disabled=true;body.textContent="Loading curriculum targets and reported instruction…";
  try{
   const result=await api(compare?"compare_curriculum_pacing":"get_curriculum_pacing");
   if(!current()||!body.isConnected)return;
   if(result.limited){body.textContent="Report exceeds the current query limit. No partial totals are shown.";return;}
   if(expectedVersion!==null&&result.publishedVersion!==expectedVersion){body.textContent="A new curriculum version was published. Refresh the map.";return;}
   if(!compare){if(!result.pacing){body.textContent="No published curriculum map.";return;}renderReport(body,result.pacing);return;}
   if(!result.comparison){body.textContent="No published curriculum map.";return;}
   body.replaceChildren(el("p","Same program, grade, subject, year, period and publication · as of "+result.asOf,"text-xs text-slate-600"));
   for(const row of result.comparison){
    const card=el("article","","border rounded-lg p-3 space-y-2"),detail=el("div","","space-y-2");
    card.append(el("h5",row.sectionName,"font-semibold"),el("p",counts(row),"text-sm"),el("p",row.recordCount+" records · "+row.totals.unscheduled+" occurrences without valid targets","text-xs"),button("Inspect class pacing",async()=>{
     detail.textContent="Loading class detail…";try{const data=await api("get_curriculum_pacing",{offeringId:row.offeringId});if(!current()||!detail.isConnected)return;if(data.limited||!data.pacing||data.publishedVersion!==result.publishedVersion){detail.textContent="Class report unavailable or publication changed. Refresh comparison.";return;}renderReport(detail,data.pacing);}catch(e){if(current())detail.textContent=e.message;}
    }),detail);body.append(card);
   }
   if(!result.comparison.length)body.append(el("p","No comparable active classes.","text-sm"));
  }catch(e){if(current())body.textContent=e.message;}finally{trigger.disabled=false;}
 });
 host.append(trigger,body);
}
