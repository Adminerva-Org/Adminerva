import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const api=httpsCallable(getFunctions(app,"asia-southeast1"),"platformOperations"),$=id=>document.getElementById(id);
let epoch=0,busy=false,owner="",ready=false,selectedPattern=null,loadedReason="",loadedWindow=24;
const node=(tag,value="",cls="")=>{const el=document.createElement(tag);el.textContent=String(value);el.className=cls;return el;};
const when=t=>Number.isFinite(t)&&t>0?new Date(t).toLocaleString("en-PH",{timeZone:"Asia/Manila"})+" PHT":"Not recorded";
const status=value=>{$("opc-status").textContent=value;};
const reason=()=>$("opc-reason").value.trim();
const windowHours=()=>Number($("opc-window").value);
const valid=()=>owner&&auth.currentUser?.uid===owner&&reason().length>=12&&reason().length<=300;
const current=()=>ready&&valid()&&reason()===loadedReason&&windowHours()===loadedWindow;
const link=key=>{const a=node("a","Related logs");a.href="platform-logs.html?fingerprint="+encodeURIComponent(key);return a;};
function button(text,fn){const b=node("button",text);b.type="button";b.addEventListener("click",fn);return b;}
function empty(host,text){host.replaceChildren(node("p",text,"opc-muted"));}
function clear(){ready=false;selectedPattern=null;$("opc-content").hidden=true;$("opc-summary").replaceChildren();for(const id of ["opc-patterns","opc-incidents","opc-backend","opc-health","opc-history","opc-insights","opc-jobs"])$(id).replaceChildren();for(const id of ["opc-dialog","opc-history-dialog"])if($(id).open)$(id).close();$("opc-incident-form").reset();}
function updateButtons(){$("opc-refresh").disabled=busy||!owner;$("opc-new").disabled=busy||!current();$("opc-probe").disabled=busy||!current();$("opc-save").disabled=busy||!current();}
async function call(action,fields={}){return (await api({action,reason:reason(),windowHours:windowHours(),...fields})).data;}
function renderHealth(health){const host=$("opc-health");host.replaceChildren();$("opc-probe-time").textContent=health?"Last probe: "+when(health.at):"No probe recorded.";for(const row of health?.services||[]){const el=node("article","","opc-item");const title=node("strong",row.id+" · "+row.state);title.dataset.severity=row.state;el.append(title,node("p",(row.latencyMs==null?"—":row.latencyMs+" ms")+" · "+row.note));host.append(el);}if(!host.childElementCount)empty(host,"Run a manual service check.");}
function renderInsights(data){
 const host=$("opc-insights");host.replaceChildren();
 const insight=data.insights;
 if(!insight){empty(host,"Monitoring insights unavailable for this backend version.");return;}
 const item=(title,detail)=>{const el=node("article","","opc-item");el.append(node("strong",title),node("p",detail));host.append(el);return el;};
 const s=insight.summary,c=insight.collection;
 item("Developer summary",s.recurringPatterns+" recurring patterns · "+s.serverCandidates+" server-confirmed candidates · "+s.anomalies+" anomaly leads · "+s.releaseLeads+" release leads");
 for(const row of insight.patterns||[]){const el=item(row.kind==="server_failure_candidate"?"Recurring server failure":"Recurring observed pattern",row.module+" / "+row.action+" · "+row.events+" events · "+row.accounts+" accounts · "+row.serverFailures+" server failures");el.append(link(row.fingerprint));}
 const pct=n=>(n*100).toFixed(1)+"%";
 for(const row of insight.anomalies||[])item(row.kind==="server_failure_rate"?"Failure-rate spike":"P95 latency spike",when(row.at)+" · "+(row.kind==="server_failure_rate"?pct(row.current)+" vs "+pct(row.baseline):row.current+" ms vs "+row.baseline+" ms")+" · "+row.sample+" current observations");
 if(!insight.anomalies.length)item("Baseline comparison","No threshold crossed in "+insight.coveredBuckets+" covered completed buckets; insufficient samples are not a healthy verdict.");
 for(const row of insight.releaseLeads||[])item("Client release lead · "+row.release,pct(row.rate)+" vs "+pct(row.peerRate)+" observed failure share in sampled peers; association only.");
 for(const row of insight.releases||[])item("Observed client build · "+row.release,row.events+" events · "+row.failures+" failures · "+row.observedAccounts+" accounts · last "+when(row.lastAt));
 item("Collection coverage","Latest browser: "+when(c.latestClientAt)+" · latest server: "+when(c.latestServerAt)+" · "+c.unknownReleaseEvents+" browser events without build marker. "+(c.truncated?"Sample capped. ":"")+"Quota usage and expected deployment version not measured.");
 const jobs=$("opc-jobs");jobs.replaceChildren();
 for(const row of data.jobs||[]){const el=node("article","","opc-item");el.append(node("strong",row.name+" · "+row.status),node("p","Started "+when(row.startedAt)+" · finished "+when(row.finishedAt)+" · "+(row.durationMs==null?"—":row.durationMs+" ms")+(row.stale?" · stale receipt":"")+(row.prolonged?" · prolonged run":"")));jobs.append(el);}
 if(!jobs.childElementCount)empty(jobs,"No job monitoring response.");
}
function render(data){
 const impact=data.impact,trends=data.trends,host=$("opc-summary");host.replaceChildren();
 for(const [label,value] of [["Observed accounts",impact.observedAccounts],["Failure events",impact.severityCounts.failure],["Warnings",impact.severityCounts.warning],["P95 backend latency",trends.backendDurationP95Ms==null?"—":trends.backendDurationP95Ms+" ms"]]){const item=node("div","","opc-stat");item.append(node("span",label),node("strong",value));host.append(item);}
 $("opc-coverage").textContent="Impact: "+impact.eventsSampled+"/"+impact.sampleCap+" events; "+(impact.truncated?"truncated":"not capped")+". Trends: "+trends.eventsSampled+"/"+trends.sampleCap+" events; "+(trends.truncated?"truncated":"not capped")+". Latency sample: "+trends.backendDurationSample+". Observed counts only.";
 const patterns=$("opc-patterns");patterns.replaceChildren();for(const row of impact.clusters||[]){const el=node("article","","opc-item"),title=node("strong",row.module+" / "+row.action+" · "+row.severity);title.dataset.severity=row.severity;const actions=node("div","","opc-actions");actions.append(link(row.key));const existing=(data.incidents||[]).find(incident=>incident.diagnosticEvidence?.fingerprint===row.key);if(existing)actions.append(node("span","Incident: "+existing.status,"opc-muted"));else actions.append(button("Create incident",()=>openIncident(row)));el.append(title,node("p",(row.errorCode||"—")+" · "+row.observedAccounts+" accounts · "+row.observedEvents+" events"),node("p",when(row.firstAt)+" – "+when(row.lastAt),"opc-muted"),actions);patterns.append(el);}if(!patterns.childElementCount)empty(patterns,"No warning or failure patterns in this sample.");
 const incidents=$("opc-incidents");incidents.replaceChildren();$("opc-incident-coverage").textContent=data.incidentsTruncated?"Newest 50 incidents; earlier incidents omitted.":"Recorded incidents";
 for(const row of data.incidents||[]){const el=node("article","","opc-item"),actions=node("div","","opc-actions");el.append(node("strong",row.title),node("p",row.severity+" · "+row.status+" · "+when(row.updatedAt)),node("p",row.description));if(row.diagnosticEvidence){const ev=row.diagnosticEvidence;el.append(node("p","At creation: "+ev.observedAccounts+" observed accounts / "+ev.observedEvents+" events"+(ev.truncated?" · truncated sample":"")));actions.append(link(ev.fingerprint));}
 for(const [action,label,target] of [["acknowledge","Acknowledge","acknowledged"],["investigate","Investigate","investigating"],["resolve","Resolve","resolved"],["reopen","Reopen","open"]])if(row.status==="resolved"?action==="reopen":action!=="reopen"&&row.status!==target)actions.append(button(label,()=>transition(row,action)));
 actions.append(button("History",()=>history(row)));el.append(actions);incidents.append(el);}
 if(!incidents.childElementCount)empty(incidents,"No incidents recorded.");
 const backend=$("opc-backend");backend.replaceChildren();for(const row of trends.backendServices||[]){const el=node("article","","opc-item");el.append(node("strong",row.service),node("p",row.success+" returned · "+row.failure+" failures · "+row.warning+" warnings · "+row.affectedAccounts+" observed accounts"));backend.append(el);}if(!backend.childElementCount)empty(backend,"No backend outcomes in this sample.");
 renderHealth(data.health);renderInsights(data);
}
async function refresh(){if(!valid()||busy)return;const turn=epoch,uid=owner,purpose=reason(),hours=windowHours();busy=true;clear();updateButtons();status("Loading audited diagnostic sample…");try{const data=await call("overview");if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid||purpose!==reason()||hours!==windowHours())return;render(data);loadedReason=purpose;loadedWindow=hours;ready=true;$("opc-content").hidden=false;status("Updated "+when(data.generatedAt));}catch(e){if(turn===epoch)status(e?.code==="functions/permission-denied"?"Platform Administrator access required.":"Could not load Operations Center. Check connection and retry.");}finally{if(turn===epoch){busy=false;updateButtons();}}}
async function mutate(action,fields){if(!current()||busy)return false;const turn=epoch,uid=owner;busy=true;updateButtons();status("Saving…");try{await call(action,fields);if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid)return false;busy=false;await refresh();return true;}catch(e){if(turn===epoch)status(e?.code==="functions/failed-precondition"?"Record or sample changed; refresh and retry.":e?.code==="functions/resource-exhausted"?"Probe limit reached. Retry after one minute.":"Operation not confirmed. Refresh before retrying.");return false;}finally{if(turn===epoch){busy=false;updateButtons();}}}
function openIncident(row){if(!current()||busy)return;selectedPattern=row||null;$("opc-incident-form").reset();$("opc-title").value=row?(row.module+" "+row.action).slice(0,150):"";$("opc-description").value=row?"Investigate recurring recorded diagnostic pattern.":"";$("opc-evidence").textContent=row?"Server will recheck signature "+row.key+" before saving.":"";$("opc-dialog").showModal();}
async function transition(row,action){if(!current()||busy)return;const note=prompt("Incident "+action+" note (12–500 characters; no personal data)");if(!note||note.trim().length<12||note.trim().length>500){status("A valid transition note is required.");return;}await mutate("change_incident",{incidentId:row.id,revision:row.revision,transition:action,note:note.trim()});}
async function history(row){if(!current()||busy)return;const turn=epoch,uid=owner,purpose=reason(),hours=windowHours();busy=true;updateButtons();try{const result=await call("incident_history",{incidentId:row.id});if(turn!==epoch||uid!==owner||auth.currentUser?.uid!==uid||reason()!==purpose||windowHours()!==hours)return;const host=$("opc-history");host.replaceChildren();for(const item of result.history||[])host.append(node("p",when(item.at)+" · "+item.transition+" · "+item.note,"opc-item"));if(!host.childElementCount)empty(host,"No history available.");$("opc-history-dialog").showModal();}catch{if(turn===epoch)status("History unavailable.");}finally{if(turn===epoch){busy=false;updateButtons();}}}
$("opc-access").addEventListener("submit",e=>{e.preventDefault();void refresh();});
for(const id of ["opc-reason","opc-window"])$(id).addEventListener("input",()=>{clear();updateButtons();status("Refresh with the updated investigation settings.");});
$("opc-new").addEventListener("click",()=>openIncident(null));
$("opc-probe").addEventListener("click",()=>void mutate("run_probes",{}));
$("opc-close").addEventListener("click",()=>{if(!busy)$("opc-dialog").close();});
$("opc-history-close").addEventListener("click",()=>$("opc-history-dialog").close());
$("opc-incident-form").addEventListener("submit",async e=>{e.preventDefault();if(!current())return;const fields={title:$("opc-title").value,description:$("opc-description").value,severity:$("opc-severity").value,...(selectedPattern?{fingerprint:selectedPattern.key}:{})};if(await mutate("create_incident",fields)&&$("opc-dialog").open)$("opc-dialog").close();});
onAuthStateChanged(auth,user=>{++epoch;busy=false;owner=user?.emailVerified?user.uid:"";clear();$("opc-reason").value="";status(owner?"Enter an investigation reason to load platform diagnostics.":"Sign in with a verified Platform Administrator account.");updateButtons();});
