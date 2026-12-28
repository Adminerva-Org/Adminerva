// Read-only presentation of the existing audited Operations Center response.
// Unknown coverage must never be interpreted as a healthy platform.
// Manual checks are historical observations; 24 hours is a presentation-only
// review threshold, not an SLA or a scheduler configuration.
export function probeFreshness(health,at){
 if(!Number.isFinite(health?.at)||health.at<=0||!Number.isFinite(at)||health.at>at)return "unknown";
 return at-health.at>=86400000?"stale":"recent";
}
// One presentation contract shared by operational and governance reviews.
const retentionNames=Object.freeze({
 platformDiagnosticRetention:"Account diagnostics",
 pilotResearchRetention:"Pilot research",
 schoolFileRetentionCleanup:"School attachments"
});
export function retentionReceipt(row){
 const name=row?.name;
 if(!Object.hasOwn(retentionNames,name))return null;
 const base={name,label:retentionNames[name],state:"unknown",headline:"Outcome not recorded",detail:"No verified cleanup outcome for the latest invocation.",attention:false,stale:row.stale===true};
 if(row.status!=="returned")return {...base,headline:row.status==="running"?"Execution in progress":row.status==="failed"?"Execution failed":"Outcome not recorded"};
 const r=row.retention,s=row.retentionState;
 const count=v=>Number.isSafeInteger(v)&&v>=0;
 if(!r)return base;
 if(name==="schoolFileRetentionCleanup"&&s==="reported_only"&&["examined","expired","skipped","failed"].every(k=>count(r[k]))&&r.examined===r.expired+r.skipped+r.failed){
  const follow=r.examined===100||r.skipped>0||r.failed>0;
  return {...base,state:"reported_only",headline:follow?"Reported issues or scan limit":"Reported outcome only",attention:follow,
   detail:r.examined+" examined · "+r.expired+" reported expired · "+r.skipped+" skipped · "+r.failed+" failed. Expiration and school-specific deletion are not verified."};
 }
 const diagnostic=name==="platformDiagnosticRetention";
 const keys=diagnostic?["deleted","accountsScanned","candidatesExamined","changedOrMissing","unverified"]:["removed","schoolsScanned","examined","changedOrMissing","unverified"];
 if(name==="schoolFileRetentionCleanup"||!["scan_finished","follow_up_needed"].includes(s)||!keys.every(k=>count(r[k])))return base;
 const follow=s==="follow_up_needed";
 return {...base,state:s,headline:follow?"Follow-up sweep needed":"Bounded scan finished",attention:follow,
  detail:r[keys[0]]+" deleted · "+r[keys[1]]+(diagnostic?" accounts":" schools")+" scanned · "+r[keys[2]]+" candidates · "+r.changedOrMissing+" changed or missing · "+r.unverified+" unverified"+(r.checkpointConflict?" · checkpoint conflict":"")+". Per invocation, not total backlog or storage savings."};
}
export function retentionOverview(jobs){
 if(!Array.isArray(jobs))return null;
 return Object.keys(retentionNames).map(name=>{
  const matches=jobs.filter(row=>row?.name===name);
  return retentionReceipt(matches.length===1?matches[0]:{name});
 });
}
export function operationsAttention(data={}){
 const available=name=>data.sources?.[name]==="available";
 const rows=[];
 const push=(kind,title,detail,target)=>rows.push({kind,title,detail,target});
 const incidents=available("incidents")&&Array.isArray(data.incidents)?data.incidents:null;
 const active=incidents?.filter(row=>row.status!=="resolved");
 const critical=active?.filter(row=>["critical","high"].includes(row.severity))||[];
 if(critical.length)push("failure","Urgent incidents",critical.length+" high/critical active in loaded records.","opc-incidents");
 else if(active?.length)push("attention","Active incidents",active.length+" loaded incident(s) need review.","opc-incidents");
 const services=available("health")&&Array.isArray(data.health?.services)?data.health.services:null;
 const freshness=probeFreshness(data.health,data.generatedAt);
 const degraded=services?.filter(row=>["unavailable","degraded"].includes(row.state))||[];
 if(degraded.length)push(freshness==="recent"?"failure":"attention","Dependency checks need attention",degraded.length+" degraded or unavailable at the last recorded probe"+(freshness==="recent"?".":"; refresh historical evidence before assessing current health."),"opc-health");
 const impact=available("impact")?data.impact:null;
 if((impact?.severityCounts?.failure||0)>0)push("attention","Investigate recorded failures",impact.severityCounts.failure+" failure events in the diagnostic sample; not an outage verdict.","opc-patterns");
 else if((impact?.severityCounts?.warning||0)>0)push("attention","Review recorded warnings",impact.severityCounts.warning+" warnings in the diagnostic sample.","opc-patterns");
 const jobs=available("jobs")&&Array.isArray(data.jobs)?data.jobs:null;
 const overdue=jobs?.filter(row=>row.status==="failed"||row.stale===true||row.prolonged===true)||[];
 if(overdue.length)push("attention","Review scheduled jobs",overdue.length+" failed, stale or prolonged receipt(s).","opc-jobs");
 const retention=retentionOverview(jobs);
 const follow=retention?.filter(row=>row.attention&&!overdue.some(job=>job.name===row.name))||[];
 if(follow.length)push("attention","Review cleanup progress",follow.map(row=>row.label).join(" · ")+". Follow-up sweep or reported issues; review evidence before taking action.","opc-jobs");
 const gaps=[];
 if(!incidents)gaps.push("incident records unavailable");
 else if(data.incidentsTruncated)gaps.push("incident list capped");
 if(!impact)gaps.push("diagnostic sample unavailable");
 else if(impact.truncated)gaps.push("diagnostic sample capped");
 else if(!impact.eventsSampled)gaps.push("no diagnostic events observed");
 if(!services?.length)gaps.push("no available service probe");
 else {
  if(freshness!=="recent")gaps.push(freshness==="stale"?"service probe is over 24 hours old":"service probe time unverified");
  if(services.some(row=>!["healthy","degraded","unavailable"].includes(row.state)))gaps.push("some dependencies lack a verdict");
 }
 if(!jobs?.length||jobs.some(row=>["not_observed","unavailable","unverified"].includes(row.status)||row.historyState==="partial"))gaps.push("incomplete scheduled-job receipts");
 if(retention?.some(row=>["unknown","reported_only"].includes(row.state)))gaps.push("cleanup outcome coverage incomplete");
 if(gaps.length)push("unknown","Coverage needs review",gaps.join(" · ")+".","opc-coverage");
 return {rows,headline:rows.some(row=>row.kind==="failure")?"Recorded issues need attention":rows.some(row=>row.kind==="attention")?"Review operational signals":gaps.length?"Status incomplete":"No flagged issues in loaded evidence",gaps};
}

