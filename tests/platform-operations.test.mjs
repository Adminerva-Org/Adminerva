import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {createPlatformOperationsService,vendorProbe}=require("../functions/platform-operations.js");
const PATTERN="a".repeat(20),REASON="Investigate operational failure sample";
const request=(action,extra={},uid="owner")=>({auth:{uid,token:{email:uid+"@example.test",email_verified:true}},data:{action,reason:REASON,...extra}});
function fixture({unavailableSource="",cloudMetrics,billingMetrics,deploymentBody,deploymentJobs,diagnosticTrends}={}){
 const docs=new Map([["platform_admins/owner",{role:"platform_admin",status:"active"}]]);let seq=0,clock=1000000;
 const ref=path=>({path,id:path.split("/").at(-1),get:async()=>{if(unavailableSource==="health"&&path==="platform_operations/latest_probe")throw Error("Temporary probe read failure");return snap(path);}});
 const snap=path=>({id:path.split("/").at(-1),exists:docs.has(path),data:()=>docs.get(path)});
 const children=path=>[...docs.keys()].filter(key=>key.startsWith(path+"/")&&!key.slice(path.length+1).includes("/")).map(snap);
 const query=(path,filters=[],cap=Infinity)=>({where:(field,op,value)=>{assert.equal(op,"==");return query(path,[...filters,[field,value]],cap);},limit:n=>query(path,filters,n),get:async()=>{const rows=children(path).filter(doc=>filters.every(([field,value])=>doc.data()[field]===value)).slice(0,cap);return {docs:rows,size:rows.length};}});
 const db={doc:ref,collection:path=>({...query(path),doc:()=>ref(path+"/auto_"+(++seq)),add:async value=>docs.set(path+"/auto_"+(++seq),value),orderBy:()=>({limit:n=>({get:async()=>({docs:children(path).slice(0,n),size:Math.min(n,children(path).length)})})})}),
 runTransaction:async cb=>cb({get:async r=>typeof r.path==="string"?snap(r.path):r.get(),create:(r,v)=>{assert.equal(docs.has(r.path),false);docs.set(r.path,v);},update:(r,v)=>docs.set(r.path,{...docs.get(r.path),...v}),set:(r,v)=>docs.set(r.path,v)})};
 const reads=[];
 const diagnostics={service:async req=>{reads.push(req);if(req.data.action===unavailableSource)throw Error("Temporary diagnostic read failure");if(req.data.action==="global_impact")return {windowHours:24,eventsSampled:7,truncated:true,clusters:[{key:PATTERN,module:"studio",action:"api_failed",errorCode:"unavailable",severity:"failure",observedAccounts:3,observedEvents:5,firstAt:100,lastAt:200}]};if(req.data.action==="global_trends"&&diagnosticTrends)return diagnosticTrends;return {eventsSampled:7};}};
 const auth={listUsers:async()=>({users:[]}),getUsers:async ids=>({users:ids.map(({uid})=>({uid,emailVerified:true,disabled:false,email:"private@example.test"}))})};
 const fetcher=async url=>({ok:true,json:async()=>url.includes("/jobs?")?deploymentJobs?.[url.match(/runs\/(\d+)\/jobs/)?.[1]]:url.includes("/actions/runs")?deploymentBody:url.includes("google")?[]:{status:{indicator:"none"}}});
 const api=createPlatformOperationsService({db,auth,diagnostics,FieldValue:{serverTimestamp:()=>clock},fetcher,now:()=>clock,cloudMetrics,billingMetrics});
 return {api,docs,reads,advance:ms=>clock+=ms};
}
test("operations reads use the canonical reason-audited queries and reject non-platform accounts",async()=>{
 const {api,reads}=fixture();
 await assert.rejects(api(request("overview",{},"teacher")),/System Administrator/);
 assert.equal(reads.length,0);
 const result=await api(request("overview",{reason:undefined}));
 assert.equal(result.incidents.length,0);
 assert.deepEqual(reads.map(r=>r.data.action),["global_impact","global_trends"]);
 assert.ok(reads.every(r=>r.data.reason==="Routine platform operations review"&&r.auth.uid==="owner"));
});
test("pattern incidents use server evidence, deduplicate, revision-check and retain history",async()=>{
 const {api,docs}=fixture();
 const fields={title:"Studio cloud failure",description:"Investigate repeated failures.",severity:"high",fingerprint:PATTERN,observedAccounts:999};
 const created=(await api(request("create_incident",fields))).incident;
 assert.equal(created.diagnosticEvidence.observedAccounts,3);
 assert.equal(created.diagnosticEvidence.truncated,true);
 await assert.rejects(api(request("create_incident",fields)),/already exists/);
 await assert.rejects(api(request("create_incident",{...fields,fingerprint:"b".repeat(20)})),/no longer in/);
 const change={incidentId:created.id,transition:"resolve",note:"Confirmed issue no longer observed.",revision:1};
 await assert.rejects(api(request("change_incident",change,"teacher")),/System Administrator/);
 assert.equal((await api(request("change_incident",change))).incident.status,"resolved");
 await assert.rejects(api(request("change_incident",{...change,transition:"reopen"})),/changed/);
 assert.equal((await api(request("change_incident",{...change,transition:"reopen",revision:2}))).incident.status,"open");
 assert.equal((await api(request("incident_history",{incidentId:created.id}))).history.length,3);
 assert.equal([...docs.keys()].filter(x=>x.startsWith("platform_operations_incidents/")&&!x.includes("/history/")).length,1);
});
test("service probes are rate limited, malformed public status is not healthy, and no provider response payload is returned",async()=>{
 const {api,advance}=fixture();
 const result=await api(request("run_probes"));
 assert.equal(result.services.length,8);
 assert.equal(result.services.find(x=>x.id==="cloud_billing").state,"not_monitored");
 await assert.rejects(api(request("run_probes")),/one minute/);
 advance(60000);assert.equal((await api(request("run_probes"))).services.length,8);
 const bad=await vendorProbe("google_cloud_status",async()=>({ok:true,json:async()=>({secret:"private"})}),()=>1);
 assert.equal(bad.state,"unavailable");assert.doesNotMatch(JSON.stringify(bad),/private/);
});

const {deriveInsights,recordJob}=require("../functions/platform-operations-insights.js");
test("bounded monitoring separates server recurrence and rejects partial baseline buckets",()=>{
 const hour=3600000,now=10*hour;
 const buckets=Array.from({length:10},(_,i)=>({at:i*hour,serverReturned:i===9?15:30,serverFailures:i===9?10:1,serverWarnings:0,backendDurationSample:30,backendDurationP95Ms:i===9?1000:200}));
 const impact={clusters:[{key:PATTERN,module:"studio",action:"api_failed",observedEvents:5,observedAccounts:3,serverFailures:3,serverFailureAccounts:2},{key:"b".repeat(20),observedEvents:9,observedAccounts:3}]};
 const trends={series:buckets,bucketHours:1,windowEndAt:now,truncated:false,clientReleases:[{release:"new",events:30,failures:10,observedAccounts:3},{release:"old",events:60,failures:1,observedAccounts:5}]};
 const result=deriveInsights(impact,trends,now);
 assert.equal(result.summary.serverCandidates,1);assert.equal(result.anomalies.length,2);assert.equal(result.releaseLeads.length,1);
 assert.equal(deriveInsights(impact,{...trends,truncated:true,oldestSampleAt:8*hour},now).anomalies.length,0);
 assert.equal(deriveInsights(impact,{...trends,windowEndAt:9.5*hour},now).anomalies.length,0);
 assert.equal(result.collection.quotaState,"not_measured");
});
test("job receipts preserve handler return and original exception without private payloads",async()=>{
 const {docs}=fixture();let t=1000;
 const db={doc:path=>({path}),runTransaction:async fn=>fn({get:async ref=>({data:()=>docs.get(ref.path)}),set:(ref,row)=>docs.set(ref.path,row)})};
 const result=await recordJob({db,name:"platformDiagnosticRetention",run:async()=>{t+=50;return {private:"not stored"};},now:()=>t});
 assert.equal(result.private,"not stored");assert.equal(docs.get("platform_operations/job_platformDiagnosticRetention").durationMs,50);
 const error=new Error("private payload");
 await assert.rejects(recordJob({db,name:"platformDiagnosticRetention",run:async()=>{throw error;},now:()=>++t}),e=>e===error);
 assert.equal(docs.get("platform_operations/job_platformDiagnosticRetention").status,"failed");
 assert.doesNotMatch(JSON.stringify([...docs.values()]),/private payload|not stored/);
 const broken={...db,runTransaction:async()=>{throw Error("telemetry unavailable");}};
 assert.equal(await recordJob({db:broken,name:"platformDiagnosticRetention",run:async()=>42}),42);
});

