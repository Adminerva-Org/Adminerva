import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations"),$=id=>document.getElementById(id);
let epoch=0,busy=false,owner="",ready=false,selectedPattern=null,loadedWindow=24,policyRevision=null,incidentRows=[],incidentTruncated=false,selectedService=null,sourceStates={};
const node=(tag,value="",cls="")=>{const el=document.createElement(tag);el.textContent=String(value);el.className=cls;return el;};
const when=t=>Number.isFinite(t)&&t>0?new Date(t).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not recorded";
const status=value=>{$("opc-status").textContent=value;};
const routinePurpose="Routine platform operations review";
const windowHours=()=>Number($("opc-window").value);
const valid=()=>owner&&auth.currentUser?.uid===owner;
const current=()=>ready&&valid()&&windowHours()===loadedWindow;
const available=name=>sourceStates[name]!=="unavailable";
const link=key=>{const a=node("a","Related logs");a.href="platform-logs.html?"+new URLSearchParams({fingerprint:key,windowHours:String(windowHours())}).toString();return a;};
function button(text,fn){const b=node("button",text);b.type="button";b.addEventListener("click",fn);return b;}
function empty(host,text){host.replaceChildren(node("p",text,"opc-muted"));}
function clear(){ready=false;sourceStates={};selectedPattern=null;selectedService=null;incidentRows=[];incidentTruncated=false;policyRevision=null;$("opc-content").hidden=true;$("opc-summary").replaceChildren();for(const id of ["opc-patterns","opc-incidents","opc-backend","opc-health","opc-history","opc-insights","opc-jobs","opc-monitoring"])$(id).replaceChildren();for(const id of ["opc-dialog","opc-history-dialog"])if($(id).open)$(id).close();$("opc-incident-form").reset();}
function updateButtons(){$("opc-window").disabled=busy||!owner;$("opc-refresh").disabled=busy||!owner;$("opc-new").disabled=busy||!current()||!available("incidents");$("opc-probe").disabled=busy||!current();$("opc-save").disabled=busy||!current()||!available("incidents");$("opc-policy-save").disabled=busy||!current()||policyRevision===null;for(const id of ["opc-checks","opc-auto","opc-digest"])$(id).disabled=busy||!current()||policyRevision===null;}
async function call(action,fields={}){return (await api({action,reason:routinePurpose,windowHours:windowHours(),...fields})).data;}
function renderHealth(health){const host=$("opc-health");host.replaceChildren();$("opc-probe-time").textContent=health?"Last probe: "+when(health.at):"No probe recorded.";for(const row of health?.services||[]){const el=node("article","","opc-item");const labels={firestore:"Firestore",firebase_auth:"Firebase Authentication",github_status:"GitHub",google_cloud_status:"Google Cloud",cloudflare_status:"Cloudflare",judge0_execution:"Judge0 Java execution",fcm_delivery:"Push delivery",cloud_billing:"Cloud billing / quota"};const title=node("strong",(labels[row.id]||row.id)+" · "+row.state);title.dataset.severity=row.state;el.append(title,node("p",(row.latencyMs==null?"—":row.latencyMs+" ms")+" · "+row.note));if(["unavailable","degraded"].includes(row.state))el.append(button("Record incident",()=>openIncident(null,row)));host.append(el);}if(!host.childElementCount)empty(host,"Run a manual service check.");}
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
 if(row.status==="unavailable"||row.status==="not_observed"){
   el.append(node("strong",row.name+" · "+(row.status==="unavailable"?"receipt unavailable":"not observed")),node("p","No execution verdict. Expected interval "+row.expectedIntervalMinutes+" min."));jobs.append(el);continue;
 }
 el.append(node("strong",row.name+" · "+row.status),node("p","Started "+when(row.startedAt)+" · finished "+when(row.finishedAt)+" · "+(row.durationMs==null?"—":row.durationMs+" ms")+(row.stale?" · stale receipt":"")+(row.prolonged?" · prolonged run":"")+" · "+(row.consecutiveFailures||0)+" consecutive observed failures"));if(row.history?.length){const details=node("details");details.append(node("summary","Recent runs"));for(const run of row.history)details.append(node("p",when(run.finishedAt)+" · "+run.status+" · "+run.durationMs+" ms"));el.append(details);}jobs.append(el);}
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
 if(title==="Latest scan"){const deploy=report.deployments;add("Deployment evidence",deploy?.state==="observed"?"Successful mainline GitHub workflow records; completion is an approximate boundary.":"Deployment evidence unavailable.");for(const row of report.deploymentLeads||[]){const el=node("article","","opc-item"),a=node("a",row.kind+" · "+row.sha.slice(0,12));a.href="https://github.com/Adminerva-Org/Adminerva/actions/runs/"+encodeURIComponent(row.runId);a.target="_blank";a.rel="noopener noreferrer";el.append(a,node("p",when(row.completedAt)+" · "+row.state+" · "+row.beforeSample+" before / "+row.afterSample+" after"+(row.beforeRate==null?"":" · "+(row.beforeRate*100).toFixed(1)+"% → "+(row.afterRate*100).toFixed(1)+"%")));host.append(el);}}
 for(const row of report.jobs||[])if(row.status==="failed"||row.status==="unavailable"||row.stale||row.prolonged)add("Job attention",row.name+" · "+row.status+(row.consecutiveFailures==null?"":" · "+row.consecutiveFailures+" consecutive observed failures"));
 }
}
function render(data){
 sourceStates=data.sources||{};
 const impact=data.impact,trends=data.trends,host=$("opc-summary");host.replaceChildren();
 for(const [label,value] of [["Observed accounts",impact?.observedAccounts??"Unavailable"],["Failure events",impact?.severityCounts?.failure??"Unavailable"],["Warnings",impact?.severityCounts?.warning??"Unavailable"],["P95 backend latency",!trends?"Unavailable":trends.backendDurationP95Ms==null?"—":trends.backendDurationP95Ms+" ms"]]){const item=node("div","","opc-stat");item.append(node("span",label),node("strong",value));host.append(item);}
 $("opc-coverage").textContent="Impact: "+(impact?impact.eventsSampled+"/"+impact.sampleCap+" events; "+(impact.truncated?"truncated":"not capped"):"unavailable")+". Trends: "+(trends?trends.eventsSampled+"/"+trends.sampleCap+" events; "+(trends.truncated?"truncated":"not capped")+". Latency sample: "+trends.backendDurationSample:"unavailable")+". Observed counts only.";
 const patterns=$("opc-patterns");patterns.replaceChildren();for(const row of impact?.clusters||[]){const el=node("article","","opc-item"),title=node("strong",row.module+" / "+row.action+" · "+row.severity);title.dataset.severity=row.severity;const actions=node("div","","opc-actions");actions.append(link(row.key));const existing=(data.incidents||[]).find(incident=>incident.diagnosticEvidence?.fingerprint===row.key);if(existing)actions.append(node("span","Incident: "+existing.status,"opc-muted"));else if(available("incidents"))actions.append(button("Create incident",()=>openIncident(row)));el.append(title,node("p",(row.errorCode||"—")+" · "+row.observedAccounts+" accounts · "+row.observedEvents+" events"),node("p","Signature "+row.key,"opc-muted"),node("p",when(row.firstAt)+" – "+when(row.lastAt),"opc-muted"),actions);patterns.append(el);}if(!patterns.childElementCount)empty(patterns,impact?"No warning or failure patterns in this sample.":"Error patterns unavailable. Refresh to retry.");
 incidentRows=data.incidents||[];incidentTruncated=Boolean(data.incidentsTruncated);renderIncidents();
 const backend=$("opc-backend");backend.replaceChildren();for(const row of trends?.backendServices||[]){const el=node("article","","opc-item");el.append(node("strong",row.service),node("p",row.success+" returned · "+row.failure+" failures · "+row.warning+" warnings · "+row.affectedAccounts+" observed accounts"));backend.append(el);}if(!backend.childElementCount)empty(backend,trends?"No backend outcomes in this sample.":"Backend outcomes unavailable.");
 renderHealth(data.health);if(!available("health")){$("opc-probe-time").textContent="Previous probe receipt unavailable.";empty($("opc-health"),"Run a fresh service probe or refresh.");}renderInsights(data);renderJobs(data);renderMonitoring(data.monitoring);
}
function renderIncidents(){
 const incidents=$("opc-incidents");incidents.replaceChildren();if(!available("incidents")){$("opc-incident-coverage").textContent="Incident records unavailable.";empty(incidents,"Refresh before creating or changing incidents.");return;}const filter=$("opc-incident-filter").value;const rows=incidentRows.filter(row=>filter==="all"||(filter==="active"?row.status!=="resolved":row.status===filter));const rank={critical:0,high:1,medium:2,low:3};rows.sort((a,b)=>(rank[a.severity]??4)-(rank[b.severity]??4)||(b.updatedAt||0)-(a.updatedAt||0));$("opc-incident-coverage").textContent=rows.length+" of "+incidentRows.length+" loaded incidents"+(incidentTruncated?" · newest 50 only":"");
 for(const row of rows){const el=node("article","","opc-item"),actions=node("div","","opc-actions");el.append(node("strong",row.title),node("p",row.severity+" · "+row.status+" · "+when(row.updatedAt)),node("p",row.description));if(row.diagnosticEvidence){const ev=row.diagnosticEvidence;el.append(node("p","At creation: "+ev.observedAccounts+" observed accounts / "+ev.observedEvents+" events"+(ev.truncated?" · truncated sample":"")));actions.append(link(ev.fingerprint));}
 for(const [action,label,target] of [["acknowledge","Acknowledge","acknowledged"],["investigate","Investigate","investigating"],["resolve","Resolve","resolved"],["reopen","Reopen","open"]])if(row.status==="resolved"?action==="reopen":action!=="reopen"&&row.status!==target)actions.append(button(label,()=>transition(row,action)));
 actions.append(button("History",()=>history(row)));el.append(actions);incidents.append(el);}
 if(!incidents.childElementCount)empty(incidents,"No incidents match this filter.");
}
async function refresh(){if(!valid()||busy)return;const turn=epoch,uid=owner,hours=windowHours();busy=true;clear();updateButtons();status("Loading audited diagnostic sample…");try{const data=await call("overview");if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid||hours!==windowHours())return;render(data);loadedWindow=hours;ready=true;$("opc-content").hidden=false;const missing=Object.keys(sourceStates).filter(key=>!available(key));status((missing.length?"Partial refresh — unavailable: "+missing.join(", ")+". ":"Updated ")+when(data.generatedAt));}catch(e){if(turn===epoch)status(e?.code==="functions/permission-denied"?"Platform Administrator access required.":"Could not load Operations Center. Check connection and retry.");}finally{if(turn===epoch){busy=false;updateButtons();}}}
async function mutate(action,fields){if(!current()||busy)return false;const turn=epoch,uid=owner;busy=true;updateButtons();status("Saving…");try{await call(action,fields);if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid)return false;busy=false;await refresh();return true;}catch(e){if(turn===epoch)status(e?.code==="functions/failed-precondition"?"Record or sample changed; refresh and retry.":e?.code==="functions/resource-exhausted"?"Probe limit reached. Retry after one minute.":"Operation not confirmed. Refresh before retrying.");return false;}finally{if(turn===epoch){busy=false;updateButtons();}}}
function openIncident(row,service=null){if(!current()||busy||!available("incidents"))return;selectedPattern=row||null;selectedService=service||null;$("opc-incident-form").reset();$("opc-title").value=row?(row.module+" "+row.action).slice(0,150):service?("Dependency check: "+service.id.replaceAll("_"," ")).slice(0,150):"";$("opc-description").value=row?"Investigate recurring recorded diagnostic pattern.":service?("Manual probe reported "+service.state+". "+service.note).slice(0,750):"";if(service)$("opc-severity").value=service.state==="unavailable"?"high":"medium";$("opc-evidence").textContent=row?"Server will recheck signature "+row.key+" before saving.":"";$("opc-dialog").showModal();}
async function transition(row,action){if(!current()||busy)return;const routine=["acknowledge","investigate"].includes(action),note=routine?(action==="acknowledge"?"Incident acknowledged":"Investigation started"):prompt("Incident "+action+" note (12–500 characters; no personal data)");if(!note||note.trim().length<12||note.trim().length>500){status("A resolution or reopening note is required.");return;}await mutate("change_incident",{incidentId:row.id,revision:row.revision,transition:action,note:note.trim()});}
async function history(row){if(!current()||busy)return;const turn=epoch,uid=owner,hours=windowHours();busy=true;updateButtons();try{const result=await call("incident_history",{incidentId:row.id});if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid||windowHours()!==hours)return;const host=$("opc-history");host.replaceChildren();for(const item of result.history||[])host.append(node("p",when(item.at)+" · "+item.transition+" · "+item.note,"opc-item"));if(!host.childElementCount)empty(host,"No history available.");$("opc-history-dialog").showModal();}catch{if(turn===epoch)status("History unavailable.");}finally{if(turn===epoch){busy=false;updateButtons();}}}
$("opc-access").addEventListener("submit",e=>{e.preventDefault();void refresh();});
$("opc-window").addEventListener("change",()=>{if(valid())void refresh();});
$("opc-policy-save").addEventListener("click",()=>{const enabled=$("opc-checks").checked;const policyReason=prompt("Explain the monitoring policy change (12–300 characters). This changes scheduled collection and automation.");if(!policyReason||policyReason.trim().length<12||policyReason.trim().length>300)return;void mutate("update_monitoring",{reason:policyReason.trim(),revision:policyRevision,automatedChecks:enabled,automaticIncidents:enabled&&$("opc-auto").checked,dailyDigest:enabled&&$("opc-digest").checked});});
$("opc-checks").addEventListener("change",()=>{if(!$("opc-checks").checked){$("opc-auto").checked=false;$("opc-digest").checked=false;}});
$("opc-incident-filter").addEventListener("change",renderIncidents);
$("opc-new").addEventListener("click",()=>openIncident(null));
$("opc-probe").addEventListener("click",()=>void mutate("run_probes",{}));
$("opc-close").addEventListener("click",()=>{if(!busy)$("opc-dialog").close();});
$("opc-history-close").addEventListener("click",()=>$("opc-history-dialog").close());
$("opc-incident-form").addEventListener("submit",async e=>{e.preventDefault();if(!current())return;const fields={title:$("opc-title").value,description:$("opc-description").value,severity:$("opc-severity").value,...(selectedPattern?{fingerprint:selectedPattern.key}:{}),...(selectedService?{serviceId:selectedService.id}:{})};if(await mutate("create_incident",fields)&&$("opc-dialog").open)$("opc-dialog").close();});
onAuthStateChanged(auth,user=>{++epoch;busy=false;owner=user?.emailVerified?user.uid:"";clear();status(owner?"Loading platform diagnostics…":"Sign in with a verified Platform Administrator account.");updateButtons();if(owner)void refresh();});