// One transient worklist derived from the loaded overview. Incidents remain the
// only durable follow-up records; no acknowledgement or snooze shadows them.
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const validAt=(v,now)=>Number.isFinite(v)&&v>0&&Number.isFinite(now)&&v<=now;
const safeId=v=>typeof v==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v)&&![".",".."].includes(v)&&!/^__.*__$/.test(v);
const activeStates=["open","acknowledged","investigating"];
const rank={critical:0,high:1,medium:2,low:3,unknown:4};
// Review targets are advisory, not a contractual SLA or automatic escalation.
const reviewHours={critical:1,high:4,medium:24,low:72};
export function incidentReviewAge(row,at){
 const target=reviewHours[row?.severity],start=row?.cycleOpenedAt;
 if(!activeStates.includes(row?.status)||!Number.isFinite(target)||!validAt(start,at)||!validAt(row?.createdAt,at)||start<row.createdAt||!validAt(row?.updatedAt,at)||start>row.updatedAt)return {state:"unknown",ageHours:null,targetHours:target??null,dueAt:null};
 const dueAt=start+target*3600000;
 if(!Number.isSafeInteger(dueAt))return {state:"unknown",ageHours:null,targetHours:target,dueAt:null};
 return {state:at>=dueAt?"review_due":"within_target",ageHours:(at-start)/3600000,targetHours:target,dueAt};
}
export function incidentRecurrence(row,at){
 const {createdAt,cycleOpenedAt,updatedAt}=row||{};
 if(!validAt(createdAt,at)||!validAt(cycleOpenedAt,at)||!validAt(updatedAt,at)||cycleOpenedAt<createdAt||cycleOpenedAt>updatedAt)return "unknown";
 return cycleOpenedAt>createdAt?"reopened_cycle":"initial_cycle";
}
// Bounded historical scheduler receipts, never inferred uptime or a delivery SLA.
export function jobReliabilityEvidence(job,at){
 const invalid={state:"unverified",returned:0,failed:0,skipped:0,observed:0,firstAt:null,lastAt:null};
 if(!job||!Array.isArray(job.history)||job.history.length>10||!validAt(at,at))return invalid;
 if(job.status==="unavailable")return {...invalid,state:"unavailable"};
 if(job.status==="unverified"||job.historyState==="partial")return invalid;
 const seen=new Set();let returned=0,failed=0,skipped=0,firstAt=null,lastAt=null;
 for(const row of job.history){
  if(!validAt(row?.startedAt,at)||!validAt(row?.finishedAt,at)||row.finishedAt<row.startedAt||!Number.isSafeInteger(row.durationMs)||row.durationMs!==row.finishedAt-row.startedAt||seen.has(row.startedAt)||!["returned","failed","skipped"].includes(row.status))return invalid;
  seen.add(row.startedAt);if(row.status==="returned")returned++;else if(row.status==="failed")failed++;else skipped++;
  firstAt=firstAt===null?row.startedAt:Math.min(firstAt,row.startedAt);lastAt=lastAt===null?row.finishedAt:Math.max(lastAt,row.finishedAt);
 }
 return {state:seen.size?"recorded":"not_recorded",returned,failed,skipped,observed:seen.size,firstAt,lastAt};
}
export function operationsWorklist(data={},windowHours=24){
 const attention=operationsAttention(data),available=name=>data.sources?.[name]==="available",at=validAt(data.generatedAt,data.generatedAt)?data.generatedAt:null;
 const raw=available("incidents")&&Array.isArray(data.incidents)?data.incidents:null,records=raw?.slice(0,50)||[],seen=new Set(),followups=[];
 let invalid=0,resolved=0,reopened=0,recurrenceUnknown=0,resolutionRecorded=0,resolutionNotVerified=0,resolutionUnknown=0,handoverRecorded=0,handoverUnknown=0,serviceUnknown=0;
 const serviceGroups=new Map(),preventionQueue=[];let preventionCompleted=0,preventionUnknown=0;
 for(const item of records){
  if(!safeId(item?.id)||seen.has(item.id)||!validAt(item.updatedAt,at)||![...activeStates,"resolved"].includes(item.status)||!Object.hasOwn(rank,item.severity)){invalid++;continue;}
  seen.add(item.id);
  if(item.preventiveState==="pending")preventionQueue.push({id:item.id,status:item.status,severity:item.severity,updatedAt:item.updatedAt});
  else if(item.preventiveState==="completed")preventionCompleted++;
  else if(item.preventiveState!=="not_recorded")preventionUnknown++;
  const recurrence=incidentRecurrence(item,at);
  if(recurrence==="reopened_cycle")reopened++;else if(recurrence==="unknown")recurrenceUnknown++;
  if(item.serviceRegistered===true&&/^[a-z0-9_]{1,50}$/.test(item.serviceId||"")){const group=serviceGroups.get(item.serviceId)||{serviceId:item.serviceId,total:0,active:0,reopened:0};group.total++;if(item.status!=="resolved")group.active++;if(recurrence==="reopened_cycle")group.reopened++;serviceGroups.set(item.serviceId,group);}else serviceUnknown++;
  if(item.status==="resolved"){resolved++;if(item.resolutionReviewState==="recorded"&&["not_verified","manual_check","diagnostic_review","configuration_review"].includes(item.resolutionVerification)){resolutionRecorded++;if(item.resolutionVerification==="not_verified")resolutionNotVerified++;}else resolutionUnknown++;continue;}
  if(item.handoverReviewState==="recorded")handoverRecorded++;else if(!["not_recorded","recorded"].includes(item.handoverReviewState))handoverUnknown++;
  const next={open:"Review and acknowledge",acknowledged:"Begin investigation",investigating:"Review evidence and resolution"}[item.status];
  const ownership=item.ownership?.state==="assigned"&&safeId(item.ownership.uid)?{state:"assigned",uid:item.ownership.uid}:item.ownership?.state==="unassigned"?{state:"unassigned",uid:null}:{state:"unknown",uid:null};
  followups.push({id:item.id,title:typeof item.title==="string"&&item.title.trim().length>0&&item.title.length<=150?item.title.trim():null,status:item.status,severity:item.severity,updatedAt:item.updatedAt,ownership,recurrence,handoverRecorded:item.handoverReviewState==="recorded",reviewAge:incidentReviewAge(item,at),next:ownership.state==="unassigned"&&["critical","high"].includes(item.severity)?"Review and claim ownership":next,kind:item.severity==="critical"||item.severity==="high"?"failure":"attention"});
 }
 followups.sort((a,b)=>rank[a.severity]-rank[b.severity]||Number(b.reviewAge.state==="review_due")-Number(a.reviewAge.state==="review_due")||activeStates.indexOf(a.status)-activeStates.indexOf(b.status)||b.updatedAt-a.updatedAt);
 const gaps=[...attention.gaps];
 if(invalid)gaps.push(invalid+" incident record(s) require metadata review");
 if(raw&&raw.length>50&&!data.incidentsTruncated)gaps.push("incident list exceeds display bound");
 const alerts=attention.rows.filter(x=>x.target!=="opc-incidents"&&x.target!=="opc-coverage");
 const impact=available("impact")?data.impact:null,events=count(impact?.eventsSampled),failures=count(impact?.severityCounts?.failure),warnings=count(impact?.severityCounts?.warning);
 if(!at)gaps.push("overview observation time unverified");
 if(impact&&[events,failures,warnings].some(v=>v===null))gaps.push("diagnostic counts incomplete");
 const health=available("health")&&Array.isArray(data.health?.services)?data.health.services:null;
 const jobs=available("jobs")&&Array.isArray(data.jobs)?data.jobs:null;
 const jobHistory=jobs?.map(j=>({name:j.name,...jobReliabilityEvidence(j,at)}))??null;
 const snapshot={
  observedAt:at,windowHours:[24,168,720].includes(windowHours)?windowHours:null,
  incidentCoverage:raw===null?"unavailable":invalid||data.incidentsTruncated||raw.length>50?"partial":"loaded",
  incidentCount:raw===null?null:records.length,active:raw===null?null:followups.length,resolved:raw===null?null:resolved,
  urgent:raw===null?null:followups.filter(x=>x.kind==="failure").length,unassignedUrgent:raw===null?null:followups.filter(x=>x.kind==="failure"&&x.ownership.state==="unassigned").length,invalidIncidents:raw===null?null:invalid,
  reviewDue:raw===null?null:followups.filter(x=>x.reviewAge.state==="review_due").length,ageUnknown:raw===null?null:followups.filter(x=>x.reviewAge.state==="unknown").length,assigned:raw===null?null:followups.filter(x=>x.ownership.state==="assigned").length,unassigned:raw===null?null:followups.filter(x=>x.ownership.state==="unassigned").length,ownershipUnknown:raw===null?null:followups.filter(x=>x.ownership.state==="unknown").length,
  reopened:raw===null?null:reopened,recurrenceUnknown:raw===null?null:recurrenceUnknown,resolutionRecorded:raw===null?null:resolutionRecorded,resolutionNotVerified:raw===null?null:resolutionNotVerified,resolutionUnknown:raw===null?null:resolutionUnknown,handoverRecorded:raw===null?null:handoverRecorded,handoverUnknown:raw===null?null:handoverUnknown,serviceUnknown:raw===null?null:serviceUnknown,serviceGroups:raw===null?null:[...serviceGroups.values()].sort((a,b)=>b.active-a.active||b.total-a.total||a.serviceId.localeCompare(b.serviceId)),
  preventionPending:raw===null?null:preventionQueue.length,preventionCompleted:raw===null?null:preventionCompleted,preventionUnknown:raw===null?null:preventionUnknown,
  jobHistory,jobHistoryFailures:jobHistory?.some(j=>j.state==="recorded")?jobHistory.reduce((sum,j)=>sum+(j.state==="recorded"?j.failed:0),0):null,jobHistoryUnknown:jobHistory?jobHistory.filter(j=>j.state!=="recorded").length:null,
  events,failures,warnings,diagnosticsCapped:impact?impact.truncated===true:null,
  probeFreshness:probeFreshness(data.health,at),serviceChecks:health?.length??null,
  jobsObserved:jobs?jobs.filter(j=>["running","returned","failed","skipped"].includes(j.status)&&validAt(j.startedAt,at)).length:null,
  jobsRegistered:jobs?.length??null,jobsAttention:jobs?jobs.filter(j=>j.status==="failed"||j.stale===true||j.prolonged===true||retentionReceipt(j)?.attention===true).length:null,
  monitoringRevision:available("monitoring")&&Number.isSafeInteger(data.monitoring?.policy?.revision)&&data.monitoring.policy.revision>=0?data.monitoring.policy.revision:null,
  gaps:[...new Set(gaps)]
 };
 const risks=[{label:"Urgent incidents",count:snapshot.urgent},{label:"Review targets due",count:snapshot.reviewDue},{label:"Urgent incidents without owner",count:snapshot.unassignedUrgent},{label:"Pending preventive actions",count:snapshot.preventionPending},{label:"Resolution evidence missing or unverified",count:snapshot.resolutionUnknown},{label:"Failed job receipts in bounded histories",count:snapshot.jobHistoryFailures}];
 preventionQueue.sort((a,b)=>rank[a.severity]-rank[b.severity]||b.updatedAt-a.updatedAt);
 const kinds=[...alerts,...followups].map(x=>x.kind);
 return {headline:kinds.includes("failure")?"Recorded issues need attention":kinds.includes("attention")?"Review operational signals":snapshot.gaps.length?"Status incomplete":"No flagged issues in loaded evidence",alerts,followups,preventionQueue,risks,gaps:snapshot.gaps,snapshot};
}
export function executiveOperationsReport(snapshot){
 if(!snapshot||!Number.isFinite(snapshot.observedAt)||!snapshot.windowHours)return null;
 const n=v=>v===null||v===undefined?"Unavailable":String(v);
 // Fixed metric labels and counts only, not incident IDs, titles or private payloads.
 return ["Adminerva — Operational evidence snapshot",
  "Observed UTC: "+new Date(snapshot.observedAt).toISOString()+" | Diagnostic window: "+snapshot.windowHours+" hours",
  "Incident sample ("+snapshot.incidentCoverage+"): "+n(snapshot.incidentCount)+" records; "+n(snapshot.active)+" validated active; "+n(snapshot.urgent)+" high/critical; "+n(snapshot.resolved)+" resolved; "+n(snapshot.invalidIncidents)+" unverified.",
  "Accountability: "+n(snapshot.assigned)+" assigned; "+n(snapshot.unassigned)+" unassigned; "+n(snapshot.ownershipUnknown)+" ownership unknown; "+n(snapshot.reviewDue)+" review targets due; "+n(snapshot.ageUnknown)+" cycle ages unknown (advisory targets).",
  "Continuity: "+n(snapshot.reopened)+" cases in reopened cycles; "+n(snapshot.recurrenceUnknown)+" recurrence unknown; "+n(snapshot.handoverRecorded)+" active cases with recorded handover; "+n(snapshot.handoverUnknown)+" handover state unknown.",
  "Resolution evidence: "+n(snapshot.resolutionRecorded)+" structured; "+n(snapshot.resolutionNotVerified)+" explicitly not verified; "+n(snapshot.resolutionUnknown)+" missing or unverified structure. Operator-reported observations, not independent verification.",
  "Service association: "+n(snapshot.serviceGroups?.length)+" registered services represented; "+n(snapshot.serviceUnknown)+" cases without verified service association. Not a service failure rate.",
  "Prevention: "+n(snapshot.preventionPending)+" pending; "+n(snapshot.preventionCompleted)+" completion recorded; "+n(snapshot.preventionUnknown)+" unknown.",
  "Historical scheduled-job receipts: "+n(snapshot.jobHistoryFailures)+" recorded failures; "+n(snapshot.jobHistoryUnknown)+" job histories missing/unverified. Not uptime.",
  "Diagnostic sample: "+n(snapshot.events)+" events; "+n(snapshot.failures)+" failures; "+n(snapshot.warnings)+" warnings"+(snapshot.diagnosticsCapped?" (capped sample)":"")+".",
  "Service probe: "+snapshot.probeFreshness+"; "+n(snapshot.serviceChecks)+" recorded service checks.",
  "Scheduled jobs: "+n(snapshot.jobsObserved)+"/"+n(snapshot.jobsRegistered)+" observed; "+n(snapshot.jobsAttention)+" flagged receipts.",
  "Monitoring policy revision: "+n(snapshot.monitoringRevision)+".",
  "Coverage: "+(snapshot.gaps.length?snapshot.gaps.join("; "):"No gaps flagged in loaded evidence."),
  "Bounded observations only. Not an uptime, SLA, live presence, deployment or compliance certification."
 ].join("\n");
}

