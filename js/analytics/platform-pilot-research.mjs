/** Platform Administrator aggregate research views; no individual school student data. */
import {app,auth} from "../core/firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";

const endpoint=httpsCallable(getFunctions(app,"asia-southeast1"),"platformPilotResearchOverview");
const status=document.getElementById("pilot-research-status");
const rows=document.getElementById("pilot-research-rows");
const details=document.getElementById("pilot-research-breakdowns");
const legacy=document.getElementById("pilot-research-legacy");
const button=document.getElementById("pilot-research-refresh");
const exportButton=document.getElementById("pilot-research-export");
let generation=0,loading=false,overview=null,coverageTurn=0,coverageBusy=false,coverageReport=null;
const coverageSchool=document.getElementById("research-coverage-school"),coverageRun=document.getElementById("research-coverage-run"),coverageStatus=document.getElementById("research-coverage-status"),coverageResult=document.getElementById("research-coverage-result");
const coverageExport=document.getElementById("research-coverage-export");
const evidenceStart=document.getElementById("research-evidence-start"),evidenceEnd=document.getElementById("research-evidence-end");
function invalidateCoverage(){
  coverageReport=null;coverageExport.disabled=true;
  ++coverageTurn;coverageBusy=false;coverageResult.replaceChildren();coverageStatus.textContent="";
  coverageRun.disabled=!overview||!coverageSchool.value;
}
function coverageText(label,row){
  const card=document.createElement("p");card.className="border rounded p-3 text-sm";
  const op=row.operational;
  const metric=value=>Number.isFinite(value)?value:"Unavailable";
  card.textContent=label+" · "+row.rosterPeople+" distinct active enrollment references · "+metric(row.activeDirectoryStudents)+" verified active directory students · "+row.linkedActiveAccounts+" active linked accounts. "+metric(row.unverifiedPersonReferences)+" unverified person references; "+metric(row.invalidRosterRows)+" invalid and "+metric(row.duplicateRosterRows)+" duplicate roster rows.";
  if(op){const line=document.createElement("span");line.className="block mt-1";line.textContent="Recent platform diagnostic accounts: "+metric(op.diagnosticAccounts)+" · Optional activity preferences enabled: "+metric(op.optionalActivityEnabled)+". Not evidence of participation or class activity.";card.append(line);}
  const pilot=document.createElement("span");pilot.className="block mt-1";pilot.textContent="Separate designated-test sample: "+metric(row.designatedObservedInSample)+" observed; "+metric(row.designatedEnabled)+" enabled; "+metric(row.designatedOptedOut)+" opted out. Not whole-cohort telemetry.";card.append(pilot);
  if(row.academicCoverage){
    const labels={studio_submissions:"Studio",github_evidence:"GitHub",assessment_submissions:"Other submissions",student_grades:"Published grades",class_record_period_grades:"Released period grades"};
    for(const [key,value] of Object.entries(row.academicCoverage)){
      const detail=document.createElement("span");detail.className="block mt-1";
      const denominator=row.activeDirectoryStudents;
      const missing=value.state==="available"&&Number.isSafeInteger(denominator)&&Number.isSafeInteger(value.learners)&&denominator>=value.learners?denominator-value.learners:null;
      detail.textContent=labels[key]+": "+(value.state==="available"?value.records+" records / "+value.learners+" distinct learners"+(value.revisedRecords===null?"":" / "+value.revisedRecords+" revised records")+(missing===null?"":" / "+missing+" without matching records"):value.state+" — not zero")+(Number.isInteger(value.totalOfferings)?" · "+value.availableOfferings+"/"+value.totalOfferings+" offerings available":"");
      card.append(detail);
    }
  }
  if(row.datedPeriodCoverage){
    const detail=document.createElement("details");detail.className="mt-2";
    const heading=document.createElement("summary");heading.className="font-semibold";heading.textContent="Selected review interval — dated record coverage";detail.append(heading);
    const labels={studio_submissions:"Studio parent created",github_evidence:"GitHub evidence parent created",assessment_submissions:"Other submission parent created",student_grades:"Current grade publication"};
    for(const [key,value] of Object.entries(row.datedPeriodCoverage)){
      const line=document.createElement("span");line.className="block mt-1";
      line.textContent=labels[key]+": "+(value.state==="available"?value.matchingRecords+" matching records / "+value.learners+" distinct learners · "+value.unknownTimestampRecords+" records with unknown timestamp":value.state+" — not zero")+(Number.isInteger(value.totalOfferings)?" · "+value.availableOfferings+"/"+value.totalOfferings+" offerings available":"");
      detail.append(line);
    }
    card.append(detail);
  }
  const consistency=row.assessmentConsistency;
  if(consistency){
    const detail=document.createElement("span");detail.className="block mt-2 font-semibold";
    detail.textContent=consistency.state==="available"?"Published canonical tasks: "+consistency.publishedTasks+" · tasks with matching evidence: "+consistency.tasksWithEvidence+" · distinct submitted learner-task pairs: "+consistency.submittedPairs+" · unambiguous revised pairs: "+consistency.revisedPairs+" · published-grade pairs: "+consistency.publishedGradePairs+".":"Assessment consistency: "+consistency.state+" — not zero.";
    card.append(detail);
    if(consistency.state==="available"){
      const links=document.createElement("span");links.className="block";
      links.textContent="Grade reference checks: "+consistency.currentEvidenceGradePairs+" match current evidence · "+consistency.olderVersionGradePairs+" reference older versions · "+consistency.unmatchedGradePairs+" unmatched · "+consistency.ambiguousSubmissionPairs+" ambiguous submission pairs · "+consistency.ambiguousGradePairs+" ambiguous grade pairs. Review leads only; not a score or completion audit.";
      card.append(links);
    }
  }
  return card;
}
async function checkCoverage(event){
  event.preventDefault();if(coverageBusy||!overview||!auth.currentUser||!coverageSchool.value)return;
  const dateRange=evidenceStart.value||evidenceEnd.value?{evidenceStart:evidenceStart.value,evidenceEnd:evidenceEnd.value}:{};
  if(Object.keys(dateRange).length&&(!dateRange.evidenceStart||!dateRange.evidenceEnd||dateRange.evidenceStart>=dateRange.evidenceEnd)){coverageStatus.textContent="Enter both UTC dates; exclusive end must be after start.";return;}
  const uid=auth.currentUser.uid,turn=++coverageTurn,schoolId=coverageSchool.value,reason="Routine cohort evidence availability review";
  coverageBusy=true;coverageRun.disabled=true;coverageReport=null;coverageExport.disabled=true;coverageResult.replaceChildren();coverageStatus.textContent="Checking current invitation and evidence availability…";
  try{
    const result=(await endpoint({action:"research_coverage",schoolId,reason,...dateRange})).data;
    if(turn!==coverageTurn||auth.currentUser?.uid!==uid||coverageSchool.value!==schoolId)return;
    if(result.state==="not_configured"){coverageStatus.textContent="No authorized study invitation is configured for this school.";return;}
    if(result.state!=="available"||result.schoolId!==schoolId)throw Error("Invalid coverage result");
    coverageStatus.textContent="Current roster and academic availability, not a consented study dataset. Coverage generated: "+timestampText(result.generatedAt)+". Academic records are not date-limited. No matching record is not proof of nonparticipation. Diagnostic and test sample window: "+timestampText(result.windowStart)+" to "+timestampText(result.windowEnd)+". Test sample: "+(result.sampleState==="unavailable"?"unavailable":result.sampleTruncated?"capped at "+result.sampleLimit+" events":(result.sampleEvents??"unknown")+" events")+". No observation is not proof of inactivity.";
    if(result.reviewWindow)coverageStatus.textContent+=" "+(result.reviewWindow.kind==="custom"?"Custom UTC review":"Configured invitation review")+": "+(result.reviewWindow.state==="available"?timestampText(result.reviewWindow.start)+" to "+timestampText(result.reviewWindow.observedThrough)+" (exclusive end)":result.reviewWindow.state)+". This is dated availability, not a verified study dataset. The configured invitation dates are unchanged.";
    coverageReport=result;coverageExport.disabled=false;
    coverageResult.append(coverageText("Unique cohort total",result.cohort));
    for(const row of result.offerings||[])coverageResult.append(coverageText(row.label+(row.active?"":" (inactive offering)"),row));
    const note=document.createElement("p");note.className="text-sm";note.textContent=result.note;coverageResult.append(note);
  }catch(error){if(turn===coverageTurn)coverageStatus.textContent="Coverage unavailable: check school access, deployment or audit limits. Do not interpret this as zero.";}
  finally{if(turn===coverageTurn){coverageBusy=false;coverageRun.disabled=!coverageSchool.value||!overview;}}
}
coverageExport.addEventListener("click",()=>{
 if(!coverageReport||!auth.currentUser)return;
 const sourceNames=["studio_submissions","github_evidence","assessment_submissions","student_grades","class_record_period_grades"];
 const periodSources=["studio_submissions","github_evidence","assessment_submissions","student_grades"];
 const consistencyKeys=["publishedTasks","tasksWithEvidence","submittedPairs","revisedPairs","publishedGradePairs","currentEvidenceGradePairs","olderVersionGradePairs","unmatchedGradePairs","ambiguousSubmissionPairs","ambiguousGradePairs"];
 const header=["Generated UTC","School","Study","Wave","Invitation enabled","Scheduled start UTC","Scheduled end UTC","Diagnostic window start UTC","Diagnostic window end UTC","Test sample state","Test sample capped","Test sample limit","Row scope","Class","Offering active","Active enrollment person references","Verified active directory students","Unverified person references","Invalid roster rows","Duplicate roster rows","Active linked accounts","Designation state","Designated enabled","Designated opted out","Designated observed in sample","Diagnostic state","Recent platform diagnostic accounts","Browser diagnostics off","Preference state","Optional activity enabled",...sourceNames.flatMap(name=>[name+" state",name+" records",name+" learners",name+" revised records",name+" verified learners without matching records",name+" available offerings",name+" total offerings"]),"Assessment consistency state",...consistencyKeys,"Review window kind","Review window state","Review window start UTC","Review window requested end UTC (exclusive)","Review window observed through UTC (exclusive)",...periodSources.flatMap(name=>[name+" review state",name+" matching dated records",name+" distinct learners in interval",name+" dated records outside or inside interval",name+" unknown timestamp records",name+" interval available offerings",name+" interval total offerings"]),"Scope"];
 const report=coverageReport,reportRows=[{...report.cohort,label:"All configured offerings",rowScope:"unique cohort"},...(report.offerings||[]).map(row=>({...row,rowScope:"offering"}))];
 const data=[header,...reportRows.map(row=>[
 timestampText(report.generatedAt),coverageSchool.selectedOptions[0]?.textContent,report.studyId,report.waveId,report.invitationEnabled,timestampText(report.scheduledStart),timestampText(report.scheduledEnd),timestampText(report.windowStart),timestampText(report.windowEnd),report.sampleState||"unavailable",report.sampleTruncated,report.sampleLimit,row.rowScope,row.label,row.active,row.rosterPeople,row.activeDirectoryStudents,row.unverifiedPersonReferences,row.invalidRosterRows,row.duplicateRosterRows,row.linkedActiveAccounts,row.designationState||"unavailable",row.designatedEnabled,row.designatedOptedOut,row.designatedObservedInSample,row.operational?.diagnosticState||"unavailable",row.operational?.diagnosticAccounts,row.operational?.browserDiagnosticsOff,row.operational?.preferenceState||"unavailable",row.operational?.optionalActivityEnabled,
 ...sourceNames.flatMap(name=>{const item=row.academicCoverage?.[name];const denominator=row.activeDirectoryStudents,missing=item?.state==="available"&&Number.isSafeInteger(denominator)&&Number.isSafeInteger(item.learners)&&denominator>=item.learners?denominator-item.learners:null;return [item?.state||(row.rowScope==="unique cohort"?"not_aggregated":"unavailable"),item?.records,item?.learners,item?.revisedRecords,missing,item?.availableOfferings,item?.totalOfferings];}),row.assessmentConsistency?.state||(row.rowScope==="unique cohort"?"not_aggregated":"unavailable"),...consistencyKeys.map(key=>row.assessmentConsistency?.[key]),report.reviewWindow?.kind,report.reviewWindow?.state||"unavailable",timestampText(report.reviewWindow?.start),timestampText(report.reviewWindow?.end),timestampText(report.reviewWindow?.observedThrough),...periodSources.flatMap(name=>{const item=row.datedPeriodCoverage?.[name];return [item?.state||"unavailable",item?.matchingRecords,item?.learners,item?.datedRecords,item?.unknownTimestampRecords,item?.availableOfferings,item?.totalOfferings];}),report.note
 ])].map(row=>row.map(csvCell).join(",")).join("\r\n");
 const url=URL.createObjectURL(new Blob(["\ufeff",data],{type:"text/csv;charset=utf-8"})),a=document.createElement("a");
 a.href=url;a.download="adminerva-cohort-record-coverage-"+new Date(coverageReport.generatedAt).toISOString().slice(0,10)+".csv";
 document.body.append(a);a.click();a.remove();URL.revokeObjectURL(url);
});
document.getElementById("research-coverage-form").addEventListener("submit",checkCoverage);
coverageSchool.addEventListener("change",invalidateCoverage);
evidenceStart.addEventListener("change",invalidateCoverage);evidenceEnd.addEventListener("change",invalidateCoverage);