const {runMonitoring,updateMonitoring}=require("../functions/platform-operations-monitor.js");
test("scheduled automation is policy gated, deduplicates and rejects client-only evidence",async()=>{
 const {docs}=fixture();let t=10*3600000,seq=0,calls=0;
 const ref=path=>({path,id:path.split("/").at(-1),get:async()=>snap(path)});
 const snap=path=>({exists:docs.has(path),data:()=>docs.get(path)});
 const db={doc:ref,collection:path=>({doc:()=>ref(path+"/auto_"+(++seq))}),runTransaction:async fn=>fn({get:async r=>snap(r.path),set:(r,v)=>docs.set(r.path,v),create:(r,v)=>{assert.ok(!docs.has(r.path));docs.set(r.path,v);},update:(r,v)=>docs.set(r.path,{...docs.get(r.path),...v})})};
 const FieldValue={serverTimestamp:()=>t};
 const c={key:PATTERN,module:"api",action:"api_failed",errorCode:"internal",observedAccounts:3,observedEvents:4,serverFailures:3,serverFailureAccounts:2,serverFirstAt:t-200,serverLastAt:t-100,firstAt:t-200,lastAt:t-100};
 const diagnostics={operationalSample:async()=>{calls++;return {impact:{clusters:[c,{...c,key:"b".repeat(20),serverFailures:0}],windowHours:24,truncated:true,eventsSampled:10},trends:{eventsSampled:10,truncated:false,series:[],windowEndAt:t}};}};
 const run=()=>runMonitoring({db,FieldValue,diagnostics,now:()=>t,fetcher:async()=>({ok:true,json:async()=>({workflow_runs:[]})})});
 assert.equal((await run()).skipped,true);assert.equal(calls,0);
 await updateMonitoring({db,FieldValue,uid:"owner",purpose:REASON,input:{revision:0,automatedChecks:true,automaticIncidents:true,dailyDigest:true}});
 assert.equal((await run()).created,1);assert.equal((await run()).skipped,true);
 const id="platform_operations_incidents/pattern_"+PATTERN;
 assert.equal(docs.get(id).source,"automated");assert.ok(docs.has("platform_operations/latest_digest"));
 t+=3600000;c.serverLastAt=t-100;assert.equal((await run()).created,0);
 docs.set(id,{...docs.get(id),status:"resolved",resolvedAt:t});
 t+=3*3600000;c.serverFirstAt=t-200;c.serverLastAt=t-100;
 assert.equal((await run()).created,1);assert.equal(docs.get(id).diagnosticEvidence.serverFirstAt,10*3600000-200);
 assert.equal(docs.get(id).revision,2);
 await updateMonitoring({db,FieldValue,uid:"owner",purpose:REASON,input:{revision:1,automatedChecks:false,automaticIncidents:false,dailyDigest:false}});
 t+=3600000;assert.equal((await run()).skipped,true);
});
test("monitoring settings reject non-platform callers and conflicting revisions",async()=>{
 const {api}=fixture();
 const input={revision:0,automatedChecks:true,automaticIncidents:true,dailyDigest:true};
 await assert.rejects(api(request("update_monitoring",input,"teacher")),/System Administrator/);
 await api(request("update_monitoring",input));
 await assert.rejects(api(request("update_monitoring",input)),/changed/);
 await assert.rejects(api(request("update_monitoring",{...input,revision:1,automatedChecks:false})),/Enable scheduled checks/);
});

const {observeDeployments,correlateDeployments}=require("../functions/platform-operations-deployments.js");
test("release analysis uses verified workflow completion metadata and excludes clipped or spanning buckets",async()=>{
 const hour=3600000,at=8*hour,sha="c".repeat(40);
 const row={path:".github/workflows/firebase-deploy.yml",head_branch:"main",status:"completed",conclusion:"success",head_sha:sha,id:15,updated_at:new Date(4.5*hour).toISOString()};
 const observed=await observeDeployments({at,fetcher:async()=>({ok:true,json:async()=>({workflow_runs:[row,{...row,id:16,head_branch:"feature"},{...row,id:17,conclusion:"failure"}]})})});
 assert.equal(observed.runs.length,1);
 const series=Array.from({length:8},(_,i)=>({at:i*hour,serverReturned:i>=5?20:29,serverFailures:i>=5?10:1,serverWarnings:0,clientObserved:0,clientFailures:0}));
 const trends={series,bucketHours:1,windowEndAt:at,truncated:false};
 const lead=correlateDeployments(observed,trends)[0];assert.equal(lead.state,"regression_lead");assert.equal(lead.beforeSample,90);assert.equal(lead.afterSample,90);
 assert.equal(correlateDeployments(observed,{...trends,truncated:true,oldestSampleAt:4*hour})[0].state,"insufficient_coverage");
 assert.equal((await observeDeployments({at,fetcher:async()=>{throw Error("offline");}})).state,"unavailable");
});

const {probeJudge0}=require("../functions/platform-operations.js");
test("compiler health requires a real matching synthetic result; upstream rejection is not healthy",async()=>{
 const bad=await probeJudge0(async()=>({ok:false,status:530}),()=>1);
 assert.equal(bad.state,"unavailable");assert.match(bad.note,/530/);
 const requests=[];
 const good=await probeJudge0(async(url,options)=>{requests.push({url,options});return {ok:true,status:200,text:async()=>JSON.stringify(requests.length===1?{token:"synthetic"}:{status:{id:3,description:"Accepted"},stdout:"42\n"})};},()=>1);
 assert.equal(good.state,"healthy");assert.match(JSON.parse(requests[0].options.body).source_code,/System.out.println\(42\)/);assert.equal(requests.length,2);
 assert.doesNotMatch(JSON.stringify(good),/synthetic.*token|public class Main/);
});

test("routine incident acknowledgement needs no typed note, but resolution remains justified",async()=>{const {api}=fixture();const row=(await api(request("create_incident",{title:"Service failure",description:"Repeated service outage.",severity:"high"}))).incident;const ack=await api(request("change_incident",{incidentId:row.id,revision:1,transition:"acknowledge"}));assert.equal(ack.incident.status,"acknowledged");await assert.rejects(api(request("change_incident",{incidentId:row.id,revision:2,transition:"resolve"})),/Resolution or reopening note/);});


test("Operations Center retains independent sources when a diagnostic or probe read fails",async()=>{
 const {api}=fixture({unavailableSource:"global_impact"});
 const result=await api(request("overview"));
 assert.equal(result.sources.impact,"unavailable");assert.equal(result.impact,null);assert.equal(result.insights,null);assert.equal(result.sources.trends,"available");assert.deepEqual(result.incidents,[]);assert.ok(Array.isArray(result.jobs));
 const partial=await fixture({unavailableSource:"health"}).api(request("overview"));
 assert.equal(partial.sources.health,"unavailable");assert.ok(partial.impact);assert.ok(partial.insights);
 await assert.rejects(api(request("overview",{windowHours:123})),/supported monitoring window/);
});


test("scheduled invocation receipts distinguish skipped work, unknown and unavailable sources",async()=>{
 const {readJobs}=require("../functions/platform-operations-insights.js");
 const {readMonitoring,runScheduledMonitoring}=require("../functions/platform-operations-monitor.js");
 const docs=new Map(),ref=path=>({path,id:path.split("/").at(-1),get:async()=>{if(path.endsWith("job_pilotResearchRetention")||path.endsWith("latest_digest"))throw Error("unavailable");return {data:()=>docs.get(path)};}});
 const db={doc:ref,runTransaction:async fn=>fn({get:r=>r.get(),set:(r,v)=>docs.set(r.path,v)})};
 let calls=0;
 await runScheduledMonitoring({db,FieldValue:{serverTimestamp:()=>1000},diagnostics:{operationalSample:async()=>{calls++;}},now:()=>1000});
 assert.equal(calls,0);assert.equal(docs.get("platform_operations/job_platformOperationsMonitoring").status,"skipped");
 const jobs=await readJobs(db,1000);assert.equal(jobs.find(row=>row.name==="pilotResearchRetention").status,"unavailable");assert.equal(jobs.find(row=>row.name==="pilotResearchRetention").consecutiveFailures,null);assert.equal(jobs.find(row=>row.name==="platformOperationsMonitoring").status,"skipped");assert.equal(jobs.find(row=>row.name==="monitoringMaintenance").status,"not_observed");
 const monitoring=await readMonitoring(db);assert.equal(monitoring.sources.digest,"unavailable");assert.equal(monitoring.policy.automatedChecks,false);
});

 test("scheduled announcement worker uses canonical five-minute operations receipts",async()=>{
 const {JOBS,recordJob,readJobs}=require("../functions/platform-operations-insights.js");
 assert.equal(JOBS.scheduledAnnouncements,5);
 const docs=new Map(),db={doc:path=>({path,get:async()=>({data:()=>docs.get(path)})}),runTransaction:async fn=>fn({get:async ref=>({data:()=>docs.get(ref.path)}),set:(ref,row)=>docs.set(ref.path,row)})};
 let runs=0;await recordJob({db,name:"scheduledAnnouncements",run:async()=>{runs++;return {published:1};},now:()=>1000});
 assert.equal(runs,1);assert.equal((await readJobs(db,1000)).find(x=>x.name==="scheduledAnnouncements").status,"returned");
 });