// Presentation preferences contain only fixed enums, never case IDs or data.
export function normalizeOperationsPreferences(value){
 const v=value&&typeof value==="object"?value:{};
 return {windowHours:[24,168,720].includes(v.windowHours)?v.windowHours:24,filter:["all","followups","alerts","coverage"].includes(v.filter)?v.filter:"all",ownership:["all","mine","mine_due","unassigned","unassigned_urgent","review_due"].includes(v.ownership)?v.ownership:"all"};
}
export function filterIncidentFollowups(rows,scope,uid){
 return (Array.isArray(rows)?rows:[]).filter(row=>scope==="mine"||scope==="mine_due"?Boolean(uid&&row.ownership?.state==="assigned"&&row.ownership.uid===uid&&(scope==="mine"||row.reviewAge?.state==="review_due")):scope==="review_due"?row.reviewAge?.state==="review_due":scope==="unassigned_urgent"?row.ownership?.state==="unassigned"&&["critical","high"].includes(row.severity):scope==="unassigned"?row.ownership?.state==="unassigned":true);
}
export function platformWorkspaceAdmitted(dataset,uid){
 return Boolean(uid&&dataset?.verifiedAccountUid===uid&&dataset.platformAdmin==="true"&&!dataset.platformViewSchool&&dataset.platformTestMode!=="true"&&dataset.platformAssistMode!=="true");
}
export function acceptanceReceiptValid(receipt){
 return receipt?.contract==="platform-operations-acceptance-v1"&&["platform_admin_grant","verified_legacy_owner"].includes(receipt.authoritySource)&&Number.isSafeInteger(receipt.observedAt)&&receipt.observedAt>0&&receipt.auditRecorded===true;
}