const outcomes=["success","compile_error","runtime_error","cancelled","unknown"];
const eventTypes=["project_open","editor_activity","run_finished","cloud_saved"];
const columns=[
  "School","State","People","Memberships","Enrollments","Assessments",
  "Studio submissions","GitHub evidence","Grade records","All 30-day pilot events",
  "Sample coverage percent","Sampled accounts","Sampled sessions","Sampled projects",
  "Editor bursts","Editor changes","Runs","Run success","Compile errors",
  "Runtime errors","Cancelled runs","Unknown run outcomes","Cloud saves",
  "First sampled UTC","Last sampled UTC","Daily sampled events (UTC)"
];
function safeNumber(value){return Number.isFinite(value)?value:0;}
function timestampText(value){return Number.isFinite(value)?new Date(value).toISOString():"";}
function sampledRow(school){
  const record=school.counts||{},pilot=school.pilotSample||{},types=pilot.eventsByType||{};
  const run=pilot.runsByOutcome||{},days=Array.isArray(pilot.dailyEvents)?pilot.dailyEvents:[],known=pilot.sampleState!=="unavailable"&&Number.isFinite(pilot.events);
  const metric=value=>known?(value??0):null;
  return [
    school.schoolName||school.schoolId,school.schoolState,
    record.people,record.memberships,record.enrollments,record.assessments,
    record.studio_submissions,record.github_evidence,record.student_grades,
    pilot.totalEvents,pilot.coveragePercent,pilot.observedAccounts,pilot.observedSessions,
    pilot.observedProjects,metric(types.editor_activity),metric(pilot.editorChanges),
    metric(types.run_finished),metric(run.success),metric(run.compile_error),
    metric(run.runtime_error),metric(run.cancelled),metric(run.unknown),metric(types.cloud_saved),
    timestampText(pilot.firstObservedAt),timestampText(pilot.lastObservedAt),
    days.map(row=>row.day+":"+row.count).join(" | ")
  ];
}
function tableCell(row,value){
  const cell=document.createElement("td");
  cell.className="p-2 border-b align-top";
  cell.textContent=String(value??"—");
  row.appendChild(cell);
}
function csvCell(value){
  let valueText=String(value??"").replace(/[\r\n]/g," ");
  if(/^[=+\-@\t]/.test(valueText))valueText="'"+valueText;
  return '"'+valueText.replaceAll('"','""')+'"';
}
function exportAggregates(){
  if(!overview||!Array.isArray(overview.schools))return;
  const data=[columns,...overview.schools.map(sampledRow)]
    .map(row=>row.map(csvCell).join(",")).join("\r\n");
  const file=new Blob(["\ufeff",data],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(file),a=document.createElement("a");
  const date=new Date(overview.generatedAt||Date.now()).toISOString().slice(0,10);
  a.href=url;a.download="adminerva-pilot-research-aggregates-"+date+".csv";
  document.body.append(a);a.click();a.remove();URL.revokeObjectURL(url);
}
function breakdown(school){
  const pilot=school.pilotSample||{},type=pilot.eventsByType||{},run=pilot.runsByOutcome||{};
  const card=document.createElement("details");
  card.className="border rounded p-3";
  const title=document.createElement("summary");
  title.className="cursor-pointer font-semibold";
  title.textContent=(school.schoolName||school.schoolId)+
    " · "+(Number.isInteger(pilot.totalEvents)?pilot.totalEvents:"Not available")+" total 30-day events · "+(Number.isFinite(pilot.events)?pilot.events:"Unavailable")+" sampled";
  if(pilot.sampleState==="unavailable"||!Number.isFinite(pilot.events)){card.append(title);const unavailable=document.createElement("p");unavailable.textContent="Test sample unavailable. No process metrics can be inferred.";card.append(unavailable);return card;}
  const text=document.createElement("p");
  text.className="text-sm mt-2";
  text.textContent="30-day sampled events: "+
    eventTypes.map(key=>key.replaceAll("_"," ")+": "+safeNumber(type[key])).join(" · ")+
    ". Run outcomes: "+outcomes.map(key=>key.replaceAll("_"," ")+": "+safeNumber(run[key])).join(" · ")+
    ". Sampled editor change operations: "+safeNumber(pilot.editorChanges)+
    ". Sample coverage: "+(Number.isFinite(pilot.coveragePercent)?pilot.coveragePercent+"%":"Unavailable")+". These measures are not keystrokes, time-on-task or mastery.";
  const time=document.createElement("p");
  time.className="text-sm mt-2";
  const days=Array.isArray(pilot.dailyEvents)?pilot.dailyEvents:[];
  time.textContent="Observed UTC days (sample only): "+
    (days.length?days.map(day=>day.day+" ("+day.count+")").join(" · "):"No eligible events.");
  card.append(title,text,time);
  return card;
}
async function refresh(){
  if(loading||!auth.currentUser)return;
  const actor=auth.currentUser.uid,epoch=++generation;
  loading=true;button.disabled=true;exportButton.disabled=true;
  overview=null;invalidateCoverage();coverageSchool.replaceChildren(new Option("Select school",""));rows.replaceChildren();details.replaceChildren();
  status.textContent="Loading platform totals and pilot research coverage…";
  try{
    const response=(await endpoint({action:"overview"})).data;
    if(epoch!==generation||auth.currentUser?.uid!==actor)return;
    const schools=Array.isArray(response?.schools)?response.schools:[];
    const old=response?.legacySourceCounts||{};
    legacy.textContent="Legacy pre-V4 source totals (may overlap with current school records): "+
      ["students","assessments","student_grades","student_submissions","assessment_evidence","activity_events"]
        .map(key=>key.replaceAll("_"," ")+": "+(Number.isInteger(old[key])?old[key]:"—")).join(" · ");
    for(const school of schools){
      const data=sampledRow(school),row=document.createElement("tr");
      // The table is a compact subset; the export includes outcomes and UTC dates.
      for(const value of data.slice(0,17))tableCell(row,value);
      tableCell(row,data[22]);
      rows.appendChild(row);
      details.appendChild(breakdown(school));
    }
    overview=response;exportButton.disabled=false;
    for(const school of schools.filter(row=>["active","pilot"].includes(row.schoolState)))coverageSchool.add(new Option(school.schoolName||school.schoolId,school.schoolId));
    coverageRun.disabled=!coverageSchool.value;
    status.textContent=schools.length
      ? "Loaded "+schools.length+" schools. Available 30-day event totals are exact; unavailable sources remain blank. Process breakdowns and observed accounts/sessions are recent samples capped at 500 events per school. Coverage shows how representative that sample is by event count, not by learner. Historical legacy and V4 totals may overlap. No code, identities or raw grades are exported."
      : "No active, pilot or draft schools are available in the bounded overview.";
  }catch(error){
    if(epoch===generation)status.textContent=
      /permission-denied|unauthenticated/.test(String(error?.code||""))
        ?"Only an authorized Platform Administrator may view cross-school aggregates."
        :"Research overview unavailable. Refresh to retry; check backend deployment, server logs and registry pagination limits.";
  }finally{
    if(epoch===generation){loading=false;button.disabled=false;}
  }
}
button?.addEventListener("click",()=>void refresh());
exportButton?.addEventListener("click",exportAggregates);
onAuthStateChanged(auth,()=>{
  generation++;loading=false;overview=null;invalidateCoverage();coverageSchool.replaceChildren(new Option("Select school",""));
  if(button)button.disabled=false;
  if(exportButton)exportButton.disabled=true;
  rows?.replaceChildren();details?.replaceChildren();
  if(legacy)legacy.textContent="Legacy source counts have not been loaded.";
  if(auth.currentUser)void refresh();
});
