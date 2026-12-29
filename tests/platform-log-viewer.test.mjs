import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");

const users=read("system-users.html");
const usersClient=read("js/core/platform-users.mjs");
const page=read("platform-logs.html");
const viewer=read("js/core/platform-logs.mjs");
const css=read("css/platform-logs.css");
const navigation=read("js/core/navigation-ia.mjs");
const workflow=read("js/core/platform-admin-workflow.mjs");
const guard=read("js/core/auth-guard-v4-pilot.js");
const backend=read("functions/platform-account-diagnostics.js");

test("log inspection is a separate read-only page and no longer embedded in Users",()=>{
  assert.doesNotMatch(users,/id="pu-diagnostic-(?:load|events|audit|next|reason|status)"/);
  assert.doesNotMatch(usersClient,/function loadDiagnostics\(/);
  assert.doesNotMatch(usersClient,/resetDiagnostics|pu-diagnostic-/);
  assert.doesNotMatch(usersClient,/platformAccountDiagnostics/);
  assert.match(users,/id="pu-open-logs"[^>]*href="platform-logs.html"/);
  assert.match(usersClient,/el\("pu-open-logs"\)\.href="platform-logs\.html\?uid="/);
  assert.match(page,/User Action &amp; System Logs/);
  assert.match(page,/id="pl-reason"/);
  assert.match(page,/id="pl-accounts"/);
  assert.match(page,/id="pl-events"/);
  assert.match(page,/id="pl-more"/);
  assert.doesNotMatch(page,/id="pu-(?:create|lifecycle|platform-authority|save-profile)"/);
});

test("Log Viewer loads the shared Tailwind navigation and safely contains notifications",()=>{
  assert.match(page,/<script defer src="https:\/\/cdn\.tailwindcss\.com"><\/script>/);
  assert.match(page,/adminerva-nav\.js\?v=/);
  assert.match(css,/#adminerva-nav #av-alert-panel\.hidden\{display:none!important\}/);
  assert.match(css,/#adminerva-nav #av-alert-panel\{[\s\S]*?position:absolute/);
  assert.match(css,/@media\(max-width:640px\)\{[\s\S]*?#adminerva-nav #av-alert-panel/);
});

test("Platform-only diagnostic analytics distinguish server results from browser observations",()=>{
  assert.match(page,/id="pl-trends"/);
  assert.match(page,/id="pl-trends-refresh"/);
  assert.match(page,/id="pl-trends-metrics"/);
  assert.match(page,/id="pl-trends-chart"/);
  assert.match(page,/id="pl-trends-services"/);
  assert.match(page,/id="pl-trends-browsers"/);
  assert.match(viewer,/action:"global_trends"/);
  assert.match(viewer,/function loadTrends\(/);
  assert.match(viewer,/function renderTrends\(/);
  assert.match(viewer,/record\.provenance/);
  assert.match(viewer,/row\.provenance==="server_confirmed"/);
  assert.match(page,/A truncated sample understates event volume/);
  assert.match(css,/\.pl-trend-segment\[data-level=failure\]/);
  assert.match(css,/@media\(max-width:700px\)/);
  assert.doesNotMatch(page,/download.*\.csv/i);
});

test("investigation UI reports filter scope and never treats unseen time buckets as recorded zeros",()=>{
  assert.match(page,/id="pl-filter-status"/);
  assert.match(page,/id="pl-clear-filters"/);
  assert.match(page,/id="pl-trends-table"/);
  assert.match(page,/View exact recorded event counts by time/);
  assert.match(page,/A truncated sample understates event volume/);
  assert.match(page,/a durable database write/);
  assert.match(viewer,/function renderFilterSummary\(/);
  assert.match(viewer,/function clearInvestigationFilters\(/);
  assert.match(viewer,/renderFilterSummary\(filtered\.length,rows\.length\)/);
  assert.match(viewer,/renderFilterSummary\(live\.rows\.filter\(liveMatches\)\.length,live\.rows\.length\)/);
  assert.match(viewer,/coverage==="unsampled"\?"—":value/);
  assert.match(viewer,/coverage==="unsampled"\?"Not covered"/);
  assert.match(viewer,/state\.trendsRendered===data/);
  assert.match(viewer,/function diagnosticActionLabel\(/);
  assert.match(viewer,/api_succeeded"\)return "Backend callable returned"/);
  assert.match(viewer,/Callable returned without throwing; not proof of a committed record/);
  assert.match(css,/pl-trend-bucket\[data-coverage=unsampled\]/);
  assert.match(css,/pl-trends-table-wrap/);
  assert.match(css,/pl-filter-feedback/);
  assert.match(css,/@media\(max-width:560px\)/);
});

test("wide-screen compact workspace retains canonical log controls and responsive disclosures",()=>{
  assert.match(page,/class="pl-hero-main"/);
  assert.match(page,/id="pl-directory-disclosure" class="pl-directory-disclosure" open/);
  assert.match(page,/class="pl-mode-bar" aria-label="Diagnostic views"/);
  assert.match(page,/id="pl-show-live"/);
  assert.match(page,/id="pl-show-global"/);
  assert.match(page,/id="pl-show-recent"/);
  assert.match(page,/id="pl-filter-disclosure" class="pl-filter-disclosure" open/);
  assert.match(page,/id="pl-analysis-drawer" class="pl-analysis-drawer" hidden/);
  assert.match(page,/class="pl-analysis-content"/);
  assert.match(page,/id="pl-reason" rows="1" minlength="12" maxlength="300"/);
  assert.match(viewer,/function syncCompactDisclosures\(/);
  assert.match(viewer,/compactViewport=window\.matchMedia\("\(max-width: 780px\)"\)/);
  assert.match(viewer,/compactViewport\.addEventListener\("change",syncCompactDisclosures\)/);
  assert.match(viewer,/\$\("pl-analysis-drawer"\)\.hidden=state\.view!=="global"/);
  assert.match(viewer,/cell\.dataset\.label=label;cell\.classList\.add\(cssName\)/);
  assert.match(viewer,/\["Account ID",ownerUid\]/);
  assert.match(css,/1940px/);
  assert.match(css,/grid-template-columns:clamp\(210px,19vw,276px\) minmax\(0,1fr\)/);
  assert.match(css,/@media\(max-width:780px\)/);
  assert.match(css,/\.pl-table tbody tr\{display:grid;grid-template-columns:/);
  assert.match(css,/\.pl-live-line\{grid-template-columns:77px 48px minmax\(0,1fr\)/);
  assert.match(css,/\.pl-analysis-drawer>summary/);
  assert.match(css,/\.pl-filter-bar\{display:flex;flex-direction:column/);
  assert.match(page,/css\/platform-logs\.css\?v=20261229-admin-theme1/);
  assert.match(page,/js\/core\/platform-logs\.mjs\?v=20261229-render1/);
  assert.doesNotMatch(viewer,/setDoc|updateDoc|deleteDoc/);
});

test("live console is separate from historical views with three-second polling and bounded rendering",()=>{
  assert.match(page,/id="pl-show-live"/);
  assert.match(page,/id="pl-live"/);
  assert.match(page,/id="pl-live-console"/);
  assert.match(page,/id="pl-live-batch"/);
  assert.match(page,/id="pl-live-total"/);
  assert.match(page,/id="pl-live-last"/);
  assert.match(page,/id="pl-live-toggle"/);
  assert.match(page,/id="pl-live-stop"/);
  assert.match(page,/id="pl-live-follow"/);
  assert.match(page,/id="pl-live-status"/);
  assert.match(page,/checks for newly indexed events every 3 seconds/);
  assert.match(viewer,/LIVE_INTERVAL_MS=3000,LIVE_MAX_LINES=240/);
  assert.match(viewer,/action:"global_live"/);
  assert.match(viewer,/function pollLive\(/);
  assert.match(viewer,/function stopLive\(/);
  assert.match(viewer,/function toggleLive\(/);
  assert.match(viewer,/function liveLine\(/);
  assert.match(viewer,/new Set\(\),highlighted:new Map\(\)/);
  assert.match(viewer,/result\.hasMore\?150:LIVE_INTERVAL_MS/);
  assert.match(viewer,/document\.addEventListener\("visibilitychange"/);
  assert.match(viewer,/window\.addEventListener\("offline"/);
  assert.match(viewer,/window\.addEventListener\("online"/);
  assert.match(css,/pl-live-line\.pl-live-new/);
  assert.match(css,/@media\(prefers-reduced-motion:reduce\).*pl-live-new/);
  assert.doesNotMatch(viewer,/onSnapshot|collectionGroup|Firestore\.collection/);
});

test("separate logs route retains platform administration role guards and canonical navigation",()=>{
  assert.match(guard,/owner-schools\|system-users\|platform-logs/);
  assert.match(navigation,/live\("platform-logs","User Action & System Logs","platform-logs\.html"/);
  assert.match(workflow,/file:"platform-logs\.html",label:"User Action & System Logs"/);
  assert.match(page,/auth-guard-v4-pilot\.js\?v=/);
  assert.match(page,/platform-logs\.mjs\?v=/);
});

test("global developer console queries individual events and provides bounded impact analysis",()=>{
  assert.match(page,/Global Event Stream/);
  assert.match(page,/id="pl-window"/);
  assert.match(page,/id="pl-impact-results"/);
  assert.match(page,/id="pl-event-search"/);
  assert.match(viewer,/action:"global_feed"/);
  assert.match(viewer,/action:"global_impact"/);
  assert.match(viewer,/function loadGlobal\(/);
  assert.match(viewer,/function loadImpact\(/);
  assert.match(viewer,/request trace|Cloud trace|cloud trace/i);
  assert.match(viewer,/record\.operationId/);
  assert.match(viewer,/state\.fingerprint/);
  assert.match(page,/the new global index starts with newly recorded events/);
});

test("normal, warning, failure flags remain readable on mobile and do not conflate clicks with saved outcomes",()=>{
  for(const level of ["normal","warning","failure"]){
    assert.match(page,new RegExp('data-level="'+level+'"'));
    assert.match(css,new RegExp('data-level='+level));
  }
  assert.match(page,/A normal click means it was observed, not that a save or submission succeeded/);
  assert.match(page,/Severity and module filters are applied server-side in the Global Event Stream/);
  assert.match(page,/text search filters the currently loaded rows only/);
  assert.match(css,/@media\(max-width:560px\)/);
  assert.match(page,/minlength="12" maxlength="300"/);
  assert.match(viewer,/severity:severity\(row.severity\)/);
  assert.match(viewer,/function renderEvents\(\)/); // event properties are displayed, not edited.
});

test("directory and recent accounts are read only from canonical callable APIs after an audited reason",()=>{
  assert.match(viewer,/httpsCallable\(functions,"platformUsers"\)/);
  assert.match(viewer,/httpsCallable\(functions,"platformAccountDiagnostics"\)/);
  assert.match(viewer,/action:"list_all"/);
  assert.match(viewer,/action:"recent_accounts",reason/);
  assert.match(viewer,/action:"list",targetUid:selected,reason/);
  assert.match(viewer,/requiredReason\(\)/);
  assert.match(backend,/action:"platform_user_diagnostics_recent_viewed"/);
  assert.match(backend,/action:"platform_user_diagnostics_viewed"/);
  assert.match(backend,/if\(!authority\.platformAdmin\)deny\("permission-denied"/);
  assert.doesNotMatch(viewer,/setDoc|updateDoc|deleteDoc|collectionGroup/);
  assert.doesNotMatch(page,/export.*CSV/i);
});

test("inspector is bounded to authorized loaded operations and resets with view access",()=>{
 assert.match(page,/id="pl-inspector"/);assert.match(viewer,/function relatedOperationRows/);
 assert.match(viewer,/row\.sessionId===selected\.sessionId/);assert.match(viewer,/stopLive\(\);closeInspector\(\)/);
 assert.match(viewer,/missing completion is not proof of a stuck process/);
 assert.match(css,/pl-investigation-grid\.pl-inspecting/);
});

test("stream-first workspace preserves audit reason and adds quick filters",()=>{
 assert.match(page,/id="pl-access-disclosure"/);assert.match(page,/data-filter="failure"/);assert.match(page,/id="pl-focus-mode"/);assert.match(page,/id="pl-milliseconds"/);assert.match(viewer,/function markAudited/);assert.match(viewer,/purpose changed/i);assert.match(css,/pl-directory-collapsed/);
});

test("operation timeline connects explicit parent spans but excludes other accounts, sessions and unrelated overlap",()=>{
 const start=viewer.indexOf("function linkedOperationIds("),end=viewer.indexOf("function loadedRows(",start);
 const {relatedOperationRows,operationStatus,summarizeOperationFamily}=new Function(viewer.slice(start,end)+";return {relatedOperationRows,operationStatus,summarizeOperationFamily};")();
 const root={id:"r",ownerUid:"a",sessionId:"s",operationId:"root",action:"process_started",at:1};
 const child={...root,id:"c",operationId:"child",context:{parentOperationId:"root"},at:2};
 const server={...child,id:"b",action:"api_failed",provenance:"server_confirmed",at:3};
 const overlap={...root,id:"o",operationId:"other",context:{active:[{id:"root",ageMs:65000}]},at:4};
 const alien={...child,id:"x",ownerUid:"b"},otherSession={...child,id:"y",sessionId:"t"};
 const unrelated={...root,id:"z",operationId:"other",at:5};
 const rows=[root,child,server,overlap,alien,otherSession,unrelated];
 assert.deepEqual(relatedOperationRows(rows,root,"a").map(x=>x.id),["r","c","b","o"]);
 assert.equal(operationStatus(rows,"child"),"Backend rejection recorded; browser completion not loaded");
 assert.match(operationStatus(rows,"root"),/Observed active for 65s/);
 assert.deepEqual(summarizeOperationFamily(relatedOperationRows(rows,root,"a"),root),{operations:2,events:3,backendReturns:0,backendRejections:1,contextEvents:1});
 assert.match(operationStatus([root,{...root,action:"process_prolonged",context:{elapsedMs:61000}}],"root"),/Observed active for 61s/);
});

test("panel sizes and loaded-record lookup are available without changing read authority",()=>{
 assert.match(page,/id="pl-directory-width"/);assert.match(page,/id="pl-inspector-width"/);assert.match(viewer,/Find page instance/);assert.match(viewer,/Search loaded records only/);assert.match(css,/--pl-inspector-width/);
});


test("related error investigations retain signature and window on initial load",()=>{
  const viewer=read("js/core/platform-logs.mjs"),operations=read("js/core/platform-operations.mjs");
  assert.match(operations,/new URLSearchParams\(\{fingerprint:key,windowHours:String\(windowHours\(\)\)\}\)/);
  assert.match(viewer,/if\(!initialUid&&\["24","168","720","1440"\]\.includes\(requestedWindow\)\)\$\("pl-window"\)\.value=requestedWindow/);
  assert.match(viewer,/function chooseGlobal\(\)\{[\s\S]*?if\(state\.view!=="global"\)state\.fingerprint="";[\s\S]*?syncGlobalLocation\(\);/);
  assert.match(viewer,/row\.module\+" \/ "\+row\.action/);
  assert.match(viewer,/\$\("pl-load-recent"\)\.addEventListener\("click",loadSelectedView\)/);
});


test("monitoring and verified analytics keep independent sources and refresh assigned offerings",()=>{
 const admin=read("js/analytics/admin-analytics.mjs"),teacher=read("js/analytics/teacher-v4-analytics.mjs");
 assert.match(admin,/async function refreshDirectory\(\)/);assert.match(admin,/getDocs\(collection\(db,"staff_access"\)\)\.catch\(\(\)=>null\)/);assert.match(admin,/missing\.push\("instructor directory"\)/);
 assert.match(teacher,/const turn=\+\+scopeRequest,school=picker\.scope\.current\.schoolId;/);assert.match(teacher,/refresh\.addEventListener\("click",\(\)=>\{if\(loadingScope\|\|loadingClass\)return;void loadScope\(\);\}/);
});


test("legacy monitoring matches current server preferences to sampled event owners",()=>{
 const admin=read("js/analytics/admin-analytics.mjs");
 assert.match(admin,/const activityRead=getDocsFromServer\(/);
 assert.match(admin,/where\(documentId\(\),"in",ids\)/);
 assert.match(admin,/record\.id===record\.data\(\)\.ownerUid/);
 assert.doesNotMatch(admin,/collection\(db, "activity_preferences"\), limit\(500\)/);
});

test("platform administration uses the shared workspace navigation and task-first operations",()=>{
  for(const file of ["owner-schools.html","system-users.html","platform-logs.html","admin-analytics.html","platform-operations.html"]){
    const html=read(file);
    assert.match(html,/id="adminerva-nav"/);
    assert.doesNotMatch(html,/src="js\/core\/platform-admin-workflow\.mjs/);
  }
  const ops=read("platform-operations.html");
  assert.ok(ops.indexOf('id="opc-incidents"')<ops.indexOf('id="opc-patterns"'));
  assert.match(ops,/<details class="opc-panel opc-disclosure"><summary>Service health/);
  assert.match(ops,/id="opc-health-summary"/);
  const maintenance=read("admin-analytics.html");
  assert.ok(maintenance.indexOf('id="operations"')<maintenance.indexOf('id="pilot-research"'));
  assert.match(maintenance,/<details id="pilot-research"/);
  assert.match(read("js/analytics/platform-pilot-research.mjs"),/panel\.open=true/);
  const users=read("js/core/platform-users.mjs");
  assert.match(users,/pu-account-row/);
  assert.match(users,/pu-detail-meta/);
});

test("operations attention distinguishes actual signals from missing or bounded coverage",async()=>{
 const {operationsAttention,probeFreshness}=await import("../js/core/platform-operations-attention.mjs");
 const sources=Object.fromEntries(["incidents","health","impact","jobs"].map(key=>[key,"available"]));
 const base={generatedAt:90000000,sources,incidents:[],incidentsTruncated:false,impact:{eventsSampled:20,severityCounts:{failure:0,warning:0}},health:{at:89999999,services:[{state:"healthy"}]},jobs:[{status:"success"}]};
 assert.equal(operationsAttention(base).headline,"Status incomplete");
 assert.match(operationsAttention(base).gaps.join(" "),/cleanup outcome coverage incomplete/);
 const stale={...base,health:{...base.health,at:1}};
 assert.equal(probeFreshness(stale.health,stale.generatedAt),"stale");
 assert.equal(operationsAttention(stale).headline,"Status incomplete");
 assert.match(operationsAttention(stale).gaps.join(" "),/24 hours/);
 assert.equal(probeFreshness({at:base.generatedAt+1},base.generatedAt),"unknown");
 assert.equal(operationsAttention({...stale,health:{at:1,services:[{state:"degraded"}]}}).headline,"Review operational signals");
 const unknown=operationsAttention({});
 assert.equal(unknown.headline,"Status incomplete");
 assert.equal(unknown.rows[0].kind,"unknown");
 const partial=operationsAttention({...base,incidentsTruncated:true,impact:{...base.impact,truncated:true}});
 assert.equal(partial.headline,"Status incomplete");
 assert.match(partial.gaps.join(" "),/incident list capped/);
 const active=operationsAttention({...base,incidents:[{status:"open",severity:"critical"},{status:"resolved",severity:"high"}],health:{at:89999999,services:[{state:"degraded"}]},impact:{eventsSampled:30,severityCounts:{failure:7}},jobs:[{status:"failed"}]});
 assert.equal(active.headline,"Recorded issues need attention");
 assert.deepEqual(active.rows.map(row=>row.target),["opc-incidents","opc-health","opc-patterns","opc-jobs","opc-coverage"]);
 assert.match(active.rows[2].detail,/not an outage verdict/);
 assert.ok(operationsAttention({...base,health:null,jobs:[{status:"not_observed"}]}).gaps.length>=2);
});

test("audit form preserves selected account, error pattern and diagnostic view",()=>{
 assert.match(page,/id="pl-investigation-target"/);
 const dispatcher=viewer.match(/function loadSelectedView\(\)\{[\s\S]*?\n\}/)?.[0];
 assert.ok(dispatcher);
 assert.match(dispatcher,/if\(!requiredReason\(\)\)return/);
 assert.match(dispatcher,/state\.view==="user"\)void loadAccount\(\)/);
 assert.match(dispatcher,/state\.view==="recent"\)void loadRecent\(\)/);
 assert.match(dispatcher,/state\.view==="live"/);
 assert.match(dispatcher,/else void loadGlobal\(\)/);
 assert.doesNotMatch(dispatcher,/chooseGlobal|fingerprint=""/);
 assert.match(viewer,/state\.readConfirmed=false/);
 assert.match(viewer,/state\.readConfirmed\|\|rows\.length\?summary\[key\]:"—"/);
});

test("visual metrics preserve unavailable sources, partial buckets and zero observations",async()=>{
 const {visualMetrics}=await import("../js/core/platform-operations-visuals.mjs");
 const unknown=visualMetrics({});
 assert.equal(unknown.events,null);assert.equal(unknown.actions[0].value,null);
 const trends={eventsSampled:8,observedAccounts:2,bucketHours:1,truncated:true,oldestSampleAt:5400000,summary:{clientObserved:5,serverConfirmed:3},activity:{userActions:3,controlClicks:2,modules:[{module:"studio",events:5}]},series:[{at:0,normal:0,warning:0,failure:0},{at:3600000,normal:2,warning:0,failure:0,backendDurationP95Ms:null},{at:7200000,normal:5,warning:1,failure:0,backendDurationP95Ms:20}]};
 const m=visualMetrics({sources:{trends:"available"},trends});
 assert.deepEqual(m.series.map(x=>x.coverage),["uncovered","partial","sampled"]);
 assert.equal(m.actions.find(x=>x.label==="Control clicks").value,2);
 assert.equal(m.series[1].latency,null);assert.equal(m.series[2].failure,0);
 assert.equal(visualMetrics({sources:{trends:"unavailable"},trends}).events,null);
 assert.equal(visualMetrics({sources:{trends:"available"},trends:{...trends,activity:undefined}}).actions[1].value,null);
 const ops=read("platform-operations.html"),client=read("js/core/platform-operations.mjs");
 assert.match(ops,/id="opc-visuals"/);assert.match(ops,/id="opc-detail-content" hidden/);
 assert.match(client,/Concurrent signed-in users/);assert.match(client,/not connected/i);assert.match(client,/recentBrowserAccounts15m/);assert.match(client,/infrastructure_metrics/);
 assert.match(client,/view:"details",windowHours/);
});

test("visual environment charts and account windows remain aggregate and distinguish absent evidence",async()=>{
 const {visualMetrics}=await import("../js/core/platform-operations-visuals.mjs");
 const absent=visualMetrics({sources:{trends:"available"},trends:{activity:{}}});
 assert.deepEqual(absent.distributions.devices,[]);
 assert.deepEqual(absent.accountWindows,[]);
 assert.ok(absent.authentication.every(row=>row.value===null));
 const m=visualMetrics({sources:{trends:"available"},trends:{activity:{authentication:{signedIn:0},distributions:{devices:[{label:"phone",events:4},{label:"unknown",events:1}]},observedAccountWindows:[{hours:.25,accounts:2,capped:true},{hours:24,accounts:3,capped:false}]},bucketHours:1,series:[{at:3600000,observedBrowserAccounts:2}]}});
 assert.deepEqual(m.distributions.devices,[{label:"phone",value:4},{label:"unknown",value:1}]);
 assert.equal(m.accountWindows[0].capped,true);
 assert.equal(m.authentication.find(row=>row.label==="Sign-in events").value,0);
 assert.equal(m.series[0].browserAccounts,2);
 assert.deepEqual(visualMetrics({sources:{trends:"unavailable"},trends:{activity:{observedAccountWindows:[{hours:1,accounts:9}]}}}).accountWindows,[]);
});


test("action center follows authoritative incident states and exports only aggregate evidence",async()=>{
 const {operationsWorklist,executiveOperationsReport}=await import("../js/core/platform-operations-attention.mjs");
 const at=90000000,base={generatedAt:at,sources:{incidents:"available",health:"available",impact:"available",jobs:"available",monitoring:"available"},incidents:[
 {id:"low",status:"open",severity:"low",updatedAt:at-1,title:"private title",description:"secret incident content"},
 {id:"critical",status:"investigating",severity:"critical",updatedAt:at-2},
 {id:"closed",status:"resolved",severity:"high",updatedAt:at-3},
 {id:"future",status:"open",severity:"high",updatedAt:at+1},
 {id:"low",status:"open",severity:"high",updatedAt:at-5}
 ],incidentsTruncated:true,health:{at:at-1,services:[{state:"degraded"}]},impact:{eventsSampled:10,severityCounts:{failure:2,warning:0}},jobs:[{status:"failed",startedAt:at-10}],monitoring:{policy:{revision:2}}};
 const work=operationsWorklist(base,24);assert.deepEqual(work.followups.map(x=>x.id),["critical","low"]);assert.equal(work.followups[0].next,"Review evidence and resolution");assert.equal(work.snapshot.active,2);assert.equal(work.snapshot.resolved,1);assert.equal(work.snapshot.invalidIncidents,2);assert.equal(work.snapshot.incidentCoverage,"partial");
 assert.ok(work.alerts.every(x=>x.target!=="opc-incidents"&&x.target!=="opc-coverage"));assert.equal(work.snapshot.jobsAttention,1);assert.equal(work.snapshot.warnings,0);
 const report=executiveOperationsReport(work.snapshot);assert.match(report,/Diagnostic window: 24 hours/);assert.match(report,/2 validated active/);assert.doesNotMatch(report,/private title|secret incident content|Incident critical/);
 const absent=operationsWorklist({generatedAt:at},24);assert.equal(absent.snapshot.active,null);assert.equal(absent.snapshot.events,null);assert.match(executiveOperationsReport(absent.snapshot),/Unavailable/);assert.equal(executiveOperationsReport(operationsWorklist({}).snapshot),null);
 const next=operationsWorklist({...base,incidents:[{id:"critical",status:"resolved",severity:"critical",updatedAt:at}]},24);assert.equal(next.followups.length,0);assert.equal(next.snapshot.resolved,1);
 const page=read("platform-operations.html");assert.match(page,/id="opc-action-filter"/);assert.match(page,/id="opc-executive-report" readonly/);assert.match(read("js/core/platform-operations.mjs"),/history\(\{id:item.id\}\)/);
});


test("governance selector retains direct review routes and exact incident handoffs",()=>{
 const page=read("platform-governance.html"),client=read("js/core/platform-governance.mjs"),ops=read("js/core/platform-operations.mjs");
 assert.match(page,/<details class="opc-panel pg-tool-picker" id="pg-tool-picker">/);
 const ids=[...page.matchAll(/id="pg-([a-z]+)-tab"/g)].map(m=>m[1]);assert.equal(ids.length,30);assert.equal(new Set(ids).size,30);
 assert.match(client,/new URLSearchParams\(\{view:"details",incident:c.id\}\)/);
 assert.match(ops,/pendingIncident=null;void history\(\{id\}\)/);
 assert.match(ops,/change_incident_ownership/);
});


test("platform dashboard preferences are allowlisted, workspace-bound and never substitute for acceptance",async()=>{
 const {normalizeOperationsPreferences,filterIncidentFollowups,platformWorkspaceAdmitted,acceptanceReceiptValid}=await import("../js/core/platform-operations-attention.mjs");
 assert.deepEqual(normalizeOperationsPreferences({windowHours:999,filter:"private-data",ownership:"user",incidentId:"secret"}),{windowHours:24,filter:"all",ownership:"all"});
 assert.deepEqual(normalizeOperationsPreferences({windowHours:168,filter:"followups",ownership:"mine"}),{windowHours:168,filter:"followups",ownership:"mine"});
 const rows=[{ownership:{state:"assigned",uid:"a"}},{ownership:{state:"assigned",uid:"b"}},{ownership:{state:"unassigned"}},{ownership:{state:"unknown"}}];
 assert.deepEqual(filterIncidentFollowups(rows,"mine","a"),[rows[0]]);assert.deepEqual(filterIncidentFollowups(rows,"unassigned","a"),[rows[2]]);
 const d={verifiedAccountUid:"a",platformAdmin:"true"};assert.equal(platformWorkspaceAdmitted(d,"a"),true);assert.equal(platformWorkspaceAdmitted(d,"b"),false);assert.equal(platformWorkspaceAdmitted({...d,platformViewSchool:"school-a"},"a"),false);assert.equal(platformWorkspaceAdmitted({...d,platformTestMode:"true"},"a"),false);assert.equal(platformWorkspaceAdmitted({...d,platformAssistMode:"true"},"a"),false);
 const receipt={contract:"platform-operations-acceptance-v1",authoritySource:"platform_admin_grant",observedAt:100,auditRecorded:true};assert.equal(acceptanceReceiptValid(receipt),true);assert.equal(acceptanceReceiptValid({...receipt,auditRecorded:false}),false);assert.equal(acceptanceReceiptValid({...receipt,contract:"older"}),false);
 const ops=read("js/core/platform-operations.mjs");assert.match(ops,/adminerva:role-ready/);assert.match(ops,/if\(!valid\(\)\|\|busy\)return/);assert.match(read("platform-operations.html"),/id="opc-owner-filter"/);assert.match(read("platform-governance.html"),/id="pg-tool-search"/);
});


test("operations overview avoids hidden detailed rendering and preserves specialized maintenance handoffs",()=>{
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 assert.match(ops,/if\(!detailView\)\{\s*if\(!overviewRendered\)\{renderVisuals\(data\);overviewRendered=true;\}\s*return;\s*\}\s*if\(detailsRendered\)return;\s*renderDetails\(data\);detailsRendered=true;/);
 assert.match(ops,/function clear\(\)\{historyIncidentId=null;\$\("opc-history-receipt"\)\.hidden=true;\$\("opc-history-receipt"\)\.textContent="";ready=false;loadedOverview=null;overviewRendered=false;detailsRendered=false;/);
 assert.match(ops,/worklist\.snapshot\.incidentCoverage==="partial"/);
 assert.match(ops,/const impact=available\("impact"\)\?data\.impact:null,trends=available\("trends"\)/);
 assert.match(page,/href="admin-analytics.html#operations"/);
 assert.match(page,/href="admin-analytics.html#pilot-research"/);
 assert.match(page,/id="opc-acceptance-guide"/);
 assert.match(read("admin-analytics.html"),/This page retains the existing specialized legacy maintenance and research workflows/);
});


test("scoped platform requests fail closed before invocation and discard late responses",async()=>{
 const {platformScopedRequest}=await import("../js/core/platform-operations-attention.mjs");
 let epoch=1,admitted=false,calls=0,denials=0;
 const scope={capture:()=>epoch,isCurrent:turn=>admitted&&turn===epoch,onDenied:()=>denials++};
 const invoke=async fields=>{calls++;return fields;};
 await assert.rejects(platformScopedRequest(invoke,{action:"list_all"},scope),/Verified platform workspace required/);assert.equal(calls,0);
 admitted=true;assert.deepEqual(await platformScopedRequest(invoke,{action:"list_all"},scope),{action:"list_all"});assert.equal(calls,1);
 let resolve;const pending=platformScopedRequest(()=>new Promise(r=>resolve=r),{},scope);epoch++;resolve({privateLink:"old-account"});await assert.rejects(pending,/Workspace changed/);
 const denied=Object.assign(Error("denied"),{code:"functions/permission-denied"});
 let reject;const late=platformScopedRequest(()=>new Promise((r,j)=>reject=j),{},scope);epoch++;reject(denied);await assert.rejects(late,/Workspace changed/);assert.equal(denials,0);
 await assert.rejects(platformScopedRequest(async()=>{throw denied;},{},scope),/denied/);assert.equal(denials,1);
});
test("platform users and logs share admission and clear sensitive views; uncertain changes require review",()=>{
 const users=read("js/core/platform-users.mjs"),logs=read("js/core/platform-logs.mjs"),ops=read("js/core/platform-operations.mjs"),gov=read("js/core/platform-governance.mjs");
 for(const source of [users,logs,ops,gov]){assert.match(source,/platformWorkspaceAdmitted/);assert.match(source,/adminerva:role-ready/);}
 for(const source of [users,logs])assert.match(source,/platformScopedRequest/);
 assert.match(users,/\+\+workspaceEpoch;\+\+listRun;\+\+detailRun/);assert.match(users,/pu-reset-link","pu-create-link/);assert.match(users,/creationNeedsRefresh=true/);assert.match(users,/if\(!current\(turn\)\)return;\s*await sendPasswordResetEmail/);
 assert.match(logs,/\$\("pl-live-console"\)\.replaceChildren\(\)/);assert.match(logs,/state\.byUid\.has\(state\.selectedUid\)/);assert.match(logs,/system-users\.html#"\+new URLSearchParams\(\{account:state.selectedUid\}\)/);
 assert.match(read("platform-logs.html"),/id="pl-retry-directory"/);assert.match(ops,/clear\(\);\s*status\(e\?\.code==="functions\/failed-precondition"/);assert.match(ops,/Overview refresh failed; reload before any further action/);
});


test("notification reconciliation preserves current routing and staged demo quarantine",()=>{
 const n=read("js/core/notifications.mjs"),help=read("js/core/information-menu.mjs"),nav=read("js/core/adminerva-nav.js"),css=read("css/adminerva-ui.css"),users=read("js/core/platform-users.mjs"),registry=read("js/core/owner-school-registry.mjs");
 assert.match(n,/captureNotificationRoute/);assert.match(n,/notificationRouteCurrent/);assert.match(n,/publishNativeUnreadBadge/);assert.match(n,/announcementNotificationRows/);
 assert.match(n,/platformWorkspaceAdmitted/);assert.match(n,/state\.user\?\.uid===auth\.currentUser\?\.uid/);assert.match(n,/escalation\.removeAttribute\("href"\)/);
 assert.match(n,/platform-governance\.html\?view=support/);
 assert.match(help,/!event\.defaultPrevented.*!document\.querySelector\("dialog\[open\]"\)/);
 assert.match(nav,/Utility peers coordinate in the shell/);
 assert.match(css,/#av-alert-panel \.av-notification-list\{max-height:none;overflow:visible\}/);
 assert.match(users,/confirmPreserveSchoolRecords:true/);assert.match(users,/schoolRecordsPreserved!==true/);assert.match(users,/if\(!current\(turn\)\)return;\s*await fetchDetail\(uid\);if\(!current\(turn\)\)return;el\("pu-test-status"\)/);
 assert.match(registry,/quarantinedStagedMemberships:"Quarantined staged identities/);
});


test("urgent unassigned worklist filters validated high/critical cases without broadcast",async()=>{
 const {operationsWorklist,filterIncidentFollowups,normalizeOperationsPreferences}=await import("../js/core/platform-operations-attention.mjs");
 const at=90000000;
 const records=[
 {id:"critical",status:"open",severity:"critical",updatedAt:at-1,ownership:{state:"unassigned"}},
 {id:"low",status:"open",severity:"low",updatedAt:at-2,ownership:{state:"unassigned"}},
 {id:"assigned",status:"investigating",severity:"high",updatedAt:at-3,ownership:{state:"assigned",uid:"owner"}},
 {id:"unknown",status:"open",severity:"high",updatedAt:at-4,ownership:{state:"unknown"}}
 ];
 const work=operationsWorklist({generatedAt:at,sources:{incidents:"available"},incidents:records,incidentsTruncated:true});
 assert.equal(work.snapshot.unassignedUrgent,1);assert.equal(work.snapshot.incidentCoverage,"partial");
 assert.deepEqual(filterIncidentFollowups(work.followups,"unassigned_urgent","owner").map(x=>x.id),["critical"]);
 assert.equal(normalizeOperationsPreferences({ownership:"unassigned_urgent"}).ownership,"unassigned_urgent");
 assert.equal(operationsWorklist({generatedAt:at}).snapshot.unassignedUrgent,null);
});


test("review deadlines are advisory current-cycle targets, never inferred from last update",async()=>{
 const {incidentReviewAge,operationsWorklist,filterIncidentFollowups,executiveOperationsReport}=await import("../js/core/platform-operations-attention.mjs");
 const start=1000000,at=start+4*3600000,base={id:"case",status:"open",severity:"high",createdAt:start,cycleOpenedAt:start,updatedAt:at-1,ownership:{state:"unassigned"}};
 assert.deepEqual(incidentReviewAge(base,at),{state:"review_due",ageHours:4,targetHours:4,dueAt:at});
 assert.equal(incidentReviewAge({...base,cycleOpenedAt:undefined},at).state,"unknown");
 assert.equal(incidentReviewAge({...base,cycleOpenedAt:start-1},at).state,"unknown");
 assert.equal(incidentReviewAge({...base,cycleOpenedAt:at+1},at).state,"unknown");
 assert.equal(incidentReviewAge({...base,cycleOpenedAt:at-3600000},at).state,"within_target");
 const work=operationsWorklist({generatedAt:at,sources:{incidents:"available"},incidents:[base,{...base,id:"older",cycleOpenedAt:null,ownership:{state:"assigned",uid:"owner"}}],incidentsTruncated:true});
 assert.equal(work.snapshot.reviewDue,1);assert.equal(work.snapshot.ageUnknown,1);assert.equal(work.snapshot.assigned,1);assert.equal(work.snapshot.unassigned,1);
 assert.deepEqual(filterIncidentFollowups(work.followups,"review_due","owner").map(x=>x.id),["case"]);
 assert.match(executiveOperationsReport(work.snapshot),/1 review targets due; 1 cycle ages unknown/);
 assert.equal(operationsWorklist({generatedAt:at}).snapshot.reviewDue,null);
});


test("continuity aggregates distinguish reopened cycles and missing service and resolution evidence",async()=>{
 const {operationsWorklist,executiveOperationsReport,incidentRecurrence}=await import("../js/core/platform-operations-attention.mjs");
 const at=10000000,base={status:"open",severity:"high",createdAt:100,cycleOpenedAt:200,updatedAt:300,serviceId:"firestore",serviceRegistered:true,ownership:{state:"assigned",uid:"private-owner"},handoverReviewState:"recorded"};
 const records=[{...base,id:"case-a"},{...base,id:"case-b",status:"resolved",resolutionReviewState:"recorded",resolutionVerification:"not_verified"},{...base,id:"case-c",cycleOpenedAt:null,serviceId:"private-service",serviceRegistered:false,status:"resolved",resolutionReviewState:"legacy_unstructured"}];
 assert.equal(incidentRecurrence(base,at),"reopened_cycle");assert.equal(incidentRecurrence({...base,cycleOpenedAt:100},at),"initial_cycle");assert.equal(incidentRecurrence({...base,cycleOpenedAt:400},at),"unknown");
 const work=operationsWorklist({generatedAt:at,sources:{incidents:"available"},incidents:records,incidentsTruncated:true});
 assert.equal(work.snapshot.reopened,2);assert.equal(work.snapshot.recurrenceUnknown,1);assert.equal(work.snapshot.resolutionRecorded,1);assert.equal(work.snapshot.resolutionNotVerified,1);assert.equal(work.snapshot.resolutionUnknown,1);assert.equal(work.snapshot.handoverRecorded,1);assert.equal(work.snapshot.serviceUnknown,1);
 assert.deepEqual(work.snapshot.serviceGroups,[{serviceId:"firestore",total:2,active:1,reopened:2}]);
 const report=executiveOperationsReport(work.snapshot);assert.match(report,/2 cases in reopened cycles/);assert.doesNotMatch(report,/private-owner|case-a|private-service/);
 assert.equal(operationsWorklist({generatedAt:at}).snapshot.reopened,null);
 const page=read("platform-operations.html");assert.match(page,/id="opc-evidence-dialog"/);assert.match(page,/id="opc-continuity-summary"/);
});


test("preventive queue includes resolved incidents and job reliability rejects ambiguous receipts",async()=>{
 const {operationsWorklist,executiveOperationsReport,jobReliabilityEvidence}=await import("../js/core/platform-operations-attention.mjs");
 const at=1000000,receipt={startedAt:100,finishedAt:200,durationMs:100,status:"failed"};
 assert.deepEqual(jobReliabilityEvidence({history:[receipt]},at),{state:"recorded",returned:0,failed:1,skipped:0,observed:1,firstAt:100,lastAt:200});
 assert.equal(jobReliabilityEvidence({history:[receipt,receipt]},at).state,"unverified");
 assert.equal(jobReliabilityEvidence({history:[{...receipt,durationMs:9}]},at).state,"unverified");
 assert.equal(jobReliabilityEvidence({history:[{...receipt,finishedAt:at+1}]},at).state,"unverified");
 assert.equal(jobReliabilityEvidence({status:"unavailable",history:[]},at).state,"unavailable");
 const work=operationsWorklist({generatedAt:at,sources:{incidents:"available",jobs:"available"},incidents:[{id:"resolved-private",status:"resolved",severity:"high",updatedAt:500,preventiveState:"pending"},{id:"open-private",status:"open",severity:"high",updatedAt:500,preventiveState:"completed"},{id:"unknown-private",status:"open",severity:"medium",updatedAt:500}],jobs:[{name:"job",history:[receipt]},{name:"missing",history:[]}]});
 assert.equal(work.preventionQueue[0].id,"resolved-private");assert.equal(work.snapshot.preventionCompleted,1);assert.equal(work.snapshot.preventionUnknown,1);assert.equal(work.snapshot.jobHistoryFailures,1);assert.equal(work.snapshot.jobHistoryUnknown,1);
 assert.match(executiveOperationsReport(work.snapshot),/1 pending; 1 completion recorded/);assert.doesNotMatch(executiveOperationsReport(work.snapshot),/resolved-private|open-private|unknown-private/);
 assert.equal(operationsWorklist({generatedAt:at,sources:{jobs:"available"},jobs:[{history:[]}]}).snapshot.jobHistoryFailures,null);
 assert.equal(operationsWorklist({generatedAt:at}).snapshot.preventionPending,null);
 assert.match(read("platform-operations.html"),/platform-governance.html\?view=deployments/);
});


test("maintenance planning is embedded in deployment review and explicitly non-executable",()=>{
 const source=read("js/core/platform-governance.mjs"),page=read("platform-governance.html");
 assert.match(page,/id="pg-maintenance-boundary"/);
 assert.match(source,/planning\.id="pg-maintenance-plan"/);
 assert.match(source,/plan\.authorUid!==owner/);
 assert.match(source,/result\.plan\?\.maintenanceExecutable!==false/);
 assert.match(source,/turn!==epoch\|\|uid!==owner\|\|!admitted\(\)\|\|!host\.isConnected/);
 assert.match(source,/Date\.parse\(start\.value\+"Z"\)/);
 assert.match(source,/Approve plan only/);
});


test("maintenance observations use the current plan revision and never advertise actual delivery or execution",()=>{
 const source=read("js/core/platform-governance.mjs");
 assert.match(source,/Record communication evidence/);
 assert.match(source,/noticeSchoolId:school.value.trim\(\)/);
 assert.match(source,/Neither delivery nor institutional acknowledgement is independently verified/);
 assert.match(source,/No status confirms active work is safe to interrupt/);
 assert.match(source,/Record post-window review/);
 assert.match(source,/Recovery is not independently verified/);
});


test("dashboard incident review metrics are local filters and reminder administration is consolidated",()=>{
 const page=read("platform-operations.html"),source=read("js/core/platform-operations.mjs");
 assert.match(page,/id="opc-review-metrics"/);assert.match(page,/id="opc-reminder-tools"/);
 assert.ok(page.indexOf('id="opc-attention-title"')<page.indexOf('id="opc-reminder-tools"'));
 const metric=source.slice(source.indexOf("function renderReviewMetrics"),source.indexOf("function renderAttention"));
 assert.match(metric,/snap\.unassignedUrgent/);assert.match(metric,/snap\.reviewDue/);assert.match(metric,/count===null\?"Unavailable"/);
 assert.match(metric,/incidentCoverage==="partial"/);assert.match(metric,/renderWorklist\(\)/);
 assert.doesNotMatch(metric,/await |call\(/);
});


test("weekly resource charts compare same metric and reject missing or invalid windows",async()=>{
 const {weeklyResourceComparison}=await import("../js/core/platform-operations-visuals.mjs");
 const m={state:"available",previousDays:7,recentDays:7,previous:20,recent:30};
 assert.deepEqual(weeklyResourceComparison(m),{state:"comparable",previous:20,recent:30,previousWidth:20/30*100,recentWidth:100,changePercent:50});
 assert.equal(weeklyResourceComparison({...m,previous:0}).changePercent,null);
 assert.equal(weeklyResourceComparison({...m,previous:0,recent:0}).previousWidth,0);
 for(const change of [{previousDays:6},{recentDays:0},{recent:null},{previous:-1},{recent:Infinity},{state:"partial"}])assert.equal(weeklyResourceComparison({...m,...change}).state,"not_comparable");
});
test("governance handoffs reach exact resource and readiness sections",()=>{
 const page=read("platform-governance.html"),ops=read("platform-operations.html"),source=read("js/core/platform-governance.mjs");
 assert.match(page,/id="pg-workspace-links"/);assert.match(page,/platform-operations.html#opc-acceptance-guide/);
 assert.match(page,/\.pg-tool-picker a\[hidden\]/);assert.match(page,/\.pg-controls\{display:grid;grid-template-columns:minmax\(0,1fr\)\}/);
 assert.match(source,/platform-operations.html\?view=details#opc-cloud-metrics/);assert.match(source,/platform-operations.html\?view=details#opc-billing-metrics/);
 assert.match(ops,/platform-governance.html\?view=deployments/);assert.match(ops,/platform-governance.html\?view=trends/);
 assert.match(source,/execution remains disabled/);
});


test("budget comparison does not imply remaining funds or invent missing cost",async()=>{
 const {budgetConsumption}=await import("../js/core/platform-operations-visuals.mjs");
 const base={coverage:"project_month_to_date_reported_cost",state:"reported",budgetPHP:1000,expectedDays:20,totals:[{currency:"PHP",days:20,net:750}],comparison:"reported_below_budget",reportedBudgetPercent:75};
 assert.deepEqual(budgetConsumption(base),{state:"below",percent:75,width:75,difference:250});
 assert.deepEqual(budgetConsumption({...base,totals:[{currency:"PHP",days:20,net:1200}],comparison:"reported_at_or_above_budget",reportedBudgetPercent:120}),{state:"at_or_above",percent:120,width:100,difference:-200});
 assert.deepEqual(budgetConsumption({...base,totals:[{currency:"PHP",days:20,net:-100}],reportedBudgetPercent:-10}),{state:"net_credit",percent:-10,width:0,difference:1100});
 for(const change of [{state:"partial"},{budgetPHP:null},{totals:[{currency:"PHP",days:19,net:750}]},{totals:[{currency:"USD",days:20,net:750}]},{totals:[...base.totals,...base.totals]},{reportedBudgetPercent:60},{comparison:"not_comparable"}])assert.equal(budgetConsumption({...base,...change}).state,"not_comparable");
 const ops=read("platform-operations.html"),gov=read("js/core/platform-governance.mjs");
 assert.match(ops,/<details id="opc-specialized-tools">[\s\S]*?href="admin-analytics.html#operations"/);assert.match(gov,/Not remaining funds, forecast or a spending limit/);assert.match(gov,/if\(reviewDenied\(e\)\|\|!admitted\(\)\)\{clear\(\)/);
});


test("session readiness evidence distinguishes callable, provider data and unverified production acceptance",async()=>{
 const {readinessObservation,readinessReport,readinessReportRows}=await import("../js/core/platform-operations-attention.mjs");
 const at=Date.parse("2026-12-25T08:00:00Z");
 const backend={contract:"platform-operations-acceptance-v1",authoritySource:"platform_admin_grant",observedAt:at,auditRecorded:true};
 assert.equal(readinessObservation("backend",backend).state,"contract_confirmed");
 assert.equal(readinessObservation("backend",{...backend,auditRecorded:false}).state,"unverified");
 assert.equal(readinessObservation("backend",{...backend,observedAt:Number.MAX_SAFE_INTEGER}).state,"unverified");
 const sources=Object.fromEntries(["impact","trends","incidents","health","jobs","monitoring"].map(k=>[k,"available"]));
 assert.equal(readinessObservation("overview",{sources,generatedAt:at}).state,"sources_returned");
 assert.equal(readinessObservation("overview",{sources:{...sources,jobs:"unavailable"},generatedAt:at}).observed,5);
 assert.equal(readinessObservation("overview",{sources:{impact:"available"},generatedAt:at}).state,"unverified");
 const end=Math.floor((at-300000)/3600000)*3600000,start=end-24*3600000;
 const cloud={scope:"configured_project_only",state:"available",generatedAt:at,windowStartAt:start,windowEndAt:end,bucketSeconds:3600,metrics:["reads","writes","deletes","requests","received","sent","cpu","memory","storage"].map(id=>({id,state:"available",points:Array.from({length:24},(_,i)=>({at:start+(i+1)*3600000,value:0}))}))};
 assert.equal(readinessObservation("infrastructure",cloud).state,"reported");
 assert.equal(readinessObservation("infrastructure",{...cloud,bucketSeconds:21600}).state,"unverified");
 assert.equal(readinessObservation("infrastructure",{...cloud,metrics:cloud.metrics.map((m,i)=>i?m:{...m,points:m.points.slice(1)})}).state,"unverified");
 assert.equal(readinessObservation("infrastructure",{...cloud,metrics:cloud.metrics.map((m,i)=>i?m:{...m,points:m.points.map((p,j)=>j?p:{...p,at:p.at+1})})}).state,"unverified");
 const missing={...cloud,state:"partial",metrics:cloud.metrics.map((m,i)=>i?m:{...m,state:"partial",points:m.points.map((p,j)=>j?p:{...p,value:null})})};
 assert.equal(readinessObservation("infrastructure",missing).state,"partial");
 assert.equal(readinessObservation("infrastructure", {...missing,state:"available"}).state,"unverified");
 assert.equal(readinessObservation("infrastructure",{...cloud,metrics:cloud.metrics.slice(1)}).state,"unverified");
 const partial={...cloud,state:"partial",metrics:cloud.metrics.map((m,i)=>i?m:{...m,state:"permission_denied",points:[]})};
 assert.deepEqual(readinessObservation("infrastructure",partial),{state:"partial",at,observed:8,expected:9});
 assert.equal(readinessObservation("infrastructure",{...cloud,state:"partial",metrics:cloud.metrics.map(m=>({...m,state:"permission_denied",points:[]}))}).state,"permission_denied");
 const billing={scope:"configured_project_usage_cost",state:"reported",generatedAt:at,start:"2026-12-18",endExclusive:"2026-12-25",series:Array.from({length:7},(_,i)=>({day:"2026-12-"+(18+i),currency:"PHP",gross:0,credits:0,net:0})),totals:[{currency:"PHP",days:7,gross:0,credits:0,net:0}]};
 assert.equal(readinessObservation("billing",billing).state,"reported");
 assert.equal(readinessObservation("billing",{...billing,series:billing.series.slice(1)}).state,"unverified");
 assert.equal(readinessObservation("billing",{...billing,series:[...billing.series,billing.series[0]]}).state,"unverified");
 assert.equal(readinessObservation("billing",{...billing,totals:[{...billing.totals[0],net:1}]}).state,"unverified");
 const credit={...billing,series:billing.series.map((r,i)=>i?r:{...r,credits:-5,net:-5}),totals:[{currency:"PHP",days:7,gross:0,credits:-5,net:-5}]};
 assert.equal(readinessObservation("billing",credit).state,"reported");
 assert.equal(readinessObservation("billing",{...billing,series:billing.series.slice(0,3),totals:[{currency:"PHP",days:3,gross:0,credits:0,net:0}]}).state,"partial");
 assert.equal(readinessObservation("billing",{...billing,totals:[...billing.totals,...billing.totals]}).state,"unverified");
 assert.equal(readinessObservation("billing",{scope:billing.scope,state:"not_configured"}).state,"not_configured");
 const report=readinessReport({backend:readinessObservation("backend",{...backend,uid:"private-user"}),infrastructure:readinessObservation("infrastructure",partial),billing:readinessObservation("billing",billing)});
 assert.match(report,/Cloud Monitoring observations: partial · 8\/9/);
 assert.match(report,/Overview source coverage: not run/);
 assert.match(report,/not production acceptance/);assert.doesNotMatch(report,/private-user/);
 assert.ok(readinessReportRows({}).every(r=>r.state==="not_run"));
});
test("operations readiness uses existing requests and clears session evidence on scope denial",()=>{
 const page=read("platform-operations.html"),ops=read("js/core/platform-operations.mjs");
 assert.match(page,/id="opc-readiness-evidence"/);
 assert.match(ops,/function clear\(\)\{historyIncidentId=null;\$\("opc-history-receipt"\)\.hidden=true;\$\("opc-history-receipt"\)\.textContent="";ready=false;loadedOverview=null;overviewRendered=false;detailsRendered=false;readinessEvidence=\{\}/);
 assert.match(ops,/onDenied:\(\)=>\{\+\+epoch;busy=false;clear\(\)/);
 assert.match(ops,/action==="billing_metrics"\?"billing":action==="infrastructure_metrics"\?"infrastructure":null/);
 assert.match(ops,/recordReadiness\(kind,result\.state==="ready"\?result\.value:null\)/);
 assert.match(ops,/readinessEvidence=\{\};observationStore\.clear\(\)/);
 assert.match(ops,/report=combinedReport\(\)/);
});

test("continuity and release comparisons retain explicit verification boundaries",()=>{
 const gov=read("js/core/platform-governance.mjs"),ops=read("platform-operations.html");
 assert.match(gov,/Administrator access continuity/);
 assert.match(gov,/Do not revoke your own or another grant based on this summary/);
 assert.match(gov,/Same commits do not prove compatibility or installed runtime/);
 assert.match(gov,/ADMINERVA_CLOUD_METRICS_ENABLED=true/);
 assert.match(gov,/ADMINERVA_BILLING_VIEW/);
 assert.match(ops,/review administrator access continuity/);
});

test("retention overview shares explicit outcome states and avoids duplicate flagged job actions",async()=>{
 const {retentionOverview,retentionReceipt,operationsAttention}=await import("../js/core/platform-operations-attention.mjs");
 const research={name:"pilotResearchRetention",status:"returned",retentionState:"follow_up_needed",retention:{removed:2,schoolsScanned:1,examined:4,changedOrMissing:1,unverified:1,checkpointConflict:false}};
 const attachments={name:"schoolFileRetentionCleanup",status:"returned",retentionState:"reported_only",retention:{examined:3,expired:2,skipped:1,failed:0}};
 const rows=retentionOverview([research,attachments]);
 assert.equal(rows.length,3);assert.equal(rows[0].state,"unknown");
 assert.equal(rows[1].attention,true);assert.match(rows[2].detail,/reported expired/);assert.match(rows[2].detail,/not verified/);
 assert.equal(retentionOverview([research,research])[1].state,"unknown");
 assert.equal(retentionReceipt({...research,status:"failed"}).state,"unknown");
 const alerts=operationsAttention({sources:{jobs:"available"},jobs:[{...research,stale:true},attachments]}).rows;
 assert.equal(alerts.filter(x=>x.title==="Review scheduled jobs").length,1);
 const cleanup=alerts.find(x=>x.title==="Review cleanup progress");assert.match(cleanup.detail,/School attachments/);assert.doesNotMatch(cleanup.detail,/Pilot research/);
});

test("Operations Center local navigation reuses only exact same-window workspace routes",async()=>{
 const {operationsLocalRoute}=await import("../js/core/platform-operations-attention.mjs");
 const base="https://example.test/Adminerva/platform-operations.html?windowHours=24";
 assert.deepEqual(operationsLocalRoute("platform-operations.html?view=details&windowHours=24#opc-jobs",base,24),{details:true,target:"opc-jobs",href:"/Adminerva/platform-operations.html?view=details&windowHours=24#opc-jobs"});
 assert.deepEqual(operationsLocalRoute("?windowHours=24",base,24),{details:false,target:"",href:"/Adminerva/platform-operations.html?windowHours=24"});
 for(const href of ["?view=details&windowHours=168","?view=details","?view=details&windowHours=24&incident=case1","?windowHours=24&windowHours=24","?view=other&windowHours=24","?windowHours=24#unknown","platform-governance.html?windowHours=24","https://other.test/Adminerva/platform-operations.html?windowHours=24"]){
  assert.equal(operationsLocalRoute(href,base,24),null,href);
 }
 const ops=read("js/core/platform-operations.mjs"),css=read("css/platform-operations.css");
 const local=ops.slice(ops.indexOf("function switchLocalView("),ops.indexOf("function openAttentionTarget("));
 assert.match(local,/!current\(\)\|\|busy\|\|!loadedOverview/);
 assert.match(local,/renderCurrentView\(loadedOverview\)/);
 assert.doesNotMatch(local,/\b(refresh|call)\(/);
 assert.match(ops,/window\.history\.replaceState/);
 assert.match(ops,/window\.addEventListener\("popstate"/);
 assert.doesNotMatch(css,/grid-column:2;grid-row:1\/3/);
 assert.match(css,/\.opc-detail-nav a\{[^}]*min-height:44px/);
});

test("operations adopts canonical experience feedback and places action work before secondary metrics",()=>{
 const page=read("platform-operations.html"),ops=read("js/core/platform-operations.mjs"),css=read("css/platform-operations.css");
 assert.ok(page.indexOf('id="opc-attention-title"')<page.indexOf('id="opc-integrations"'));
 assert.ok(page.indexOf('id="opc-integrations"')<page.indexOf('id="opc-visuals"'));
 assert.match(ops,/import \{setApplicationState,beginContentLoading\} from "\.\/application-state\.mjs\?v=20261227-ux1"/);
 assert.match(ops,/setApplicationState\(\$\("opc-status"\),state,value\)/);
 assert.match(ops,/status\("Loading audited diagnostic sample…","loading"\)/);
 assert.match(ops,/status\("Saving…","saving"\)/);
 assert.match(ops,/missing\.length\?"attention":"ready"\)/);
 assert.match(page,/id="opc-status" data-av-state="loading" role="status"/);
 assert.match(css,/#opc-status\[data-av-state=error\]/);
});

test("same-sample provider observations reuse one request and discard late results on clear",async()=>{
 const {createOperationsObservationStore}=await import("../js/core/platform-operations-attention.mjs");
 let admitted=true,calls=0,resolve,reject,settled=[];
 const store=createOperationsObservationStore({request:()=>{calls++;return new Promise((a,b)=>{resolve=a;reject=b;});},isCurrent:()=>admitted,onSettled:(action,result)=>settled.push([action,result.state])});
 const first=[],second=[];
 store.subscribe("billing_metrics",e=>first.push(e));
 assert.equal(calls,0);assert.equal(first.at(-1).state,"idle");
 let pending=store.load("billing_metrics");assert.equal(calls,1);
 store.subscribe("billing_metrics",e=>second.push(e));
 assert.equal(second.at(-1).state,"loading");
 assert.equal(await store.load("billing_metrics"),false);assert.equal(calls,1);
 resolve({generatedAt:123});assert.equal(await pending,true);
 assert.deepEqual(first.at(-1),second.at(-1));assert.equal(settled.length,1);
 const late=[];store.subscribe("billing_metrics",e=>late.push(e));assert.equal(late.at(-1).value.generatedAt,123);assert.equal(calls,1);
 pending=store.load("billing_metrics");assert.equal(calls,2);reject(Error("provider unavailable"));assert.equal(await pending,false);assert.equal(first.at(-1).state,"error");
 pending=store.load("billing_metrics");const oldResolve=resolve;store.clear();
 const next=[];store.subscribe("billing_metrics",e=>next.push(e));
 const nextPending=store.load("billing_metrics");oldResolve({generatedAt:999});assert.equal(await pending,false);
 assert.equal(next.at(-1).state,"loading");resolve({generatedAt:456});assert.equal(await nextPending,true);assert.equal(next.at(-1).value.generatedAt,456);
 admitted=false;assert.equal(await store.load("directory_metrics"),false);assert.equal(calls,4);
 await assert.rejects(store.load("create_incident"),/Unknown operations observation/);
});
test("provider loaders reuse canonical skeleton and explicitly request refresh",()=>{
 const ops=read("js/core/platform-operations.mjs");
 assert.match(ops,/endLoading=beginContentLoading\(output,\{count\}\)/);
 assert.match(ops,/if\(endLoading\)\{endLoading\(\);endLoading=null;\}/);
 assert.match(ops,/void observationStore\.load\(action\)/);
 assert.match(ops,/observationStore\.subscribe\(action,entry=>/);
 assert.match(ops,/readinessObservation\("billing",result\)\.state/);
 assert.match(ops,/readinessObservation\("infrastructure",result\)\.state/);
});

test("governance same-workspace navigation carries only compatible draft target context",async()=>{
 const {governanceRoute,governanceContext}=await import("../js/core/platform-governance-context.mjs");
 const url="https://example.test/Adminerva/platform-governance.html?view=scorecard";
 const views=["audit","scorecard","health","privacy","permission","session"];
 assert.deepEqual(governanceRoute("?view=health",url,views),{view:"health",href:"/Adminerva/platform-governance.html?view=health"});
 for(const href of ["?view=unknown","?view=health&school=school-a","?view=health&view=privacy","?view=health&workspace=platform-integrations","?view=health#target","https://other.test/Adminerva/platform-governance.html?view=health","platform-operations.html?view=health"]){
  assert.equal(governanceRoute(href,url,views),null,href);
 }
 assert.deepEqual(governanceContext({needsSchool:true,exact:true,school:"school-a",target:"account_1",reason:"private reason",evidence:{secret:true}},{needsSchool:true,exact:false}),{school:"school-a",target:""});
 assert.deepEqual(governanceContext({needsSchool:true,exact:true,school:"school-a",target:"account_1"},{needsSchool:false,exact:true}),{school:"",target:"account_1"});
 assert.deepEqual(governanceContext({needsSchool:true,exact:true,school:"../school",target:"a/b"},{needsSchool:true,exact:true}),{school:"",target:""});
 assert.deepEqual(governanceContext({needsSchool:false,exact:false,school:"school-a",target:"account_1"},{needsSchool:true,exact:true}),{school:"",target:""});
});
test("governance review switching clears evidence and requires a fresh audited request",()=>{
 const page=read("platform-governance.html"),client=read("js/core/platform-governance.mjs");
 const change=client.slice(client.indexOf("function changeReview("),client.indexOf('document.querySelector("main.opc").addEventListener'));
 assert.match(change,/!admitted\(\)\|\|busy/);
 assert.match(change,/\+\+epoch;clear\(\);selectView\(route.view\)/);
 assert.match(change,/\$\("pg-comparison"\)\.value=""/);
 assert.doesNotMatch(change,/\bapi\(|localStorage|sessionStorage/);
 assert.match(client,/beginContentLoading\(\$\("pg-loading"\),\{count:3\}\)/);
 assert.match(client,/function clear\(\)\{dismissMaintenanceDecision\(\);stopReviewLoading\(\);/);
 assert.match(client,/if\(turn!==epoch\|\|uid!==owner\)return;\s*if\(!admitted\(\)\)\{roleChanged\(\);return;\}/);
 assert.match(page,/id="pg-loading" class="pg-loading" hidden/);
 assert.match(page,/id="pg-title" tabindex="-1"/);
});

test("maintenance decision confirmation is contextual and never enables execution",async()=>{
 const {maintenanceDecision,validMaintenanceReason}=await import("../js/core/platform-governance-context.mjs");
 assert.equal(maintenanceDecision("maintenance_plan").mutation,false);
 for(const planAction of ["draft","submit","approve","cancel","record_notice","record_readiness","record_closeout"]){
  const d=maintenanceDecision("change_maintenance_plan",{planAction,revision:3});
  assert.equal(d.mutation,true);assert.match(d.context,/Reviewed revision 3/);
 }
 assert.match(maintenanceDecision("change_maintenance_plan",{planAction:"approve",revision:3}).context,/no execution/);
 assert.equal(maintenanceDecision("change_maintenance_plan",{planAction:"execute",revision:3}),null);
 assert.equal(maintenanceDecision("change_maintenance_plan",{planAction:"approve",revision:-1}),null);
 assert.equal(validMaintenanceReason("   short   "),false);
 assert.equal(validMaintenanceReason("x".repeat(301)),false);
 assert.equal(validMaintenanceReason("  Verify planning evidence  "),true);
 const client=read("js/core/platform-governance.mjs"),page=read("platform-governance.html");
 assert.match(page,/id="pg-decision-dialog" aria-labelledby="pg-decision-title"/);
 assert.match(client,/pending\.epoch!==epoch\|\|pending\.owner!==owner\|\|!admitted\(\)\|\|busy\|\|view!=="deployments"\|\|!pending\.host\.isConnected/);
 assert.match(client,/dismissMaintenanceDecision\(\);void pending\.execute\(pending\.decision\.requiresReason\?reason:/);
 assert.match(client,/action==="change_maintenance_plan"\?\{confirm:true\}:\{\}/);
 assert.doesNotMatch(client,/\b(?:prompt|confirm)\(/);
});

test("routine admin reviews no longer require typed reasons",async()=>{
 const {maintenanceDecision}=await import("../js/core/platform-governance-context.mjs");
 for(const planAction of ["draft","submit","approve","record_notice","record_readiness","record_closeout"])assert.equal(maintenanceDecision("change_maintenance_plan",{planAction,revision:1}).requiresReason,false);
 assert.equal(maintenanceDecision("change_maintenance_plan",{planAction:"cancel",revision:1}).requiresReason,true);
 assert.equal(maintenanceDecision("maintenance_plan").requiresReason,false);
 const page=read("platform-governance.html"),gov=read("js/core/platform-governance.mjs"),ops=read("js/core/platform-operations.mjs");
 assert.doesNotMatch(page,/id="pg-reason(?:-wrap)?"/);
 assert.doesNotMatch(gov,/\$\("pg-reason"\)/);
 assert.match(gov,/if\(action==="maintenance_plan"\)\{void execute/);
 assert.match(gov,/pending\.decision\.requiresReason&&!validMaintenanceReason\(reason\)/);
 for(const promptText of ["Explain why you are claiming","Reason for changing your reminder preference","Reason for reviewing aggregate reminder evidence","Explain the reminder"])assert.ok(!ops.includes(promptText));
 assert.match(ops,/reminder_policy:\["Save reminder policy","Policy change reason"/);
});

test("routine diagnostic browsing uses a fixed audit purpose; detailed histories remain scoped",()=>{
 const viewer=read("js/core/platform-logs.mjs"),page=read("platform-logs.html"),css=read("css/platform-logs.css");
 assert.match(viewer,/const ROUTINE_DIAGNOSTIC_PURPOSE="Routine platform diagnostic review"/);
 const reason=viewer.slice(viewer.indexOf("function requiredReason()"),viewer.indexOf("function account("));
 assert.match(reason,/!state.eligible\|\|!admitted\(\)/);
 assert.match(reason,/if\(state.view!=="user"\)return ROUTINE_DIAGNOSTIC_PURPOSE/);
 assert.match(reason,/value.length<12\|\|value.length>300/);
 const target=viewer.slice(viewer.indexOf("function chooseAccount("),viewer.indexOf("function chooseOverview("));
 assert.match(target,/if\(state.view!=="user"\|\|state.selectedUid!==uid\)\$\("pl-reason"\)\.value=""/);
 assert.doesNotMatch(target,/void loadAccount\(/);
 const live=viewer.slice(viewer.indexOf("function chooseLive()"),viewer.indexOf("async function loadDirectory("));
 assert.doesNotMatch(live,/startLive\(\)/);
 assert.match(viewer,/\$\("pl-reason"\)\.hidden=!individual/);
 assert.match(page,/id="pl-reason-label" for="pl-reason" hidden/);
 assert.match(css,/#pl-reason-label\[hidden\],#pl-reason\[hidden\]\{display:none!important\}/);
});

test("governance catalog finds multi-term destinations and clears stale search on selection",async()=>{
 const {governanceToolMatches}=await import("../js/core/platform-governance-context.mjs");
 assert.equal(governanceToolMatches("school privacy","Privacy Governance","School Data"),true);
 assert.equal(governanceToolMatches("privacy   school","Privacy Governance","School Data"),true);
 assert.equal(governanceToolMatches("school finance","Privacy Governance","School Data"),false);
 assert.equal(governanceToolMatches("","Audit Log","Governance"),true);
 const source=read("js/core/platform-governance.mjs"),html=read("platform-governance.html");
 assert.match(source,/resetReviewCatalog\(\);\$\("pg-tool-picker"\)\.open=false/);
 assert.match(source,/No matching reviews/);
 assert.match(html,/id="pg-tool-clear"/);
});

test("operations decisions reuse a single scoped evidence dialog and preserve exact revisions",()=>{
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 assert.doesNotMatch(ops,/\bprompt\(/);
 assert.match(page,/id="opc-evidence-dialog" aria-labelledby="opc-evidence-heading" aria-describedby="opc-evidence-target opc-evidence-consequence"/);
 assert.match(ops,/\["resolve","reopen"\]\.includes\(action\)/);
 assert.match(ops,/row\.epoch!==epoch\|\|row\.uid!==owner/);
 assert.match(ops,/reviewedAction=\{id:row.id,revision:row.revision,action,epoch,uid:owner,fields:\{\.\.\.fields\}\}/);
 assert.match(ops,/transition:"reopen",note/);
 assert.match(ops,/preventionRevision:row.fields.preventionRevision,preventionAction:row.action,note,confirm:true/);
 assert.match(ops,/policyRevision!==row.revision/);
 assert.match(ops,/reminderPolicy\?\.revision!==row.revision/);
 assert.match(ops,/decision.revision!==revision/);
 assert.ok(page.indexOf('id="opc-attention-list"')<page.indexOf('id="opc-continuity-summary"'));
 assert.ok(page.indexOf('id="opc-attention-list"')<page.indexOf('id="opc-acceptance-guide"'));
});

test("compact platform navigation keeps the canonical catalog and direct management handoffs",async()=>{
 const {compactPlatformNavigation}=await import("../js/core/navigation-ia.mjs");
 const make=(id,route)=>[id,id,route,{future:false}];
 const groups=[{name:"Access",items:[make("audit-log","platform-governance.html?view=audit"),make("security-events","platform-governance.html?view=security"),make("platform-admin-access","system-users.html?workspace=platform-governance")]},{name:"Other",items:[make("governance-roles","owner-schools.html"),make("incident-response","platform-operations.html?view=details#opc-incidents"),make("resource-trend-review","platform-governance.html?view=trends")]}];
 const before=JSON.stringify(groups);
 const compact=compactPlatformNavigation(groups,"platform-governance","platform-governance.html?view=security");
 assert.deepEqual(compact.map(g=>g.name),["Reviews","Manage"]);
 assert.deepEqual(compact[0].items.map(x=>x[0]),["audit-log","security-events"]);
 assert.deepEqual(compact[1].items.map(x=>x[0]),["platform-admin-access","governance-roles","incident-response"]);
 assert.equal(JSON.stringify(groups),before);
 assert.equal(compactPlatformNavigation(groups,"platform-admin",""),groups);
 assert.match(read("js/core/adminerva-nav.js"),/compactPlatformNavigation\(ia.groups,activeWorkspaceId,currentRoute\)/);
});
test("operations reminder confirmations require no typed explanation and retain explicit audited decisions",()=>{
 const ops=read("js/core/platform-operations.mjs"),html=read("platform-operations.html");
 assert.doesNotMatch(ops,/\b(?:prompt|confirm)\(/);
 assert.match(ops,/openEvidenceForm\(\{revision\},"reminder_preference",\{enabled\}\)/);
 assert.match(ops,/openEvidenceForm\(row,"acknowledge_reminder"\)/);
 assert.match(ops,/openEvidenceForm\(row,"queue_reminder"\)/);
 assert.match(ops,/\$\("opc-evidence-note"\)\.disabled=max===0;\$\("opc-evidence-note"\)\.required=max>0/);
 assert.match(ops,/decision.revision!==revision\|\|decision.enabled!==enabled/);
 assert.match(ops,/incidentId:row.id,revision:row.revision,confirm:true/);
 assert.match(html,/id="opc-evidence-note-wrap"/);
});
test("action shortcuts prioritize urgent and personal work without duplicate controls",()=>{
 const ops=read("js/core/platform-operations.mjs"),html=read("platform-operations.html");
 assert.match(ops,/filterIncidentFollowups\(worklist.followups,"mine",owner\)\.length/);
 assert.match(ops,/\["Urgent unassigned",snap.unassignedUrgent,"unassigned_urgent"\],\["My reviews due",mineDue,"mine_due"\],\["My active cases",mine,"mine"\],\["Review targets due",snap.reviewDue,"review_due"\],\["All active cases",snap.active,"all"\]/);
 assert.match(ops,/card\.setAttribute\("aria-pressed"/);
 assert.doesNotMatch(html,/id="opc-review-unassigned"/);
});

test("compact navigation retains every canonical governance review and updates the shared shell",()=>{
 const nav=read("js/core/navigation-ia.mjs"),page=read("platform-governance.html"),gov=read("js/core/platform-governance.mjs"),ops=read("js/core/platform-operations.mjs");
 const section=nav.slice(nav.indexOf('ws("platform-governance"'),nav.indexOf('ws("platform-integrations"'));
 const views=[...section.matchAll(/platform-governance\.html\?view=([a-z_]+)/g)].map(m=>m[1]);
 assert.ok(views.length>=30);
 for(const view of views)assert.ok(page.includes('platform-governance.html?view='+view+'"'),view);
 assert.match(gov,/if\(view==="audit"\)\$\("pg-tool-picker"\)\.open=true/);
 assert.match(gov,/governanceRoute\(location.href,admittedReviewHref,Object.keys\(views\)\)/);
 for(const client of [gov,ops])assert.match(client,/document.dispatchEvent\(new CustomEvent\("adminerva:navigation-context-changed"\)\)/);
});

test("personal due work is limited to the verified owner and known due cycles",async()=>{
 const {filterIncidentFollowups,normalizeOperationsPreferences}=await import("../js/core/platform-operations-attention.mjs");
 const rows=[{id:"mine-due",ownership:{state:"assigned",uid:"owner"},reviewAge:{state:"review_due"}},{id:"mine-unknown",ownership:{state:"assigned",uid:"owner"},reviewAge:{state:"unknown"}},{id:"other",ownership:{state:"assigned",uid:"other"},reviewAge:{state:"review_due"}},{id:"unassigned",ownership:{state:"unassigned"},reviewAge:{state:"review_due"}}];
 assert.deepEqual(filterIncidentFollowups(rows,"mine_due","owner").map(r=>r.id),["mine-due"]);
 assert.deepEqual(filterIncidentFollowups(rows,"mine_due",""),[]);
 assert.equal(normalizeOperationsPreferences({ownership:"mine_due"}).ownership,"mine_due");
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 assert.match(ops,/item.title\|\|"Incident "\+item.id/);
 assert.match(ops,/status\("Loading exact incident history…","loading"\)/);
 assert.match(page,/option value="mine_due"/);
});

test("incident continuation is exact, contextual and never changes the reviewed target",async()=>{
 const {incidentReviewContinuation}=await import("../js/core/platform-operations-attention.mjs");
 for(const action of ["change_incident","change_incident_ownership","change_preventive_action","acknowledge_incident_reminder","queue_incident_reminder"]){
  assert.equal(incidentReviewContinuation(action,{incidentId:"case-1"},"case-1",true),"case-1");
  assert.equal(incidentReviewContinuation(action,{incidentId:"case-2"},"case-1",true),null);
  assert.equal(incidentReviewContinuation(action,{incidentId:"case-1"},"case-1",false),null);
 }
 assert.equal(incidentReviewContinuation("update_monitoring",{incidentId:"case-1"},"case-1",true),null);
 assert.equal(incidentReviewContinuation("change_incident",{incidentId:"../case"},"../case",true),null);
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 assert.match(ops,/if\(turn!==epoch\|\|uid!==owner\|\|!valid\(\)\|\|hours!==windowHours\(\)\)return false/);
 assert.match(ops,/if\(!refreshed\)\{status\(receipt\+" Overview refresh failed/);
 assert.match(ops,/if\(reviewId&&current\(\)&&!busy\)\{const opened=await history\(\{id:reviewId\},null,receipt\+" "\+overviewStatus\)/);
 assert.match(ops,/result\?\.incidentId!==expectedId\|\|\(result.incident\?result.incident.id!==expectedId:!pattern\)/);
 assert.match(ops,/function clear\(\)\{historyIncidentId=null/);
 assert.match(page,/id="opc-history-dialog" aria-labelledby="opc-history-heading"/);
 assert.match(page,/id="opc-history-receipt" role="status"/);
});

test("operations and governance dark surfaces follow the device palette with readable status text",()=>{
 const css=read("css/platform-operations.css"),shared=read("css/platform-admin-workflow.css"),dark=shared.slice(shared.indexOf("@media (prefers-color-scheme: dark)"))+"\n"+css.slice(css.indexOf("@media (prefers-color-scheme: dark)"));
 const token=name=>{const found=dark.match(new RegExp("--"+name+":(#[0-9a-f]{6})"));assert.ok(found,name);return found[1]};
 const luminance=hex=>hex.slice(1).match(/../g).map(s=>parseInt(s,16)/255).map(v=>v<=0.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
 const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
 for(const bg of ["av-bg","av-surface","av-surface-muted"])for(const fg of ["av-ink","av-muted","opc-link","opc-danger","opc-warning","opc-healthy"])assert.ok(contrast(token(fg),token(bg))>=4.5,fg+" / "+bg);
 assert.ok(contrast("#ffffff",token("av-primary"))>=4.5);
 assert.ok(contrast(token("opc-focus"),token("av-surface"))>=3);
 assert.match(dark,/:is\(\.opc,\.pl-shell,\.pu-shell,\.pu-dialog,\.own-shell\[data-home-experience="platform"\]\)\{[\s\S]*color-scheme:dark/);
 assert.match(dark,/forced-colors:active/);
 assert.match(dark,/data-coverage=partial/);
 for(const path of ["platform-operations.html","platform-governance.html"])assert.match(read(path),/platform-operations\.css\?v=20261229-admin-theme1/);
});

test("platform directories and logs reuse scoped theme without changing diagnostic authority",()=>{
 const shared=read("css/platform-admin-workflow.css"),logs=read("css/platform-logs.css"),ops=read("css/platform-operations.css");
 const marker=/css\/platform-admin-workflow\.css\?v=([A-Za-z0-9][A-Za-z0-9._-]*)["']/;
 const versions=[];
 for(const path of ["platform-operations.html","platform-governance.html","platform-logs.html","system-users.html","owner-schools.html"]){const match=read(path).match(marker);assert.ok(match,path+" must reference versioned shared platform CSS");versions.push(match[1]);}
 assert.equal(new Set(versions).size,1,"shared platform surfaces must use one cache version");
 assert.equal((shared.match(/--av-bg:#0d1929/g)||[]).length,1);
 assert.doesNotMatch(ops,/--av-bg:#0d1929/);
 assert.match(logs,/\.pl-shell :is\(\.pl-flag\[data-level=failure\]/);
 assert.match(logs,/data-coverage=unsampled/);
 assert.match(logs,/\.pl-shell \.pl-filter-status\{max-height:none;overflow-wrap:anywhere\}/);
 assert.match(logs,/\.pl-shell :is\(\.pl-console-toolbar \.pl-button,[^}]+min-height:44px/);
 assert.match(shared,/\.pu-dialog \.pu-btn\{min-height:44px/);
 assert.match(shared,/\.pu-shell \.pu-account-row \.pu-btn\{width:100%\}/);
});

test("registry uses shared theme and directories batch their presentation",()=>{
 const shared=read("css/platform-admin-workflow.css"),owner=read("js/core/owner-school-registry.mjs"),users=read("js/core/platform-users.mjs");
 assert.match(shared,/\.own-shell \.own-list button\[aria-pressed=true\]/);
 assert.match(shared,/\.own-shell #owner-onboarding \.own-onboard-actions\{display:grid/);
 const schools=owner.slice(owner.indexOf("function renderSchoolList()"),owner.indexOf('byId("owner-open-selected").addEventListener'));
 assert.match(schools,/const fragment=document.createDocumentFragment\(\)/);
 assert.match(schools,/schoolList.replaceChildren\(fragment\)/);
 assert.match(schools,/choose\(school.schoolId\)/);
 const render=users.slice(users.indexOf("function render()"),users.indexOf("async function loadAll()"));
 assert.match(render,/const filters=\{query:el\("pu-search"\)/);
 assert.match(render,/for\(const item of items\)/);
 assert.match(render,/if\(visible\(item,filters\)\)rows.push\(item\)/);
 assert.match(render,/for\(const \[id,value\] of Object.entries\(metrics\)\)/);
 assert.match(render,/list.replaceChildren\(fragment\)/);
 assert.doesNotMatch(render,/items.filter\(/);
 assert.match(render,/rows.slice\(start,end\)/);
 assert.match(read("owner-schools.html"),/owner-school-registry\.mjs\?v=[A-Za-z0-9][A-Za-z0-9._-]*["']/);
 assert.match(read("system-users.html"),/platform-users\.mjs\?v=[A-Za-z0-9][A-Za-z0-9._-]*["']/);
});


test("diagnostic read presentation rejects malformed or cross-account samples",()=>{
 const start=viewer.indexOf("function diagnosticPage("),end=viewer.indexOf("function logReadStatus(",start);
 const pageCheck=new Function(viewer.slice(start,end)+";return diagnosticPage;")();
 const row={id:"event-1",ownerUid:"account-a"};
 const account={targetUid:"account-a",events:[row],accountAudit:[],hasMore:false};
 assert.deepEqual(pageCheck(account,"user","account-a"),[row]);
 assert.throws(()=>pageCheck(account,"user","account-b"),/Unexpected diagnostic response/);
 assert.throws(()=>pageCheck({...account,events:undefined},"user","account-a"),/Unexpected diagnostic response/);
 assert.throws(()=>pageCheck({...account,events:[null]},"user","account-a"),/Unexpected diagnostic response/);
 const global={scope:"all_recorded_account_events",events:[],hasMore:false};
 assert.deepEqual(pageCheck(global,"global"),[]);
 assert.throws(()=>pageCheck({...global,hasMore:true},"global"),/Unexpected diagnostic response/);
 assert.throws(()=>pageCheck(global,"live"),/Unexpected diagnostic response/);
 assert.deepEqual(pageCheck({scope:"account_activity_index",accounts:[{ownerUid:"a"}],hasMore:false},"recent"),[{ownerUid:"a"}]);
 assert.match(viewer,/const fresh=diagnosticPage\(result,"user",selected\);\s*if\(!older\)/);
 assert.match(viewer,/Previously loaded records are still shown; this read did not refresh them/);
 assert.match(viewer,/\$\("pl-events"\)\.setAttribute\("aria-busy",String\(state.loading\)\)/);
 assert.match(viewer,/!live.baseline\?"Connecting":"Watching"/);
});

test("diagnostic live filters capture a single control snapshot and batch visible DOM updates",()=>{
 const elements={"pl-level":{value:"failure"},"pl-module":{value:""},"pl-event-search":{value:"Trace-7"}};
 const start=viewer.indexOf("function liveFilterSnapshot()"),end=viewer.indexOf("function liveLine(",start);
 const snapshot=new Function("$","severity","labelFor",viewer.slice(start,end)+";return liveFilterSnapshot;")(id=>elements[id],v=>v,uid=>uid);
 const match=snapshot(),row={ownerUid:"a",severity:"failure",traceId:"trace-7"};
 elements["pl-level"].value="normal";
 assert.ok(match(row));assert.equal(snapshot()(row),false);
 assert.equal(match({...row,traceId:"different"}),false);
 for(const name of ["renderAccounts","renderAudit","renderEvents","renderLive"]){
   const part=viewer.slice(viewer.indexOf("function "+name+"("));
   assert.match(part,/document.createDocumentFragment\(\)/);
 }
 assert.match(viewer,/host.append\(fragment\);\s*\/\/ At most LIVE_MAX_LINES/);
 assert.match(viewer,/diagnosticClockFormats\[index\]\?\?=new Intl.DateTimeFormat/);
 assert.match(page,/id="pl-events" aria-busy="false"/);
});

test("operations batches pure presentation without detaching provider observation subscribers",()=>{
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 for(const [start,end] of [["function renderWorklist","function renderReviewMetrics"],["function renderReviewMetrics","function renderAttention"],["function render(data)","function renderCurrentView"],["function renderIncidents","function syncCurrentRoute"]]){
  const part=ops.slice(ops.indexOf(start),ops.indexOf(end));
  assert.match(part,/document\.createDocumentFragment\(\)/);
  assert.match(part,/replaceChildren\(fragment\)/);
 }
 const detail=ops.slice(ops.indexOf("function renderDetails"),ops.indexOf("function ownershipLabel"));
 assert.match(detail,/!firstIncidentByFingerprint\.has\(key\)/);
 assert.match(detail,/firstIncidentByFingerprint\.get\(row\.key\)/);
 assert.match(detail,/patterns\.replaceChildren\(patternFragment\)/);
 const visuals=ops.slice(ops.indexOf("function renderVisuals"),ops.indexOf("function renderCloudLoader"));
 assert.doesNotMatch(visuals,/createDocumentFragment/);
 assert.match(ops,/if\(!output\.isConnected\)return/);
 assert.match(ops,/manilaDateTime\?\?=new Intl\.DateTimeFormat/);
 assert.match(page,/platform-operations\.mjs\?v=20261229-render3/);
});

test("incident creation has in-dialog pending state and offline outcomes remain unconfirmed",()=>{
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 assert.match(page,/id="opc-dialog" aria-labelledby="opc-dialog-title"/);
 assert.match(page,/id="opc-incident-form-status" role="status"/);
 assert.match(ops,/setApplicationState\(\$\("opc-incident-form-status"\),"saving","Creating incident…"\)/);
 assert.match(ops,/opc-close","opc-title","opc-severity","opc-description"\]\)\$\(id\)\.disabled=busy/);
 assert.match(ops,/\$\("opc-dialog"\)\.addEventListener\("cancel",event=>\{if\(busy\)event\.preventDefault\(\);\}\)/);
 assert.match(ops,/Connection lost; operation not confirmed\. Reconnect and check the current record before retrying/);
 assert.match(ops,/Overview refresh failed; reload before any further action/);
});

test("action center hides irrelevant owner filtering and announces bounded case pagination",()=>{
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 const source=ops.slice(ops.indexOf("function renderWorklist()"),ops.indexOf("function renderReviewMetrics"));
 const make=()=>({dataset:{},children:[],append(...values){this.children.push(...values)},get childElementCount(){return this.children.length},replaceChildren(...values){this.children=values},querySelectorAll(){return []}});
 const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id)};
 get("opc-action-filter").value="alerts";get("opc-owner-filter").value="mine";get("opc-followup-page").value="0";
 const followups=Array.from({length:6},(_,i)=>({id:String(i),reviewAge:{state:"unknown"}}));
 let calls=0;
 const render=new Function("$","document","worklist","filterIncidentFollowups","owner","node","button","ownershipLabel","when",source+";return renderWorklist;")(get,{createDocumentFragment:make},{followups,alerts:[],gaps:[]},(rows,filter)=>{calls++;assert.equal(filter,"mine");return rows;},"account-a",make,make,()=>"",()=>"");
 render();
 assert.equal(calls,0);assert.equal(get("opc-owner-filter-wrap").hidden,true);assert.equal(get("opc-owner-filter").disabled,true);assert.equal(get("opc-followup-summary").hidden,true);
 get("opc-action-filter").value="followups";render();
 assert.equal(calls,1);assert.equal(get("opc-owner-filter-wrap").hidden,false);assert.equal(get("opc-owner-filter").disabled,false);assert.equal(get("opc-owner-filter").value,"mine");
 assert.equal(get("opc-followup-summary").textContent,"Showing 1–5 of 6 matching active incident(s)");
 get("opc-followup-page").value="1";render();
 assert.equal(get("opc-followup-summary").textContent,"Showing 6–6 of 6 matching active incident(s)");assert.equal(get("opc-followup-next").disabled,true);
 assert.match(page,/id="opc-followup-summary" role="status" aria-live="polite" aria-atomic="true"/);
 assert.match(page,/id="opc-owner-filter-wrap"/);
});

test("incident decision dialog identifies exact case and gives actionable field feedback",()=>{
 const ops=read("js/core/platform-operations.mjs"),page=read("platform-operations.html");
 assert.match(ops,/typeof row\.title==="string"&&row\.title\.trim\(\)/);
 assert.match(ops,/\$\("opc-evidence-save"\)\.textContent=title/);
 assert.match(ops,/\$\("opc-evidence-cancel"\)\.disabled=busy/);
 assert.match(ops,/opc-evidence-note-wrap","opc-resolution-fields","opc-handover-fields"\]\)\$\(id\)\.inert=busy/);
 assert.match(ops,/Describe the reported cause \(at least 12 characters\), or choose Unknown\."\);\$\("opc-cause-note"\)\.focus\(\)/);
 assert.match(ops,/verification limitation \(at least 12 characters\)\."\);\$\("opc-verification-note"\)\.focus\(\)/);
 assert.match(ops,/row\.epoch!==epoch\|\|row\.uid!==owner/);
 assert.match(page,/id="opc-evidence-form" aria-busy="false"/);
 assert.match(page,/id="opc-evidence-form-status" role="status" aria-live="polite"/);
});