// Client-side response fencing only. Every callable still verifies server authority.
export async function platformScopedRequest(invoke,fields,{capture,isCurrent,onDenied=()=>{}}){
 const scope=capture();
 if(!isCurrent(scope))throw Error("Verified platform workspace required.");
 try{
  const result=await invoke(fields);
  if(!isCurrent(scope))throw Error("Workspace changed.");
  return result;
 }catch(error){
  if(!isCurrent(scope))throw Error("Workspace changed.");
  if(/^(?:functions\/)?(?:permission-denied|unauthenticated)$/.test(String(error?.code||"")))onDenied();
  throw error;
 }
}

// Session-local evidence only. Do not promote configuration or a successful query
// to production acceptance. No personal identifiers, provider rows or credentials.
const providerStates=["not_configured","permission_denied","no_data","incomplete","unavailable"];
const observationTime=v=>Number.isSafeInteger(v)&&v>0&&v<=8640000000000000?v:null;
const evidence=(state,at=null,observed=null,expected=null)=>({state,at:observationTime(at),observed,expected});
export function readinessObservation(kind,result){
 if(kind==="backend")return acceptanceReceiptValid(result)&&observationTime(result.observedAt)?evidence("contract_confirmed",result.observedAt):evidence("unverified");
 if(kind==="overview"){
  const keys=["impact","trends","incidents","health","jobs","monitoring"];
  if(!observationTime(result?.generatedAt)||!keys.every(k=>["available","unavailable"].includes(result.sources?.[k])))return evidence("unverified");
  const count=keys.filter(k=>result.sources[k]==="available").length;
  return evidence(count===keys.length?"sources_returned":count?"partial":"unavailable",result.generatedAt,count,keys.length);
 }
 if(kind==="infrastructure"){
  if(result?.scope!=="configured_project_only")return evidence("unverified");
  if(providerStates.includes(result.state))return evidence(result.state,result.generatedAt);
  const ids=["reads","writes","deletes","requests","received","sent","cpu","memory","storage"];
  if(!["available","partial"].includes(result.state)||!observationTime(result.generatedAt)||!Array.isArray(result.metrics)||result.metrics.length!==ids.length||!ids.every(id=>result.metrics.filter(m=>m?.id===id).length===1))return evidence("unverified");
  const {windowStartAt:start,windowEndAt:end,bucketSeconds:seconds,generatedAt:at}=result;
  const hours=(end-start)/3600000,buckets={24:3600,168:21600,720:86400,1440:172800};
  if(!observationTime(start)||!observationTime(end)||!Object.hasOwn(buckets,hours)||seconds!==buckets[hours]||end!==Math.floor((at-300000)/(seconds*1000))*seconds*1000)return evidence("unverified");
  const intervalCount=hours*3600/seconds;
  let observed=0,complete=0;
  for(const m of result.metrics){
   if(!["available","partial",...providerStates].includes(m.state)||!Array.isArray(m.points))return evidence("unverified");
   if(["available","partial","no_data"].includes(m.state)){
    if(m.points.length!==intervalCount||!m.points.every((p,i)=>p?.at===start+(i+1)*seconds*1000&&(p.value===null||Number.isFinite(p.value)&&p.value>=0)))return evidence("unverified");
    const count=m.points.filter(p=>p.value!==null).length;
    if(m.state!==(count===0?"no_data":count===intervalCount?"available":"partial"))return evidence("unverified");
    if(count)observed++;if(count===intervalCount)complete++;
   }else if(m.points.length!==0)return evidence("unverified");
  }
  if((result.state==="available")!==(complete===ids.length))return evidence("unverified");
  const state=complete===ids.length?"reported":observed?"partial":result.metrics.every(m=>m.state==="permission_denied")?"permission_denied":result.metrics.every(m=>m.state==="no_data")?"no_data":result.metrics.every(m=>m.state==="unavailable")?"unavailable":result.metrics.every(m=>m.state==="incomplete")?"incomplete":"unverified";
  return evidence(state,at,observed,ids.length);
 }
 if(kind==="billing"){
  if(result?.scope!=="configured_project_usage_cost")return evidence("unverified");
  if(providerStates.includes(result.state))return evidence(result.state,result.generatedAt);
  const start=Date.parse(result.start),end=Date.parse(result.endExclusive),days=(end-start)/86400000;
  const validDay=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(Date.parse(v)).toISOString().slice(0,10)===v;
  if(result.state!=="reported"||!observationTime(result.generatedAt)||!validDay(result.start)||!validDay(result.endExclusive)||result.endExclusive!==new Date(result.generatedAt).toISOString().slice(0,10)||![1,7,30,60].includes(days)||!Array.isArray(result.totals)||!result.totals.length||result.totals.length>240||!Array.isArray(result.series)||!result.series.length||result.series.length>240)return evidence("unverified");
  const seen=new Set(),byCurrency=new Map();
  for(const row of result.series){
   if(!validDay(row?.day)||row.day<result.start||row.day>=result.endExclusive||!/^[A-Z]{3}$/.test(row.currency||"")||![row.gross,row.credits,row.net].every(Number.isFinite)||row.net!==row.gross+row.credits)return evidence("unverified");
   const key=row.currency+" "+row.day;if(seen.has(key))return evidence("unverified");seen.add(key);
   const total=byCurrency.get(row.currency)||{days:0,gross:0,credits:0,net:0};total.days++;total.gross+=row.gross;total.credits+=row.credits;total.net+=row.net;byCurrency.set(row.currency,total);
  }
  if(byCurrency.size!==result.totals.length)return evidence("unverified");
  const currencies=new Set();
  for(const row of result.totals){
   const expected=byCurrency.get(row?.currency);
   if(!expected||currencies.has(row.currency)||row.days!==expected.days||!["gross","credits","net"].every(k=>Number.isFinite(row[k])&&row[k]===expected[k]))return evidence("unverified");
   currencies.add(row.currency);
  }
  const min=Math.min(...result.totals.map(r=>r.days));
  return evidence(min===days?"reported":"partial",result.generatedAt,min,days);
 }
 return evidence("unverified");
}
const readinessRows=[["backend","Authenticated callable and audit"],["overview","Overview source coverage"],["infrastructure","Cloud Monitoring observations"],["billing","Billing export observations"]];
const readinessStates=new Set(["contract_confirmed","sources_returned","reported","partial","not_configured","permission_denied","no_data","incomplete","unavailable","unverified"]);
export function readinessReportRows(observations={}){
 return readinessRows.map(([key,label])=>{
  const v=observations[key],state=readinessStates.has(v?.state)?v.state:"not_run";
  const count=Number.isSafeInteger(v?.observed)&&Number.isSafeInteger(v?.expected)&&v.observed>=0&&v.observed<=v.expected&&v.expected<=240?v.observed+"/"+v.expected:null;
  return {key,label,state,at:observationTime(v?.at),coverage:count,coverageLabel:key==="infrastructure"?"metrics with observations":key==="billing"?"minimum reported days per currency":"sources returned"};
 });
}
export function readinessReport(observations){
 return ["Session-local readiness evidence (not production acceptance)",...readinessReportRows(observations).map(row=>row.label+": "+row.state.replaceAll("_"," ")+(row.coverage?" · "+row.coverage+" "+row.coverageLabel:"")+(row.at?" · "+new Date(row.at).toISOString():"")),"Published frontend, installed runtime, school-role denial, physical-device acceptance and actual provider continuity: not verified by these observations."].join("\n");
}

