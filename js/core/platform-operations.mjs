import {visualMetrics,scheduledJobMetrics} from "./platform-operations-visuals.mjs?v=20261225-receipts2";
import {operationsWorklist,executiveOperationsReport,probeFreshness,normalizeOperationsPreferences,filterIncidentFollowups,platformWorkspaceAdmitted,acceptanceReceiptValid,platformScopedRequest,readinessObservation,readinessReportRows,readinessReport,retentionReceipt,retentionOverview,operationsLocalRoute,createOperationsObservationStore,incidentReviewContinuation} from "./platform-operations-attention.mjs?v=20261229-continuity1";
import {setApplicationState,beginContentLoading} from "./application-state.mjs?v=20261227-ux1";
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations"),$=id=>document.getElementById(id);
let epoch=0,busy=false,owner="",ready=false,selectedPattern=null,loadedWindow=24,policyRevision=null,incidentRows=[],incidentTruncated=false,selectedService=null,sourceStates={},worklist=null;
const node=(tag,value="",cls="")=>{const el=document.createElement(tag);el.textContent=String(value);el.className=cls;return el;};
let manilaDateTime;
const when=t=>Number.isFinite(t)&&t>0?(manilaDateTime??=new Intl.DateTimeFormat("en-PH",{timeZone:"Asia/Manila",year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric",second:"numeric"})).format(t)+" PHT":"Not recorded";
const status=(value,state="attention")=>setApplicationState($("opc-status"),state,value);
const routinePurpose="Routine platform operations review";
const requested=new URLSearchParams(location.search);
let detailView=requested.get("view")==="details",loadedOverview=null,overviewRendered=false,detailsRendered=false,lastViewSearch=location.search;
const requestedHours=requested.get("windowHours");
let pendingIncident=/^[A-Za-z0-9_-]{1,120}$/.test(requested.get("incident")||"")?requested.get("incident"):null;
if(["24","168","720"].includes(requestedHours))$("opc-window").value=requestedHours;
const windowHours=()=>Number($("opc-window").value);
const detailHref=(target="")=>"platform-operations.html?"+new URLSearchParams({view:"details",windowHours:String(windowHours())})+(target?"#"+target:"");
const logsHref=()=>"platform-logs.html?"+new URLSearchParams({windowHours:String(windowHours()),view:"analytics"});
function viewLinks(){
 $("opc-view-overview").href="platform-operations.html?"+new URLSearchParams({windowHours:String(windowHours())});
 $("opc-view-details").href=detailHref();
 for(const id of ["opc-view-overview","opc-view-details"])$(id).removeAttribute("aria-current");
 $("opc-view-"+(detailView?"details":"overview")).setAttribute("aria-current","page");
 $("opc-detail-content").hidden=!detailView;$("opc-visuals").hidden=detailView;
}
viewLinks();
const valid=()=>Boolean(owner&&auth.currentUser?.uid===owner&&platformWorkspaceAdmitted($("adminerva-nav").dataset,owner));
let admittedOwner="",reminderPreference=null,reminderPolicy=null,reviewedAction=null,historyIncidentId=null,readinessEvidence={};
const preferencesKey=uid=>"Adminerva_ops_view_v1_"+uid;
function applyPreferences(value,useRoute=false){
 const p=normalizeOperationsPreferences(value);
 $("opc-window").value=String(useRoute&&["24","168","720"].includes(requestedHours)?Number(requestedHours):p.windowHours);
 $("opc-action-filter").value=p.filter;$("opc-owner-filter").value=p.ownership;
}
function restorePreferences(){let p;try{p=JSON.parse(localStorage.getItem(preferencesKey(owner))||"null");}catch{}applyPreferences(p,true);}
function savePreferences(){if(!valid())return;try{localStorage.setItem(preferencesKey(owner),JSON.stringify(normalizeOperationsPreferences({windowHours:windowHours(),filter:$("opc-action-filter").value,ownership:$("opc-owner-filter").value})));}catch{}}

const current=()=>ready&&valid()&&windowHours()===loadedWindow;
const available=name=>sourceStates[name]==="available";
const link=key=>{const a=node("a","Related logs");a.href="platform-logs.html?"+new URLSearchParams({fingerprint:key,windowHours:String(windowHours())}).toString();return a;};
function button(text,fn){const b=node("button",text);b.type="button";b.addEventListener("click",fn);return b;}
function empty(host,text){host.replaceChildren(node("p",text,"opc-muted"));}
function clear(){historyIncidentId=null;$("opc-history-receipt").hidden=true;$("opc-history-receipt").textContent="";ready=false;loadedOverview=null;overviewRendered=false;detailsRendered=false;readinessEvidence={};observationStore.clear();$("opc-readiness-evidence").replaceChildren();$("opc-acceptance-result").textContent="Authenticated backend check not run.";reviewedAction=null;$("opc-evidence-form").reset();$("opc-continuity-summary").replaceChildren();$("opc-review-metrics").replaceChildren();$("opc-risk-summary").replaceChildren();$("opc-prevention-queue").replaceChildren();$("opc-reliability-history").replaceChildren();$("opc-reminder-report").replaceChildren();$("opc-reminder-report-status").textContent="Report not loaded.";$("opc-review-age-summary").textContent="";reminderPolicy=null;$("opc-escalation-policy-status").textContent="Policy not loaded.";$("opc-escalation-enabled").checked=false;$("opc-escalation-minutes").value="30";reminderPreference=null;$("opc-reminder-status").textContent="Preference not loaded.";$("opc-reminder-toggle").disabled=true;worklist=null;$("opc-executive-report").value="";$("opc-followup-page").value="0";sourceStates={};selectedPattern=null;selectedService=null;incidentRows=[];incidentTruncated=false;policyRevision=null;$("opc-content").hidden=true;$("opc-summary").replaceChildren();$("opc-integrations").replaceChildren();$("opc-visuals").replaceChildren();$("opc-cloud-metrics").replaceChildren();$("opc-billing-metrics").replaceChildren();$("opc-directory-metrics").replaceChildren();$("opc-job-timelines").replaceChildren();$("opc-attention-list").replaceChildren();$("opc-attention-headline").textContent="";$("opc-followup-summary").textContent="";for(const id of ["opc-patterns","opc-incidents","opc-backend","opc-health","opc-history","opc-insights","opc-jobs","opc-monitoring"])$(id).replaceChildren();for(const id of ["opc-dialog","opc-history-dialog","opc-evidence-dialog"])if($(id).open)$(id).close();$("opc-incident-form").reset();}
function updateButtons(){for(const id of ["opc-close","opc-title","opc-severity","opc-description"])$(id).disabled=busy;$("opc-incident-form").setAttribute("aria-busy",String(busy&&$("opc-dialog").open));$("opc-history-close").disabled=busy;$("opc-evidence-cancel").disabled=busy;$("opc-evidence-form").setAttribute("aria-busy",String(busy&&$("opc-evidence-dialog").open));for(const id of ["opc-evidence-note-wrap","opc-resolution-fields","opc-handover-fields"])$(id).inert=busy;$("opc-evidence-save").disabled=busy||!current()||!reviewedAction;$("opc-window").disabled=busy||!valid();$("opc-refresh").disabled=busy||!valid();$("opc-acceptance").disabled=busy||!valid();$("opc-reset-preferences").disabled=busy||!valid();$("opc-reminder-report-load").disabled=busy||!valid();$("opc-escalation-policy-load").disabled=busy||!valid();for(const id of ["opc-escalation-enabled","opc-escalation-minutes","opc-escalation-policy-save"])$(id).disabled=busy||!valid()||!Number.isSafeInteger(reminderPolicy?.revision);$("opc-reminder-load").disabled=busy||!valid();$("opc-reminder-toggle").disabled=busy||!valid()||!Number.isSafeInteger(reminderPreference?.revision);$("opc-new").disabled=busy||!current()||!available("incidents");$("opc-probe").disabled=busy||!current();$("opc-save").disabled=busy||!current()||!available("incidents");$("opc-policy-save").disabled=busy||!current()||policyRevision===null;for(const id of ["opc-checks","opc-auto","opc-digest"])$(id).disabled=busy||!current()||policyRevision===null;}
async function call(action,fields={}){
 const result=await platformScopedRequest(api,{action,reason:routinePurpose,windowHours:windowHours(),...fields},{
  capture:()=>({epoch,owner}),isCurrent:scope=>scope.epoch===epoch&&scope.owner===owner&&valid(),
  onDenied:()=>{++epoch;busy=false;clear();status("Verified Platform Administrator access required. Loaded evidence cleared; reload after verifying access.","error");updateButtons();}
 });
 return result.data;
}
const observationStore=createOperationsObservationStore({
 request:action=>call(action),
 isCurrent:()=>current(),
 onSettled:(action,result)=>{
  const kind=action==="billing_metrics"?"billing":action==="infrastructure_metrics"?"infrastructure":null;
  if(kind)recordReadiness(kind,result.state==="ready"?result.value:null);
 }
});
// The two visual presentations subscribe to one explicit provider observation.
// Never automatically query a provider when building or switching views.
function renderObservationLoader(host,{action,label,pending,failed,outputClass,count=3},render){
 const output=node("div","",outputClass),feedback=node("p","","opc-muted");
 feedback.setAttribute("role","status");feedback.setAttribute("aria-live","polite");
 let endLoading=null;
 const load=button("Load "+label,()=>{if(!current()||busy||load.disabled)return;void observationStore.load(action);});
 host.append(load,feedback,output);
 observationStore.subscribe(action,entry=>{
  if(!output.isConnected)return;
  if(endLoading){endLoading();endLoading=null;}
  load.disabled=entry.state==="loading";
  load.textContent=entry.state==="loading"?"Loading…":entry.state==="idle"?"Load "+label:entry.state==="error"?"Retry "+label:"Refresh "+label;
  output.replaceChildren();
  if(entry.state==="idle"){setApplicationState(feedback,"empty","Not loaded. Request an observation when needed.");return;}
  if(entry.state==="loading"){
   setApplicationState(feedback,"loading",pending);endLoading=beginContentLoading(output,{count});return;
  }
  if(entry.state==="error"){setApplicationState(feedback,"error",failed);return;}
  try{
   const resultState=render(output,entry.value);
   setApplicationState(feedback,resultState==="ready"?"ready":"attention",resultState==="ready"?"Observation received. Review its timestamp below.":"Response received with limited or unavailable evidence. Review coverage below.");
  }catch{output.replaceChildren();setApplicationState(feedback,"error","Observation could not be displayed. Refresh to retry.");}
 });
}
function renderReadinessEvidence(){
 const host=$("opc-readiness-evidence");host.replaceChildren();
 if(!valid())return;
 for(const row of readinessReportRows(readinessEvidence)){
  const card=node("div","","opc-readiness-row");card.append(node("strong",row.label),node("span",row.state.replaceAll("_"," ")+(row.coverage?" · "+row.coverage+" "+row.coverageLabel:""),"opc-readiness-state"),node("small",row.at?when(row.at):"No observation time","opc-muted"));host.append(card);
 }
 if(worklist)$("opc-executive-report").value=combinedReport()||"Observation time unavailable; refresh before preparing a report.";
}
function recordReadiness(kind,result){readinessEvidence[kind]=readinessObservation(kind,result);renderReadinessEvidence();}
function combinedReport(){const base=worklist&&executiveOperationsReport(worklist.snapshot);return base?base+"\n\n"+readinessReport(readinessEvidence):null;}
function renderHealth(health,at){const host=$("opc-health");host.replaceChildren();$("opc-probe-time").textContent=health?"Last probe: "+when(health.at)+(probeFreshness(health,at)==="recent"?" · historical observation, not live":probeFreshness(health,at)==="stale"?" · stale; run a fresh check":" · timestamp unverified"):"No probe recorded.";for(const row of health?.services||[]){const el=node("article","","opc-item");const labels={firestore:"Firestore",firebase_auth:"Firebase Authentication",github_status:"GitHub",google_cloud_status:"Google Cloud",cloudflare_status:"Cloudflare",judge0_execution:"Judge0 Java execution",fcm_delivery:"Push delivery",cloud_billing:"Cloud billing / quota"};const title=node("strong",(labels[row.id]||row.id)+" · "+row.state);title.dataset.severity=row.state;el.append(title,node("p",(row.latencyMs==null?"—":row.latencyMs+" ms")+" · "+row.note));if(["unavailable","degraded"].includes(row.state))el.append(button("Record incident",()=>openIncident(null,row)));host.append(el);}if(!host.childElementCount)empty(host,"Run a manual service check.");}
function renderInsights(data){
 const host=$("opc-insights");host.replaceChildren();
 const insight=data.insights;
 if(!insight){empty(host,"Monitoring insights unavailable: diagnostic impact and trends are both required.");return;}
 const item=(title,detail)=>{const el=node("article","","opc-item");el.append(node("strong",title),node("p",detail));host.append(el);return el;};
 const s=insight.summary,c=insight.collection;
 item("Developer summary",s.recurringPatterns+" recurring patterns · "+s.serverCandidates+" server-confirmed candidates · "+s.anomalies+" anomaly leads · "+s.releaseLeads+" release leads");
 for(const row of insight.patterns||[]){const el=item(row.kind==="server_failure_candidate"?"Recurring server failure":"Recurring observed pattern",row.module+" / "+row.action+" · "+row.events+" events · "+row.accounts+" accounts · "+row.serverFailures+" server failures");el.append(link(row.fingerprint));}
 const pct=n=>(n*100).toFixed(1)+"%";
 for(const row of insight.anomalies||[])item(row.kind==="server_failure_rate"?"Failure-rate spike":"P95 latency spike",when(row.at)+" · "+(row.kind==="server_failure_rate"?pct(row.current)+" vs "+pct(row.baseline):row.current+" ms vs "+row.baseline+" ms")+" · "+row.sample+" current observations");
 if(!insight.anomalies.length)item("Baseline comparison","No threshold crossed in "+insight.coveredBuckets+" covered completed buckets; insufficient samples are not a healthy verdict.");
 for(const row of insight.releaseLeads||[])item("Diagnostic emitter build lead · "+row.release,pct(row.rate)+" vs "+pct(row.peerRate)+" observed failure share in sampled peers; association only.");
 for(const row of insight.releases||[])item("Observed diagnostic emitter build · "+row.release,row.events+" events · "+row.failures+" failures · "+row.observedAccounts+" accounts · last "+when(row.lastAt));
 item("Collection coverage","Latest browser: "+when(c.latestClientAt)+" · latest server: "+when(c.latestServerAt)+" · "+c.unknownReleaseEvents+" browser events without build marker. "+(c.truncated?"Sample capped. ":"")+"Current deployment version not verified; see scheduled quota sample.");
}
function renderJobs(data){
 const jobs=$("opc-jobs");jobs.replaceChildren();
 if(!available("jobs")){empty(jobs,"Scheduled job receipts unavailable. No execution verdict can be inferred.");return;}
 for(const row of data.jobs||[]){const el=node("article","","opc-item");
 if(["unavailable","not_observed","unverified"].includes(row.status)){
   el.append(node("strong",row.name+" · "+(row.status==="unavailable"?"receipt unavailable":row.status==="unverified"?"receipt unverified":"not observed")),node("p","No execution verdict. Expected interval "+row.expectedIntervalMinutes+" min."));jobs.append(el);continue;
 }
 el.append(node("strong",row.name+" · "+row.status),node("p","Started "+when(row.startedAt)+" · finished "+when(row.finishedAt)+" · "+(row.durationMs==null?"—":row.durationMs+" ms")+(row.stale?" · stale receipt":"")+(row.prolonged?" · prolonged run":"")+" · "+(row.consecutiveFailures??"Unknown")+" consecutive observed failures"));if(row.historyState==="partial")el.append(node("p","History incomplete or inconsistent; no recovery verdict.","opc-muted"));
 if(row.recoveryState==="return_after_failure_observed")el.append(node("p","A later returned receipt was observed at "+when(row.returnedAfterFailureAt)+". Not proof of downstream recovery.","opc-muted"));
 if(row.recoveryState==="no_later_return_observed")el.append(node("p","No later returned receipt in this bounded history.","opc-muted"));
 const retention=retentionReceipt(row);if(retention)el.append(node("strong",retention.headline),node("p",retention.detail,"opc-muted"));
 if(row.history?.length){const details=node("details");details.append(node("summary","Recent runs ("+row.history.length+")"));const line=node("div","","opc-job-timeline");details.append(line);for(const run of row.history){const marker=node("span","","opc-job-marker");marker.dataset.state=run.status;marker.title=when(run.finishedAt)+" · "+run.status+" · "+run.durationMs+" ms";marker.setAttribute("role","img");marker.setAttribute("aria-label",marker.title);line.append(marker);details.append(node("p",marker.title));}el.append(details);}jobs.append(el);}
 if(!jobs.childElementCount)empty(jobs,"No job monitoring response.");
}
function renderMonitoring(m){
 const host=$("opc-monitoring");host.replaceChildren();
 if(!m){policyRevision=null;for(const id of ["opc-checks","opc-auto","opc-digest"]){$(id).checked=false;$(id).indeterminate=true;}empty(host,"Monitoring configuration unavailable.");return;}
 const p=m.policy;policyRevision=p?.revision??null;
 for(const id of ["opc-checks","opc-auto","opc-digest"])$(id).indeterminate=!p;
 $("opc-checks").checked=p?.automatedChecks===true;$("opc-auto").checked=p?.automaticIncidents===true;$("opc-digest").checked=p?.dailyDigest===true;
 const add=(title,detail)=>{const el=node("article","","opc-item");el.append(node("strong",title),node("p",detail));host.append(el);};
 add("Scheduled scan policy",!p?"Unavailable; settings locked.":p.automatedChecks?"Enabled — execution requires a recorded receipt.":"Disabled — scheduled invocations may be recorded as skipped.");
 const latest=m.latest;add("Last scheduled scan",m.sources?.latest==="unavailable"?"Receipt unavailable":latest?latest.status+" · "+when(latest.finishedAt)+(p?.automatedChecks&&Date.now()-latest.finishedAt>(p.staleAfterMinutes||120)*60000?" · stale scan":"")+(p&&latest.policyRevision!==p.revision?" · previous policy revision":""):"Not observed");
 if(m.sources?.digest==="unavailable")add("Daily digest","Receipt unavailable.");
 else if(!m.digest)add("Daily digest",p?.dailyDigest?"Not observed":"No digest recorded.");

 for(const [title,report] of [["Latest scan",latest],["Daily digest",m.digest]])if(report?.insights){
 const s=report.insights.summary,q=report.insights.collection.quotaCoverage;
 add(title+(report.day?" · "+report.day:""),s.recurringPatterns+" recurring patterns · "+s.anomalies+" anomaly leads · "+s.releaseLeads+" emitter-build leads · "+report.incidentsCreatedOrReopened+" incidents opened/reopened");
 if(q)add("Collection limits · "+q.day+" UTC",q.totalCapReached+" total-limit / "+q.normalCapReached+" normal-limit accounts; "+q.accountsWithCounters+" counters present / "+q.accountsSampled+" sampled / "+q.observedAccounts+" observed accounts.");
 if(title==="Latest scan"){
 const deploy=report.deployments;
 add("Deployment evidence",deploy?.state==="observed"?"Successful mainline GitHub workflow records. A recognized successful deploy step is evidence of execution, not verification of the live runtime or every service.":"Deployment evidence unavailable.");
 if(deploy?.state==="observed"&&!deploy.runs?.length)add("Deployment workflows","No matching successful workflows in the returned sample.");
 const labels={deployment_step_succeeded:"Recognized deployment step succeeded",recognized_steps_skipped:"Recognized deployment steps skipped",deployment_step_not_confirmed:"Deployment step not confirmed",no_recognized_steps:"No recognized deployment steps",incomplete:"Incomplete job evidence",unavailable:"Job evidence unavailable",not_observed:"Deployment steps not observed"};
 for(const row of report.deploymentLeads||[]){
  const el=node("article","","opc-item"),a=node("a",row.kind+" · "+row.sha.slice(0,12));a.href="https://github.com/Adminerva-Org/Adminerva/actions/runs/"+encodeURIComponent(row.runId);a.target="_blank";a.rel="noopener noreferrer";
  const confirmed=row.evidence?.state==="deployment_step_succeeded";
  el.append(a,node("p",when(row.completedAt)+" · "+(labels[row.evidence?.state]||labels.not_observed)),node("p","Runtime availability not verified."));
  for(const step of row.evidence?.steps||[])el.append(node("p",step.name+" · "+step.state));
  if(confirmed)el.append(node("p",row.state+" · "+row.beforeSample+" before / "+row.afterSample+" after"+(row.beforeRate==null?"":" · "+(row.beforeRate*100).toFixed(1)+"% → "+(row.afterRate*100).toFixed(1)+"%")+" · approximate workflow boundary; not proof of causation."));
  else el.append(node("p","Release correlation withheld until a deployment step is confirmed."));
  host.append(el);
 }
 }
 for(const row of report.jobs||[])if(row.status==="failed"||row.status==="unavailable"||row.stale||row.prolonged)add("Job attention",row.name+" · "+row.status+(row.consecutiveFailures==null?"":" · "+row.consecutiveFailures+" consecutive observed failures"));
 }
}
function focusTarget(target){
 if(!target)return;
 for(let panel=target.closest("details");panel;panel=panel.parentElement?.closest("details"))panel.open=true;
 if(!target.matches("a[href],button,input,select,textarea,summary,[tabindex]"))target.setAttribute("tabindex","-1");
 target.focus({preventScroll:true});target.scrollIntoView({block:"start",behavior:"instant"});
}
function switchLocalView(route,push=true){
 if(!route||!current()||busy||!loadedOverview)return false;
 // Never reuse a snapshot after scope invalidation, window change or refresh.
 detailView=route.details;viewLinks();
 try{renderCurrentView(loadedOverview);}catch{
  clear();status("Could not display the loaded snapshot. Refresh to retry.","error");updateButtons();return true;
 }
 if(push&&location.pathname+location.search+location.hash!==route.href){
  try{window.history.pushState(null,"",route.href);}catch{location.href=route.href;return true;}
 }
 lastViewSearch=location.search;document.dispatchEvent(new CustomEvent("adminerva:navigation-context-changed"));updateButtons();
 const target=route.target?$(route.target):null;
 focusTarget(target&&(!target.closest("[hidden]"))?target:$("opc-view-"+(detailView?"details":"overview")));
 return true;
}
function openAttentionTarget(targetId){
 if(!current()||busy)return;
 if(!detailView&&targetId!=="opc-coverage"){
  const href=detailHref(targetId);
  if(!switchLocalView(operationsLocalRoute(href,location.href,windowHours())))location.href=href;
  return;
 }
 focusTarget($(targetId));
}
function renderWorklist(){
 const host=$("opc-attention-list"),fragment=document.createDocumentFragment();
 if(!worklist){host.replaceChildren();return;}
 for(const card of $("opc-review-metrics").querySelectorAll("[data-filter]"))card.setAttribute("aria-pressed",String($("opc-action-filter").value==="followups"&&$("opc-owner-filter").value===card.dataset.filter));
 const filter=$("opc-action-filter").value,all=filter==="all",showFollowups=all||filter==="followups",showAlerts=all||filter==="alerts",showCoverage=all||filter==="coverage";
 $("opc-owner-filter-wrap").hidden=!showFollowups;$("opc-owner-filter").disabled=!showFollowups;
 const followups=showFollowups?filterIncidentFollowups(worklist.followups,$("opc-owner-filter").value,owner):[],total=followups.length,pageSize=5,page=Math.min(Math.max(0,Number($("opc-followup-page").value)||0),Math.max(0,Math.ceil(total/pageSize)-1));
 $("opc-followup-page").value=String(page);
 const controls=$("opc-followup-controls");controls.hidden=!showFollowups||total<=pageSize;$("opc-followup-summary").hidden=!showFollowups;
 $("opc-followup-prev").disabled=page===0;$("opc-followup-next").disabled=(page+1)*pageSize>=total;
 $("opc-followup-summary").textContent=total?"Showing "+(page*pageSize+1)+"–"+Math.min(total,(page+1)*pageSize)+" of "+total+" matching active incident(s)":"No matching validated active incidents in loaded sample.";
 const append=(kind,title,detail,action)=>{const card=node("article","","opc-attention-row");card.dataset.kind=kind;const info=node("div");info.append(node("strong",title),node("p",detail));card.append(info,action);fragment.append(card);};
 if(showFollowups)for(const item of followups.slice(page*pageSize,(page+1)*pageSize))append(item.kind,item.title||"Incident "+item.id,item.severity+" · "+item.status+" · "+ownershipLabel(item.ownership)+" · "+item.next+(item.handoverRecorded?" · handover recorded":"")+(item.recurrence==="reopened_cycle"?" · reopened cycle":"")+" · "+(item.reviewAge.state==="unknown"?"Cycle age unknown":item.reviewAge.ageHours.toFixed(1)+" h open · "+(item.reviewAge.state==="review_due"?"Review target due":"Within review target"))+" · updated "+when(item.updatedAt),button("Review case",()=>void history({id:item.id})));
 if(showAlerts)for(const item of worklist.alerts)append(item.kind,item.title,item.detail,button("Review",()=>openAttentionTarget(item.target)));
 if(showCoverage&&worklist.gaps.length)append("unknown","Coverage needs review",worklist.gaps.join(" · ")+".",button("Review coverage",()=>openAttentionTarget("opc-coverage")));
 if(!fragment.childElementCount)fragment.append(node("p","No matching items in the loaded evidence. Missing records are not proof of operational health.","opc-muted"));
 host.replaceChildren(fragment);
}
function renderReviewMetrics(snap){
 const host=$("opc-review-metrics"),fragment=document.createDocumentFragment();
 const mine=snap.active===null?null:filterIncidentFollowups(worklist.followups,"mine",owner).length;
 const mineDue=snap.active===null?null:filterIncidentFollowups(worklist.followups,"mine_due",owner).length;
 const metrics=[["Urgent unassigned",snap.unassignedUrgent,"unassigned_urgent"],["My reviews due",mineDue,"mine_due"],["My active cases",mine,"mine"],["Review targets due",snap.reviewDue,"review_due"],["All active cases",snap.active,"all"]];
 for(const [label,count,filter] of metrics){
  const card=button("",()=>{if(!current()||busy)return;$("opc-action-filter").value="followups";$("opc-owner-filter").value=filter;$("opc-followup-page").value="0";savePreferences();renderWorklist();$("opc-attention-list").setAttribute("tabindex","-1");$("opc-attention-list").focus({preventScroll:true});$("opc-attention-list").scrollIntoView({block:"nearest",behavior:"instant"});});
  card.className="opc-review-metric";card.dataset.filter=filter;card.disabled=count===null;card.setAttribute("aria-pressed",String($("opc-action-filter").value==="followups"&&$("opc-owner-filter").value===filter));
  card.append(node("span",label),node("strong",count===null?"Unavailable":String(count)+(snap.incidentCoverage==="partial"?"+":"")),node("small",count===null?"No usable evidence":snap.incidentCoverage==="partial"?"Loaded sample · incomplete":"Review matching cases"));fragment.append(card);
 }
 host.replaceChildren(fragment);
}
function renderAttention(data){
 worklist=operationsWorklist(data,windowHours());
 $("opc-attention-headline").textContent=worklist.headline;
 
 const snap=worklist.snapshot,n=v=>v===null?"Unavailable":String(v);
 renderReviewMetrics(snap);
 $("opc-review-age-summary").textContent=n(snap.reviewDue)+" review targets due · "+n(snap.ageUnknown)+" cycle ages unknown · "+n(snap.assigned)+" assigned · "+n(snap.unassigned)+" unassigned · "+n(snap.ownershipUnknown)+" ownership unknown"+(snap.incidentCoverage==="partial"?" (partial sample)":"");
 const continuity=$("opc-continuity-summary");continuity.replaceChildren(node("p",n(snap.reopened)+" cases in reopened cycles · "+n(snap.recurrenceUnknown)+" recurrence unknown · "+n(snap.handoverRecorded)+" active handovers recorded"),node("p",n(snap.resolutionRecorded)+" structured resolutions · "+n(snap.resolutionNotVerified)+" explicitly not verified · "+n(snap.resolutionUnknown)+" missing/unverified evidence"),node("p",n(snap.serviceUnknown)+" without verified service association. Loaded incident sample only; no uptime or root-cause inference.","opc-muted"));
 for(const group of snap.serviceGroups||[])continuity.append(node("p",group.serviceId.replaceAll("_"," ")+" · "+group.total+" cases · "+group.active+" active · "+group.reopened+" reopened cycles","opc-item"));
 const risk=$("opc-risk-summary");risk.replaceChildren(node("p","Overlapping observed risk indicators; not a complete risk inventory or approval to proceed. "+snap.incidentCoverage+" incident coverage.","opc-muted"));for(const row of worklist.risks)risk.append(node("p",row.label+": "+n(row.count),"opc-item"));
 const prevention=$("opc-prevention-queue");prevention.replaceChildren(node("p",n(snap.preventionPending)+" pending in loaded incident sample, including resolved cases. Review exact history to act.","opc-muted"));for(const row of worklist.preventionQueue){const item=node("div","","opc-item");item.append(node("p","Incident "+row.id+" · "+row.severity+" · "+row.status),button("Review preventive action",()=>void history({id:row.id})));prevention.append(item);}
 const reliability=$("opc-reliability-history");reliability.replaceChildren(node("p","Up to ten completed receipts per registered scheduled job. Counts are not uptime or service-level compliance.","opc-muted"));
 if(!snap.jobHistory)reliability.append(node("p","Historical receipts unavailable."));else for(const row of snap.jobHistory)reliability.append(node("p",row.name+" · "+(row.state==="recorded"?row.returned+" returned / "+row.failed+" failed / "+row.skipped+" skipped · "+when(row.firstAt)+" to "+when(row.lastAt):row.state.replaceAll("_"," ")),"opc-item"));
 $("opc-executive-report").value=combinedReport()||"Observation time unavailable; refresh before preparing a report.";
 renderWorklist();
}
function metricCard(host,title,description,href){
 const card=node("section","","opc-visual-card"),head=node("div","","opc-row"),a=node("a",href.startsWith("platform-logs.html")?"Open logs":"Open details");a.href=href;a.setAttribute("aria-label",a.textContent+" · "+title);
 head.append(node("h2",title),a);card.append(head,node("p",description,"opc-visual-caption"));host.append(card);return card;
}
function barRows(card,rows){
 if(!rows.length||rows.every(row=>row.value===null)){card.append(node("p","Not available from the current source.","opc-muted"));return;}
 const max=Math.max(1,...rows.map(row=>row.value??0));
 for(const row of rows){
  const line=node("div","","opc-visual-bar-row"),label=node("div","","opc-visual-bar-label");label.append(node("span",row.label),node("strong",row.value===null?"—":row.value.toLocaleString()));
  const track=node("div","","opc-visual-track"),fill=node("div","","opc-visual-fill");if(row.value!==null){fill.style.width=(row.value/max*100)+"%";track.append(fill);}else track.dataset.missing="true";track.setAttribute("aria-hidden","true");line.append(label,track);card.append(line);
 }
}
function distributionDonut(card,rows){
 const total=rows.reduce((sum,row)=>sum+row.value,0);
 if(!total){card.append(node("p",rows.length?"No recorded events in this distribution.":"Distribution unavailable in this response.","opc-muted"));return;}
 const colors=["#087d91","#2563eb","#64748b","#d97706","#7c3aed","#be185d","#15803d","#a16207"];
 const layout=node("div","","opc-donut-layout"),ring=node("div","","opc-donut"),legend=node("div","","opc-donut-legend");
 let offset=0;const stops=[];
 for(const [index,row] of rows.entries()){
  const color=colors[index%colors.length],next=offset+row.value/total*100;
  stops.push(color+" "+offset+"% "+next+"%");offset=next;
  const label=node("div","","opc-donut-label"),swatch=node("span","","opc-donut-swatch");swatch.style.background=color;swatch.setAttribute("aria-hidden","true");
  label.append(swatch,node("span",row.label),node("strong",row.value.toLocaleString()+" · "+(row.value/total*100).toFixed(1)+"%"));legend.append(label);
 }
 ring.style.background="conic-gradient("+stops.join(",")+")";ring.setAttribute("aria-hidden","true");ring.append(node("span",total.toLocaleString()));layout.append(ring,legend);card.append(layout);
}
function renderDirectoryLoader(host){
 renderObservationLoader(host,{action:"directory_metrics",label:"directory metrics",pending:"Loading registry summaries…",failed:"Directory metrics unavailable.",outputClass:"opc-directory-results",count:2},(output,result)=>{
   for(const [key,title,href] of [["schools","Institutions","owner-schools.html"],["accounts","Login accounts","system-users.html"]]){
    const source=result?.[key],card=metricCard(output,title,source?.state==="partial"?"Bounded directory scan; counts are lower bounds.":source?.state==="available"?"Loaded directory records, not enrollment or online presence.":"Directory unavailable.",href);
    if(source?.state==="available"||source?.state==="partial"){
     card.append(node("strong",source.total.toLocaleString()+(source.capped?"+":""),"opc-cloud-value"));distributionDonut(card,(source.groups||[]).filter(row=>Number.isFinite(row.value)&&row.value>=0));
    }
   }
   output.append(node("p","Directory snapshot · "+when(result?.generatedAt),"opc-visual-caption"));
   return ["schools","accounts"].every(key=>result?.[key]?.state==="available")?"ready":"attention";
 });
}
function renderRetentionSummary(host,data){
 const rows=data.sources?.jobs==="available"?retentionOverview(data.jobs):null;
 if(!rows){host.append(node("p","Cleanup outcome receipts unavailable.","opc-muted"));return;}
 for(const row of rows){
  const item=node("div","","opc-item");
  item.append(node("strong",row.label+" · "+row.headline+(row.stale?" · stale receipt":"")));
  if(row.attention)item.append(node("p","Review the latest receipt in job details.","opc-muted"));
  host.append(item);
 }
 host.append(node("p","Latest invocation only. No total backlog or deletion certification.","opc-visual-caption"));
}
function renderJobVisuals(host,data){
 const model=scheduledJobMetrics(data);
 if(!model.available){host.append(node("p","Scheduled job receipts unavailable.","opc-muted"));return;}
 distributionDonut(host,model.states);
  host.append(node("p",model.stale+" stale · "+model.prolonged+" prolonged (may overlap). Latest recorded state, not scheduler availability.","opc-visual-caption"));
  barRows(host,model.outcomes);
  host.append(node("p","Up to ten completed receipts per job; incomplete histories excluded from totals. Returned is not proof of all downstream writes.","opc-visual-caption"));
}
function renderBillingLoader(host,detail=false){
 renderObservationLoader(host,{action:"billing_metrics",label:"operating costs",pending:"Loading reported usage costs…",failed:"Billing data unavailable. Retry or verify the export configuration.",outputClass:"opc-billing-results",count:2},(output,result)=>{
   if(result?.state!=="reported"){output.append(node("p",result?.state==="not_configured"?"Billing export access is not configured.":result?.state==="no_data"?"No reported usage costs in this window.":result?.state==="incomplete"?"Billing query incomplete; no totals shown.":result?.state==="permission_denied"?"Billing export permission denied." :"Operating costs unavailable.","opc-muted"));return "attention";}
   const coverage=readinessObservation("billing",result).state;
   if(!["reported","partial"].includes(coverage)){output.append(node("p","Billing response could not be verified; totals withheld.","opc-muted"));return "attention";}
   const days=Math.round((Date.parse(result.endExclusive)-Date.parse(result.start))/86400000);
   output.append(node("p",result.start+" to "+result.endExclusive+" (exclusive, UTC). Retrieved "+when(result.generatedAt)+". Reported usage costs only; late export data may change. Not an invoice.","opc-visual-caption"));
   const money=(v,c)=>new Intl.NumberFormat(undefined,{style:"currency",currency:c}).format(v);
   for(const row of result.totals||[]){
    const panel=node("section","","opc-cloud-metric");
    panel.append(node("h3","Net reported cost"),node("strong",money(row.net,row.currency),"opc-cloud-value"),node("p","Gross "+money(row.gross,row.currency)+" · Credits "+money(row.credits,row.currency)+" · "+row.days+"/"+days+" days reported","opc-visual-caption"));
    if(detail){
     const rows=(result.series||[]).filter(item=>item.currency===row.currency),byDay=new Map(rows.map(item=>[item.day,item])),max=Math.max(.01,...rows.map(item=>Math.abs(item.net)));
     const table=node("div","","opc-billing-days");
     for(let i=0;i<days;i++){
      const day=new Date(Date.parse(result.start)+i*86400000).toISOString().slice(0,10),item=byDay.get(day),line=node("div","","opc-billing-day"),track=node("div","","opc-billing-track");
      line.append(node("span",day));
      if(item){const bar=node("span","","opc-billing-bar");bar.dataset.direction=item.net<0?"negative":"positive";bar.style.width=Math.abs(item.net)/max*50+"%";track.append(bar);}else track.dataset.missing="true";
      line.append(track,node("strong",item?money(item.net,row.currency):"Not reported"));table.append(line);
     }
     panel.append(table);
    }
    output.append(panel);
   }
   return coverage==="reported"?"ready":"attention";
 });
 const billing=node("a","Open Cloud Billing console");billing.href="https://console.cloud.google.com/billing";billing.target="_blank";billing.rel="noopener noreferrer";
 host.append(billing);
}
function renderVisuals(data){
 const host=$("opc-visuals");host.replaceChildren();if(detailView)return;
 const model=visualMetrics(data),caption=model.available?(model.truncated?"Newest "+model.cap+" indexed events; older periods may be incomplete.":"Recorded diagnostic sample; not all user activity."):"Diagnostic trends unavailable.";
 const trend=metricCard(host,"Recorded activity over time",caption,logsHref());
 if(model.available&&model.series.length){
  const plot=node("div","","opc-visual-plot"),max=Math.max(1,...model.series.map(row=>(row.normal??0)+(row.warning??0)+(row.failure??0)));
  for(const row of model.series){
   const col=node("div","","opc-visual-column"),total=(row.normal??0)+(row.warning??0)+(row.failure??0);
   col.dataset.coverage=row.coverage;const label=when(row.at)+" · "+row.coverage+(row.coverage==="uncovered"?" · no covered data":" · "+total+" events, "+row.failure+" failures, "+row.warning+" warnings");
   col.title=label;col.setAttribute("role","img");col.setAttribute("aria-label",label);
   const stack=node("div","","opc-visual-stack");stack.style.height=(total/max*100)+"%";
   if(row.coverage!=="uncovered")for(const key of ["normal","warning","failure"]){const n=row[key]??0;if(n){const seg=node("span");seg.dataset.level=key;seg.style.flexGrow=String(n);stack.append(seg);}}
   col.append(stack);plot.append(col);
  }
  trend.append(plot,node("p","Normal · Warning · Failure | hatched = incomplete coverage","opc-visual-caption"));
  const axis=node("div","","opc-visual-axis");axis.append(node("span",when(model.series[0].at)),node("span",when(model.series.at(-1).at)));trend.append(axis);
 }else trend.append(node("p","No chart data available.","opc-muted"));
 const actions=metricCard(host,"User actions & clicks","Allowlisted browser observations. Clicks are a subset of actions; session events are not concurrent users.",logsHref());barRows(actions,model.actions);
 const modules=metricCard(host,"Activity by module","Top eight modules by sampled browser events.",logsHref());barRows(modules,model.modules);
 const provenance=metricCard(host,"Browser & backend activity","Recorded browser and server-confirmed events, not network requests.",logsHref());barRows(provenance,model.provenance);
 const latency=metricCard(host,"Backend response time","P95: "+(model.latency===null?"—":model.latency+" ms")+" · "+(model.timed??"—")+" timed server events.",detailHref("opc-backend"));
 if(model.series.some(row=>row.latency!==null&&row.coverage!=="uncovered")){
  const plot=node("div","","opc-visual-plot"),max=Math.max(1,...model.series.map(row=>row.latency??0));
  for(const row of model.series){const col=node("div","","opc-visual-column");col.dataset.coverage=row.latency===null?"uncovered":row.coverage;col.title=when(row.at)+" · "+(row.latency===null?"No timed events":row.latency+" ms P95");col.setAttribute("role","img");col.setAttribute("aria-label",col.title);const bar=node("div","","opc-visual-latency");if(row.latency!==null&&row.coverage!=="uncovered")bar.style.height=Math.max(2,row.latency/max*100)+"%";col.append(bar);plot.append(col);}latency.append(plot,node("p","Hatched = missing or incomplete timed evidence.","opc-visual-caption"));
 }else latency.append(node("p","No timed backend sample.","opc-muted"));
 const failures=metricCard(host,"Backend failures by service","Top five returned services ranked by recorded failures.",detailHref("opc-backend"));barRows(failures,model.backend);
 const presence=metricCard(host,"Recently observed accounts","Distinct accounts with browser diagnostic events in the last 15 minutes, not live sign-ins.",logsHref());
 const recent=data.trends?.activity;
 const observed=data.sources?.trends==="available"&&Number.isFinite(recent?.recentBrowserAccounts15m)?recent.recentBrowserAccounts15m:null;
 presence.append(node("strong",observed===null?"—":observed.toLocaleString()+(recent.recentBrowserWindowCapped?"+":""),"opc-cloud-value"),node("p","Coverage depends on browser reporting and collection limits. Concurrent signed-in users: not connected.","opc-visual-caption"));
 const accounts=metricCard(host,"Observed account activity","Distinct browser-reporting accounts in each available lookback window; windows overlap and are not additive.",logsHref());
 if(model.accountWindows.length){
  for(const row of model.accountWindows){const line=node("div","","opc-visual-bar-label");line.append(node("span",row.hours===.25?"15 minutes":row.hours===1?"1 hour":row.hours===24?"24 hours":row.hours===168?"7 days":"30 days"),node("strong",row.accounts.toLocaleString()+(row.capped?"+":"")));accounts.append(line);}
  if(model.series.some(row=>row.browserAccounts!==null&&row.coverage!=="uncovered")){
   const plot=node("div","","opc-visual-plot"),max=Math.max(1,...model.series.map(row=>row.browserAccounts??0));
   for(const row of model.series){const col=node("div","","opc-visual-column");col.dataset.coverage=row.browserAccounts===null?"uncovered":row.coverage;col.title=when(row.at)+" · "+(row.browserAccounts===null||row.coverage==="uncovered"?"Not covered":row.browserAccounts+" observed accounts ("+row.coverage+")");col.setAttribute("role","img");col.setAttribute("aria-label",col.title);const bar=node("div","","opc-visual-latency");if(row.browserAccounts!==null&&row.coverage!=="uncovered")bar.style.height=(row.browserAccounts/max*100)+"%";col.append(bar);plot.append(col);}
   accounts.append(plot);
  }
  accounts.append(node("p","Capped values are lower bounds; all values exclude unreported activity. Per-bucket accounts may repeat across buckets.","opc-visual-caption"));
 }else accounts.append(node("p","Account-window evidence unavailable.","opc-muted"));
 const authCard=metricCard(host,"Authentication & session events","Recorded authentication-module outcomes and browser session reports; not all login attempts or unique sessions.",logsHref());barRows(authCard,model.authentication);
 const devices=metricCard(host,"Device distribution","Share of recorded browser events, not unique devices.",logsHref());distributionDonut(devices,model.distributions.devices);
 const browsers=metricCard(host,"Browser distribution","Share of recorded browser events, including unknown.",logsHref());distributionDonut(browsers,model.distributions.browsers);
 const os=metricCard(host,"Operating systems","Share of recorded browser events, not unique installations.",logsHref());distributionDonut(os,model.distributions.os);
 const directory=metricCard(host,"Institutions & login accounts","Current directory snapshot; independent of selected time window.",detailHref("opc-directory-metrics"));renderDirectoryLoader(directory);
 const retention=metricCard(host,"Retention & cleanup","Latest recorded outcomes across the three cleanup workers.",detailHref("opc-jobs"));renderRetentionSummary(retention,data);
 const jobs=metricCard(host,"Scheduled job reliability","Latest states and bounded receipt outcomes.",detailHref("opc-jobs"));renderJobVisuals(jobs,data);
 const infra=metricCard(host,"Infrastructure traffic & resources","Read-only Google Cloud project metrics; load on demand.",detailHref("opc-cloud-metrics"));
 renderCloudLoader(infra,false);
 const cost=metricCard(host,"Operating costs","Reported Google Cloud project usage and signed credits. On demand; separate billing export required.",detailHref("opc-billing-metrics"));renderBillingLoader(cost);
}
function renderCloudLoader(host,showCharts=true){
 renderObservationLoader(host,{action:"infrastructure_metrics",label:"infrastructure metrics",pending:"Loading cloud metrics…",failed:"Unable to load cloud metrics. Retry or verify monitoring access.",outputClass:"opc-cloud-results"},(output,result)=>{
   if(!result?.metrics?.length){output.append(node("p",result?.state==="not_configured"?"Cloud Monitoring access is not enabled." :"Cloud metrics unavailable.","opc-muted"));return "attention";}
   const coverage=readinessObservation("infrastructure",result).state;
   if(coverage==="unverified"){output.append(node("p","Cloud response could not be verified; measurements withheld.","opc-muted"));return "attention";}
   output.append(node("p","Project-scoped measurements from reported intervals, ending "+when(result.windowEndAt)+". Retrieved "+when(result.generatedAt)+". Missing intervals are not zeros.","opc-visual-caption"));
   for(const metric of result.metrics){
    const panel=node("section","","opc-cloud-metric"),raw=metric.summaryValue??metric.total,value=raw==null?"—":metric.unit==="bytes"?(raw/1048576).toLocaleString(undefined,{maximumFractionDigits:2})+" MiB":metric.unit==="percent"?raw.toLocaleString(undefined,{maximumFractionDigits:1})+"%":raw.toLocaleString();
    panel.append(node("h3",metric.label),node("strong",value,"opc-cloud-value"),node("p",metric.state.replaceAll("_"," ")+(metric.points?.length?" · "+metric.points.filter(p=>p.value!==null).length+"/"+metric.points.length+" intervals reported":""),"opc-visual-caption"));
    if(metric.statistic==="peak_p95")panel.append(node("p","Peak of interval P95s across revision series · "+when(metric.summaryAt),"opc-visual-caption"));
    if(metric.statistic==="latest_mean")panel.append(node("p","Latest aligned mean across reported bucket series · "+when(metric.summaryAt)+" · daily measured, not live.","opc-visual-caption"));
    if(showCharts&&metric.points?.some(p=>p.value!==null)){
     const plot=node("div","","opc-visual-plot"),max=Math.max(1,...metric.points.map(p=>p.value??0));
     for(const point of metric.points){const col=node("div","","opc-visual-column");col.dataset.coverage=point.value===null?"uncovered":"sampled";col.title=when(point.at)+" · "+(point.value===null?"Not reported":point.value.toLocaleString()+(metric.unit==="bytes"?" bytes":metric.unit==="percent"?"%":""));col.setAttribute("role","img");col.setAttribute("aria-label",col.title);const bar=node("div","","opc-visual-latency");if(point.value!==null)bar.style.height=(point.value/max*100)+"%";col.append(bar);plot.append(col);}panel.append(plot);
    }
    output.append(panel);
   }
   return coverage==="reported"?"ready":"attention";
 });
}
function renderIntegrationReadiness(data){
 const host=$("opc-integrations");host.replaceChildren();
 for(const [key,label,target] of [["infrastructure","Cloud Monitoring","opc-cloud-metrics"],["billing","Billing export","opc-billing-metrics"],["presence","Online presence",""]]){
  const state=data.integrations?.[key];const tile=node("div","","opc-integration");tile.append(node("strong",label),node("span",({configured:"Configured · access not verified",disabled:"Disabled",incomplete:"Configuration incomplete",not_implemented:"Not implemented"})[state]||"Configuration unknown","opc-muted"));
  if(target){const a=node("a","Check data access");a.href=detailHref(target);tile.append(a);const review=node("a",key==="billing"?"Review budget evidence":"Review resource capacity");review.href="platform-governance.html?view="+(key==="billing"?"budget":"capacity");tile.append(review);}else{const a=node("a","Review integration configuration");a.href="platform-governance.html?view=integrations";tile.append(a);}
  host.append(tile);
 }
}
function render(data){
 recordReadiness("overview",data);
 renderIntegrationReadiness(data);
 sourceStates=data.sources||{};viewLinks();renderAttention(data);
 const impact=available("impact")?data.impact:null,trends=available("trends")?data.trends:null,host=$("opc-summary"),fragment=document.createDocumentFragment();
 const services=data.health?.services||[];const healthLabel=$("opc-health-summary");if(healthLabel)healthLabel.textContent=!available("health")?" · Unavailable":!services.length?" · No probe recorded":" · "+services.filter(row=>row.state==="healthy").length+"/"+services.length+" healthy at last recorded probe"+(probeFreshness(data.health,data.generatedAt)==="recent"?"": " · refresh needed");
 for(const [label,value] of [["Active incidents (loaded)",worklist.snapshot.active===null?"Unavailable":String(worklist.snapshot.active)+(worklist.snapshot.incidentCoverage==="partial"?" (partial)":"")],["Observed accounts",impact?.observedAccounts??"Unavailable"],["Failure events",impact?.severityCounts?.failure??"Unavailable"],["Warnings",impact?.severityCounts?.warning??"Unavailable"],["P95 backend latency",!trends?"Unavailable":trends.backendDurationP95Ms==null?"—":trends.backendDurationP95Ms+" ms"]]){const item=node("div","","opc-stat");item.append(node("span",label),node("strong",value));fragment.append(item);}
 host.replaceChildren(fragment);
 $("opc-coverage").textContent="Impact: "+(impact?impact.eventsSampled+"/"+impact.sampleCap+" events; "+(impact.truncated?"truncated":"not capped"):"unavailable")+". Trends: "+(trends?trends.eventsSampled+"/"+trends.sampleCap+" events; "+(trends.truncated?"truncated":"not capped")+". Latency sample: "+trends.backendDurationSample:"unavailable")+". Observed counts only.";
 loadedOverview=data;renderCurrentView(data);
}
function renderCurrentView(data){
 if(!detailView){
  if(!overviewRendered){renderVisuals(data);overviewRendered=true;}
  return;
 }
 if(detailsRendered)return;
 renderDetails(data);detailsRendered=true;
}
function renderDetails(data){
 const cloud=$("opc-cloud-metrics");cloud.replaceChildren(node("h2","Infrastructure metrics"),node("p","Cloud Run traffic and utilization, Firestore operations and reported Cloud Storage size for this project. Not total website traffic or exact billing.","opc-muted"));renderCloudLoader(cloud);const cost=$("opc-billing-metrics");cost.replaceChildren(node("h2","Operating cost details"));renderBillingLoader(cost,true);const directory=$("opc-directory-metrics");directory.replaceChildren(node("h2","Institution & account distribution"));renderDirectoryLoader(directory);const timeline=$("opc-job-timelines");timeline.replaceChildren(node("p","Latest receipts and recent runs are consolidated below. Expand a job’s history for its timeline.","opc-muted"));
 const impact=available("impact")?data.impact:null,trends=available("trends")?data.trends:null;
 incidentRows=available("incidents")&&Array.isArray(data.incidents)?data.incidents:[];incidentTruncated=Boolean(data.incidentsTruncated);
 const patterns=$("opc-patterns"),patternFragment=document.createDocumentFragment(),firstIncidentByFingerprint=new Map();
 for(const incident of incidentRows){const key=incident.diagnosticEvidence?.fingerprint;if(key&&!firstIncidentByFingerprint.has(key))firstIncidentByFingerprint.set(key,incident);}for(const row of [...(impact?.clusters||[])].sort((a,b)=>Number(b.severity==="failure")-Number(a.severity==="failure")||(b.observedAccounts||0)-(a.observedAccounts||0)||(b.observedEvents||0)-(a.observedEvents||0))){const el=node("article","","opc-item"),title=node("strong",row.module+" / "+row.action+" · "+row.severity);title.dataset.severity=row.severity;const actions=node("div","","opc-actions");actions.append(link(row.key));const existing=firstIncidentByFingerprint.get(row.key);if(existing)actions.append(button("Review incident · "+existing.status,()=>history(existing)));else if(available("incidents"))actions.append(button(incidentTruncated?"Check existing incident":"Create or review incident",()=>history(null,row)));const details=node("details","","opc-pattern-details");details.append(node("summary","Diagnostic details"),node("p","Signature "+row.key,"opc-muted"),node("p",when(row.firstAt)+" – "+when(row.lastAt),"opc-muted"));el.append(title,node("p",(row.errorCode||"—")+" · "+row.observedAccounts+" accounts · "+row.observedEvents+" events"),actions,details);patternFragment.append(el);}if(!patternFragment.childElementCount)patternFragment.append(node("p",impact?"No warning or failure patterns in this sample.":"Error patterns unavailable. Refresh to retry.","opc-muted"));
 patterns.replaceChildren(patternFragment);
 renderIncidents();
 const backend=$("opc-backend");backend.replaceChildren();for(const row of trends?.backendServices||[]){const el=node("article","","opc-item");el.append(node("strong",row.service),node("p",row.success+" returned · "+row.failure+" failures · "+row.warning+" warnings · "+row.affectedAccounts+" observed accounts"));backend.append(el);}if(!backend.childElementCount)empty(backend,trends?"No backend outcomes in this sample.":"Backend outcomes unavailable.");
 renderHealth(data.health,data.generatedAt);if(!available("health")){$("opc-probe-time").textContent="Previous probe receipt unavailable.";empty($("opc-health"),"Run a fresh service probe or refresh.");}renderInsights(data);renderJobs(data);renderMonitoring(data.monitoring);
}
function ownershipLabel(value){return value?.state==="assigned"?(value.uid===owner?"Owned by you":"Owner: "+value.uid):value?.state==="invalid"?"Ownership requires review":value?.state==="unassigned"?"Unassigned":"Ownership not available";}
async function changeOwnership(row,action){
 if(!current()||busy)return;
 if(action==="release"){openEvidenceForm(row,"release");return;}
 if(action!=="claim")return;
 await mutate("change_incident_ownership",{incidentId:row.id,revision:row.revision,ownershipAction:action,reason:"Administrator self-assigned incident"});
}
function renderReminderPreference(result){
 const p=result?.preference;
 if(result?.channel!=="in_app_only"||result.automaticDelivery!==false||typeof p?.enabled!=="boolean"||!["recorded","not_configured","invalid"].includes(p.state))throw Error("Reminder preference unavailable.");
 reminderPreference=p;
 $("opc-reminder-status").textContent=p.state==="invalid"?"Preference requires administrator review.":p.enabled?"Opted in to generic manual in-app incident reminders.":"Not opted in. No new reminders will be queued for you.";
 $("opc-reminder-toggle").textContent=p.enabled?"Opt out":"Opt in";
}
async function manageReminderPreference(save=false,decision=null){
 if(!valid()||busy)return;
 if(save&&!Number.isSafeInteger(reminderPreference?.revision))return;
 const enabled=save?!reminderPreference.enabled:null,revision=reminderPreference?.revision;
 if(save&&!decision){openEvidenceForm({revision},"reminder_preference",{enabled});return;}
 if(save&&(decision.revision!==revision||decision.enabled!==enabled))return;
 const reason=enabled?"Enabled own in-app incident reminders":"Disabled own in-app incident reminders";
 const turn=epoch,uid=owner;busy=true;updateButtons();
 try{const result=await call(save?"update_escalation_preference":"escalation_preference",save?{enabled,revision,confirm:true,reason:reason.trim()}:{});if(turn===epoch&&uid===owner&&valid())renderReminderPreference(result);}
 catch{if(turn===epoch&&uid===owner&&valid()){reminderPreference=null;$("opc-reminder-status").textContent="Preference not confirmed. Reload before changing it.";}}
 finally{if(turn===epoch){busy=false;updateButtons();}}
}
async function loadReminderReport(){
 if(!valid()||busy)return;
 const reason="Routine platform operations review";
 const turn=epoch,uid=owner,host=$("opc-reminder-report");busy=true;updateButtons();host.replaceChildren();$("opc-reminder-report-status").textContent="Loading bounded current-revision evidence…";
 try{
  const r=await call("reminder_effectiveness",{reason:reason.trim()});
  if(turn!==epoch||uid!==owner||!valid())return;
  const keys=["active","resolved","unverified","assigned","unassigned","ownershipUnknown","urgentUnassigned"],states=["not_queued","queued","read_marker_recorded","acknowledged","unverified","unavailable","not_applicable"];
  const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=50;
  if(r?.coverage!=="bounded_current_incident_revision_sample"||!count(r.scanned)||!keys.every(k=>count(r.counts?.[k]))||!states.every(k=>count(r.reminders?.[k]))||r.deviceDeliveryVerified!==false||r.viewingVerified!==false||r.historicalDeliveryRateVerified!==false)throw Error("Report evidence invalid.");
  $("opc-reminder-report-status").textContent="Observed "+when(r.observedAt)+" · "+r.scanned+" incidents sampled"+(r.truncated?" · capped":"")+".";
  host.append(node("p","Active: "+r.counts.active+" · Assigned: "+r.counts.assigned+" · Unassigned: "+r.counts.unassigned+" · Unknown ownership: "+r.counts.ownershipUnknown),node("p","Urgent unassigned: "+r.counts.urgentUnassigned+" · Unverified incident records: "+r.counts.unverified));
  for(const k of states)host.append(node("p",k.replaceAll("_"," ")+": "+r.reminders[k],"opc-item"));
  host.append(node("p","Verified inbox items: "+r.verifiedInboxItems+" · Explicit acknowledgements: "+r.explicitAcknowledgements,"opc-muted"),node("p","Current active incident revisions only; not a historical delivery rate, proof of viewing, or staff performance rating.","opc-muted"));
 }catch{if(turn===epoch&&uid===owner&&valid())$("opc-reminder-report-status").textContent="Report unavailable. No delivery or acknowledgement result inferred.";}
 finally{if(turn===epoch){busy=false;updateButtons();}}
}
$("opc-reminder-report-load").addEventListener("click",()=>void loadReminderReport());
async function manageReminderPolicy(save=false,decision=null){
 if(!valid()||busy||save&&!Number.isSafeInteger(reminderPolicy?.revision))return;
 const cooldownMinutes=decision?.cooldownMinutes??Number($("opc-escalation-minutes").value),manualEnabled=decision?.manualEnabled??$("opc-escalation-enabled").checked,revision=reminderPolicy?.revision;
 if(save&&(!Number.isSafeInteger(cooldownMinutes)||cooldownMinutes<30||cooldownMinutes>1440)){status("Use a cooldown of 30–1440 minutes.");return;}
 if(save&&!decision){openEvidenceForm({revision},"reminder_policy",{manualEnabled,cooldownMinutes});return;}
 const reason=decision?.reason??"";
 if(save&&(decision.revision!==revision||reason.trim().length<12||reason.trim().length>300))return;
 const turn=epoch,uid=owner;busy=true;updateButtons();
 try{
  const result=await call(save?"update_escalation_policy":"escalation_policy",save?{manualEnabled,cooldownMinutes,revision,confirm:true,reason:reason.trim()}:{});if(turn!==epoch||uid!==owner||!valid())return;
  const p=result?.policy;
  if(result?.channel!=="in_app_only"||result.automaticDelivery!==false||!["default","recorded","invalid"].includes(p?.state)||typeof p.manualEnabled!=="boolean")throw Error("Policy unavailable.");
  reminderPolicy=p;
  $("opc-escalation-enabled").checked=p.manualEnabled;
  $("opc-escalation-minutes").value=String(p.cooldownMinutes??30);
  $("opc-escalation-policy-status").textContent=p.state==="invalid"?"Policy invalid; manual delivery blocked.":(p.manualEnabled?"Manual reminders permitted":"Manual reminders paused")+" · "+p.cooldownMinutes+" minute cooldown · "+p.state+" revision "+p.revision;
 }catch{if(turn===epoch&&uid===owner&&valid()){reminderPolicy=null;$("opc-escalation-policy-status").textContent="Policy not confirmed. Reload before saving.";}}
 finally{if(turn===epoch){busy=false;updateButtons();}}
}
$("opc-escalation-policy-load").addEventListener("click",()=>void manageReminderPolicy());
$("opc-escalation-policy-save").addEventListener("click",()=>void manageReminderPolicy(true));
function acknowledgeReminder(row){
 if(!current()||busy||row.ownership?.uid!==owner)return;
 openEvidenceForm(row,"acknowledge_reminder");
}
async function queueReminder(row,confirmed=false){
 if(!current()||busy)return;
 if(!confirmed){openEvidenceForm(row,"queue_reminder");return;}
 const reason="Requested generic in-app incident reminder";
 const turn=epoch,uid=owner,hours=windowHours(),reviewId=incidentReviewContinuation("queue_incident_reminder",{incidentId:row.id},historyIncidentId,$("opc-history-dialog").open),followupPage=Number($("opc-followup-page").value)||0;busy=true;updateButtons();showDecisionSaving(reviewId);
 try{
  const result=await call("queue_incident_reminder",{incidentId:row.id,revision:row.revision,confirm:true,reason:reason.trim()});
  if(turn!==epoch||uid!==owner||!valid())return;
  if(result?.channel!=="in_app_only"||result.incidentRevision!==row.revision||!["queued","already_queued"].includes(result.state))throw Error("Reminder receipt unverified.");
  await refreshAfterDecision({turn,uid,hours,reviewId,followupPage,receipt:result.state==="queued"?"Generic in-app reminder queued. Viewing and delivery to a device are not verified.":"Reminder already queued for this revision. No duplicate created."});
 }catch(e){if(turn===epoch&&uid===owner&&valid()){clear();status(e?.code==="functions/failed-precondition"?"Reminder blocked: review owner eligibility, opt-in or current incident revision. Refresh before retrying.":e?.code==="functions/resource-exhausted"?"Reminder rate limited. Refresh after the configured incident cooldown.":"Reminder not confirmed. Refresh and review history before retrying.");}}
 finally{if(turn===epoch){busy=false;updateButtons();}}
}
$("opc-reminder-load").addEventListener("click",()=>void manageReminderPreference());
$("opc-reminder-toggle").addEventListener("click",()=>void manageReminderPreference(true));
function appendIncidentActions(host,row){
 const choices={open:[["acknowledge","Acknowledge"],["investigate","Investigate"],["resolve","Resolve"]],acknowledged:[["investigate","Investigate"],["resolve","Resolve"]],investigating:[["resolve","Resolve"]],resolved:[["reopen","Reopen"]]};
 for(const [action,label] of choices[row.status]||[])host.append(button(label,()=>transition(row,action)));
 if(["open","acknowledged","investigating"].includes(row.status)){if(row.ownership?.state==="unassigned")host.append(button("Claim incident",()=>void changeOwnership(row,"claim")));else if(row.ownership?.state==="assigned"){host.append(button(row.ownership.uid===owner?"Release my ownership":"Release recorded owner",()=>void changeOwnership(row,"release")));if(["critical","high"].includes(row.severity))host.append(button("Queue owner reminder",()=>void queueReminder(row)));}}
}
function renderIncidents(){
 const incidents=$("opc-incidents"),fragment=document.createDocumentFragment();if(!available("incidents")){$("opc-incident-coverage").textContent="Incident records unavailable.";empty(incidents,"Refresh before creating or changing incidents.");return;}const filter=$("opc-incident-filter").value;const rows=incidentRows.filter(row=>filter==="all"||(filter==="active"?row.status!=="resolved":row.status===filter));const rank={critical:0,high:1,medium:2,low:3};rows.sort((a,b)=>(rank[a.severity]??4)-(rank[b.severity]??4)||(b.updatedAt||0)-(a.updatedAt||0));$("opc-incident-coverage").textContent=rows.length+" of "+incidentRows.length+" loaded incidents"+(incidentTruncated?" · newest 50 only":"");
 for(const row of rows){const el=node("article","","opc-item"),actions=node("div","","opc-actions");el.append(node("strong",row.title),node("p",row.severity+" · "+row.status+" · "+ownershipLabel(row.ownership)+" · "+when(row.updatedAt)),node("p",row.description));if(row.diagnosticEvidence){const ev=row.diagnosticEvidence;el.append(node("p","At creation: "+ev.observedAccounts+" observed accounts / "+ev.observedEvents+" events"+(ev.truncated?" · truncated sample":"")));actions.append(link(ev.fingerprint));}
 appendIncidentActions(actions,row);
 actions.append(button("History",()=>history(row)));el.append(actions);fragment.append(el);}
 if(!fragment.childElementCount)fragment.append(node("p","No incidents match this filter.","opc-muted"));
 incidents.replaceChildren(fragment);
}
function syncCurrentRoute(){
 // Do not rewrite incident links or unrecognized route parameters.
 const url=new URL(location.href),keys=[...url.searchParams.keys()];
 if(keys.some(k=>!["view","windowHours"].includes(k))||new Set(keys).size!==keys.length)return;
 const view=url.searchParams.get("view");
 if(view!==null&&view!=="details")return;
 url.searchParams.set("windowHours",String(windowHours()));
 if(detailView)url.searchParams.set("view","details");else url.searchParams.delete("view");
 try{window.history.replaceState(null,"",url.pathname+url.search+url.hash);}catch{/* Normal navigation remains available. */}
 lastViewSearch=location.search;
}
async function refresh({followupPage=0}={}){if(!valid()||busy)return false;const turn=epoch,uid=owner,hours=windowHours();busy=true;clear();updateButtons();status("Loading audited diagnostic sample…","loading");try{const data=await call("overview");if(turn!==epoch||uid!==owner||!valid()||hours!==windowHours())return;$("opc-followup-page").value=String(followupPage);render(data);loadedWindow=hours;ready=true;syncCurrentRoute();$("opc-content").hidden=false;if(detailView&&location.hash){const target=$(location.hash.slice(1));if(target&&$("opc-detail-content").contains(target))focusTarget(target);}const missing=Object.keys(sourceStates).filter(key=>!available(key));status((missing.length?"Partial refresh — unavailable: "+missing.join(", ")+". ":"Updated ")+when(data.generatedAt),missing.length?"attention":"ready");return true;}catch(e){if(turn===epoch){clear();status(e?.code==="functions/permission-denied"?"Platform Administrator access required.":navigator.onLine===false?"Offline. Reconnect and refresh Operations Center.":"Could not load Operations Center. Check connection and retry.",e?.code==="functions/permission-denied"?"error":navigator.onLine===false?"offline":"error");}return false;}finally{if(turn===epoch){busy=false;updateButtons();if(current()&&pendingIncident){const id=pendingIncident;pendingIncident=null;void history({id});}}}}
function showDecisionSaving(reviewId){
 if(reviewId){const feedback=$("opc-history-receipt");feedback.hidden=false;setApplicationState(feedback,"saving","Recording the decision…");}
 if($("opc-evidence-dialog").open)setApplicationState($("opc-evidence-form-status"),"saving","Recording the decision…");
 if($("opc-dialog").open)setApplicationState($("opc-incident-form-status"),"saving","Creating incident…");
}
async function refreshAfterDecision({turn,uid,hours,reviewId,followupPage,receipt}){
 busy=false;const refreshed=await refresh({followupPage});
 if(turn!==epoch||uid!==owner||!valid()||hours!==windowHours())return false;
 if(!refreshed){status(receipt+" Overview refresh failed; reload before any further action.","attention");return false;}
 const overviewStatus=$("opc-status").textContent,overviewState=$("opc-status").dataset.avState==="attention"?"attention":"ready";
 if(reviewId&&current()&&!busy){const opened=await history({id:reviewId},null,receipt+" "+overviewStatus);if(opened&&turn===epoch&&uid===owner&&current()&&hours===windowHours())status(receipt+" "+overviewStatus,overviewState);return true;}
 status(receipt+" "+overviewStatus,overviewState);return true;
}
async function mutate(action,fields){
 if(!current()||busy)return false;
 const turn=epoch,uid=owner,hours=windowHours(),reviewId=incidentReviewContinuation(action,fields,historyIncidentId,$("opc-history-dialog").open),followupPage=Number($("opc-followup-page").value)||0;busy=true;updateButtons();status("Saving…","saving");showDecisionSaving(reviewId);
 try{
  await call(action,fields);
  if(turn!==epoch||uid!==owner||!valid())return false;
  await refreshAfterDecision({turn,uid,hours,reviewId,followupPage,receipt:"Operation confirmed by backend."});
  return true;
 }catch(e){
  if(turn===epoch&&uid===owner&&valid()){
   // A failed response does not establish that a mutation did not commit.
   // Invalidate reviewed revisions and close dialogs before allowing another action.
   clear();
   status(e?.code==="functions/failed-precondition"?"Record or sample changed. Refresh and review the current revision before retrying.":e?.code==="functions/resource-exhausted"?"Probe or request limit reached. Refresh after one minute.":navigator.onLine===false?"Connection lost; operation not confirmed. Reconnect and check the current record before retrying.":"Operation not confirmed. Refresh and check the current record before retrying.",e?.code==="functions/failed-precondition"||e?.code==="functions/resource-exhausted"?"attention":navigator.onLine===false?"offline":"error");
  }
  return false;
 }finally{if(turn===epoch){busy=false;updateButtons();}}
}
function openIncident(row,service=null){if(!current()||busy||!available("incidents"))return;selectedPattern=row||null;selectedService=service||null;$("opc-incident-form").reset();setApplicationState($("opc-incident-form-status"),"ready","");$("opc-title").value=row?(row.module+" "+row.action).slice(0,150):service?("Dependency check: "+service.id.replaceAll("_"," ")).slice(0,150):"";$("opc-description").value=row?"Investigate recurring recorded diagnostic pattern.":service?("Manual probe reported "+service.state+". "+service.note).slice(0,750):"";if(service)$("opc-severity").value=service.state==="unavailable"?"high":"medium";$("opc-evidence").textContent=row?"Server will recheck signature "+row.key+" before saving.":"";$("opc-dialog").showModal();}
async function transition(row,action){
 if(!current()||busy)return;
 if(["resolve","reopen"].includes(action)){openEvidenceForm(row,action);return;}
 if(!["acknowledge","investigate"].includes(action))return;
 await mutate("change_incident",{incidentId:row.id,revision:row.revision,transition:action,note:action==="acknowledge"?"Incident acknowledged":"Investigation started"});
}
function openEvidenceForm(row,action,fields={}){
 if(!current()||busy||$("opc-evidence-dialog").open||!Number.isSafeInteger(row.revision))return;
 const decisions={
  resolve:["Record resolution evidence","Resolution decision and remediation","Record the reported resolution and verification limits.",500],
  release:["Release ownership with handover","Reason for releasing ownership","Release responsibility without assigning another administrator.",300],
  reopen:["Reopen incident","Reopening observation","Reopen the current incident cycle; record why the previous resolution needs review.",500],
  plan:["Plan preventive action","Preventive action","Record a plan against the current resolved incident.",500],
  complete:["Record preventive completion","Completion observation and remaining limitations","Record operator-reported completion, not independent verification or incident resolution.",500],
  monitoring:["Save monitoring policy","Policy change reason","Change scheduled monitoring and automation for the platform.",300],
  reminder_policy:["Save reminder policy","Policy change reason","Change manual in-app reminder policy. Automatic delivery remains disabled.",300],
  reminder_preference:[fields.enabled?"Opt in to reminders":"Opt out of reminders","","Generic in-app reminders for assigned high or critical incidents only. No push or email. Existing inbox items remain.",0],
  acknowledge_reminder:["Acknowledge reminder","","Confirm review of this incident reminder. This does not change the incident lifecycle.",0],
  queue_reminder:["Queue owner reminder","","Queue one generic in-app reminder for the current assigned owner, subject to verified opt-in and cooldown. No school details, push or email.",0]
 };
 if(!Object.hasOwn(decisions,action))return;
 const [title,label,help,max]=decisions[action];
 const policy=action==="monitoring"||action==="reminder_policy",preference=action==="reminder_preference";
 if(!policy&&!preference&&(typeof row.id!=="string"||!row.id))return;
 if(["plan","complete"].includes(action)&&!Number.isSafeInteger(fields.preventionRevision))return;
 reviewedAction={id:row.id,revision:row.revision,action,epoch,uid:owner,fields:{...fields}};
 $("opc-evidence-form").reset();
 $("opc-evidence-heading").textContent=title;
 $("opc-evidence-target").textContent=preference?"Your reminder preference · revision "+row.revision+" · "+(fields.enabled?"Opt in":"Opt out"):policy?(action==="monitoring"?"Monitoring policy":"Manual reminder policy")+" · revision "+row.revision+" · "+(action==="monitoring"?"Hourly checks: "+(fields.automatedChecks?"on":"off")+" · Automatic incidents: "+(fields.automaticIncidents?"on":"off")+" · Daily digest: "+(fields.dailyDigest?"on":"off"):(fields.manualEnabled?"Manual reminders permitted":"Manual reminders paused")+" · "+fields.cooldownMinutes+" minute cooldown"):(typeof row.title==="string"&&row.title.trim()?row.title.trim()+" · ":"")+"Incident "+row.id+" · revision "+row.revision+" · "+row.status+(["plan","complete"].includes(action)?" · prevention revision "+fields.preventionRevision:"");
 $("opc-evidence-consequence").textContent=help;
 $("opc-evidence-note-label").textContent=label;
 $("opc-evidence-note-wrap").hidden=max===0;
 $("opc-evidence-note").disabled=max===0;$("opc-evidence-note").required=max>0;$("opc-evidence-note").maxLength=max||500;
 $("opc-evidence-save").textContent=title;
 for(const [id,show] of [["opc-resolution-fields",action==="resolve"],["opc-handover-fields",action==="release"]]){$(id).hidden=!show;$(id).disabled=!show;}
 setApplicationState($("opc-evidence-form-status"),"ready","");
 updateButtons();$("opc-evidence-dialog").showModal();$(max?"opc-evidence-note":"opc-evidence-cancel").focus();
}
$("opc-evidence-cancel").addEventListener("click",()=>{if(!busy)$("opc-evidence-dialog").close();});
$("opc-evidence-dialog").addEventListener("cancel",e=>{if(busy)e.preventDefault();});
$("opc-evidence-dialog").addEventListener("close",()=>{if(!$("opc-evidence-dialog").open){reviewedAction=null;$("opc-evidence-form").reset();}});
$("opc-evidence-form").addEventListener("submit",async e=>{
 e.preventDefault();const row=reviewedAction;if(!row||!current()||busy||row.epoch!==epoch||row.uid!==owner)return;
 const note=$("opc-evidence-note").value.trim();
 if(row.action==="reminder_preference"){
  if(reminderPreference?.revision!==row.revision||row.fields.enabled!==!reminderPreference.enabled){$("opc-evidence-form-status").textContent="Preference changed. Cancel and reload before continuing.";return;}
  $("opc-evidence-dialog").close();reviewedAction=null;await manageReminderPreference(true,{revision:row.revision,enabled:row.fields.enabled});return;
 }
 if(row.action==="acknowledge_reminder"){await mutate("acknowledge_incident_reminder",{incidentId:row.id,revision:row.revision,confirm:true});return;}
 if(row.action==="queue_reminder"){$("opc-evidence-dialog").close();reviewedAction=null;await queueReminder({id:row.id,revision:row.revision},true);return;}
 if(note.length<12||note.length>(["release","monitoring","reminder_policy"].includes(row.action)?300:500)){setApplicationState($("opc-evidence-form-status"),"attention","Provide a complete decision or reason.");$("opc-evidence-note").focus();return;}
 if(row.action==="resolve"){
  const causeState=$("opc-cause-state").value,causeNote=$("opc-cause-note").value.trim(),verification=$("opc-verification-method").value,verificationNote=$("opc-verification-note").value.trim();
  if(causeState!=="unknown"&&causeNote.length<12){setApplicationState($("opc-evidence-form-status"),"attention","Describe the reported cause (at least 12 characters), or choose Unknown.");$("opc-cause-note").focus();return;}
  if(verificationNote.length<12){setApplicationState($("opc-evidence-form-status"),"attention","Describe the observed check or verification limitation (at least 12 characters).");$("opc-verification-note").focus();return;}
  await mutate("change_incident",{incidentId:row.id,revision:row.revision,transition:"resolve",note,resolutionReview:{causeState,causeNote,verification,verificationNote}});
 }else if(row.action==="release"){
  const nextAction=$("opc-handover-next").value.trim();if(nextAction.length<12){setApplicationState($("opc-evidence-form-status"),"attention","Record the next action for the incoming owner.");$("opc-handover-next").focus();return;}
  await mutate("change_incident_ownership",{incidentId:row.id,revision:row.revision,ownershipAction:"release",reason:note,nextAction});
 }else if(row.action==="reopen"){
  await mutate("change_incident",{incidentId:row.id,revision:row.revision,transition:"reopen",note});
 }else if(["plan","complete"].includes(row.action)){
  await mutate("change_preventive_action",{incidentId:row.id,revision:row.revision,preventionRevision:row.fields.preventionRevision,preventionAction:row.action,note,confirm:true});
 }else if(row.action==="monitoring"){
  if(policyRevision!==row.revision){$("opc-evidence-form-status").textContent="Policy changed. Cancel and refresh before reviewing again.";return;}
  await mutate("update_monitoring",{reason:note,revision:row.revision,...row.fields});
 }else if(row.action==="reminder_policy"){
  if(reminderPolicy?.revision!==row.revision){$("opc-evidence-form-status").textContent="Policy changed. Cancel and reload before reviewing again.";return;}
  $("opc-evidence-dialog").close();reviewedAction=null;
  await manageReminderPolicy(true,{...row.fields,revision:row.revision,reason:note});
 }
});
function changePrevention(row,p,action){
 if(!Number.isSafeInteger(p?.revision)||!["plan","complete"].includes(action))return;
 openEvidenceForm(row,action,{preventionRevision:p.revision});
}
function appendContinuityEvidence(host,result){
 const resolution=result.resolutionReview,handover=result.handoverReview;
 if(resolution?.state==="recorded")host.append(node("h3","Recorded resolution evidence"),node("p","Reported cause: "+resolution.causeState+(resolution.causeNote?" · "+resolution.causeNote:"")),node("p","Verification method: "+resolution.verification.replaceAll("_"," ")+" · "+resolution.verificationNote),node("p","Operator-reported at "+when(resolution.at)+". No independent confirmation of root cause or recovery.","opc-muted"));
 else if(resolution?.state&&resolution.state!=="not_applicable")host.append(node("p","Structured resolution evidence: "+resolution.state.replaceAll("_"," ")+".","opc-muted"));
 if(handover?.state==="recorded")host.append(node("h3","Latest handover in current cycle"),node("p",handover.nextAction),node("p","Recorded "+when(handover.at)+" · no automatic transfer or assignment.","opc-muted"));
 else if(handover?.state==="unverified")host.append(node("p","Handover evidence requires review.","opc-muted"));
}
async function history(row,pattern=null,receipt=""){
 if(!current()||busy)return;
 const turn=epoch,uid=owner,hours=windowHours();busy=true;updateButtons();status("Loading exact incident history…","loading");
 try{
  const result=await call("incident_history",pattern?{fingerprint:pattern.key}:{incidentId:row.id});
  if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid||windowHours()!==hours||!current())return;
  const expectedId=pattern?"pattern_"+pattern.key:row.id;
  if(result?.incidentId!==expectedId||(result.incident?result.incident.id!==expectedId:!pattern))throw Error("Exact incident response mismatch.");
  const host=$("opc-history");host.replaceChildren();historyIncidentId=null;
  setApplicationState($("opc-history-receipt"),"saved",receipt);$("opc-history-receipt").hidden=!receipt;
  if(!result.incident){
   host.append(node("p","No incident exists for this exact diagnostic signature.","opc-muted"));
   if(pattern&&available("incidents"))host.append(button("Create incident",()=>{$("opc-history-dialog").close();openIncident(pattern);}));
  }else{
   const latest=result.incident,actions=node("div","","opc-actions");
   host.append(node("h3",latest.title),node("p",latest.severity+" · "+latest.status+" · revision "+latest.revision+" · "+ownershipLabel(latest.ownership)+" · "+when(latest.updatedAt)),node("p",latest.description));
   appendIncidentActions(actions,latest);
   host.append(node("h3","Available actions"),actions);
   appendContinuityEvidence(host,result);
   const p=result.prevention;
   if(p){host.append(node("h3","Preventive follow-up"),node("p",p.state.replaceAll("_"," ")));
    if(["pending","completed"].includes(p.state))host.append(node("p",p.action),node("p","Planned "+when(p.plannedAt)+(p.state==="completed"?" · Completion recorded "+when(p.completedAt)+" · "+p.completionNote:""),"opc-muted"));
    if(p.state==="pending")actions.append(button("Record preventive completion",()=>void changePrevention(latest,p,"complete")));
    else if(latest.status==="resolved"&&["not_recorded","completed"].includes(p.state))actions.append(button("Plan preventive action",()=>void changePrevention(latest,p,"plan")));
   }
   const reminder=result.reminder;
   if(reminder){
    const labels={not_applicable:"Not applicable to current owner/revision",not_queued:"No reminder recorded for this revision",queued:"Inbox item recorded",read_marker_recorded:"Inbox read marker recorded",acknowledged:"Assigned owner acknowledged",unavailable:"Evidence unavailable",unverified:"Evidence requires review"};
    host.append(node("h3","Current revision reminder"),node("p",labels[reminder.state]||"Evidence unavailable"),node("p","Queued "+when(reminder.queuedAt)+" · Read marker "+when(reminder.readMarkerAt)+" · Explicit acknowledgement "+when(reminder.acknowledgedAt),"opc-muted"),node("p","Read markers may be set in bulk. They do not verify viewing; acknowledgement is separate from incident resolution or device delivery.","opc-muted"));
    if(reminder.canAcknowledge===true&&latest.ownership?.uid===owner)actions.append(button("Acknowledge reminder",()=>void acknowledgeReminder(latest)));
   }
   if(latest.diagnosticEvidence)actions.append(link(latest.diagnosticEvidence.fingerprint));
   host.append(node("h3","Recorded transitions"),node("p",result.historyTruncated?"Newest 30 transitions; older history retained.":"Up to 30 recorded transitions.","opc-muted"));
   for(const item of result.history||[])host.append(node("p",when(item.at)+" · "+item.transition+" · "+(item.from?item.from+" → ":"")+item.to+(Object.hasOwn(item,"assignmentFrom")?" · owner "+(item.assignmentFrom||"unassigned")+" → "+(item.assignmentTo||"unassigned"):"")+" · "+item.note+(item.resolutionReview?.state==="recorded"?" · Cause "+item.resolutionReview.causeState+": "+item.resolutionReview.causeNote+" · "+item.resolutionReview.verification+": "+item.resolutionReview.verificationNote:"")+(item.handoverReview?.state==="recorded"?" · Next action: "+item.handoverReview.nextAction:""),"opc-item"));
   if(!result.history?.length)host.append(node("p","No transition history observed.","opc-muted"));
  }
  $("opc-history-dialog").showModal();historyIncidentId=result.incident?.id||null;$("opc-history-heading").focus();status("Exact incident history loaded.","ready");return true;
 }catch{if(turn===epoch&&uid===owner&&valid()){historyIncidentId=null;$("opc-history").replaceChildren();$("opc-history-receipt").hidden=true;$("opc-history-receipt").textContent="";status((receipt?receipt+" ":"")+"Exact incident or history unavailable. Refresh and retry.","error");}}
 finally{if(turn===epoch){busy=false;updateButtons();}}
}
for(const id of ["opc-action-filter","opc-owner-filter"])$(id).addEventListener("change",()=>{if(!valid())return;savePreferences();$("opc-followup-page").value="0";renderWorklist();});
$("opc-reset-preferences").addEventListener("click",()=>{if(!valid()||busy)return;const old=windowHours();applyPreferences(null);savePreferences();$("opc-followup-page").value="0";if(old!==windowHours())void refresh();else renderWorklist();});

$("opc-followup-prev").addEventListener("click",()=>{$("opc-followup-page").value=String(Math.max(0,Number($("opc-followup-page").value)-1));renderWorklist();});
$("opc-followup-next").addEventListener("click",()=>{$("opc-followup-page").value=String(Number($("opc-followup-page").value)+1);renderWorklist();});
$("opc-report-copy").addEventListener("click",async()=>{if(!current()||busy||!worklist)return;const turn=epoch,uid=owner,report=combinedReport();if(!report)return;try{await navigator.clipboard.writeText(report);if(turn===epoch&&uid===owner)status("Aggregate operational snapshot copied.","ready");}catch{if(turn===epoch&&uid===owner){$("opc-executive-report").focus();$("opc-executive-report").select();status("Clipboard unavailable. Copy the selected report manually.");}}});
// Normal links continue to work when not admitted or when the URL changes scope.
$("opc-content").addEventListener("click",event=>{
 if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
 const a=event.target?.closest?.("a[href]");if(!a||a.target||a.hasAttribute("download"))return;
 const route=operationsLocalRoute(a.href,location.href,windowHours());
 if(!route)return;
 if(busy){event.preventDefault();return;}
 if(switchLocalView(route))event.preventDefault();
});
window.addEventListener("popstate",()=>{
 const route=operationsLocalRoute(location.href,location.href,windowHours());
 if(!switchLocalView(route,false)&&location.search!==lastViewSearch)location.reload();
});
$("opc-access").addEventListener("submit",e=>{e.preventDefault();void refresh();});
$("opc-window").addEventListener("change",()=>{if(valid()){savePreferences();void refresh();}});
$("opc-policy-save").addEventListener("click",()=>{const enabled=$("opc-checks").checked;openEvidenceForm({revision:policyRevision},"monitoring",{automatedChecks:enabled,automaticIncidents:enabled&&$("opc-auto").checked,dailyDigest:enabled&&$("opc-digest").checked});});
$("opc-checks").addEventListener("change",()=>{if(!$("opc-checks").checked){$("opc-auto").checked=false;$("opc-digest").checked=false;}});
$("opc-incident-filter").addEventListener("change",()=>{if(detailView&&current())renderIncidents();});
$("opc-new").addEventListener("click",()=>openIncident(null));
$("opc-probe").addEventListener("click",()=>void mutate("run_probes",{}));
$("opc-close").addEventListener("click",()=>{if(!busy)$("opc-dialog").close();});
$("opc-dialog").addEventListener("cancel",event=>{if(busy)event.preventDefault();});
$("opc-history-close").addEventListener("click",()=>{if(!busy)$("opc-history-dialog").close();});
$("opc-history-dialog").addEventListener("cancel",event=>{if(busy)event.preventDefault();});
$("opc-history-dialog").addEventListener("close",()=>{if(!$("opc-history-dialog").open){historyIncidentId=null;$("opc-history").replaceChildren();$("opc-history-receipt").textContent="";$("opc-history-receipt").hidden=true;}});
$("opc-incident-form").addEventListener("submit",async e=>{e.preventDefault();if(!current())return;const fields={title:$("opc-title").value,description:$("opc-description").value,severity:$("opc-severity").value,...(selectedPattern?{fingerprint:selectedPattern.key}:{}),...(selectedService?{serviceId:selectedService.id}:{})};if(await mutate("create_incident",fields)&&$("opc-dialog").open)$("opc-dialog").close();});
$("opc-acceptance").addEventListener("click",async()=>{
 if(!valid()||busy)return;const turn=epoch,uid=owner;busy=true;updateButtons();$("opc-acceptance-result").textContent="Checking authenticated callable and audit write…";
 try{const result=await call("acceptance_check");if(turn!==epoch||uid!==owner||!valid())return;
 recordReadiness("backend",result);
 $("opc-acceptance-result").textContent=acceptanceReceiptValid(result)?"Backend contract and audit confirmed at "+when(result.observedAt)+" · "+result.authoritySource.replaceAll("_"," ")+". This is not full production acceptance.":"Expected backend contract not confirmed. Check deployed backend version.";
 }catch{if(turn===epoch&&uid===owner&&valid()){recordReadiness("backend",null);$("opc-acceptance-result").textContent="Authenticated backend check failed or unavailable. No acceptance confirmed.";}}
 finally{if(turn===epoch){busy=false;updateButtons();}}
});
function reconcileWorkspace(){
 if(!valid()){
  ++epoch;busy=false;admittedOwner="";clear();applyPreferences(null);
  $("opc-acceptance-result").textContent="Authenticated backend check not run.";
  status(owner?"Waiting for verified platform workspace access…":"Sign in with a verified Platform Administrator account.",owner?"loading":"attention");updateButtons();return;
 }
 if(admittedOwner===owner)return;
 ++epoch;busy=false;admittedOwner=owner;clear();restorePreferences();updateButtons();void refresh();
}
document.addEventListener("adminerva:role-ready",reconcileWorkspace);
onAuthStateChanged(auth,user=>{++epoch;busy=false;admittedOwner="";owner=user?.emailVerified?user.uid:"";clear();applyPreferences(null);$("opc-acceptance-result").textContent="Authenticated backend check not run.";reconcileWorkspace();});