test("infrastructure metrics use platform authorization, approved time windows and audit",async()=>{
 let calls=0;
 const {api,docs}=fixture({cloudMetrics:async hours=>{calls++;return {state:"available",hours};}});
 await assert.rejects(api(request("infrastructure_metrics",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("infrastructure_metrics",{windowHours:1})),/supported monitoring window/);
 assert.equal(calls,0);
 assert.equal((await api(request("infrastructure_metrics",{windowHours:24,projectId:"untrusted-project"}))).hours,24);
 assert.equal(calls,1);
 assert.ok([...docs.values()].some(row=>row.action==="infrastructure_metrics_viewed"&&row.actorUid==="owner"));
});
test("cloud metrics reader is opt-in, project constrained, bounded and never fills absent intervals with zero",async()=>{
 const {createCloudMetricsReader,CATALOG}=require("../functions/platform-cloud-metrics.js");
 let calls=0,clock=Date.UTC(2026,11,13,12,10);
 const fetcher=async(url,options)=>{
  calls++;const u=new URL(url);
  assert.equal(u.hostname,"monitoring.googleapis.com");
  assert.equal(u.pathname,"/v3/projects/test-project/timeSeries");
  assert.match(u.searchParams.get("filter"),/resource.labels.project_id = "test-project"/);
  const utilization=/container\/(cpu|memory)\/utilizations/.test(u.searchParams.get("filter"));
  const storage=u.searchParams.get("filter").includes("storage/v2/total_bytes");
  assert.equal(u.searchParams.get("aggregation.crossSeriesReducer"),utilization?"REDUCE_MAX":"REDUCE_SUM");
  assert.equal(u.searchParams.get("aggregation.perSeriesAligner"),utilization?"ALIGN_PERCENTILE_95":storage?"ALIGN_MEAN":"ALIGN_SUM");
  assert.equal(options.headers.Authorization,"Bearer test-token");
  return {ok:true,json:async()=>({timeSeries:[{points:[{interval:{endTime:u.searchParams.get("interval.endTime")},value:utilization?{doubleValue:.75}:storage?{doubleValue:1048576}:{int64Value:"0"}}]}]})};
 };
 const opts={projectId:"test-project",getToken:async()=>"test-token",fetcher,now:()=>clock};
 assert.equal((await createCloudMetricsReader(opts)(24)).state,"not_configured");assert.equal(calls,0);
 const read=createCloudMetricsReader({...opts,enabled:true});
 const result=await read(24);assert.equal(calls,CATALOG.length);
 assert.equal(result.metrics[0].state,"partial");assert.equal(result.metrics[0].total,0);
 assert.equal(result.metrics[0].points[0].value,null);assert.equal(result.metrics[0].points.at(-1).value,0);
 const cpu=result.metrics.find(m=>m.id==="cpu"),storage=result.metrics.find(m=>m.id==="storage");
 assert.equal(cpu.summaryValue,75);assert.equal(cpu.total,null);assert.equal(cpu.statistic,"peak_p95");
 assert.equal(storage.summaryValue,1048576);assert.equal(storage.total,null);assert.equal(storage.statistic,"latest_mean");
 assert.equal((await read(24)).generatedAt,result.generatedAt);assert.equal(calls,CATALOG.length);
 const denied=await createCloudMetricsReader({...opts,enabled:true,fetcher:async()=>({ok:false,status:403})})(24);
 assert.ok(denied.metrics.every(row=>row.state==="permission_denied"&&row.total===null));
 const clipped=await createCloudMetricsReader({...opts,enabled:true,fetcher:async()=>({ok:true,json:async()=>({nextPageToken:"more"})})})(24);
 assert.ok(clipped.metrics.every(row=>row.state==="incomplete"&&row.total===null));
});

test("directory summaries are bounded, independently available and never disclose identities",async()=>{
 const {readDirectoryMetrics}=require("../functions/platform-directory-metrics.js");
 const db={collection(name){
  assert.equal(name,"platform_schools");
  return {limit(n){assert.equal(n,1001);return {get:async()=>({docs:[{id:"secret-school",data:()=>({state:"active",displayName:"private school name"})},{data:()=>({state:"unknown-new-state"})}]})};}};
 }};
 const auth={listUsers:async(n,token)=>{assert.equal(n,1000);return token?{users:[{uid:"private-c",disabled:true}]}:{users:[{uid:"private-a",emailVerified:true,email:"private@example.test"},{uid:"private-b",emailVerified:false}],pageToken:"next"};}};
 const result=await readDirectoryMetrics({db,auth,now:()=>100});
 assert.equal(result.schools.total,2);assert.equal(result.accounts.total,3);
 assert.deepEqual(result.accounts.groups.map(r=>r.value),[1,1,1]);
 assert.equal(result.schools.groups.find(r=>r.label==="unknown").value,1);
 assert.doesNotMatch(JSON.stringify(result),/private|secret-school/);
 const partial=await readDirectoryMetrics({db,auth:{listUsers:async()=>{throw Error("denied");}}});
 assert.equal(partial.schools.state,"available");assert.equal(partial.accounts.state,"unavailable");assert.equal(partial.accounts.total,null);
 const capped=await readDirectoryMetrics({db,auth:{listUsers:async(n,token)=>{const page=Number(token||0);return {users:Array.from({length:n},(_,i)=>({uid:"account-"+page+"-"+i,emailVerified:true})),pageToken:String(page+1)};}}});
 assert.equal(capped.accounts.state,"partial");assert.equal(capped.accounts.total,10000);
});
test("directory metrics action requires platform authority and records audit",async()=>{
 const {api,docs}=fixture();
 await assert.rejects(api(request("directory_metrics",{},"teacher")),/System Administrator/);
 const result=await api(request("directory_metrics"));
 assert.equal(result.accounts.state,"available");assert.equal(result.accounts.total,0);
 assert.ok([...docs.values()].some(row=>row.action==="directory_metrics_viewed"&&row.actorUid==="owner"));
});
test("scheduled job charts distinguish latest state, completed receipt history and missing coverage",async()=>{
 const {scheduledJobMetrics}=await import("../js/core/platform-operations-visuals.mjs");
 assert.equal(scheduledJobMetrics({sources:{jobs:"unavailable"},jobs:[]}).available,false);
 const m=scheduledJobMetrics({sources:{jobs:"available"},jobs:[{name:"a",status:"failed",stale:true,history:[{status:"failed",finishedAt:2},{status:"returned",finishedAt:1}]},{name:"b",status:"skipped",history:[{status:"skipped",finishedAt:3}]},{name:"c",status:"not_observed"}]});
 assert.equal(m.stale,1);assert.equal(m.states.find(r=>r.label==="not_observed").value,1);
 assert.equal(m.outcomes.find(r=>r.label==="returned").value,1);assert.equal(m.outcomes.find(r=>r.label==="skipped").value,1);
 assert.deepEqual(m.jobs[0].history.map(r=>r.finishedAt),[1,2]);
});

test("billing metrics are platform-authorized, audited and constrained to accepted windows",async()=>{
 let calls=0;
 const {api,docs}=fixture({billingMetrics:async hours=>{calls++;return {state:"reported",hours};}});
 await assert.rejects(api(request("billing_metrics",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("billing_metrics",{windowHours:2})),/supported monitoring window/);
 assert.equal(calls,0);
 assert.equal((await api(request("billing_metrics",{windowHours:168,view:"untrusted"}))).hours,168);
 assert.equal(calls,1);assert.ok([...docs.values()].some(row=>row.action==="billing_metrics_viewed"&&row.actorUid==="owner"));
});
test("billing reader rejects incomplete reports, caps queries and keeps currencies separate",async()=>{
 const {createBillingReader}=require("../functions/platform-billing-metrics.js");
 let calls=0;
 const opts={projectId:"test-project",view:"test-project.finance.daily_costs",location:"US",getToken:async()=>"test-token",now:()=>Date.UTC(2026,11,13,12)};
 const row=(...values)=>({f:values.map(v=>({v}))});
 const fetcher=async(url,init)=>{
  calls++;assert.equal(new URL(url).hostname,"bigquery.googleapis.com");
  const body=JSON.parse(init.body);
  assert.equal(body.maximumBytesBilled,"104857600");
  assert.match(body.query,/WHERE project_id=@project/);
  assert.equal(body.queryParameters.find(p=>p.name==="project").parameterValue.value,"test-project");
  return {ok:true,json:async()=>({jobComplete:true,totalRows:"2",rows:[row("2026-12-12","USD","10","-3"),row("2026-12-12","PHP","500","-10")]})};
 };
 assert.equal((await createBillingReader({...opts,fetcher})(24)).state,"not_configured");assert.equal(calls,0);
 const read=createBillingReader({...opts,fetcher,enabled:true});
 const data=await read(24);assert.equal(data.state,"reported");assert.equal(data.totals.find(x=>x.currency==="USD").net,7);assert.equal(data.totals.find(x=>x.currency==="PHP").net,490);assert.equal(data.endExclusive,"2026-12-13");
 await read(24);assert.equal(calls,1);
 assert.equal((await createBillingReader({...opts,enabled:true,fetcher:async()=>({ok:true,json:async()=>({jobComplete:false})})})(24)).state,"incomplete");
 assert.equal((await createBillingReader({...opts,enabled:true,fetcher:async()=>({ok:true,json:async()=>({jobComplete:true,totalRows:"0"})})})(24)).state,"no_data");
});

test("overview exposes only non-secret integration configuration and never contacts providers",async()=>{
 const {createCloudMetricsReader}=require("../functions/platform-cloud-metrics.js");
 const {createBillingReader}=require("../functions/platform-billing-metrics.js");
 let calls=0;const never=async()=>{calls++;throw Error("provider must not be called");};
 const cloudMetrics=createCloudMetricsReader({enabled:true,projectId:"test-project",getToken:never,fetcher:never});
 const billingMetrics=createBillingReader({enabled:true,projectId:"test-project",view:"secret-project.private_dataset.private_view",location:"US",getToken:never,fetcher:never});
 const {api}=fixture({cloudMetrics,billingMetrics});
 await assert.rejects(api(request("overview",{},"teacher")),/System Administrator/);
 const response=await api(request("overview"));
 assert.deepEqual(response.integrations,{infrastructure:"configured",billing:"configured",presence:"not_implemented"});
 assert.equal(calls,0);assert.doesNotMatch(JSON.stringify(response.integrations),/private|secret-project|test-project/);
 assert.equal(createCloudMetricsReader().configuration(),"disabled");
 assert.equal(createCloudMetricsReader({enabled:true}).configuration(),"incomplete");
 assert.equal(createBillingReader().configuration(),"disabled");
 assert.equal(createBillingReader({enabled:true,projectId:"test-project",getToken:never}).configuration(),"incomplete");
});

test("governance reads require platform authority, audit reasons and never expose raw payloads",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_audit/a",{action:"platform_admin_granted",actorUid:"owner",targetUid:"other",createdAt:100,reason:"private reason",details:{token:"secret"}});
 docs.set("platform_operations_audit/b",{action:"incident_created",actorUid:"owner",resourceId:"incident",createdAt:200});
 await assert.rejects(api(request("governance_audit",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_access",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_audit",{reason:"short"})),/12/);
 const result=await api(request("governance_audit"));
 assert.deepEqual(result.rows.map(r=>r.action),["incident_created","platform_admin_granted"]);
 assert.doesNotMatch(JSON.stringify(result),/private reason|secret/);
 const access=await api(request("governance_access"));
 assert.equal(access.coverage,"explicit_platform_grants_only");
 assert.equal(access.grants[0].identity,"enabled_verified");
 assert.doesNotMatch(JSON.stringify(access),/private@example/);
 assert.ok([...docs.values()].some(row=>row.action==="governance_audit_viewed"));
 assert.ok([...docs.values()].some(row=>row.action==="governance_access_reviewed"));
});
test("bounded governance readers disclose unavailable sources and caps without inventing identities",async()=>{
 const {readPlatformAudit,readPrivilegedAccess}=require("../functions/platform-governance-read.js");
 const docs=Array.from({length:101},(_,i)=>({id:"id-"+i,data:()=>({action:"test",createdAt:100+i,role:"platform_admin",status:"active"})}));
 const db={collection:name=>({orderBy:()=>({limit:()=>({get:async()=>{if(name==="platform_operations_audit")throw Error("unavailable");return {docs};}})}),limit:()=>({get:async()=>({docs})})})};
 const audit=await readPlatformAudit(db);assert.equal(audit.rows.length,100);assert.equal(audit.sources[0].capped,true);assert.equal(audit.sources[1].state,"unavailable");
 const grants=await readPrivilegedAccess(db,{getUsers:async()=>{throw Error("unavailable");}});assert.equal(grants.capped,true);assert.equal(grants.grants.length,100);assert.ok(grants.grants.every(g=>g.identity==="unavailable"));
});

test("security event review is authorized, audited and limited to recorded security actions",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_audit/security-a",{action:"platform_admin_granted",actorUid:"owner",targetUid:"other",createdAt:100,reason:"secret reason",details:{token:"private"}});
 docs.set("platform_audit/security-b",{action:"platform_account_password_reset_link_generated",actorUid:"owner",targetUid:"other",createdAt:200,details:{url:"private"}});
 docs.set("platform_operations_audit/ordinary",{action:"incident_created",actorUid:"owner",createdAt:300});
 await assert.rejects(api(request("governance_security",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_security",{reason:"short"})),/12/);
 const result=await api(request("governance_security"));
 assert.equal(result.coverage,"administrative_audit_sample_only");
 assert.ok(result.scannedRows>=3);
 assert.deepEqual(result.rows.map(r=>r.category),["account_recovery","privileged_access"]);
 assert.doesNotMatch(JSON.stringify(result),/secret reason|private|incident_created/);
 assert.ok([...docs.values()].some(row=>row.action==="governance_security_viewed"&&row.actorUid==="owner"));
});

test("exact-account reviews require platform authority, school scope and purpose; no live session claims",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_schools/school-a",{state:"active"});
 docs.set("schools/school-a/memberships/target",{schoolId:"school-a",status:"active",roles:["teacher","unknown"]});
 docs.set("platform_admins/target",{role:"platform_admin",status:"archived"});
 const input={targetUid:"target",schoolId:"school-a"};
 await assert.rejects(api(request("governance_permission",input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_session",input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_permission",{...input,reason:"short"})),/12/);
 await assert.rejects(api(request("governance_permission",{...input,targetUid:"../bad"})),{code:"invalid-argument"});
 const review=await api(request("governance_permission",input));
 assert.deepEqual(review.roles,["teacher"]);assert.equal(review.ordinarySchoolAccess,true);assert.equal(review.explicitPlatformGrant,"not_active");
 docs.get("schools/school-a/memberships/target").schoolId="school-b";
 const mismatch=await api(request("governance_permission",input));assert.deepEqual(mismatch.roles,[]);assert.equal(mismatch.ordinarySchoolAccess,false);
 docs.get("platform_schools/school-a").state="suspended";
 docs.get("schools/school-a/memberships/target").schoolId="school-a";
 assert.equal((await api(request("governance_permission",input))).ordinarySchoolAccess,false);
 const session=await api(request("governance_session",{targetUid:"target"}));assert.equal(session.activeSessions,null);assert.equal(session.lastSignInAt,null);
 assert.doesNotMatch(JSON.stringify([review,session]),/private@example/);
 assert.ok([...docs.values()].some(row=>row.action==="governance_permission_viewed"&&row.targetUid==="target"&&row.schoolId==="school-a"));
 assert.ok([...docs.values()].some(row=>row.action==="governance_session_viewed"&&row.targetUid==="target"));
});

test("operational feature controls and emergency monitoring pause are scoped, audited and revision checked",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_operations/monitoring_policy",{revision:4,automatedChecks:true,automaticIncidents:true,dailyDigest:true,monthlyBudgetPHP:400});
 await assert.rejects(api(request("governance_controls",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_pause_monitoring",{revision:4,confirmPause:true},"teacher")),/System Administrator/);
 const controls=await api(request("governance_controls"));
 assert.equal(controls.revision,4);assert.equal(controls.automatedChecks,true);assert.equal(controls.monthlyBudgetPHP,undefined);
 await assert.rejects(api(request("governance_pause_monitoring",{revision:4})),{code:"invalid-argument"});
 await assert.rejects(api(request("governance_pause_monitoring",{revision:3,confirmPause:true})),{code:"failed-precondition"});
 const paused=await api(request("governance_pause_monitoring",{revision:4,confirmPause:true,automatedChecks:true}));
 assert.equal(paused.policy.revision,5);assert.equal(paused.policy.automatedChecks,false);assert.equal(paused.policy.automaticIncidents,false);assert.equal(paused.policy.dailyDigest,false);
 assert.equal(docs.get("platform_operations/monitoring_policy").monthlyBudgetPHP,400);
 assert.ok([...docs.values()].some(row=>row.action==="monitoring_policy_changed"&&row.actorUid==="owner"&&row.revision===5));
});
test("school rollout and integrity reviews never return private configuration or cross-school records",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_schools/school-a",{state:"pilot",productionAuthorized:false,compatibilityMode:"v4_only",aiEnabled:false,secret:"private-secret"});
 docs.set("schools/school-a/memberships/admin-a",{schoolId:"school-a",status:"active",roles:["school_admin"]});
 docs.set("schools/school-a/people/student-private",{schoolId:"school-a",kind:"student",status:"active",displayName:"Private Name"});
 docs.set("schools/school-a/private_config/ai",{enabled:true,apiKey:"private-secret"});
 docs.set("schools/school-b/memberships/admin-b",{schoolId:"school-b",status:"active",roles:["school_admin"]});
 await assert.rejects(api(request("governance_integrity",{schoolId:"school-a"},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_rollout",{schoolId:"../bad"})),{code:"invalid-argument"});
 const rollout=await api(request("governance_rollout",{schoolId:"school-a"}));assert.equal(rollout.state,"pilot");assert.equal(rollout.productionAuthorized,false);assert.equal(rollout.storageEnabled,null);
 const review=await api(request("governance_integrity",{schoolId:"school-a"}));assert.equal(review.coverage,"bounded_setup_relationship_review");assert.equal(review.steps.find(s=>s.id==="school_admin").count,1);
 assert.ok(!review.steps.some(s=>s.id==="school_ai"||s.id==="file_policy"));
 assert.doesNotMatch(JSON.stringify([rollout,review]),/private-secret|Private Name|student-private|admin-b/);
 assert.ok([...docs.values()].some(row=>row.action==="governance_integrity_viewed"&&row.schoolId==="school-a"));
});

test("directory findings reuse canonical reconciliation and expose only aggregate categories",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_schools/school-a",{state:"pilot",compatibilityMode:"v4_only",provisioningMode:"standard"});
 docs.set("schools/school-a/people/person-a",{schoolId:"school-a",kind:"student",status:"active",authUid:"private-account",displayName:"Private Name"});
 docs.set("schools/school-a/people/person-b",{schoolId:"school-a",kind:"student",status:"active",authUid:"private-account"});
 docs.set("schools/school-a/enrollments/enrollment-a",{schoolId:"school-a",status:"active",personId:"missing-person",offeringId:"missing-offering"});
 docs.set("schools/school-b/people/person-x",{schoolId:"school-b",kind:"student",status:"active",authUid:"private-account"});
 const input={schoolId:"school-a",mode:"repair"};
 await assert.rejects(api(request("governance_directory_findings",input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_directory_findings",{...input,mode:"execute"})),/supported directory review/);
 await assert.rejects(api(request("governance_directory_findings",{...input,reason:"short"})),/12/);
 const before=[...docs.entries()].filter(([k])=>k.startsWith("schools/"));
 const result=await api(request("governance_directory_findings",input));
 assert.equal(result.repairExecutable,false);assert.equal(result.findings.find(f=>f.type==="duplicate_auth_person_link").observedCount,1);
 assert.equal(result.findings.find(f=>f.type==="enrollment_dependency").observedCount,1);
 assert.doesNotMatch(JSON.stringify(result),/Private Name|private-account|person-a|person-b|missing-person|school-b/);
 assert.deepEqual([...docs.entries()].filter(([k])=>k.startsWith("schools/")),before);
 const identity=await api(request("governance_directory_findings",{...input,mode:"identity"}));assert.ok(identity.findings.every(f=>f.category==="identity"));
 assert.ok([...docs.values()].some(r=>r.action==="governance_directory_findings_viewed"&&r.schoolId==="school-a"&&r.resourceId==="repair"));
});
test("directory projection preserves truncation and rejects inconsistent scope",()=>{
 const {projectDirectoryReview}=require("../functions/platform-governance-read.js");
 const report={schoolId:"school-a",truncated:true,counts:{total:200},issues:[{type:"duplicate_auth_person_link",label:"private name",targetUid:"secret"},{type:"unknown_future_type",detail:"secret"}]};
 const result=projectDirectoryReview(report,"school-a","identity");assert.equal(result.truncated,true);assert.equal(result.totalDirectoryIssues,200);assert.equal(result.unclassified,1);assert.equal(result.findings[0].observedCount,1);assert.doesNotMatch(JSON.stringify(result),/private name|secret/);
 assert.throws(()=>projectDirectoryReview(report,"school-b","identity"),{code:"failed-precondition"});
});

test("recovery metadata reviews are exact-school, reason-audited and never certify restoration",async()=>{
 const {api,docs,advance}=fixture();
 const {POLICY_SCHEMA}=require("../functions/school-file-policy.js");
 const {EXPORT_SCHEMA,CATEGORY_NAMES}=require("../functions/school-data-export.js");
 const schoolId="school-a",root="schools/"+schoolId+"/",receiptPath=root+"private_config/continuity_export",policyPath=root+"private_config/file_policy",hash="a".repeat(64);
 docs.set("platform_schools/"+schoolId,{state:"active",storageEnabled:true,compatibilityMode:"v4_only",firstAdminUid:"private-admin"});
 docs.set(policyPath,{schema:POLICY_SCHEMA,schoolId,enabled:true,supportAttachmentsEnabled:true,retentionDays:90,maxBytes:1048576,revision:2,updatedByUid:"private-admin"});
 docs.set(receiptPath,{schema:EXPORT_SCHEMA,schoolId,bundleSha256:hash,categoryIntegrity:Object.fromEntries(CATEGORY_NAMES.map(k=>[k,{count:1,sha256:hash}])),revision:3,preparedAt:1000000,preparedByUid:"private-admin"});
 const run=mode=>api(request("governance_recovery_review",{schoolId,mode}));
 await assert.rejects(api(request("governance_recovery_review",{schoolId,mode:"backup"},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_recovery_review",{schoolId,mode:"restore"})),/supported recovery review/);
 await assert.rejects(api(request("governance_recovery_review",{schoolId,mode:"backup",reason:"short"})),/12/);
 await assert.rejects(api(request("governance_recovery_review",{schoolId:"../bad",mode:"backup"})),{code:"invalid-argument"});
 const before=[...docs.entries()].filter(([k])=>k.startsWith("schools/"));
 const backup=await run("backup"),storage=await run("storage"),schema=await run("schema");
 assert.equal(backup.rows.find(r=>r.id==="receipt_freshness").state,"reviewed");
 assert.equal(backup.rows.find(r=>r.id==="backup_availability").state,"not_measured");
 assert.equal(storage.rows.find(r=>r.id==="storage_registry").state,"reviewed");
 assert.equal(storage.rows.find(r=>r.id==="objects").state,"not_measured");
 assert.equal(schema.rows.find(r=>r.id==="cutover_decisions").state,"not_recorded");
 assert.ok([backup,storage,schema].every(r=>r.repairExecutable===false));
 assert.doesNotMatch(JSON.stringify([backup,storage,schema]),/private-admin|a{64}/);
 assert.deepEqual([...docs.entries()].filter(([k])=>k.startsWith("schools/")),before);
 advance(86400001);assert.equal((await run("backup")).rows.find(r=>r.id==="receipt_freshness").state,"attention");
 docs.set(policyPath,{...docs.get(policyPath),schoolId:"school-b"});
 assert.equal((await run("storage")).rows.find(r=>r.id==="file_policy_schema").state,"attention");
 assert.ok([...docs.values()].some(r=>r.action==="governance_recovery_reviewed"&&r.schoolId===schoolId&&r.resourceId==="backup"));
});
test("academic review does not interpret empty or revised layouts as verified grades",async()=>{
 const {api,docs}=fixture();const schoolId="school-a",root="schools/"+schoolId+"/";
 docs.set("platform_schools/"+schoolId,{state:"active",compatibilityMode:"v4_only"});
 const run=()=>api(request("governance_recovery_review",{schoolId,mode:"academic"}));
 assert.equal((await run()).rows.find(r=>r.id==="missing_policy").state,"not_recorded");
 docs.set(root+"class_records/offering-a",{schoolId,revision:4,columns:[],privateName:"Private grade data"});
 docs.set(root+"class_record_finalizations/offering-a",{schoolId,revision:1,sheetRevision:3});
 const result=await run();
 assert.equal(result.rows.find(r=>r.id==="layout_revision").state,"attention");
 assert.equal(result.rows.find(r=>r.id==="missing_policy").state,"attention");
 assert.equal(result.rows.find(r=>r.id==="grade_evidence").state,"not_measured");
 assert.doesNotMatch(JSON.stringify(result),/offering-a|Private grade data/);
});

test("recovery cases are scoped to the exact institution and do not expose case notes",async()=>{
 const {api,docs}=fixture();const schoolId="school-a";docs.set("platform_schools/"+schoolId,{state:"active"});
 docs.set("platform_operations_incidents/case-a",{schoolId,status:"investigating",severity:"high",revision:2,updatedAt:100,source:"manual",description:"Private case notes"});
 docs.set("platform_operations_incidents/case-b",{schoolId:"school-b",status:"open",severity:"critical",revision:1,updatedAt:200,description:"Foreign case"});
 docs.set("platform_operations_incidents/case-global",{schoolId:"",status:"open",revision:1,updatedAt:300});
 await assert.rejects(api(request("governance_recovery_cases",{schoolId},"teacher")),/System Administrator/);
 const result=await api(request("governance_recovery_cases",{schoolId}));
 assert.equal(result.coverage,"recent_incident_sample");assert.deepEqual(result.cases.map(r=>r.id),["case-a"]);assert.equal(result.cases[0].status,"investigating");
 assert.doesNotMatch(JSON.stringify(result),/Private case notes|Foreign case|case-b|case-global/);
 assert.equal(docs.get("platform_operations_incidents/case-a").revision,2);
});
test("monitoring rollback is a revision-bound comparison of recorded flags only",async()=>{
 const {api,docs}=fixture();const policyPath="platform_operations/monitoring_policy",auditPath="platform_operations_audit/old-policy";
 docs.set(policyPath,{revision:3,automatedChecks:false,automaticIncidents:false,dailyDigest:false,monthlyBudgetPHP:400});
 docs.set(auditPath,{action:"monitoring_policy_changed",revision:2,automatedChecks:true,automaticIncidents:true,dailyDigest:false,reason:"Private reason",createdAt:100});
 docs.set("platform_operations_audit/bad-policy",{action:"monitoring_policy_changed",revision:1,automatedChecks:false,automaticIncidents:true,dailyDigest:false,createdAt:80});
 docs.set("platform_operations_audit/wrong-event",{action:"incident_created",revision:1,automatedChecks:true,automaticIncidents:false,dailyDigest:false});
 await assert.rejects(api(request("governance_config_history",{},"teacher")),/System Administrator/);
 const history=await api(request("governance_config_history"));assert.equal(history.current.revision,3);assert.equal(history.records.find(r=>r.id==="old-policy").previewAvailable,true);assert.equal(history.records.find(r=>r.id==="bad-policy").previewAvailable,false);
 assert.doesNotMatch(JSON.stringify(history),/Private reason/);
 const run=(auditId,expectedRevision)=>api(request("governance_rollback_preview",{auditId,expectedRevision}));
 await assert.rejects(run("old-policy",2),{code:"failed-precondition"});await assert.rejects(run("bad-policy",3),{code:"failed-precondition"});await assert.rejects(run("wrong-event",3),{code:"failed-precondition"});await assert.rejects(run("../old-policy",3),{code:"invalid-argument"});
 const preview=await run("old-policy",3);assert.equal(preview.executable,false);assert.equal(preview.enablesMonitoring,true);assert.equal(preview.changes.filter(r=>r.changed).length,2);
 assert.equal(docs.get(policyPath).revision,3);assert.equal(docs.get(policyPath).automatedChecks,false);assert.equal(docs.get(policyPath).monthlyBudgetPHP,400);
 assert.ok([...docs.values()].some(r=>r.action==="governance_rollback_preview_viewed"&&r.resourceId==="old-policy"));
});
test("migration review distinguishes standard provisioning from historical attestations",async()=>{
 const {api,docs}=fixture();docs.set("platform_schools/school-a",{state:"active",provisioningMode:"legacy_migration",compatibilityMode:"v4_only",cutoverAttestations:{migrationReconciled:true},cutoverReason:"Private migration reason"});
 docs.set("platform_schools/school-b",{state:"active",provisioningMode:"standard",compatibilityMode:"v4_only"});
 const run=schoolId=>api(request("governance_migration_review",{schoolId}));const a=await run("school-a"),b=await run("school-b");
 assert.equal(a.rows.find(r=>r.id==="migrationReconciled").state,"reviewed");assert.equal(a.rows.find(r=>r.id==="migration_evidence").state,"not_measured");assert.equal(a.repairExecutable,false);
 assert.equal(b.rows.find(r=>r.id==="legacy_scope").state,"not_applicable");assert.ok(!b.rows.some(r=>r.id==="migrationReconciled"));
 assert.doesNotMatch(JSON.stringify(a),/Private migration reason/);assert.equal(docs.get("platform_schools/school-a").compatibilityMode,"v4_only");
});

test("deployment evidence is bounded to successful main frontend/backend workflows and does not certify release",async()=>{
 const make=(kind,id,sha,overrides={})=>({path:kind==="frontend"?"dynamic/pages/pages-build-deployment":".github/workflows/firebase-deploy.yml",id,head_sha:sha,head_branch:"main",status:"completed",conclusion:"success",updated_at:new Date(900000-id*1000).toISOString(),...overrides});
 const sha="a".repeat(40),other="b".repeat(40);
 const {api,docs}=fixture({deploymentBody:{workflow_runs:[make("frontend",1,sha),make("backend",2,other),make("frontend",3,sha,{head_branch:"feature"}),make("backend",4,sha,{conclusion:"failure"}),make("frontend",5,sha,{path:".github/workflows/ci.yml"})]}});
 const run=mode=>api(request("governance_infrastructure_review",{mode}));
 await assert.rejects(api(request("governance_infrastructure_review",{mode:"deployments"},"teacher")),/System Administrator/);
 await assert.rejects(run("redeploy"),/supported infrastructure review/);
 const history=await run("deployments");assert.deepEqual(history.runs.map(r=>r.runId),[1,2]);assert.equal(history.relationship,"different_workflow_sha");assert.equal(history.installedVersionVerified,false);
 const release=await run("release");assert.equal(release.releaseCertified,false);assert.equal(release.latest.frontend.sha,sha);assert.equal(release.latest.backend.sha,other);assert.deepEqual(release.runs,[]);
 assert.ok([...docs.values()].some(r=>r.action==="governance_infrastructure_reviewed"&&r.resourceId==="release"));
 const unavailable=await fixture().api(request("governance_infrastructure_review",{mode:"release"}));assert.equal(unavailable.state,"unavailable");assert.equal(unavailable.relationship,"insufficient_evidence");
});
test("scheduled jobs and dependencies show recorded receipts without executing jobs or returning raw notes",async()=>{
 const {api,docs,advance}=fixture();advance(7200000);
 docs.set("platform_operations/job_scheduledAnnouncements",{status:"failed",startedAt:1000000,finishedAt:1001000,durationMs:1000,consecutiveFailures:2,history:[{startedAt:1000000,finishedAt:1001000,status:"failed",durationMs:1000,error:"Private job failure"}]});
 docs.set("platform_operations/job_unknown",{status:"returned",startedAt:1000000});
 docs.set("platform_operations/latest_probe",{at:1000000,services:[{id:"firestore",state:"healthy",latencyMs:25,note:"Private probe note"},{id:"firebase_auth",state:"healthy"},{id:"firebase_auth",state:"degraded"},{id:"unknown",state:"healthy"}]});
 const before=[...docs.entries()].filter(([k])=>k.startsWith("platform_operations/"));
 const run=mode=>api(request("governance_infrastructure_review",{mode}));const jobs=await run("jobs"),deps=await run("dependencies");
 const job=jobs.jobs.find(r=>r.name==="scheduledAnnouncements");assert.equal(job.status,"failed");assert.equal(job.stale,true);assert.equal(job.history.length,1);assert.ok(!jobs.jobs.some(r=>r.name==="unknown"));assert.equal(jobs.schedulerConfigurationVerified,false);
 assert.equal(deps.olderThanHour,true);assert.equal(deps.services.find(r=>r.id==="firestore").state,"healthy");assert.equal(deps.services.find(r=>r.id==="firebase_auth").state,"not_observed");assert.equal(deps.liveTopologyVerified,false);
 assert.doesNotMatch(JSON.stringify([jobs,deps]),/Private job failure|Private probe note/);assert.deepEqual([...docs.entries()].filter(([k])=>k.startsWith("platform_operations/")),before);
});

test("resource and capacity review preserves partial intervals and project scope",async()=>{
 const end=86400000*2,clock=end+600000;let calls=0;
 const {api,docs,advance}=fixture({cloudMetrics:async hours=>{assert.equal(hours,24);calls++;return {state:"partial",scope:"configured_project_only",windowStartAt:end-86400000,windowEndAt:end,metrics:[{id:"cpu",unit:"percent",statistic:"peak_p95",state:"partial",summaryValue:81,summaryAt:end,points:[{value:81},{value:null}]},{id:"reads",unit:"count",statistic:"sum",state:"available",total:120,points:[{value:120}]},{id:"storage",unit:"bytes",statistic:"latest_mean",state:"no_data",summaryValue:null,points:[]},{id:"unknown",unit:"count",statistic:"sum",state:"available",total:400}]};}});advance(clock-1000000);
 const run=mode=>api(request("governance_resource_review",{mode}));
 await assert.rejects(api(request("governance_resource_review",{mode:"resources"},"teacher")),/System Administrator/);assert.equal(calls,0);
 await assert.rejects(run("assign"),/supported resource review/);
 const resources=await run("resources"),capacity=await run("capacity");assert.equal(resources.metrics.length,9);assert.equal(resources.metrics.find(r=>r.id==="reads").value,120);assert.equal(capacity.metrics.find(r=>r.id==="cpu").observedIntervals,1);assert.equal(capacity.metrics.find(r=>r.id==="cpu").expectedIntervals,2);assert.equal(capacity.metrics.find(r=>r.id==="storage").value,null);assert.equal(capacity.capacityLimitVerified,false);assert.equal(resources.tenantAllocationVerified,false);assert.ok(!resources.metrics.some(r=>r.id==="unknown"));
 assert.ok([...docs.values()].some(r=>r.action==="governance_resource_reviewed"&&r.resourceId==="capacity"));
 const unknown=await fixture().api(request("governance_resource_review",{mode:"resources"}));assert.ok(unknown.metrics.every(r=>r.value===null));
});
test("budget comparison uses complete reported month-to-date PHP coverage without currency conversion",async()=>{
 const now=Date.parse("2026-12-04T12:00:00Z");let series=[{day:"2026-11-30",currency:"PHP",gross:1000,credits:0},...["01","02","03"].map(d=>({day:"2026-12-"+d,currency:"PHP",gross:110,credits:-10}))];
 const {api,docs,advance}=fixture({billingMetrics:async hours=>{assert.equal(hours,720);return {state:"reported",scope:"configured_project_usage_cost",start:"2026-11-04",endExclusive:"2026-12-04",series};}});advance(now-1000000);docs.set("platform_operations/monitoring_policy",{revision:2,monthlyBudgetPHP:400});
 const run=()=>api(request("governance_resource_review",{mode:"budget"}));let result=await run();assert.equal(result.expectedDays,3);assert.equal(result.totals[0].net,300);assert.equal(result.reportedBudgetPercent,75);assert.equal(result.comparison,"reported_below_budget");assert.equal(result.finalInvoiceVerified,false);
 series=series.slice(0,-1);result=await run();assert.equal(result.state,"partial");assert.equal(result.comparison,"not_comparable");
 series.push({day:"2026-12-03",currency:"USD",gross:10,credits:0});result=await run();assert.equal(result.comparison,"not_comparable");assert.equal(result.totals.length,2);
 assert.equal(docs.get("platform_operations/monitoring_policy").monthlyBudgetPHP,400);
});
test("usage limit review exposes known configuration choices and bounded counters, not school entitlements",async()=>{
 const {api,docs,advance}=fixture();advance(7200000);const path="platform_operations/latest_monitoring";
 docs.set(path,{status:"returned",finishedAt:1000000,insights:{collection:{quotaCoverage:{day:"1970-01-01",accountsSampled:4,accountsWithCounters:3,observedAccounts:8,totalCapReached:1,normalCapReached:2,privateAccount:"private identity"}}}});
 const run=()=>api(request("governance_resource_review",{mode:"limits"}));const result=await run();assert.equal(result.diagnosticDailyLimit,300);assert.deepEqual(result.attachmentSizeOptionsBytes,[1048576,2097152,5242880]);assert.equal(result.quotaSample.olderThanHour,true);assert.equal(result.quotaSample.accountsSampled,4);assert.equal(result.providerQuotasVerified,false);assert.equal(result.schoolEntitlementsVerified,false);assert.doesNotMatch(JSON.stringify(result),/private identity/);
 docs.set(path,{...docs.get(path),status:"failed"});assert.equal((await run()).quotaSample,null);
});

test("resource trends compare complete aligned UTC weeks and expose only a fresh repeat-week scenario",async()=>{
 const day=86400000,end=Date.parse("2026-12-13T00:00:00Z");let calls=0;
 const points=(a,b)=>Array.from({length:30},(_,i)=>({at:end-(29-i)*day,value:i<23?a:b}));
 const row=(id,unit,statistic,p)=>({id,unit,statistic,state:"available",points:p,privateLabel:"private resource label"});
 let scope="configured_project_only",metrics=[row("requests","count","sum",points(10,20)),row("reads","count","sum",points(0,2)),row("cpu","percent","peak_p95",points(70,80)),row("storage","bytes","latest_mean",points(100,200)),row("unknown","count","sum",points(1,2))];
 const {api,docs,advance}=fixture({cloudMetrics:async hours=>{assert.equal(hours,720);calls++;return {state:"partial",scope,windowStartAt:end-30*day,windowEndAt:end,bucketSeconds:86400,metrics};}});
 advance(end+day/2-1000000);
 const run=()=>api(request("governance_resource_review",{mode:"trends"}));
 await assert.rejects(api(request("governance_resource_review",{mode:"trends"},"teacher")),/System Administrator/);assert.equal(calls,0);
 let result=await run();const get=id=>result.metrics.find(r=>r.id===id);
 assert.equal(result.metrics.length,9);assert.equal(get("requests").previous,70);assert.equal(get("requests").recent,140);assert.equal(get("requests").changePercent,100);assert.equal(get("requests").repeatWeekScenario,140);
 assert.equal(get("reads").previous,0);assert.equal(get("reads").changePercent,null);assert.equal(get("cpu").recent,80);assert.equal(get("cpu").repeatWeekScenario,null);assert.equal(get("storage").recent,200);assert.equal(get("storage").repeatWeekScenario,null);
 assert.equal(result.tenantAllocationVerified,false);assert.equal(result.capacityLimitVerified,false);assert.doesNotMatch(JSON.stringify(result),/private resource label|unknown/);
 assert.ok([...docs.values()].some(r=>r.action==="governance_resource_reviewed"&&r.resourceId==="trends"));
 metrics[0].points[29].value=null;result=await run();assert.equal(get("requests").recentDays,6);assert.equal(get("requests").recent,null);assert.equal(get("requests").changePercent,null);assert.equal(get("requests").repeatWeekScenario,null);
 metrics[0].points[29].value=20;metrics[0].points[28].at=metrics[0].points[29].at;result=await run();assert.equal(get("requests").state,"incomplete");
 metrics[0].points=points(10,20);advance(3*day);result=await run();assert.equal(result.stale,true);assert.equal(get("requests").recent,140);assert.equal(get("requests").repeatWeekScenario,null);
 scope="foreign_project";result=await run();assert.equal(result.sourceState,"incomplete");assert.deepEqual(result.metrics,[]);
});

test("institution resource reviews aggregate only the exact school media registry and existing policy",async()=>{
 const {api,docs}=fixture();const schoolId="school-a",root="schools/"+schoolId+"/",manifest=root+"configuration/display_media",policy=root+"private_config/file_policy";
 docs.set("platform_schools/"+schoolId,{state:"pilot",storageEnabled:true});docs.set("platform_schools/school-b",{state:"active",storageEnabled:false});
 const asset=i=>({assetId:i.toString(16).padStart(64,"0"),title:"Private poster "+i,status:i===0?"retired":"reviewed",byteLength:1000,width:20,height:20,createdByUid:"private-uid"});
 docs.set(policy,{schoolId,schema:"adminerva-school-file-policy-v1",revision:2,enabled:true,supportAttachmentsEnabled:true,maxBytes:2097152,retentionDays:90,updatedByUid:"private-uid"});
 docs.set("schools/school-b/configuration/display_media",{schoolId:"school-b",revision:1,assets:[asset(99)]});
 const run=(mode="institution-usage",id=schoolId,uid="owner")=>api(request("governance_institution_resources",{mode,schoolId:id},uid));
 await assert.rejects(run("institution-usage",schoolId,"teacher"),/System Administrator/);
 await assert.rejects(run("modify"),/supported institution resource review/);
 await assert.rejects(run("institution-usage","school-missing"),{code:"not-found"});
 let result=await run();assert.equal(result.media.state,"not_recorded");assert.equal(result.media.registeredAssets,null);assert.equal(result.filePolicy.maxBytes,2097152);assert.equal(result.filePolicy.registryAgreement,"reviewed");
 docs.set(manifest,{schoolId,revision:3,assets:Array.from({length:24},(_,i)=>asset(i))});
 const before=[...docs.entries()].filter(([k])=>k.startsWith("schools/")||k.startsWith("platform_schools/"));
 result=await run("usage-warnings");assert.equal(result.media.registeredAssets,24);assert.equal(result.media.registeredBytes,24000);assert.equal(result.media.retiredAssets,1);assert.equal(result.warnings[0].level,"advisory");
 assert.equal(result.costAttributionVerified,false);assert.equal(result.providerUsageVerified,false);assert.equal(result.enforcementChanged,false);
 assert.doesNotMatch(JSON.stringify(result),/Private poster|private-uid|school-b/);assert.deepEqual([...docs.entries()].filter(([k])=>k.startsWith("schools/")||k.startsWith("platform_schools/")),before);
 assert.ok([...docs.values()].some(r=>r.action==="governance_institution_resources_reviewed"&&r.schoolId===schoolId&&r.resourceId==="usage-warnings"));
 docs.set(manifest,{schoolId,revision:4,assets:Array.from({length:30},(_,i)=>asset(i))});assert.equal((await run("institution-quotas")).warnings[0].level,"limit_reached");
 docs.set(manifest,{schoolId:"school-b",revision:5,assets:[asset(0)]});docs.set(policy,{...docs.get(policy),schoolId:"school-b"});
 result=await run();assert.equal(result.media.state,"invalid");assert.equal(result.media.registeredBytes,null);assert.equal(result.filePolicy.maxBytes,null);assert.equal(result.warnings.length,2);
});

test("institution overview reuses bounded setup and registry evidence without exposing private fields",async()=>{
 const {api,docs}=fixture();
 const a="school-a",b="school-b";
 docs.set("platform_schools/"+a,{state:"active",storageEnabled:true,aiEnabled:true,productionAuthorized:true,displayName:"Private institution name",readiness:{institutionalDataAuthority:true,provenanceVerified:true,calendarConfigured:true,privacyPolicyApproved:true}});
 docs.set("platform_schools/"+b,{state:"pilot",storageEnabled:false,aiEnabled:false});
 docs.set("schools/"+a+"/memberships/admin-a",{schoolId:a,status:"active",roles:["school_admin"],email:"private@example.test"});
 docs.set("schools/"+a+"/memberships/foreign",{schoolId:b,status:"active",roles:["teacher"]});
 docs.set("schools/"+b+"/memberships/admin-b",{schoolId:b,status:"active",roles:["school_admin"]});
 docs.set("schools/"+a+"/private_config/ai",{enabled:true,apiKey:"never expose key"});
 docs.set("schools/"+a+"/private_config/file_policy",{schoolId:a,schema:"adminerva-school-file-policy-v1",revision:1,enabled:true,supportAttachmentsEnabled:true,maxBytes:1048576,retentionDays:30});
 docs.set("platform_operations_incidents/case-a",{schoolId:a,status:"open",severity:"high",updatedAt:100,description:"private incident note"});
 docs.set("platform_operations_incidents/case-b",{schoolId:b,status:"resolved",severity:"high",updatedAt:100});
 const run=(mode,extra={},uid="owner")=>api(request("governance_institution_overview",{mode,schoolId:a,...extra},uid));
 await assert.rejects(run("readiness",{},"teacher"),/System Administrator/);
 await assert.rejects(run("activate"),/supported institution overview/);
 await assert.rejects(run("school-comparison",{comparisonSchoolId:a}),{code:"invalid-argument"});
 await assert.rejects(run("school-comparison",{comparisonSchoolId:"missing"}),{code:"not-found"});
 const before=[...docs.entries()].filter(([k])=>!k.startsWith("platform_operations_audit/"));
 const ready=await run("readiness");assert.equal(ready.institution.setup.progress.completedRequired,2);assert.equal(ready.institution.setup.progress.totalRequired,9);assert.equal(ready.operationalHealthVerified,false);
 const health=await run("school-health");assert.equal(health.incidentSample.counts.open,1);assert.equal(health.incidentSample.counts.resolved,0);
 const comparison=await run("school-comparison",{comparisonSchoolId:b});assert.deepEqual(comparison.schools.map(s=>s.schoolId),[a,b]);assert.equal(comparison.schools[1].setup.progress.completedRequired,1);assert.equal(comparison.rankingAvailable,false);
 const modules=await run("module-config");assert.equal(modules.registry.aiEnabled,true);assert.equal(modules.attachmentPolicy.registryAgreement,"reviewed");assert.equal(modules.otherModulesState,"not_evaluated");assert.equal(modules.activationChanged,false);
 assert.doesNotMatch(JSON.stringify([ready,health,comparison,modules]),/private@example|never expose key|Private institution name|private incident note|case-a|admin-a|admin-b/);
 assert.ok([...docs.values()].some(r=>r.action==="governance_institution_overview_reviewed"&&r.schoolId===b&&r.resourceId==="school-comparison"));
 assert.deepEqual([...docs.entries()].filter(([k])=>!k.startsWith("platform_operations_audit/")),before);
 for(let i=0;i<1001;i++)docs.set("schools/"+a+"/people/"+i,{schoolId:a,status:"active"});
 const limited=await run("readiness");assert.equal(limited.institution.setup.state,"bounded_review_exceeded");assert.equal(limited.institution.setup.progress,null);
});

test("release management distinguishes workflow receipts, skipped deployment steps and runtime acceptance",async()=>{
 const sha="a".repeat(40),other="b".repeat(40);
 const make=(kind,id,head_sha)=>({path:kind==="frontend"?"dynamic/pages/pages-build-deployment":".github/workflows/firebase-deploy.yml",id,head_sha,head_branch:"main",status:"completed",conclusion:"success",updated_at:new Date(900000-id*1000).toISOString()});
 const job=(run_id,head_sha,steps)=>({run_id,head_sha,steps});
 const step=(name,conclusion)=>({name,status:"completed",conclusion});
 const deploymentJobs={1:{total_count:1,jobs:[job(1,sha,[step("Deploy to GitHub Pages","success"),step("Unrecognized private step","success")])]},2:{total_count:1,jobs:[job(2,other,[step("Deploy Operations Center callable only","skipped")])]}};
 const {api,docs}=fixture({deploymentBody:{workflow_runs:[make("frontend",1,sha),make("backend",2,other)]},deploymentJobs});
 const run=(mode,uid="owner")=>api(request("governance_infrastructure_review",{mode},uid));
 await assert.rejects(run("deployment-verification","teacher"),/System Administrator/);
 for(const mode of ["environment-versions","app-distribution","version-compatibility"]){const r=await run(mode);assert.equal(r.mode,mode);assert.equal(r.releaseCertified,false);assert.equal(r.relationship,"different_workflow_sha");assert.equal(r.installedVersionVerified,false);}
 let r=await run("deployment-verification");assert.deepEqual(r.deploymentSteps.map(x=>x.state),["deployment_step_succeeded","recognized_steps_skipped"]);assert.ok(r.deploymentSteps.every(x=>x.runtimeVerified===false));assert.doesNotMatch(JSON.stringify(r),/Unrecognized private step/);
 deploymentJobs[2].jobs[0].head_sha=sha;r=await run("deployment-verification");assert.equal(r.deploymentSteps[1].state,"incomplete");
 deploymentJobs[2].jobs[0].head_sha=other;deploymentJobs[2].total_count=2;r=await run("deployment-verification");assert.equal(r.deploymentSteps[1].state,"incomplete");
 assert.ok([...docs.values()].some(x=>x.action==="governance_infrastructure_reviewed"&&x.resourceId==="deployment-verification"));
});

test("release impact and rollback review are bounded evidence, maintenance does not activate a gate",async()=>{
 const hour=3600000,end=30*hour,start=end-24*hour,sha="a".repeat(40),prior="b".repeat(40);
 const make=(kind,id,head_sha,at)=>({path:kind==="frontend"?"dynamic/pages/pages-build-deployment":".github/workflows/firebase-deploy.yml",id,head_sha,head_branch:"main",status:"completed",conclusion:"success",updated_at:new Date(at).toISOString()});
 const diagnosticTrends={scope:"bounded_global_diagnostic_trends",windowHours:24,bucketHours:1,truncated:false,windowStartAt:start,windowEndAt:end,series:Array.from({length:24},(_,i)=>({at:start+i*hour,serverReturned:20,serverFailures:i>=13?10:0,serverWarnings:0,clientObserved:20,clientFailures:0,privateNote:"never disclose"}))};
 const {api,docs,advance,reads}=fixture({diagnosticTrends,deploymentBody:{workflow_runs:[make("backend",1,sha,start+12.5*hour),make("backend",2,sha,start+9*hour),make("backend",3,prior,start+4*hour)]},deploymentJobs:{3:{total_count:1,jobs:[{run_id:3,head_sha:prior,steps:[{name:"Deploy Operations Center callable only",status:"completed",conclusion:"success"}]}]}}});
 advance(end-1000000);
 const run=(mode,uid="owner")=>api(request("governance_infrastructure_review",{mode},uid));
 await assert.rejects(run("release-impact","teacher"),/System Administrator/);assert.equal(reads.length,0);
 let impact=await run("release-impact");assert.equal(impact.diagnosticsState,"available");assert.equal(impact.rows[0].state,"regression_lead");assert.equal(impact.causalityVerified,false);assert.doesNotMatch(JSON.stringify(impact),/never disclose/);
 diagnosticTrends.series[0].clientFailures=21;impact=await run("release-impact");assert.equal(impact.diagnosticsState,"unavailable_or_invalid");assert.deepEqual(impact.rows,[]);
 const rollback=await run("rollback-readiness");assert.equal(rollback.components[1].prior.sha,prior);assert.equal(rollback.components[1].evidence.state,"deployment_step_succeeded");assert.equal(rollback.rollbackExecutable,false);assert.equal(rollback.recoveryVerified,false);
 const before=[...docs.entries()].filter(([k])=>!k.startsWith("platform_operations_audit/"));
 const maintenance=await run("maintenance-mode");assert.equal(maintenance.activationExecutable,false);assert.equal(maintenance.activeWorkVerified,false);assert.ok(maintenance.requirements.every(r=>r.state==="not_verified"));assert.deepEqual([...docs.entries()].filter(([k])=>!k.startsWith("platform_operations_audit/")),before);
 docs.set("platform_schools/school-a",{state:"active",provisioningMode:"standard",compatibilityMode:"v4_only"});
 const migration=await api(request("governance_migration_status",{schoolId:"school-a"}));assert.equal(migration.mode,"migration-status");assert.equal(migration.repairExecutable,false);
});

test("platform support queue and analytics project only platform incident metadata",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_operations_incidents/case-a",{schoolId:"school-a",status:"open",severity:"critical",source:"manual",updatedAt:900000,title:"private title",description:"private narrative"});
 docs.set("platform_operations_incidents/case-b",{schoolId:"",status:"resolved",severity:"low",source:"automated",updatedAt:800000});
 docs.set("schools/school-a/support_reports/private-report",{schoolId:"school-a",status:"Open",description:"private school report"});
 const run=(mode,uid="owner")=>api(request("governance_support_review",{mode},uid));
 await assert.rejects(run("support-queue","teacher"),/System Administrator/);
 await assert.rejects(run("assign"),/supported platform support review/);
 const queue=await run("support-queue");assert.equal(queue.scanned,2);assert.equal(queue.cases.length,1);assert.equal(queue.cases[0].id,"case-a");assert.equal(queue.schoolReportsIncluded,false);assert.equal(queue.assignmentAvailable,false);
 const analytics=await run("support-analytics");assert.equal(analytics.statusCounts.open,1);assert.equal(analytics.statusCounts.resolved,1);assert.deepEqual(analytics.cases,[]);
 assert.doesNotMatch(JSON.stringify([queue,analytics]),/private title|private narrative|private school report|private-report/);
 for(let i=0;i<50;i++)docs.set("platform_operations_incidents/extra-"+i,{status:"unrecognized",severity:"unrecognized",schoolId:"",updatedAt:700000});
 assert.equal((await run("support-analytics")).truncated,true);
 assert.ok([...docs.values()].some(x=>x.action==="governance_support_reviewed"&&x.resourceId==="support-analytics"));
});