// Local route reuse is limited to the exact same authenticated page and window.
// Incident deep links and unfamiliar parameters still take the normal navigation path.
export function operationsLocalRoute(href,currentHref,windowHours){
 if(![24,168,720].includes(windowHours))return null;
 try{
  const base=new URL(currentHref),url=new URL(href,base);
  if(url.origin!==base.origin||url.pathname!==base.pathname||url.username||url.password)return null;
  const query=url.searchParams,keys=[...query.keys()];
  if(keys.some(k=>!["view","windowHours"].includes(k))||new Set(keys).size!==keys.length)return null;
  const view=query.get("view"),hours=query.get("windowHours");
  if(view!==null&&view!=="details")return null;
  if(hours!==String(windowHours))return null;
  const target=url.hash.slice(1);
  if(target&&!/^opc-[a-z0-9-]+$/.test(target))return null;
  return {details:view==="details",target,href:url.pathname+url.search+url.hash};
 }catch{return null;}
}


// One in-memory observation per allowlisted read action and loaded overview.
// Callers own authorization and clear() on every scope/overview invalidation.
// Explicit refresh replaces the prior result; view changes never invoke a read.
export function createOperationsObservationStore({request,isCurrent,onSettled=()=>{}}){
 const allowed=new Set(["directory_metrics","billing_metrics","infrastructure_metrics"]);
 const entries=new Map(),listeners=new Map();
 let generation=0;
 const idle=()=>({state:"idle",value:null});
 function validate(action){if(!allowed.has(action))throw RangeError("Unknown operations observation");}
 function publish(action,entry){
  entries.set(action,entry);
  for(const listener of listeners.get(action)||[])listener(entry);
 }
 function subscribe(action,listener){
  validate(action);
  if(!listeners.has(action))listeners.set(action,new Set());
  listeners.get(action).add(listener);
  listener(entries.get(action)||idle());
  return ()=>listeners.get(action)?.delete(listener);
 }
 async function load(action){
  validate(action);
  if(!isCurrent()||entries.get(action)?.state==="loading")return false;
  const turn=generation;
  publish(action,{state:"loading",value:null});
  let result;
  try{result={state:"ready",value:await request(action)};}
  catch{result={state:"error",value:null};}
  if(turn!==generation||!isCurrent())return false;
  publish(action,result);
  onSettled(action,result);
  return result.state==="ready";
 }
 function clear(){generation++;entries.clear();listeners.clear();}
 return {subscribe,load,clear};
}


// Continuation is limited to the exact, currently displayed incident. Never
// infer a new target from a refreshed list or from a policy/probe response.
export function incidentReviewContinuation(action,fields,reviewedId,dialogOpen){
 const incidentActions=["change_incident","change_incident_ownership","change_preventive_action","acknowledge_incident_reminder","queue_incident_reminder"];
 return dialogOpen===true&&incidentActions.includes(action)&&typeof reviewedId==="string"&&/^[A-Za-z0-9_-]{1,120}$/.test(reviewedId)&&fields?.incidentId===reviewedId?reviewedId:null;
}
