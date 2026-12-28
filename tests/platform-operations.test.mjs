import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {createPlatformOperationsService,vendorProbe}=require("../functions/platform-operations.js");
const PATTERN="a".repeat(20),REASON="Investigate operational failure sample";
const request=(action,extra={},uid="owner")=>({auth:{uid,token:{email:uid+"@example.test",email_verified:true}},data:{action,reason:REASON,...extra}});
function fixture({unavailableSource="",cloudMetrics,billingMetrics,identityLookup}={}){
 const docs=new Map([["platform_admins/owner",{role:"platform_admin",status:"active"}]]);let seq=0,clock=1000000;const documentReads=[];
 const ref=path=>({path,id:path.split("/").at(-1),get:async()=>{documentReads.push(path);if(unavailableSource==="health"&&path==="platform_operations/latest_probe")throw Error("Temporary probe read failure");return snap(path);}});
 const snap=path=>({id:path.split("/").at(-1),exists:docs.has(path),data:()=>docs.get(path)});
 const children=path=>[...docs.keys()].filter(key=>key.startsWith(path+"/")&&!key.slice(path.length+1).includes("/")).map(snap);
 const db={doc:ref,collection:path=>({doc:()=>ref(path+"/auto_"+(++seq)),add:async value=>docs.set(path+"/auto_"+(++seq),value),limit:n=>({get:async()=>({docs:children(path).slice(0,n),size:Math.min(n,children(path).length)})}),where:(key,op,value)=>({limit:n=>({get:async()=>{assert.equal(op,"==");const rows=children(path).filter(doc=>doc.data()?.[key]===value).slice(0,n);return {docs:rows,size:rows.length};}})}),orderBy:()=>({limit:n=>({get:async()=>{if(unavailableSource===path)throw Error("Source unavailable");return {docs:children(path).slice(0,n),size:Math.min(n,children(path).length)};}})})}),
 runTransaction:async cb=>cb({get:async r=>r.path?snap(r.path):r.get(),create:(r,v)=>{assert.equal(docs.has(r.path),false);docs.set(r.path,v);},update:(r,v)=>docs.set(r.path,{...docs.get(r.path),...v}),set:(r,v)=>docs.set(r.path,v)})};
 const reads=[];
 const diagnostics={service:async req=>{reads.push(req);if(req.data.action===unavailableSource)throw Error("Temporary diagnostic read failure");if(req.data.action==="global_impact")return {windowHours:24,eventsSampled:7,truncated:true,clusters:[{key:PATTERN,module:"studio",action:"api_failed",errorCode:"unavailable",severity:"failure",observedAccounts:3,observedEvents:5,firstAt:100,lastAt:200}]};return {eventsSampled:7};}};
 diagnostics.overviewSample=(req,input)=>Promise.allSettled(["global_impact","global_trends"].map(action=>diagnostics.service({...req,data:{...input,action}})));
 const auth={listUsers:async()=>({users:[]}),getUsers:identityLookup|| (async ids=>({users:ids.map(({uid})=>({uid,disabled:false,emailVerified:true,email:"private@example.test"})),notFound:[]}))};
 const fetcher=async url=>({ok:true,json:async()=>url.includes("google")?[]:{status:{indicator:"none"}}});
 const api=createPlatformOperationsService({db,auth,diagnostics,FieldValue:{serverTimestamp:()=>clock},fetcher,now:()=>clock,cloudMetrics,billingMetrics});
 return {api,docs,reads,documentReads,advance:ms=>clock+=ms};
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
test("incident lookup recovers exact historical cases without weakening authority or lifecycle",async()=>{
 const {api,docs}=fixture();
 const lookup={fingerprint:PATTERN};
 await assert.rejects(api(request("incident_history",lookup,"teacher")),/System Administrator/);
 assert.equal((await api(request("incident_history",lookup))).incident,null);
 await assert.rejects(api(request("incident_history",{...lookup,incidentId:"other"})),/one valid incident ID/);
 const fields={title:"Studio cloud failure",description:"Investigate repeated failures.",severity:"high",fingerprint:PATTERN};
 const row=(await api(request("create_incident",fields))).incident;
 const key="platform_operations_incidents/"+row.id;
 await api(request("change_incident",{incidentId:row.id,revision:1,transition:"acknowledge"}));
 await api(request("change_incident",{incidentId:row.id,revision:2,transition:"investigate"}));
 await assert.rejects(api(request("change_incident",{incidentId:row.id,revision:3,transition:"acknowledge"})),/not valid/);
 await api(request("change_incident",{incidentId:row.id,revision:3,transition:"resolve",note:"Verified the recovery evidence."}));
 const reopened=(await api(request("change_incident",{incidentId:row.id,revision:4,transition:"reopen",note:"The failure has recurred again."}))).incident;
 assert.equal(reopened.acknowledgedAt,null);assert.equal(reopened.resolvedAt,null);
 for(let i=0;i<35;i++)docs.set(key+"/history/extra_"+i,{transition:"investigate",at:100+i});
 const exact=await api(request("incident_history",lookup));
 assert.equal(exact.incident.id,row.id);assert.equal(exact.incident.revision,5);assert.equal(exact.history.length,30);assert.equal(exact.historyTruncated,true);
 assert.equal([...docs.values()].some(v=>v.action==="incident_history_viewed"&&v.resourceId===row.id),true);
 docs.set(key,{...docs.get(key),diagnosticEvidence:{fingerprint:"b".repeat(20)}});
 await assert.rejects(api(request("incident_history",lookup)),/signature requires/);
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

const {observeDeployments,correlateDeployments,inspectDeploymentSteps}=require("../functions/platform-operations-deployments.js");
test("release analysis uses verified workflow completion metadata and excludes clipped or spanning buckets",async()=>{
 const hour=3600000,at=8*hour,sha="c".repeat(40);
 const row={path:".github/workflows/firebase-deploy.yml",head_branch:"main",status:"completed",conclusion:"success",head_sha:sha,id:15,run_attempt:2,updated_at:new Date(4.5*hour).toISOString()};
 const observed=await observeDeployments({at,fetcher:async url=>({ok:true,json:async()=>url.includes("/jobs?")?{total_count:1,jobs:[{run_id:15,run_attempt:2,head_sha:sha,steps:[{name:"Deploy Operations Center callable only",status:"completed",conclusion:"success"}]}]}:{workflow_runs:[row,{...row,id:16,head_branch:"feature"},{...row,id:17,conclusion:"failure"}]}})});
 assert.equal(observed.runs.length,1);assert.equal(observed.runs[0].evidence.state,"deployment_step_succeeded");
 const series=Array.from({length:8},(_,i)=>({at:i*hour,serverReturned:i>=5?20:29,serverFailures:i>=5?10:1,serverWarnings:0,clientObserved:0,clientFailures:0}));
 const trends={series,bucketHours:1,windowEndAt:at,truncated:false};
 const lead=correlateDeployments(observed,trends)[0];assert.equal(lead.state,"regression_lead");assert.equal(lead.beforeSample,90);assert.equal(lead.afterSample,90);
 assert.equal(correlateDeployments(observed,{...trends,truncated:true,oldestSampleAt:4*hour})[0].state,"insufficient_coverage");
 assert.equal((await observeDeployments({at,fetcher:async()=>{throw Error("offline");}})).state,"unavailable");
});

test("deployment evidence rejects skipped, unrecognized, foreign, incomplete and unavailable job receipts",async()=>{
 const run={kind:"backend",runId:19,runAttempt:2,sha:"d".repeat(40),completedAt:1000};
 const job={run_id:19,run_attempt:2,head_sha:run.sha,steps:[{name:"Deploy Functions and Firestore indexes",status:"completed",conclusion:"skipped"}]};
 const inspect=(jobs,total_count=jobs.length)=>inspectDeploymentSteps({run,fetcher:async(url,options)=>{assert.equal(url,"https://api.github.com/repos/Adminerva-Org/Adminerva/actions/runs/19/attempts/2/jobs?per_page=100");assert.equal(options.redirect,"error");return {ok:true,json:async()=>({jobs,total_count})};}});
 const skipped=await inspect([job]);assert.equal(skipped.state,"recognized_steps_skipped");assert.equal(skipped.runtimeVerified,false);
 const lead=correlateDeployments({runs:[{...run,evidence:skipped}]},{series:[],windowEndAt:10000})[0];assert.equal(lead.state,"deployment_not_confirmed");assert.equal(lead.beforeSample,null);
 assert.equal((await inspect([{...job,steps:[{name:"Build release",status:"completed",conclusion:"success"}]}])).state,"no_recognized_steps");
 assert.equal((await inspect([{...job,run_attempt:1}])).state,"incomplete");
 assert.equal((await inspect([{...job,head_sha:"e".repeat(40)}])).state,"incomplete");
 assert.equal((await inspect([job],2)).state,"incomplete");
 assert.equal((await inspectDeploymentSteps({run,fetcher:async()=>({ok:false})})).state,"unavailable");
 assert.equal((await inspect([{...job,steps:[{...job.steps[0],conclusion:"success"}]}])).state,"deployment_step_succeeded");
 assert.equal(correlateDeployments({runs:[run]},{series:[],windowEndAt:10000})[0].state,"deployment_not_confirmed");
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
 for(const malformed of [{timeSeries:{}},{timeSeries:[{points:[{interval:{endTime:new Date(Date.UTC(2026,11,13,12)).toISOString()},value:{int64Value:" "}}]}]},{timeSeries:[{points:[{interval:{endTime:new Date(Date.UTC(2026,11,13,12)).toISOString()},value:{doubleValue:1}},{interval:{endTime:new Date(Date.UTC(2026,11,13,12)).toISOString()},value:{doubleValue:2}}]}]}]){
  const bad=await createCloudMetricsReader({...opts,enabled:true,fetcher:async()=>({ok:true,json:async()=>malformed})})(24);
  assert.ok(bad.metrics.every(row=>row.state==="incomplete"&&row.total===null));
 }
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
 for(const malformed of [{jobComplete:true},{jobComplete:true,totalRows:"2",rows:[row("2026-12-12","USD","10","-3")]},{jobComplete:true,totalRows:"1",rows:[row("2026-12-12","USD"," ","-3")]},{jobComplete:true,totalRows:"0",rows:{}}]){
  const bad=await createBillingReader({...opts,enabled:true,fetcher:async()=>({ok:true,json:async()=>malformed})})(24);
  assert.equal(bad.state,"incomplete");assert.deepEqual(bad.series,[]);
 }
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


test("governance reviews are platform-only, bounded, reason-audited and sanitized",async()=>{
 const {api,docs}=fixture({unavailableSource:"platform_operations_audit"});
 docs.set("platform_audit/a",{action:"platform_admin_granted",actorUid:"owner",targetUid:"admin2",createdAt:100,reason:"private note",secret:"private payload"});
 docs.set("platform_audit/b",{action:"unclassified_action",createdAt:99});
 for(const action of ["governance_audit","governance_security","governance_access"])await assert.rejects(api(request(action,{},"teacher")),/System Administrator/);

 await assert.rejects(api(request("governance_access",{schoolId:"school-a"})),/Exit the school/);
 const audit=await api(request("governance_audit",{reason:undefined}));assert.equal(audit.rows.length,2);assert.equal(audit.sources[1].state,"unavailable");assert.doesNotMatch(JSON.stringify(audit),/private note|private payload/);
 const security=await api(request("governance_security"));assert.equal(security.scannedRows,2);assert.equal(security.rows.length,1);assert.equal(security.rows[0].category,"privileged_access");
 const access=await api(request("governance_access"));assert.equal(access.grants[0].identity,"enabled_verified");assert.doesNotMatch(JSON.stringify(access),/private@example/);
 assert.ok([...docs.values()].some(x=>x.action==="governance_audit_viewed"&&x.actorUid==="owner"&&x.reason==="Routine platform operations review"));
});
test("privileged review never treats an omitted account result as verified absence",async()=>{
 const incomplete=fixture({identityLookup:async()=>({users:[],notFound:[]})});
 assert.equal((await incomplete.api(request("governance_access"))).grants[0].identity,"unavailable");
 const missing=fixture({identityLookup:async()=>({users:[],notFound:[{uid:"owner"}]})});
 assert.equal((await missing.api(request("governance_access"))).grants[0].identity,"not_found");
});


test("exact permission review preserves membership scope, explicit grants and identity uncertainty",async()=>{
 const {api,docs}=fixture();
 docs.set("platform_schools/school-a",{state:"active",name:"private school name"});
 docs.set("platform_schools/school-b",{state:"draft"});
 docs.set("schools/school-a/memberships/target",{schoolId:"school-a",status:"active",roles:["teacher","teacher","invalid"],personId:"private-person"});
 docs.set("schools/school-b/memberships/target",{schoolId:"school-b",status:"active",roles:["school_admin"]});
 docs.set("platform_admins/target",{role:"platform_admin",status:"active"});
 const input={targetUid:"target",reviewSchoolId:"school-a"};
 for(const action of ["governance_permission","governance_session","governance_recovery"])await assert.rejects(api(request(action,input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_permission",{...input,schoolId:"school-a"})),/Exit the school/);

 await assert.rejects(api(request("governance_permission",{...input,targetUid:"../other"})),/exact account UID/);
 await assert.rejects(api(request("governance_permission",{...input,reviewSchoolId:"unknown-school"})),/not registered/);
 const result=await api(request("governance_permission",{...input,reason:undefined}));
 assert.deepEqual(result.roles,["teacher"]);assert.equal(result.membershipEligible,true);assert.equal(result.explicitPlatformGrant,"active");assert.equal(result.effectiveAccessVerified,false);
 assert.doesNotMatch(JSON.stringify(result),/private-person|private school name|private@example/);
 const draft=await api(request("governance_permission",{...input,reviewSchoolId:"school-b"}));assert.equal(draft.membershipEligible,false);assert.equal(draft.draftAdminEligible,true);
 docs.set("schools/school-a/memberships/target",{schoolId:"school-b",status:"active",roles:["school_admin"]});
 const bad=await api(request("governance_permission",input));assert.equal(bad.membershipState,"scope_mismatch");assert.deepEqual(bad.roles,[]);assert.equal(bad.membershipEligible,false);
 assert.ok([...docs.values()].some(v=>v.action==="governance_permission_viewed"&&v.targetUid==="target"&&v.schoolId==="school-a"&&v.reason==="Routine platform operations review"));
 const missing=fixture({identityLookup:async()=>({users:[],notFound:[]})});missing.docs.set("platform_schools/school-a",{state:"active"});
 const unknown=await missing.api(request("governance_permission",input));assert.equal(unknown.identity,"unavailable");assert.equal(unknown.membershipEligible,null);
});
test("session and recovery reviews expose metadata only and reject ambiguous identity evidence",async()=>{
 const {api,docs}=fixture({identityLookup:async()=>({users:[{uid:"target",disabled:true,emailVerified:true,email:"private@example.test",metadata:{lastSignInTime:new Date(500000).toUTCString()},tokensValidAfterTime:new Date(2000000).toUTCString()}],notFound:[]})});
 const session=await api(request("governance_session",{targetUid:"target"}));assert.equal(session.lastSignInAt,500000);assert.equal(session.tokensValidAfter,null);assert.equal(session.activeSessions,null);assert.doesNotMatch(JSON.stringify(session),/private@example/);
 const recovery=await api(request("governance_recovery",{targetUid:"target"}));assert.equal(recovery.recoveryState,"review_disabled_account");assert.equal(recovery.recoveryPerformed,false);assert.equal(recovery.passwordConfigured,null);
 assert.ok([...docs.values()].some(v=>v.action==="governance_recovery_viewed"&&v.targetUid==="target"));
 const wrong=fixture({identityLookup:async()=>({users:[{uid:"other",disabled:false,emailVerified:true}],notFound:[]})});
 assert.equal((await wrong.api(request("governance_recovery",{targetUid:"target"}))).recoveryState,"retry_identity_lookup");
 const absent=fixture({identityLookup:async()=>({users:[],notFound:[{uid:"target"}]})});assert.equal((await absent.api(request("governance_recovery",{targetUid:"target"}))).recoveryState,"identity_not_found");
 await assert.rejects(api(request("governance_session",{targetUid:"target",reviewSchoolId:"school-a"})),/does not accept a school/);
});


test("backup and disaster readiness use exact school-bound receipt metadata without claiming restoration",async()=>{
 const {EXPORT_SCHEMA,CATEGORY_NAMES}=require("../functions/school-data-export.js");
 const {api,docs}=fixture(),input={reviewSchoolId:"school-a"},hash="a".repeat(64);
 docs.set("platform_schools/school-a",{state:"active",firstAdminUid:"school-admin",cutoverAttestations:{continuityBackupCaptured:true}});
 const path="schools/school-a/private_config/continuity_export";
 const valid={schema:EXPORT_SCHEMA,schoolId:"school-a",revision:2,bundleSha256:hash,preparedAt:900000,categoryIntegrity:Object.fromEntries(CATEGORY_NAMES.map(key=>[key,{count:0,sha256:hash}]))};
 for(const action of ["governance_backup","governance_disaster","governance_config_history","governance_rollback_preview"])await assert.rejects(api(request(action,input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_backup",{...input,schoolId:"school-a"})),/Exit the school/);
 await assert.rejects(api(request("governance_backup",{reviewSchoolId:"school-b"})),/not registered/);
 assert.equal((await api(request("governance_backup",input))).receiptState,"not_recorded");
 docs.set(path,valid);
 const result=await api(request("governance_backup",input));
 assert.equal(result.receiptState,"recorded_within_cutover_window");assert.equal(result.categoryCoverage,CATEGORY_NAMES.length);assert.equal(result.backupVerified,false);assert.equal(result.restoreVerified,false);assert.equal(result.executable,false);
 assert.doesNotMatch(JSON.stringify(result),new RegExp(hash));
 const disaster=await api(request("governance_disaster",input));assert.equal(disaster.rows.find(row=>row.id==="continuityBackupCaptured").state,"attested");assert.equal(disaster.rows.find(row=>row.id==="restore").state,"not_verified");
 docs.set(path,{...valid,schoolId:"school-b"});assert.equal((await api(request("governance_backup",input))).receiptState,"invalid");
 docs.set(path,{...valid,preparedAt:2000000});assert.equal((await api(request("governance_backup",input))).receiptState,"timestamp_unverified");
 docs.set(path,{...valid,categoryIntegrity:{}});assert.equal((await api(request("governance_backup",input))).receiptState,"invalid");
 docs.set(path,valid);
 assert.ok([...docs.values()].some(v=>v.action==="governance_backup_viewed"&&v.schoolId==="school-a"));
});
test("monitoring configuration history and rollback preview are revision-fenced and read-only",async()=>{
 const {api,docs}=fixture(),policyPath="platform_operations/monitoring_policy",auditPath="platform_operations_audit/";
 const old={revision:1,automatedChecks:true,automaticIncidents:true,dailyDigest:false},current={revision:2,automatedChecks:false,automaticIncidents:false,dailyDigest:false};
 docs.set(policyPath,current);
 docs.set(auditPath+"old",{action:"monitoring_policy_changed",createdAt:500000,...old,reason:"private investigation note"});
 docs.set(auditPath+"current",{action:"monitoring_policy_changed",createdAt:600000,...current});
 docs.set(auditPath+"bad",{action:"monitoring_policy_changed",createdAt:500000,...old,automatedChecks:false});
 docs.set(auditPath+"future",{action:"monitoring_policy_changed",createdAt:2000000,...old});
 const history=await api(request("governance_config_history"));
 assert.equal(history.current.snapshot.revision,2);assert.equal(history.records.find(v=>v.id==="old").previewAvailable,true);
 for(const id of ["current","bad","future"])assert.equal(history.records.find(v=>v.id===id).previewAvailable,false);
 assert.doesNotMatch(JSON.stringify(history),/private investigation note/);
 const preview=await api(request("governance_rollback_preview",{auditId:"old",expectedRevision:2}));
 assert.equal(preview.enablesMonitoring,true);assert.equal(preview.executable,false);assert.equal(preview.changes.filter(v=>v.changed).length,2);assert.deepEqual(docs.get(policyPath),current);
 await assert.rejects(api(request("governance_rollback_preview",{auditId:"old",expectedRevision:3})),/changed or is unverified/);
 for(const id of ["bad","future","current","missing"])await assert.rejects(api(request("governance_rollback_preview",{auditId:id,expectedRevision:2})),/not a valid earlier/);
 await assert.rejects(api(request("governance_rollback_preview",{auditId:"../old",expectedRevision:2})),/valid historical/);
 docs.delete(policyPath);assert.equal((await api(request("governance_config_history"))).current.state,"not_recorded");
 assert.ok([...docs.values()].some(v=>v.action==="governance_rollback_preview_viewed"&&v.resourceId==="old"));
});



test("directory metrics separate designated demo tenants from ordinary lifecycle totals",async()=>{
 const {readDirectoryMetrics}=require("../functions/platform-directory-metrics.js");
 const db={collection:()=>({limit:()=>({get:async()=>({docs:[{data:()=>({state:"active"})},{data:()=>({state:"draft",tenantPurpose:"demo"})},{data:()=>({state:"active",tenantPurpose:"demo"})}]})})})};
 const result=await readDirectoryMetrics({db,auth:{listUsers:async()=>({users:[]})}});
 assert.equal(result.schools.total,3);
 assert.equal(result.schools.groups.find(row=>row.label==="demo").value,2);
 assert.equal(result.schools.groups.find(row=>row.label==="active").value,1);
 assert.equal(result.schools.groups.find(row=>row.label==="draft").value,0);
});


test("integration and dependency review uses the existing catalog without contacting providers",async()=>{
 const calls=[];const cloud=async()=>{calls.push("cloud");throw Error("unexpected query");},billing=async()=>{calls.push("billing");throw Error("unexpected query");};
 cloud.configuration=()=>"configured";billing.configuration=()=>"incomplete";
 const {api,docs,advance}=fixture({cloudMetrics:cloud,billingMetrics:billing});
 docs.set("platform_operations/latest_probe",{at:900000,services:[{id:"firestore",state:"healthy",latencyMs:8,note:"private raw diagnostic"},{id:"github_status",state:"healthy"},{id:"github_status",state:"degraded"},{id:"unknown",state:"healthy"}]});
 for(const action of ["governance_integrations","governance_dependencies","governance_capacity","governance_budget"])await assert.rejects(api(request(action,{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_integrations",{reviewSchoolId:"school-a"})),/Exit the school/);
 const first=await api(request("governance_integrations"));
 assert.equal(first.freshness,"recent");assert.equal(first.configuration.infrastructure,"configured");assert.equal(first.configuration.billing,"incomplete");assert.equal(first.providerAccessVerified,false);
 assert.equal(first.services.find(x=>x.id==="firestore").state,"healthy");assert.equal(first.services.find(x=>x.id==="github_status").state,"not_observed");assert.equal(first.services.some(x=>x.id==="unknown"),false);
 assert.doesNotMatch(JSON.stringify(first),/private raw diagnostic/);assert.deepEqual(calls,[]);
 advance(86400000);assert.equal((await api(request("governance_dependencies"))).freshness,"stale");
 docs.set("platform_operations/latest_probe",{at:999999999,services:[]});assert.equal((await api(request("governance_dependencies"))).sourceState,"invalid_receipt");
 assert.ok([...docs.values()].some(v=>v.action==="governance_dependencies_viewed"));
});
test("resource review preserves fixed project scope, actual zero and partial coverage",async()=>{
 const {CATALOG}=require("../functions/platform-cloud-metrics.js");const end=86400000*30,points=Array.from({length:24},(_,i)=>({at:end-(23-i)*3600000,value:i===0?null:i===1?0:2}));
 const make=(id,unit,statistic)=>({id,unit,statistic,state:"partial",points});
 const rows=CATALOG.map(([id,label,metric,resource,unit,statistic="sum"])=>make(id,unit,statistic));
 let data={scope:"configured_project_only",state:"partial",windowStartAt:end-86400000,windowEndAt:end,bucketSeconds:3600,metrics:rows};
 const calls=[];const {api,advance}=fixture({cloudMetrics:async hours=>{calls.push(hours);return data;}});advance(end);
 const result=await api(request("governance_capacity"));assert.deepEqual(calls,[24]);
 const read=result.metrics.find(x=>x.id==="reads");assert.equal(read.observedIntervals,23);assert.equal(read.value,44);assert.equal(read.state,"partial");
 assert.equal(result.metrics.find(x=>x.id==="cpu").value,2);assert.equal(result.capacityLimitVerified,false);assert.equal(result.tenantAllocationVerified,false);
 data={...data,metrics:rows.map(x=>x.id==="reads"?{...x,points:points.map(p=>({...p,value:0})),state:"available"}:x)};
 assert.equal((await api(request("governance_capacity"))).metrics.find(x=>x.id==="reads").value,0);
 data={...data,scope:"other-project"};assert.equal((await api(request("governance_capacity"))).sourceState,"incomplete");
});
test("budget comparison requires complete UTC days in one PHP currency",async()=>{
 const now=Date.parse("2026-12-04T12:00:00Z"),end="2026-12-04",start="2026-11-04";
 const rows=[1,2,3].map(day=>({day:"2026-12-0"+day,currency:"PHP",gross:120,credits:-20}));
 let data={state:"reported",scope:"configured_project_usage_cost",start,endExclusive:end,series:rows};
 const calls=[];const {api,docs,advance}=fixture({billingMetrics:async hours=>{calls.push(hours);return data;}});advance(now-1000000);
 docs.set("platform_operations/monitoring_policy",{monthlyBudgetPHP:400});
 const full=await api(request("governance_budget"));assert.deepEqual(calls,[720]);assert.equal(full.comparison,"reported_below_budget");assert.equal(full.reportedBudgetPercent,75);assert.equal(full.expectedDays,3);assert.equal(full.totals[0].net,300);assert.equal(full.finalInvoiceVerified,false);
 assert.ok(full.applicationLimits.diagnosticDailyLimit>0);
 data={...data,series:rows.slice(0,2)};const partial=await api(request("governance_budget"));assert.equal(partial.state,"partial");assert.equal(partial.comparison,"not_comparable");assert.equal(partial.reportedBudgetPercent,null);
 data={...data,series:[...rows,{...rows[0],currency:"USD"}]};assert.equal((await api(request("governance_budget"))).comparison,"not_comparable");
 data={...data,series:[...rows,rows[0]]};assert.equal((await api(request("governance_budget"))).state,"incomplete");
 data={...data,series:rows};docs.delete("platform_operations/monitoring_policy");assert.equal((await api(request("governance_budget"))).comparison,"not_comparable");
});


test("institution resource review is exact-school scoped and metadata-only",async()=>{
 const {api,docs}=fixture(),input={reviewSchoolId:"school-a"};
 const {MAX_ASSETS,MAX_BYTES}=require("../functions/school-display-media.js"),{POLICY_SCHEMA}=require("../functions/school-file-policy.js");
 docs.set("platform_schools/school-a",{state:"active",storageEnabled:false});
 docs.set("platform_schools/school-b",{state:"draft",tenantPurpose:"demo"});
 const root="schools/school-a/",mediaPath=root+"configuration/display_media",policyPath=root+"private_config/file_policy";
 for(const action of ["governance_institution_usage","governance_institution_quotas","governance_trends","governance_deployment_readiness"])await assert.rejects(api(request(action,input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_institution_usage",{...input,schoolId:"school-a"})),/Exit the school/);
 await assert.rejects(api(request("governance_institution_usage",{reviewSchoolId:"unknown-school"})),/not registered/);
 const absent=await api(request("governance_institution_usage",input));assert.equal(absent.media.registeredAssets,null);assert.equal(absent.filePolicy.state,"not_recorded");
 const assets=Array.from({length:Math.ceil(MAX_ASSETS*.8)},(_,i)=>({assetId:i.toString(16).padStart(64,"0"),title:"Private poster "+i,status:i===0?"retired":"draft",byteLength:MAX_BYTES,width:100,height:100}));
 docs.set(mediaPath,{schoolId:"school-a",revision:2,assets});
 docs.set(policyPath,{schema:POLICY_SCHEMA,schoolId:"school-a",revision:1,enabled:true,supportAttachmentsEnabled:true,maxBytes:1048576,retentionDays:30,updatedByUid:"private-admin"});
 const result=await api(request("governance_institution_quotas",input));
 assert.equal(result.media.registeredAssets,assets.length);assert.equal(result.media.registeredBytes,assets.length*MAX_BYTES);assert.equal(result.media.retiredAssets,1);assert.equal(result.filePolicy.registryAgreement,"review_required");assert.equal(result.warnings.find(x=>x.id==="media_capacity").level,"advisory");assert.equal(result.providerUsageVerified,false);
 assert.doesNotMatch(JSON.stringify(result),/Private poster|private-admin|assetId/);
 docs.set(mediaPath,{schoolId:"school-b",revision:2,assets});assert.equal((await api(request("governance_institution_usage",input))).media.state,"invalid");
 docs.set(policyPath,{...docs.get(policyPath),schoolId:"school-b"});assert.equal((await api(request("governance_institution_usage",input))).filePolicy.state,"invalid");
 const other=await api(request("governance_institution_usage",{reviewSchoolId:"school-b"}));assert.equal(other.tenantPurpose,"demo");assert.equal(other.media.registeredAssets,null);
 assert.ok([...docs.values()].some(v=>v.action==="governance_institution_quotas_viewed"&&v.schoolId==="school-a"));
});
test("permission review does not treat demo tenants as ordinary production access",async()=>{
 const {api,docs}=fixture(),input={targetUid:"target",reviewSchoolId:"demo-school"};
 docs.set("platform_schools/demo-school",{state:"active",tenantPurpose:"demo"});
 docs.set("schools/demo-school/memberships/target",{schoolId:"demo-school",status:"active",roles:["teacher","school_admin"]});
 let result=await api(request("governance_permission",input));assert.equal(result.membershipEligible,false);assert.equal(result.draftAdminEligible,false);assert.equal(result.demoState,"review_required");
 docs.set("platform_schools/demo-school",{state:"draft",tenantPurpose:"demo",productionAuthorized:false,compatibilityMode:"v4_only",provisioningMode:"standard"});
 result=await api(request("governance_permission",input));assert.equal(result.draftAdminEligible,true);assert.equal(result.demoState,"draft_only");
});
test("resource trends require complete weekly coverage and suppress stale scenarios",async()=>{
 const {CATALOG}=require("../functions/platform-cloud-metrics.js"),day=86400000,end=40*day;
 const points=Array.from({length:30},(_,i)=>({at:end-(29-i)*day,value:i>=23?4:2}));
 const metrics=CATALOG.map(([id,label,metric,resource,unit,statistic="sum"])=>({id,unit,statistic,state:"available",points}));
 let data={state:"available",scope:"configured_project_only",windowEndAt:end,windowStartAt:end-30*day,bucketSeconds:86400,metrics};
 const calls=[];const {api,advance}=fixture({cloudMetrics:async hours=>{calls.push(hours);return data;}});advance(end);
 let result=await api(request("governance_trends"));assert.deepEqual(calls,[720]);let reads=result.metrics.find(x=>x.id==="reads");assert.equal(reads.previous,14);assert.equal(reads.recent,28);assert.equal(reads.changePercent,100);assert.equal(reads.repeatWeekScenario,28);
 data={...data,metrics:metrics.map(x=>x.id==="reads"?{...x,state:"partial",points:points.map((p,i)=>i===29?{...p,value:null}:p)}:x)};
 reads=(await api(request("governance_trends"))).metrics.find(x=>x.id==="reads");assert.equal(reads.recent,null);assert.equal(reads.recentDays,6);assert.equal(reads.changePercent,null);
 data={...data,metrics};advance(3*day);result=await api(request("governance_trends"));assert.equal(result.stale,true);assert.equal(result.metrics.find(x=>x.id==="reads").repeatWeekScenario,null);
 data={...data,scope:"foreign"};assert.equal((await api(request("governance_trends"))).sourceState,"incomplete");
});
test("deployment readiness reviews recorded workflow evidence without runtime or maintenance claims",async()=>{
 const {api,docs,advance}=fixture(),path="platform_operations/latest_monitoring";
 assert.equal((await api(request("governance_deployment_readiness"))).sourceState,"not_recorded");
 docs.set(path,{status:"returned",deployments:{state:"observed",source:"successful_github_workflow",observedAt:900000,runs:[{kind:"backend",runId:1,sha:"a".repeat(40),completedAt:800000,evidence:{state:"deployment_step_succeeded",privateNote:"secret provider response"}},{kind:"frontend",runId:2,sha:"b".repeat(40),completedAt:800000,evidence:{state:"recognized_steps_skipped"}}]}});
 let result=await api(request("governance_deployment_readiness"));assert.equal(result.sourceState,"observed");assert.equal(result.runs[0].evidence,"deployment_step_succeeded");assert.equal(result.runtimeVerified,false);assert.equal(result.maintenanceExecutable,false);assert.ok(result.requirements.every(x=>x.state==="not_verified"));assert.doesNotMatch(JSON.stringify(result),/secret provider response/);
 advance(86400000);assert.equal((await api(request("governance_deployment_readiness"))).stale,true);
 docs.set(path,{status:"failed"});assert.equal((await api(request("governance_deployment_readiness"))).sourceState,"unverified");
});


test("institution scorecard reuses required setup checks and excludes private optional configuration",async()=>{
 const {api,docs,documentReads}=fixture(),input={reviewSchoolId:"school-a"};
 const registry={state:"active",productionAuthorized:true,compatibilityMode:"v4_only",provisioningMode:"standard",readiness:{institutionalDataAuthority:true,provenanceVerified:true,calendarConfigured:true,privacyPolicyApproved:true}};
 docs.set("platform_schools/school-a",registry);
 docs.set("schools/school-a/memberships/admin",{schoolId:"school-a",status:"active",roles:["school_admin"],privateName:"private identity"});
 docs.set("schools/school-a/private_config/ai",{enabled:true,apiKey:"private credential"});
 for(const action of ["governance_school_readiness","governance_school_health","governance_school_modules","governance_school_comparison"])await assert.rejects(api(request(action,input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_school_readiness",{...input,schoolId:"school-a"})),/Exit the school/);
 await assert.rejects(api(request("governance_school_readiness",{reviewSchoolId:"school-b"})),/not registered/);
 let result=await api(request("governance_school_readiness",input));assert.equal(result.institution.setup.state,"recorded");assert.deepEqual(result.institution.setup.progress,{completedRequired:2,totalRequired:9});assert.equal(result.operationalHealthVerified,false);
 assert.doesNotMatch(JSON.stringify(result),/private credential|private identity|apiKey/);assert.ok(!documentReads.includes("schools/school-a/private_config/ai"));
 docs.set("schools/school-a/people/foreign",{schoolId:"school-b",status:"active"});result=await api(request("governance_school_readiness",input));assert.equal(result.institution.setup.state,"scope_or_evidence_review_required");assert.equal(result.institution.setup.progress,null);
 docs.delete("schools/school-a/people/foreign");
 for(let i=0;i<1001;i++)docs.set("schools/school-a/people/p"+i,{schoolId:"school-a",status:"active"});
 assert.equal((await api(request("governance_school_readiness",input))).institution.setup.state,"bounded_review_exceeded");
 docs.set("platform_schools/school-a",{...registry,tenantPurpose:"demo"});assert.equal((await api(request("governance_school_readiness",input))).institution.setup.state,"demo_excluded");
});
test("institution health returns only explicitly scoped incident aggregates and module metadata",async()=>{
 const {api,docs,documentReads}=fixture(),input={reviewSchoolId:"school-a"};
 docs.set("platform_schools/school-a",{state:"active",storageEnabled:false,aiEnabled:true});
 docs.set("platform_operations_incidents/a",{schoolId:"school-a",status:"open",title:"private incident"});
 docs.set("platform_operations_incidents/b",{schoolId:"school-b",status:"open"});
 docs.set("platform_operations_incidents/global",{schoolId:"",status:"investigating"});
 let health=await api(request("governance_school_health",input));assert.equal(health.incidents.counts.open,1);assert.equal(health.incidents.sampled,1);assert.equal(health.operationalHealthVerified,false);assert.doesNotMatch(JSON.stringify(health),/private incident/);
 for(let i=0;i<51;i++)docs.set("platform_operations_incidents/extra"+i,{schoolId:"school-a",status:"resolved"});health=await api(request("governance_school_health",input));assert.equal(health.incidents.state,"partial");assert.equal(health.incidents.sampled,50);
 const modules=await api(request("governance_school_modules",input));assert.equal(modules.registry.aiEnabled,true);assert.equal(modules.attachmentPolicy.state,"not_recorded");assert.equal(modules.otherModulesState,"not_evaluated");assert.equal(modules.providerAccessVerified,false);assert.ok(!documentReads.includes("schools/school-a/private_config/ai"));
});
test("institutional comparison is like-for-like, bounded, and reason-audited for both institutions",async()=>{
 const {api,docs}=fixture(),input={reviewSchoolId:"school-a",comparisonSchoolId:"school-b"},registry={state:"active",productionAuthorized:true,compatibilityMode:"v4_only",provisioningMode:"standard"};
 docs.set("platform_schools/school-a",registry);docs.set("platform_schools/school-b",registry);
 await assert.rejects(api(request("governance_school_comparison",{...input,comparisonSchoolId:"school-a"})),/different schools/);
 await assert.rejects(api(request("governance_school_readiness",input)),/one institution/);
 let result=await api(request("governance_school_comparison",input));assert.equal(result.comparable,true);assert.equal(result.rankingAvailable,false);assert.deepEqual(result.schools.map(x=>x.registry.schoolId),["school-a","school-b"]);
 assert.ok([...docs.values()].some(v=>v.action==="governance_school_comparison_viewed"&&v.schoolId==="school-a"&&v.resourceId==="school-b"));
 for(const change of [{tenantPurpose:"demo"},{productionAuthorized:false},{state:"draft"},{compatibilityMode:"legacy_allowed"}]){
  docs.set("platform_schools/school-b",{...registry,...change});await assert.rejects(api(request("governance_school_comparison",input)),/Compare two active/);
 }
});


test("platform directory governance returns full bounded counts with no person details",async()=>{
 const {api,docs}=fixture(),input={reviewSchoolId:"school-a"},registry={state:"active",compatibilityMode:"v4_only",provisioningMode:"standard"};
 docs.set("platform_schools/school-a",registry);
 for(let i=0;i<160;i++)docs.set("schools/school-a/people/p"+i,{schoolId:"school-a",status:"active",kind:"student",displayName:"Private student "+i});
 for(const action of ["governance_data_integrity","governance_data_identity","governance_data_privacy","governance_data_retention"])await assert.rejects(api(request(action,input,"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_data_integrity",{...input,schoolId:"school-a"})),/Exit the school/);
 let result=await api(request("governance_data_integrity",input));
 assert.equal(result.state,"recorded");assert.equal(result.counts.total,320);assert.equal(result.findings.find(x=>x.label==="Student account unlinked").count,160);assert.equal(result.findings.find(x=>x.label==="Student placement needs review").count,160);assert.equal(result.repairExecutable,false);
 assert.doesNotMatch(JSON.stringify(result),/Private student|personId|targetUid/);
 result=await api(request("governance_data_identity",input));assert.ok(result.findings.every(x=>x.category==="identity"));assert.equal(result.counts.total,320);
 docs.set("schools/school-a/people/foreign",{schoolId:"school-b",status:"active",kind:"student"});
 result=await api(request("governance_data_integrity",input));assert.equal(result.state,"scope_or_evidence_review_required");assert.equal(result.counts,null);
 docs.delete("schools/school-a/people/foreign");
 for(let i=160;i<3001;i++)docs.set("schools/school-a/people/p"+i,{schoolId:"school-a",status:"active",kind:"student"});
 result=await api(request("governance_data_integrity",input));assert.equal(result.state,"bounded_review_exceeded");assert.equal(result.counts,null);
 docs.set("platform_schools/school-a",{...registry,tenantPurpose:"demo"});assert.equal((await api(request("governance_data_integrity",input))).state,"excluded_lifecycle");
 assert.ok([...docs.values()].some(v=>v.action==="governance_data_identity_viewed"&&v.schoolId==="school-a"));
});
test("privacy and retention reviews validate historical school policy bindings and never expose reference values",async()=>{
 const {api,docs,advance}=fixture(),input={reviewSchoolId:"school-a"};
 const {SCHEMA}=require("../functions/school-cutover-policy.js"),{POLICY_SCHEMA}=require("../functions/school-file-policy.js");
 const registry={state:"active",firstAdminUid:"private-uid",storageEnabled:true,readiness:{privacyPolicyApproved:true}};
 docs.set("platform_schools/school-a",registry);
 const path="platform_schools/school-a/private_config/cutover_decisions",file="schools/school-a/private_config/file_policy";
 let result=await api(request("governance_data_privacy",input));assert.equal(result.decisions.state,"not_recorded");assert.equal(result.attestations.privacyPolicyApproved,true);assert.equal(result.legalComplianceVerified,false);
 const decision={schema:SCHEMA,schoolId:"school-a",firstAdminUid:"private-uid",institutionalAuthorityReference:"private authority",calendarReference:"private calendar",privacyPolicyReference:"private policy",retentionPolicyReference:"private retention",backupPolicyReference:"private backup",retentionMode:"policy_defined",dataStewardRole:"school_admin",aiPermission:"disabled",repositoryPermission:"approved",firstAdminAcknowledged:true,schoolAdminConfigurationReviewed:true,notes:"private notes"};
 docs.set(path,decision);
 docs.set(file,{schema:POLICY_SCHEMA,schoolId:"school-a",enabled:true,supportAttachmentsEnabled:true,revision:1,maxBytes:1048576,retentionDays:30});
 result=await api(request("governance_data_privacy",input));assert.equal(result.decisions.state,"recorded");assert.equal(result.decisions.aiPermission,"disabled");assert.doesNotMatch(JSON.stringify(result),/private /);assert.doesNotMatch(JSON.stringify(result),/private-uid/);
 const job="platform_operations/job_schoolFileRetentionCleanup";
 docs.set(job,{name:"schoolFileRetentionCleanup",status:"returned",startedAt:800000,finishedAt:900000,history:[]});
 result=await api(request("governance_data_retention",input));assert.equal(result.filePolicy.retentionDays,30);assert.equal(result.job.state,"returned");assert.equal(result.cleanupCoverage,"global_scheduler_receipt_only");assert.equal(result.schoolDeletionVerified,false);assert.equal(result.deletionExecuted,false);
 advance(13*3600000);assert.equal((await api(request("governance_data_retention",input))).job.stale,true);
 docs.set(job,{name:"schoolFileRetentionCleanup",status:"returned",startedAt:9999999999,finishedAt:9999999999});assert.equal((await api(request("governance_data_retention",input))).job.state,"invalid");
 docs.set(path,{...decision,schoolId:"school-b"});docs.set(file,{...docs.get(file),schoolId:"school-b"});
 result=await api(request("governance_data_retention",input));assert.equal(result.decisions.state,"binding_unverified");assert.equal(result.decisions.retentionMode,null);assert.equal(result.filePolicy.state,"invalid");assert.equal(result.filePolicy.retentionDays,null);
});


test("compliance and rollout reviews preserve school scope and do not certify or change settings",async()=>{
 const {api,docs}=fixture(),input={reviewSchoolId:"school-a"};
 docs.set("platform_schools/school-a",{state:"active",productionAuthorized:true,compatibilityMode:"v4_only",provisioningMode:"standard",readiness:{privacyPolicyApproved:true}});
 for(const action of ["governance_compliance","governance_rollout","governance_jobs","governance_support"])await assert.rejects(api(request(action,{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("governance_compliance",{...input,schoolId:"school-a"})),/Exit the school/);
 await assert.rejects(api(request("governance_rollout",{reviewSchoolId:"school-b"})),/not registered/);
 await assert.rejects(api(request("governance_jobs",input)),/platform-wide/);
 let result=await api(request("governance_compliance",input));assert.equal(result.rows.find(x=>x.id==="privacyPolicyApproved").state,"attested");assert.equal(result.rows.find(x=>x.id==="currentLegalApproval").state,"not_verified");assert.equal(result.legalComplianceVerified,false);
 const path="platform_operations/monitoring_policy",policy={revision:3,automatedChecks:true,automaticIncidents:false,dailyDigest:true};docs.set(path,policy);
 result=await api(request("governance_rollout",input));assert.equal(result.monitoring.snapshot.revision,3);assert.equal(result.registry.schoolId,"school-a");assert.equal(result.runtimeAccessVerified,false);assert.equal(result.rolloutChanged,false);assert.deepEqual(docs.get(path),policy);
 assert.ok([...docs.values()].some(v=>v.action==="governance_rollout_viewed"&&v.schoolId==="school-a"));
});
test("job execution review validates bounded history, times and fixed catalog",async()=>{
 const {api,docs,advance}=fixture(),path="platform_operations/job_schoolFileRetentionCleanup";
 let result=await api(request("governance_jobs"));assert.equal(result.jobs.find(x=>x.name==="schoolFileRetentionCleanup").state,"not_recorded");
 const latest={name:"schoolFileRetentionCleanup",status:"returned",startedAt:800000,finishedAt:900000,consecutiveFailures:0};
 docs.set(path,{...latest,history:[latest,{status:"failed",startedAt:700000,finishedAt:750000,privateNote:"private output"},{status:"returned",startedAt:950000,finishedAt:960000}]});
 result=await api(request("governance_jobs"));let job=result.jobs.find(x=>x.name===latest.name);assert.equal(job.latest.durationMs,100000);assert.equal(job.history.length,2);assert.equal(job.historyState,"partial");assert.equal(result.executionTriggered,false);assert.doesNotMatch(JSON.stringify(result),/private output/);
 advance(13*3600000);assert.equal((await api(request("governance_jobs"))).jobs.find(x=>x.name===latest.name).stale,true);
 docs.set(path,{...latest,startedAt:9999999999});assert.equal((await api(request("governance_jobs"))).jobs.find(x=>x.name===latest.name).state,"invalid");
});
test("support escalation prioritizes recorded incident metadata without reading private tickets",async()=>{
 const {api,docs,documentReads}=fixture(),root="platform_operations_incidents/";
 docs.set(root+"low",{schoolId:"school-a",status:"open",severity:"low",updatedAt:900000,title:"private title",description:"private description"});
 docs.set(root+"critical",{schoolId:"",status:"investigating",severity:"critical",updatedAt:800000});
 docs.set(root+"resolved",{schoolId:"",status:"resolved",severity:"high",updatedAt:700000});
 docs.set(root+"future",{schoolId:"",status:"open",severity:"high",updatedAt:999999999});
 const result=await api(request("governance_support"));assert.deepEqual(result.cases.map(x=>x.id),["critical","low"]);assert.equal(result.unverified,1);assert.equal(result.counts.resolved,1);assert.equal(result.privateSchoolReportsIncluded,false);assert.equal(result.assignmentAvailable,false);assert.doesNotMatch(JSON.stringify(result),/private title|private description/);assert.ok(!documentReads.some(x=>x.includes("support_reports")));
});


test("incident ownership is explicit, revision-fenced and audited without changing access",async()=>{
 const {api,docs}=fixture(),id="incident-one",path="platform_operations_incidents/"+id;
 docs.set(path,{title:"Operational issue",description:"Review operational evidence.",status:"open",severity:"high",revision:1,schoolId:"school-a",updatedAt:800000});
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 const args={incidentId:id,revision:1,ownershipAction:"claim",reason:undefined};
 await assert.rejects(api(request("change_incident_ownership",args,"teacher")),/System Administrator/);
 await assert.rejects(api(request("change_incident_ownership",{...args,assignedUid:"second"})),/self-claim or release/);
 await assert.rejects(api(request("change_incident_ownership",{...args,platformViewSchool:"school-a"})),/Exit the school workspace/);
 let result=await api(request("change_incident_ownership",args));assert.deepEqual(result.incident.ownership,{state:"assigned",uid:"owner"});assert.equal(result.incident.revision,2);assert.equal(result.incident.status,"open");
 await assert.rejects(api(request("change_incident_ownership",args,"second")),/Incident changed/);
 await assert.rejects(api(request("change_incident_ownership",{...args,revision:2},"second")),/already has an owner/);
 await assert.rejects(api(request("change_incident_ownership",{incidentId:id,revision:2,ownershipAction:"release",reason:undefined},"second")),/Ownership release reason/);
 result=await api(request("change_incident_ownership",{incidentId:id,revision:2,ownershipAction:"release"},"second"));assert.equal(result.incident.ownership.state,"unassigned");assert.equal(result.incident.revision,3);
 result=await api(request("change_incident_ownership",{...args,revision:3},"second"));assert.equal(result.incident.ownership.uid,"second");
 result=await api(request("change_incident",{incidentId:id,revision:4,transition:"resolve",note:"Verified operational resolution"}));assert.equal(result.incident.ownership.state,"unassigned");
 const history=await api(request("incident_history",{incidentId:id}));assert.ok(history.history.some(h=>h.transition==="ownership_release"&&h.assignmentFrom==="owner"&&h.assignmentTo===null));assert.ok(history.history.some(h=>h.transition==="resolve"&&h.assignmentFrom==="second"));
 await assert.rejects(api(request("change_incident_ownership",{...args,revision:5})),/lifecycle requires review/);
 assert.ok([...docs.values()].some(x=>x.action==="incident_ownership_claim"&&x.schoolId==="school-a"&&x.resourceId===id&&x.reason==="Administrator self-assigned incident"));
});


test("authenticated acceptance check verifies authority and audit without exposing records",async()=>{
 const {api,docs,reads,documentReads}=fixture();
 await assert.rejects(api(request("acceptance_check",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("acceptance_check",{platformAssistMode:true})),/Exit the school workspace/);
 await assert.rejects(api(request("acceptance_check",{reviewSchoolId:"school-a"})),/platform-wide/);
 const receipt=await api(request("acceptance_check"));assert.deepEqual(receipt,{contract:"platform-operations-acceptance-v1",authoritySource:"platform_admin_grant",observedAt:1000000,auditRecorded:true});assert.equal(reads.length,0);assert.deepEqual(new Set(documentReads),new Set(["platform_admins/teacher","platform_test_accounts/teacher","platform_admins/owner","platform_test_accounts/owner"]));assert.ok([...docs.values()].some(v=>v.action==="platform_acceptance_checked"&&v.actorUid==="owner"));
 await assert.rejects(api(request("overview",{platformViewSchool:"school-a"})),/Exit the school workspace/);
 const auditCount=[...docs.values()].filter(v=>v.action==="platform_acceptance_checked").length;
 for(const status of ["reserved","retired"]){
  docs.set("platform_test_accounts/owner",{uid:"owner",kind:"demo",status,schoolId:"demo-one"});
  await assert.rejects(api(request("acceptance_check")),/System Administrator/);
 }
 assert.equal([...docs.values()].filter(v=>v.action==="platform_acceptance_checked").length,auditCount);
 assert.equal(reads.length,0);
 assert.deepEqual(new Set(documentReads),new Set(["platform_admins/teacher","platform_test_accounts/teacher","platform_admins/owner","platform_test_accounts/owner"]));
});


test("recorded release recovery distinguishes prior workflow candidates from deployment evidence and validates correlation",async()=>{
 const {api,docs,advance}=fixture(),path="platform_operations/latest_monitoring";
 const latest={kind:"backend",runId:10,sha:"a".repeat(40),completedAt:800000,evidence:{state:"deployment_step_succeeded"}};
 const prior={kind:"backend",runId:8,sha:"b".repeat(40),completedAt:600000};
 const repeat={...latest,runId:9,completedAt:700000,evidence:{state:"recognized_steps_skipped"}};
 const frontend={kind:"frontend",runId:11,sha:"c".repeat(40),completedAt:810000,evidence:{state:"recognized_steps_skipped"}};
 const lead={...latest,state:"regression_lead",beforeSample:40,afterSample:40,beforeRate:.025,afterRate:.25,privatePayload:"secret diagnostic event"};
 const receipt={status:"returned",deployments:{state:"observed",source:"successful_github_workflow",observedAt:900000,runs:[prior,repeat,frontend,latest]},deploymentLeads:[lead]};
 docs.set(path,receipt);
 let result=await api(request("governance_deployment_readiness")),backend=result.releaseRecovery.components.find(x=>x.kind==="backend");
 assert.equal(backend.latest.runId,10);assert.equal(backend.prior.runId,8);assert.equal(backend.priorState,"historical_workflow_only");assert.equal(backend.impact.state,"regression_lead");assert.equal(backend.impact.afterRate,.25);assert.equal(result.releaseRecovery.rollbackExecutable,false);assert.equal(result.releaseRecovery.causalityVerified,false);assert.doesNotMatch(JSON.stringify(result),/secret diagnostic event/);
 assert.equal(result.releaseRecovery.components.find(x=>x.kind==="frontend").impact.state,"deployment_not_confirmed");
 for(const bad of [{...lead,sha:"d".repeat(40)},{...lead,afterRate:1.2},{...lead,beforeSample:19},{...lead,state:"threshold_not_crossed"}]){
  docs.set(path,{...receipt,deploymentLeads:[bad]});result=await api(request("governance_deployment_readiness"));assert.equal(result.releaseRecovery.components.find(x=>x.kind==="backend").impact.state,"invalid");
 }
 docs.set(path,{...receipt,deploymentLeads:[{...lead,beforeSample:1,afterSample:0,beforeRate:null,afterRate:null,state:"insufficient_coverage"}]});assert.equal((await api(request("governance_deployment_readiness"))).releaseRecovery.components.find(x=>x.kind==="backend").impact.state,"insufficient_coverage");
 docs.set(path,{...receipt,deployments:{...receipt.deployments,runs:[...receipt.deployments.runs,{...latest,runId:12,sha:"e".repeat(40)}]}});backend=(await api(request("governance_deployment_readiness"))).releaseRecovery.components.find(x=>x.kind==="backend");assert.equal(backend.priorState,"ambiguous_order");assert.equal(backend.prior,null);
 docs.set(path,{...receipt,deployments:{...receipt.deployments,runs:[...receipt.deployments.runs,{...latest,runId:10}]}});assert.equal((await api(request("governance_deployment_readiness"))).releaseRecovery.state,"unavailable");
 docs.set(path,receipt);advance(86400000);assert.equal((await api(request("governance_deployment_readiness"))).releaseRecovery.state,"historical");
});
test("new exact deployment step names are recognized without accepting arbitrary names",async()=>{
 const run={kind:"backend",runId:19,runAttempt:1,sha:"a".repeat(40),completedAt:1000};
 for(const name of ["Deploy shared school onboarding readiness callable","Deploy demo preparation and publication callable consumers","Deploy unreviewed arbitrary service"]){
 const result=await inspectDeploymentSteps({run,fetcher:async()=>({ok:true,json:async()=>({total_count:1,jobs:[{run_id:19,run_attempt:1,head_sha:run.sha,steps:[{name,status:"completed",conclusion:"success"}]}]})})});
 assert.equal(result.state,name.includes("unreviewed")?"no_recognized_steps":"deployment_step_succeeded");
 }
});


test("incident reminder preferences are opt-in, self-scoped and revision checked",async()=>{
 const {api,docs}=fixture();
 assert.deepEqual((await api(request("escalation_preference"))).preference,{state:"not_configured",enabled:false,revision:0});
 await assert.rejects(api(request("escalation_preference",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("update_escalation_preference",{enabled:true,revision:0,confirm:true,targetUid:"someone"})),/assigned owner only/);
 await assert.rejects(api(request("update_escalation_preference",{enabled:true,revision:0})),/Explicitly confirm/);
 let result=await api(request("update_escalation_preference",{enabled:true,revision:0,confirm:true,reason:undefined}));
 assert.deepEqual(result.preference,{state:"recorded",enabled:true,revision:1});assert.equal(result.automaticDelivery,false);
 await assert.rejects(api(request("update_escalation_preference",{enabled:false,revision:0,confirm:true})),/Preference changed/);
 result=await api(request("update_escalation_preference",{enabled:false,revision:1,confirm:true}));assert.equal(result.preference.enabled,false);
 docs.set("platform_test_accounts/owner",{kind:"demo",status:"demo_reserved"});
 await assert.rejects(api(request("escalation_preference")),/System Administrator/);
});
test("manual incident reminders require verified opted-in owner; deduplicate per revision and respect cooldown",async()=>{
 const {api,docs,advance}=fixture(),id="incident-private",path="platform_operations_incidents/"+id;
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 docs.set(path,{title:"Private school incident",description:"Private academic evidence",schoolId:"school-a",status:"open",severity:"high",revision:1,assignedUid:"second",updatedAt:800000});
 const args={incidentId:id,revision:1,confirm:true,reason:undefined};
 await assert.rejects(api(request("queue_incident_reminder",args,"teacher")),/System Administrator/);
 await assert.rejects(api(request("queue_incident_reminder",{...args,recipientUid:"teacher"})),/assigned owner only/);
 await assert.rejects(api(request("queue_incident_reminder",{...args,platformAssistMode:true})),/Exit the school workspace/);
 await assert.rejects(api(request("queue_incident_reminder",args)),/not opted in/);
 await api(request("update_escalation_preference",{enabled:true,revision:0,confirm:true},"second"));
 docs.set("platform_test_accounts/second",{kind:"demo",status:"demo_reserved"});
 await assert.rejects(api(request("queue_incident_reminder",args)),/not eligible/);
 docs.delete("platform_test_accounts/second");docs.set("platform_admins/second",{role:"platform_admin",status:"retired"});
 await assert.rejects(api(request("queue_incident_reminder",args)),/not eligible/);
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 const rows=()=>[...docs].filter(([key])=>key.startsWith("notifications/second/items/"));
 assert.equal(rows().length,0);
 let result=await api(request("queue_incident_reminder",args));assert.deepEqual(result,{state:"queued",channel:"in_app_only",incidentRevision:1});
 assert.equal(rows().length,1);assert.deepEqual(Object.keys(rows()[0][1]).sort(),["body","createdAt","readAt","target","title","type"]);
 assert.equal(rows()[0][1].target,"platform-operations.html");assert.doesNotMatch(JSON.stringify(rows()),/Private|school-a|incident-private|academic evidence/);
 result=await api(request("queue_incident_reminder",args));assert.equal(result.state,"already_queued");assert.equal(rows().length,1);
 assert.equal(docs.get(path).revision,1);assert.equal(docs.get(path).status,"open");
 const history=await api(request("incident_history",{incidentId:id}));assert.equal(history.history.filter(x=>x.transition==="reminder_queued").length,1);assert.ok(!Object.hasOwn(history.history.find(x=>x.transition==="reminder_queued"),"notificationKey"));
 docs.set(path,{...docs.get(path),revision:2});
 await assert.rejects(api(request("queue_incident_reminder",args)),/Incident changed/);
 await assert.rejects(api(request("queue_incident_reminder",{...args,revision:2})),/30 minutes/);
 advance(30*60000);
 await api(request("update_escalation_preference",{enabled:false,revision:1,confirm:true},"second"));
 await assert.rejects(api(request("queue_incident_reminder",{...args,revision:2})),/not opted in/);
 await api(request("update_escalation_preference",{enabled:true,revision:2,confirm:true},"second"));
 docs.set(path,{...docs.get(path),status:"resolved"});await assert.rejects(api(request("queue_incident_reminder",{...args,revision:2})),/active high or critical/);
 docs.set(path,{...docs.get(path),status:"open",severity:"low"});await assert.rejects(api(request("queue_incident_reminder",{...args,revision:2})),/active high or critical/);
 assert.equal(rows().length,1);
});
test("recipient identity failure prevents inbox and receipt creation",async()=>{
 for(const identityLookup of [async()=>({users:[],notFound:[{uid:"second"}]}),async()=>({users:[{uid:"second",disabled:true,emailVerified:true}],notFound:[]}),async()=>({users:[{uid:"wrong",disabled:false,emailVerified:true}],notFound:[]}),async()=>{throw Error("offline")} ]){
  const {api,docs}=fixture({identityLookup});
  docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
  docs.set("platform_operations_incidents/test",{status:"open",severity:"critical",revision:1,assignedUid:"second"});
  await api(request("update_escalation_preference",{enabled:true,revision:0,confirm:true},"second"));
  await assert.rejects(api(request("queue_incident_reminder",{incidentId:"test",revision:1,confirm:true})),/identity/);
  assert.ok(![...docs.keys()].some(k=>k.startsWith("notifications/")||k.includes("/history/reminder_")));
 }
});


test("manual reminder policy supports a global pause and bounded configurable cooldown",async()=>{
 const {api,docs,advance}=fixture(),id="policy-test",path="platform_operations_incidents/"+id;
 docs.set(path,{status:"open",severity:"critical",revision:1,assignedUid:"owner"});
 const send={incidentId:id,revision:1,confirm:true};
 const update={manualEnabled:false,cooldownMinutes:60,revision:0,confirm:true};
 assert.deepEqual((await api(request("escalation_policy"))).policy,{state:"default",revision:0,manualEnabled:true,cooldownMinutes:30});
 await assert.rejects(api(request("update_escalation_policy",update,"teacher")),/System Administrator/);
 await assert.rejects(api(request("update_escalation_policy",{...update,cooldownMinutes:29})),/30 to 1440/);
 await api(request("update_escalation_preference",{enabled:true,revision:0,confirm:true}));
 await api(request("update_escalation_policy",update));
 await assert.rejects(api(request("queue_incident_reminder",send)),/paused/);
 await assert.rejects(api(request("update_escalation_policy",{...update,manualEnabled:true})),/policy changed/);
 await api(request("update_escalation_policy",{...update,manualEnabled:true,revision:1}));
 await api(request("queue_incident_reminder",send));
 docs.set(path,{...docs.get(path),revision:2});
 advance(30*60000);
 await assert.rejects(api(request("queue_incident_reminder",{...send,revision:2})),/60 minutes/);
 advance(30*60000);
 assert.equal((await api(request("queue_incident_reminder",{...send,revision:2}))).state,"queued");
 docs.set("platform_operations/escalation_policy",{schema:"invalid"});
 docs.set(path,{...docs.get(path),revision:3});advance(60*60000);
 await assert.rejects(api(request("queue_incident_reminder",{...send,revision:3})),/paused or the policy/);
});
test("exact reminder evidence separates read marker from owner acknowledgement and preserves incident state",async()=>{
 const {api,docs,advance}=fixture(),id="ack-test",path="platform_operations_incidents/"+id;
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 docs.set(path,{status:"open",severity:"high",revision:1,assignedUid:"second"});
 const args={incidentId:id,revision:1,confirm:true};
 await api(request("update_escalation_preference",{enabled:true,revision:0,confirm:true},"second"));
 await api(request("queue_incident_reminder",args));
 let r=await api(request("incident_history",{incidentId:id},"second"));
 assert.equal(r.reminder.state,"queued");assert.equal(r.reminder.canAcknowledge,true);
 await assert.rejects(api(request("acknowledge_incident_reminder",args)),/Only the current assigned owner/);
 const inbox=[...docs.keys()].find(k=>k.startsWith("notifications/second/items/"));
 advance(1000);docs.set(inbox,{...docs.get(inbox),readAt:1001000});
 r=await api(request("incident_history",{incidentId:id},"second"));assert.equal(r.reminder.state,"read_marker_recorded");assert.equal(r.reminder.acknowledgedAt,null);
 const ack=await api(request("acknowledge_incident_reminder",args,"second"));assert.equal(ack.state,"acknowledged");
 assert.equal((await api(request("acknowledge_incident_reminder",args,"second"))).state,"already_acknowledged");
 r=await api(request("incident_history",{incidentId:id}));assert.equal(r.reminder.state,"acknowledged");assert.equal(r.reminder.canAcknowledge,false);
 assert.equal(r.history.filter(x=>x.transition==="reminder_acknowledged").length,1);assert.equal(docs.get(path).status,"open");assert.equal(docs.get(path).revision,1);
 docs.set(path,{...docs.get(path),revision:2});assert.equal((await api(request("incident_history",{incidentId:id},"second"))).reminder.state,"not_queued");
 await assert.rejects(api(request("acknowledge_incident_reminder",args,"second")),/Incident changed/);
 await assert.rejects(api(request("acknowledge_incident_reminder",{...args,revision:2},"second")),/No verified reminder/);
});


test("incident cycle clock survives ownership and lifecycle progress and restarts only at reopening",async()=>{
 const {api,docs,advance}=fixture();
 let result=await api(request("create_incident",{title:"Cycle timing test",description:"Verify open cycle and preserved history.",severity:"critical"}));
 const id=result.incident.id,path="platform_operations_incidents/"+id;
 assert.equal(result.incident.cycleOpenedAt,1000000);
 advance(3600000);
 result=await api(request("change_incident_ownership",{incidentId:id,revision:1,ownershipAction:"claim"}));
 assert.equal(result.incident.cycleOpenedAt,1000000);
 result=await api(request("change_incident",{incidentId:id,revision:2,transition:"acknowledge"}));assert.equal(result.incident.cycleOpenedAt,1000000);
 result=await api(request("change_incident",{incidentId:id,revision:3,transition:"resolve",note:"Reviewed evidence and resolved."}));assert.equal(result.incident.cycleOpenedAt,1000000);
 advance(60000);
 result=await api(request("change_incident",{incidentId:id,revision:4,transition:"reopen",note:"Confirmed recurrence of incident."}));assert.equal(result.incident.cycleOpenedAt,4660000);assert.equal(result.incident.createdAt,1000000);
 assert.equal(docs.get(path).cycleOpenedAt,4660000);
 assert.ok((await api(request("incident_history",{incidentId:id}))).history.some(x=>x.transition==="created"));
});
test("aggregate reminder effectiveness uses only bounded current revision receipts and no identities",async()=>{
 const {api,docs,documentReads,advance}=fixture();
 const root="platform_operations_incidents/";
 const base={status:"open",severity:"high",revision:1,updatedAt:900000,assignedUid:"owner"};
 docs.set(root+"sent",{...base,title:"Private evidence title"});
 docs.set(root+"unassigned",{...base,assignedUid:null});
 docs.set(root+"resolved",{...base,status:"resolved"});
 docs.set(root+"unsent",{...base});
 docs.set(root+"unknown",{...base,assignedUid:{"bad":true}});
 docs.set(root+"invalid",{...base,updatedAt:99999999999});
 await assert.rejects(api(request("reminder_effectiveness",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("reminder_effectiveness",{schoolId:"school-a"})),/assigned owner only/);
 await api(request("update_escalation_preference",{enabled:true,revision:0,confirm:true}));
 await api(request("queue_incident_reminder",{incidentId:"sent",revision:1,confirm:true}));
 const inbox=[...docs.keys()].find(k=>k.startsWith("notifications/owner/items/"));
 advance(1000);docs.set(inbox,{...docs.get(inbox),readAt:1001000});
 let result=await api(request("reminder_effectiveness",{reason:undefined}));assert.equal(result.scanned,6);
 assert.deepEqual(result.counts,{active:4,resolved:1,unverified:1,assigned:2,unassigned:1,ownershipUnknown:1,urgentUnassigned:1});
 assert.equal(result.reminders.read_marker_recorded,1);assert.equal(result.reminders.not_queued,1);assert.equal(result.reminders.not_applicable,2);
 assert.equal(result.explicitAcknowledgements,0);assert.equal(result.deviceDeliveryVerified,false);
 await api(request("acknowledge_incident_reminder",{incidentId:"sent",revision:1,confirm:true}));
 result=await api(request("reminder_effectiveness"));assert.equal(result.explicitAcknowledgements,1);assert.equal(result.verifiedInboxItems,1);
 assert.doesNotMatch(JSON.stringify(result),/Private evidence title|notifications\/owner|platform_reminder_|"sent"/);
 docs.set(root+"sent",{...docs.get(root+"sent"),revision:2});
 result=await api(request("reminder_effectiveness"));assert.equal(result.explicitAcknowledgements,0);assert.equal(result.reminders.not_queued,2);
 for(let i=0;i<60;i++)docs.set(root+"case-"+i,{...base});
 const start=documentReads.length;result=await api(request("reminder_effectiveness"));assert.equal(result.scanned,50);assert.equal(result.truncated,true);
 assert.ok(documentReads.slice(start).filter(p=>p.includes("/history/reminder")||p.startsWith("notifications/")).length<=150);
 assert.ok([...docs.values()].some(v=>v.action==="incident_reminder_effectiveness_viewed"));
});


test("structured resolution and handover retain exact cycle evidence without granting ownership",async()=>{
 const {api,docs,advance}=fixture(),root="platform_operations_incidents/";
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 let result=await api(request("create_incident",{title:"Service recovery review",description:"Investigate bounded recovery evidence.",severity:"high",serviceId:"firestore"}));
 const id=result.incident.id,path=root+id;
 assert.equal(result.incident.serviceRegistered,true);
 await api(request("change_incident_ownership",{incidentId:id,revision:1,ownershipAction:"claim"}));
 const release={incidentId:id,revision:2,ownershipAction:"release",nextAction:"Review the recorded service check before retrying."};
 await assert.rejects(api(request("change_incident_ownership",release,"teacher")),/System Administrator/);
 await assert.rejects(api(request("change_incident_ownership",{...release,nextAction:"short"})),/Handover next action/);
 advance(1000);
 result=await api(request("change_incident_ownership",release));assert.equal(result.incident.ownership.state,"unassigned");assert.equal(result.incident.handoverReviewState,"recorded");
 await assert.rejects(api(request("change_incident_ownership",release)),/changed/);
 advance(1000);await api(request("change_incident_ownership",{incidentId:id,revision:3,ownershipAction:"claim"},"second"));
 let history=await api(request("incident_history",{incidentId:id},"second"));
 assert.equal(history.handoverReview.nextAction,release.nextAction);assert.equal(history.handoverReview.revision,3);
 assert.equal(history.incident.ownership.uid,"second");
 assert.equal(history.history.find(x=>x.transition==="ownership_release").handoverReview.nextAction,release.nextAction);
 const review={causeState:"suspected",causeNote:"Observed repeated failed internal checks.",verification:"not_verified",verificationNote:"Independent recovery verification is still unavailable."};
 const resolve={incidentId:id,revision:4,transition:"resolve",note:"Operator recorded mitigation and closure.",resolutionReview:review};
 await assert.rejects(api(request("change_incident",{...resolve,transition:"investigate"})),/resolution transition/);
 await assert.rejects(api(request("change_incident",{...resolve,resolutionReview:{...review,causeState:"confirmed_by_provider"}})),/cause state/);
 await assert.rejects(api(request("change_incident",{...resolve,resolutionReview:{...review,verificationNote:"short"}})),/Verification observation/);
 await assert.rejects(api(request("change_incident",{...resolve,revision:3})),/changed/);
 advance(1000);result=await api(request("change_incident",resolve));
 assert.equal(result.incident.status,"resolved");assert.equal(result.incident.resolutionReviewState,"recorded");assert.equal(result.incident.resolutionVerification,"not_verified");
 assert.equal(result.incident.ownership.state,"unassigned");assert.equal(docs.get(path).handoverReview,null);
 const overview=await api(request("overview"));assert.doesNotMatch(JSON.stringify(overview.incidents),/Independent recovery verification|Review the recorded service check/);
 history=await api(request("incident_history",{incidentId:id}));assert.equal(history.resolutionReview.state,"recorded");assert.equal(history.resolutionReview.verificationNote,review.verificationNote);
 assert.equal(history.history.find(x=>x.transition==="resolve").resolutionReview.causeState,"suspected");
 advance(1000);result=await api(request("change_incident",{incidentId:id,revision:5,transition:"reopen",note:"Observed a recurrence after closure."}));
 assert.equal(result.incident.resolutionReviewState,"not_applicable");assert.equal(result.incident.handoverReviewState,"not_recorded");assert.equal(docs.get(path).resolutionReview,null);
 history=await api(request("incident_history",{incidentId:id}));assert.equal(history.history.find(x=>x.transition==="resolve").resolutionReview.verificationNote,review.verificationNote);
 assert.equal(history.history.find(x=>x.transition==="ownership_release").handoverReview.nextAction,release.nextAction);
});
test("legacy and malformed resolution evidence remain distinct from structured observations",async()=>{
 const {api,docs}=fixture(),path="platform_operations_incidents/legacy";
 docs.set(path,{status:"resolved",severity:"high",revision:2,createdAt:100,updatedAt:200,resolvedAt:200});
 let r=await api(request("incident_history",{incidentId:"legacy"}));assert.equal(r.resolutionReview.state,"legacy_unstructured");
 docs.set(path,{...docs.get(path),resolutionReview:{causeState:"identified",causeNote:"Recorded operator observation.",verification:"manual_check",verificationNote:"Recorded check returned.",revision:1,at:200}});
 r=await api(request("incident_history",{incidentId:"legacy"}));assert.equal(r.resolutionReview.state,"unverified");
});


test("preventive follow-up has independent revision and survives incident reopening",async()=>{
 const {api,docs,advance}=fixture();
 const result=await api(request("create_incident",{title:"Recovery follow-up",description:"Review preventive evidence after recovery.",severity:"high"}));
 const id=result.incident.id,path="platform_operations_incidents/"+id,plan={incidentId:id,revision:2,preventionRevision:0,preventionAction:"plan",confirm:true,note:"Review retry handling and document a safer recovery procedure."};
 await assert.rejects(api(request("change_preventive_action",{...plan,revision:1})),/after resolution/);
 await api(request("change_incident",{incidentId:id,revision:1,transition:"resolve",note:"Operator recorded mitigation and closure."}));
 await assert.rejects(api(request("change_preventive_action",plan,"teacher")),/System Administrator/);
 await assert.rejects(api(request("change_preventive_action",{...plan,targetUid:"other"})),/assigned owner only/);
 await assert.rejects(api(request("change_preventive_action",{...plan,confirm:false})),/Confirm/);
 advance(1000);
 let response=await api(request("change_preventive_action",plan));
 assert.equal(response.prevention.state,"pending");assert.equal(response.prevention.revision,1);assert.equal(docs.get(path).revision,2);
 await assert.rejects(api(request("change_preventive_action",plan)),/Preventive action changed/);
 await assert.rejects(api(request("change_preventive_action",{...plan,preventionRevision:1})),/outstanding action/);
 const overview=await api(request("overview"));assert.equal(overview.incidents.find(x=>x.id===id).preventiveState,"pending");assert.doesNotMatch(JSON.stringify(overview.incidents),/safer recovery procedure/);
 advance(1000);await api(request("change_incident",{incidentId:id,revision:2,transition:"reopen",note:"Observed another instance of this issue."}));
 const history=await api(request("incident_history",{incidentId:id}));assert.equal(history.prevention.state,"pending");assert.equal(history.prevention.resolutionRevision,2);
 const complete={...plan,preventionAction:"complete",revision:3,preventionRevision:1,note:"Reviewed the retry procedure; operator completion recorded."};
 advance(1000);response=await api(request("change_preventive_action",complete));assert.equal(response.prevention.state,"completed");assert.equal(docs.get(path).revision,3);assert.equal(docs.get(path).status,"open");
 await assert.rejects(api(request("change_preventive_action",complete)),/Preventive action changed/);
 const final=await api(request("incident_history",{incidentId:id}));assert.equal(final.prevention.completionNote,complete.note);assert.equal(final.history.filter(x=>x.transition==="prevention_planned").length,1);assert.equal(final.history.filter(x=>x.transition==="prevention_completed").length,1);
});


test("maintenance planning requires independent platform review and never authorizes execution",async()=>{
 const {api,docs,advance}=fixture(),path="platform_operations/maintenance_plan";
 const draft={planAction:"draft",revision:0,confirm:true,component:"backend",startAt:1000000+3600000,endAt:1000000+7200000,summary:"Review backend maintenance and proposed recovery safeguards.",reason:undefined};
 const checks=Object.fromEntries(["assessment","studio","grades","finance","scope","recovery"].map(k=>[k,"Operator review recorded; limitations require independent review."]));
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 assert.equal((await api(request("maintenance_plan",{reason:undefined}))).plan.state,"not_recorded");
 await assert.rejects(api(request("maintenance_plan",{},"teacher")),/System Administrator/);
 await assert.rejects(api(request("change_maintenance_plan",{...draft,schoolId:"school-a"})),/platform-wide/);
 await assert.rejects(api(request("change_maintenance_plan",{...draft,startAt:1000001})),/future window/);
 await assert.rejects(api(request("change_maintenance_plan",{...draft,endAt:draft.startAt+9*3600000})),/eight hours/);
 let r=await api(request("change_maintenance_plan",draft));assert.equal(r.plan.state,"draft");assert.equal(r.plan.maintenanceExecutable,false);
 await assert.rejects(api(request("change_maintenance_plan",draft)),/changed/);
 await assert.rejects(api(request("change_maintenance_plan",{...draft,revision:1})),/current plan/);
 const submit={planAction:"submit",revision:1,confirm:true,checks,reason:undefined};
 await assert.rejects(api(request("change_maintenance_plan",submit,"second")),/draft author/);
 await assert.rejects(api(request("change_maintenance_plan",{...submit,checks:{assessment:"Recorded observation."}})),/six continuity/);
 r=await api(request("change_maintenance_plan",submit));assert.equal(r.plan.state,"submitted");
 const approve={planAction:"approve",revision:2,confirm:true,reason:undefined};
 await assert.rejects(api(request("change_maintenance_plan",approve)),/different explicit/);
 docs.set("platform_operations_incidents/urgent",{status:"open",severity:"high"});
 await assert.rejects(api(request("change_maintenance_plan",approve,"second")),/Urgent or unverified/);
 docs.set("platform_operations_incidents/urgent",{status:"resolved",severity:"high"});
 for(let i=0;i<51;i++)docs.set("platform_operations_incidents/cap-"+i,{status:"investigating",severity:"low"});
 await assert.rejects(api(request("change_maintenance_plan",approve,"second")),/coverage is incomplete/);
 for(let i=0;i<51;i++)docs.delete("platform_operations_incidents/cap-"+i);
 docs.set("platform_operations_incidents/ordinary",{status:"acknowledged",severity:"medium"});
 r=await api(request("change_maintenance_plan",approve,"second"));
 assert.equal(r.plan.state,"planning_approved");assert.equal(r.plan.reviewerUid,"second");assert.equal(r.plan.activeObserved,1);
 assert.equal(r.plan.maintenanceExecutable,false);assert.equal(r.plan.activeWorkVerified,false);
 await assert.rejects(api(request("change_maintenance_plan",{planAction:"activate",revision:3,confirm:true})),/planning-only/);
 assert.equal(docs.get(path).revision,3);
 advance(7200000);r=await api(request("maintenance_plan"));assert.equal(r.plan.expired,true);
 const newer={...draft,revision:3,startAt:1000000+10800000,endAt:1000000+14400000};
 r=await api(request("change_maintenance_plan",newer));assert.equal(r.plan.revision,4);
 assert.ok([...docs.values()].some(v=>v.action==="maintenance_plan_approve"&&v.planSnapshot.state==="planning_approved"&&v.reason==="Confirmed maintenance planning: approve"));
 assert.equal(r.plan.maintenanceExecutable,false);
 await assert.rejects(api(request("change_maintenance_plan",{planAction:"cancel",revision:4,confirm:true,reason:undefined})),/Cancellation reason/);
 r=await api(request("change_maintenance_plan",{planAction:"cancel",revision:4,confirm:true}));assert.equal(r.plan.state,"cancelled");
});


test("maintenance communication and readiness evidence never implies delivery or safe interruption",async()=>{
 const {api,docs,advance}=fixture();
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 docs.set("platform_schools/school-a",{state:"active"});
 docs.set("platform_schools/demo-school",{state:"pilot",tenantPurpose:"demo"});
 const draft={planAction:"draft",revision:0,confirm:true,component:"backend",startAt:4600000,endAt:8200000,summary:"Review proposed service maintenance and continuity limitations."};
 const ids=["assessment","studio","grades","finance","scope","recovery"];
 const checks=Object.fromEntries(ids.map(k=>[k,"Review recorded; live activity remains unverified."]));
 const areas=Object.fromEntries(ids.map(k=>[k,{state:"limitations",note:"Actual school activity requires separate verification."}]));
 await api(request("change_maintenance_plan",draft));
 await api(request("change_maintenance_plan",{planAction:"submit",revision:1,confirm:true,checks}));
 const notice={planAction:"record_notice",revision:2,confirm:true,noticeSchoolId:"school-a",noticeState:"prepared",reference:"External notice prepared for institutional review."};
 await assert.rejects(api(request("change_maintenance_plan",{...notice,noticeSchoolId:"demo-school"})),/non-demo institution/);
 await assert.rejects(api(request("change_maintenance_plan",{...notice,noticeSchoolId:"missing-school"})),/non-demo institution/);
 await assert.rejects(api(request("change_maintenance_plan",{...notice,noticeState:"reported_acknowledged"})),/stages in order/);
 let r=await api(request("change_maintenance_plan",notice));assert.equal(r.plan.notices[0].state,"prepared");
 assert.equal(r.plan.notices[0].deliveryVerified,false);assert.equal(r.plan.notices[0].acknowledgementVerified,false);
 await assert.rejects(api(request("change_maintenance_plan",notice)),/changed/);
 r=await api(request("change_maintenance_plan",{...notice,revision:3,noticeState:"reported_sent"}));assert.equal(r.plan.notices[0].state,"reported_sent");
 r=await api(request("change_maintenance_plan",{...notice,revision:4,noticeState:"reported_acknowledged"}));assert.equal(r.plan.notices[0].acknowledgementVerified,false);
 await api(request("change_maintenance_plan",{planAction:"approve",revision:5,confirm:true},"second"));
 const readiness={planAction:"record_readiness",revision:6,confirm:true,areas};
 await assert.rejects(api(request("change_maintenance_plan",readiness)),/Independent readiness/);
 await assert.rejects(api(request("change_maintenance_plan",{...readiness,areas:{}},"second")),/six readiness/);
 r=await api(request("change_maintenance_plan",readiness,"second"));
 assert.equal(r.plan.readiness.areas.finance.state,"limitations");assert.equal(r.plan.activeWorkVerified,false);
 const closeout={planAction:"record_closeout",revision:7,confirm:true,outcome:"reported_performed",recovery:"operator_check_reported",note:"Operator reported recovery checks; independent evidence unavailable.",followup:"Review the service evidence before declaring recovery."};
 await assert.rejects(api(request("change_maintenance_plan",closeout)),/expired approved plan/);
 advance(7200000);
 await assert.rejects(api(request("change_maintenance_plan",{...closeout,outcome:"not_performed"})),/appropriate reported outcome/);
 r=await api(request("change_maintenance_plan",closeout,"second"));
 assert.equal(r.plan.closeout.recoveryVerified,false);assert.equal(r.plan.maintenanceExecutable,false);assert.equal(r.plan.activeWorkVerified,false);
 await assert.rejects(api(request("change_maintenance_plan",{...closeout,revision:8})),/without a recorded closeout/);
 assert.equal((await api(request("maintenance_plan"))).plan.closeout.outcome,"reported_performed");
 assert.ok([...docs.values()].some(v=>v.action==="maintenance_plan_record_closeout"&&v.planSnapshot.closeout.outcome==="reported_performed"));
 assert.ok(![...docs.keys()].some(k=>k.startsWith("notifications/")||k.startsWith("schools/")));
});


test("administrator continuity counts only enabled verified explicit non-demo candidates",async()=>{
 const {api,docs}=fixture();
 let r=await api(request("governance_access"));
 assert.equal(r.continuity.state,"single_candidate_observed");assert.equal(r.continuity.eligible,1);
 docs.set("platform_admins/second",{role:"platform_admin",status:"active"});
 docs.set("platform_admins/demo",{role:"platform_admin",status:"active"});
 docs.set("platform_test_accounts/demo",{kind:"demo"});
 docs.set("platform_admins/retired",{role:"platform_admin",status:"retired"});
 r=await api(request("governance_access"));
 assert.deepEqual(r.continuity,{state:"multiple_candidates_observed",eligible:2,reserved:1,uncertain:0,complete:true,recoveryVerified:false,effectiveAccessVerified:false});
 assert.equal(r.grants.find(x=>x.uid==="demo").demoState,"reserved");
 assert.equal(r.grants.find(x=>x.uid==="retired").demoState,"not_checked");
 for(let i=0;i<101;i++)docs.set("platform_admins/extra-"+i,{role:"platform_admin",status:"retired"});
 r=await api(request("governance_access"));assert.equal(r.continuity.state,"incomplete");assert.equal(r.continuity.complete,false);
 const partial=fixture({identityLookup:async()=>({users:[],notFound:[]})});
 r=await partial.api(request("governance_access"));assert.equal(r.continuity.state,"incomplete");assert.equal(r.continuity.eligible,0);
});
test("release source comparison requires fresh exact step evidence for both components",async()=>{
 const {api,docs,advance}=fixture(),path="platform_operations/latest_monitoring",sha="a".repeat(40);
 const front={kind:"frontend",runId:1,sha,completedAt:700000,evidence:{state:"deployment_step_succeeded"}};
 const back={kind:"backend",runId:2,sha,completedAt:800000,evidence:{state:"deployment_step_succeeded"}};
 const set=runs=>docs.set(path,{status:"returned",deployments:{state:"observed",source:"successful_github_workflow",observedAt:900000,runs}});
 set([front,back]);let r=await api(request("governance_deployment_readiness"));
 assert.deepEqual(r.sourceComparison,{state:"same_recorded_source",frontendSha:sha,backendSha:sha,compatibilityVerified:false,runtimeVerified:false});
 set([front,{...back,sha:"b".repeat(40)}]);r=await api(request("governance_deployment_readiness"));assert.equal(r.sourceComparison.state,"different_recorded_sources");
 set([front,{...back,evidence:{state:"recognized_steps_skipped"}}]);r=await api(request("governance_deployment_readiness"));assert.equal(r.sourceComparison.state,"unverified");assert.equal(r.sourceComparison.backendSha,null);
 set([front,back,{...back,runId:3}]);r=await api(request("governance_deployment_readiness"));assert.equal(r.sourceComparison.state,"unverified");
 set([front,back]);advance(86400000);r=await api(request("governance_deployment_readiness"));assert.equal(r.sourceComparison.state,"historical");
});


test("expired or replaced monitoring leases cannot create incidents or publish stale success/failure",async()=>{
 const hour=3600000,leaseMs=55*60000,latest="platform_operations/latest_monitoring",digest="platform_operations/latest_digest",incident="platform_operations_incidents/pattern_"+PATTERN;
 function setup(){
  const {docs}=fixture();let t=10*hour,seq=0;
  const ref=path=>({path,id:path.split("/").at(-1),get:async()=>snap(path)});
  const snap=path=>({exists:docs.has(path),data:()=>docs.get(path)});
  const db={doc:ref,collection:path=>({doc:()=>ref(path+"/lease_"+(++seq))}),runTransaction:async fn=>fn({get:async r=>snap(r.path),set:(r,v)=>docs.set(r.path,v),create:(r,v)=>{assert.ok(!docs.has(r.path));docs.set(r.path,v);},update:(r,v)=>docs.set(r.path,{...docs.get(r.path),...v})})};
  const FieldValue={serverTimestamp:()=>t};
  const sample=()=>({impact:{clusters:[{key:PATTERN,module:"api",action:"api_failed",errorCode:"internal",observedAccounts:3,observedEvents:4,serverFailures:3,serverFailureAccounts:2,serverFirstAt:t-200,serverLastAt:t-100,firstAt:t-200,lastAt:t-100}],windowHours:24,truncated:false,eventsSampled:10},trends:{eventsSampled:10,truncated:false,series:[],windowEndAt:t}});
  const configure=(revision,enabled=true)=>updateMonitoring({db,FieldValue,uid:"owner",purpose:REASON,input:{revision,automatedChecks:enabled,automaticIncidents:enabled,dailyDigest:enabled}});
  const run=(operationalSample)=>runMonitoring({db,FieldValue,diagnostics:{operationalSample},now:()=>t,fetcher:async()=>({ok:true,json:async()=>({workflow_runs:[]})})});
  function pause(){
   let entered,release,reject;
   const waiting=new Promise(r=>{entered=r;});
   const pending=new Promise((r,j)=>{release=r;reject=j;});
   const running=run(async()=>{entered();await pending;return sample();});
   return {waiting,running,release,reject};
  }
  return {docs,sample,configure,run,pause,advance:ms=>t+=ms,now:()=>t};
 }
 // Expiry alone blocks all writes even before another invocation takes the lease.
 let f=setup();await f.configure(0);let old=f.pause();await old.waiting;
 f.advance(leaseMs);old.release();
 assert.deepEqual(await old.running,{skipped:true,created:0});
 for(const key of [latest,digest,incident])assert.equal(f.docs.has(key),false);
 // A newer invocation holding the lease is not allowed to have its data replaced.
 f=setup();await f.configure(0);old=f.pause();await old.waiting;
 f.advance(hour);const current=f.pause();await current.waiting;old.release();
 assert.deepEqual(await old.running,{skipped:true,created:0});
 for(const key of [latest,digest,incident])assert.equal(f.docs.has(key),false);
 current.release();assert.deepEqual(await current.running,{created:1});
 assert.equal(f.docs.get(latest).startedAt,f.now());assert.equal(f.docs.get(digest).startedAt,f.now());assert.equal(f.docs.get(incident).revision,1);
 // A delayed failure must not replace the current observation, even before it publishes.
 f=setup();await f.configure(0);old=f.pause();await old.waiting;
 f.advance(hour);const newer=f.pause();await newer.waiting;
 const rejected=assert.rejects(old.running,/delayed failure/);old.reject(Error("delayed failure"));await rejected;
 assert.equal(f.docs.has(latest),false);newer.release();await newer.running;assert.equal(f.docs.get(latest).status,"returned");
 // Disabling monitoring during a scan prevents late results and incident creation.
 f=setup();await f.configure(0);old=f.pause();await old.waiting;await f.configure(1,false);
 old.release();assert.deepEqual(await old.running,{skipped:true,created:0});
 for(const key of [latest,digest,incident])assert.equal(f.docs.has(key),false);
 // A failure of the current authorized lease still records failure evidence.
 f=setup();await f.configure(0);await assert.rejects(f.run(async()=>{throw Error("current failure");}),/current failure/);
 assert.equal(f.docs.get(latest).status,"failed");assert.equal(f.docs.get(latest).startedAt,f.now());
});


test("job receipt ownership fences equal-clock and superseded completions without changing work",async()=>{
 const {readJobs}=require("../functions/platform-operations-insights.js");
 const docs=new Map(),path="platform_operations/job_platformDiagnosticRetention";let clock=1000;
 const db={doc:path=>({path,get:async()=>({data:()=>docs.get(path)})}),runTransaction:async fn=>fn({get:async ref=>({data:()=>docs.get(ref.path)}),set:(ref,row)=>docs.set(ref.path,row)})};
 const start=()=>{
  let entered,resolve,reject;const waiting=new Promise(r=>{entered=r;});const pending=new Promise((r,j)=>{resolve=r;reject=j;});
  const running=recordJob({db,name:"platformDiagnosticRetention",now:()=>clock,run:async()=>{entered();return pending;}});
  return {waiting,running,resolve,reject};
 };
 const first=start();await first.waiting;const firstId=docs.get(path).invocationId;
 const equal=start();await equal.waiting;assert.equal(docs.get(path).invocationId,firstId);
 equal.resolve("equal work returned");assert.equal(await equal.running,"equal work returned");assert.equal(docs.get(path).status,"running");
 clock=1001;first.reject(Error("first failure"));await assert.rejects(first.running,/first failure/);
 assert.equal(docs.get(path).status,"failed");assert.equal(docs.get(path).consecutiveFailures,1);
 clock=1002;const old=start();await old.waiting;
 clock=1003;const current=start();await current.waiting;const currentId=docs.get(path).invocationId;
 assert.notEqual(currentId,firstId);assert.equal(docs.get(path).consecutiveFailures,1);
 old.resolve("old work returned");assert.equal(await old.running,"old work returned");assert.equal(docs.get(path).status,"running");
 clock=1004;current.resolve("platform_job_skipped");assert.equal(await current.running,undefined);
 assert.equal(docs.get(path).status,"skipped");assert.equal(docs.get(path).consecutiveFailures,1);
 clock=1005;assert.equal(await recordJob({db,name:"platformDiagnosticRetention",now:()=>clock,run:async()=>42}),42);
 assert.equal(docs.get(path).consecutiveFailures,0);
 assert.deepEqual(docs.get(path).history.map(x=>x.status),["returned","skipped","failed"]);
 assert.doesNotMatch(JSON.stringify(await readJobs(db,clock)),/invocationId|private payload/);
 // Failure to claim telemetry does not establish ownership or skip the actual handler.
 const before=docs.get(path);clock=1006;
 let reads=0;const broken={...db,runTransaction:async fn=>{if(++reads===1)throw Error("claim unavailable");return db.runTransaction(fn);}};
 assert.equal(await recordJob({db:broken,name:"platformDiagnosticRetention",now:()=>clock,run:async()=>99}),99);
 assert.deepEqual(docs.get(path),before);
 clock=1007;const regressed=start();await regressed.waiting;clock=1006;regressed.resolve(7);assert.equal(await regressed.running,7);assert.equal(docs.get(path).status,"running");
});


test("Operations and Governance share allowlisted job receipt evidence and bounded recovery observations",async()=>{
 const {readJobs,readJobReceipts}=require("../functions/platform-operations-insights.js");
 const name="platformDiagnosticRetention",path="platform_operations/job_"+name;
 const docs=new Map(),db={doc:path=>({get:async()=>({exists:docs.has(path),data:()=>docs.get(path)})})};
 const failed={startedAt:100,finishedAt:200,status:"failed",durationMs:100,privatePayload:"secret raw output"};
 const returned={startedAt:300,finishedAt:400,status:"returned",durationMs:100};
 docs.set(path,{...returned,name,consecutiveFailures:0,invocationId:"private invocation",history:[returned,failed]});
 const [overview,governance]=await Promise.all([readJobs(db,1000),readJobReceipts(db,1000)]);
 const op=overview.find(x=>x.name===name),gov=governance.find(x=>x.name===name);
 assert.deepEqual(op.history,gov.history);
 assert.equal(op.recoveryState,"return_after_failure_observed");assert.equal(op.returnedAfterFailureAt,400);assert.equal(op.lastFailureAt,200);
 assert.doesNotMatch(JSON.stringify([op,gov]),/secret raw output|private invocation/);
 docs.set(path,{...docs.get(path),history:[returned,failed,failed]});
 const partial=(await readJobs(db,1000)).find(x=>x.name===name);assert.equal(partial.historyState,"partial");assert.equal(partial.recoveryState,"unknown");
 docs.set(path,{...docs.get(path),durationMs:999});
 const bad=(await readJobs(db,1000)).find(x=>x.name===name);assert.equal(bad.status,"unverified");assert.equal(bad.consecutiveFailures,null);assert.equal(bad.stale,null);
 docs.set(path,{...failed,name,history:[failed],consecutiveFailures:1});
 assert.equal((await readJobs(db,1000)).find(x=>x.name===name).recoveryState,"no_later_return_observed");
});
test("malformed monitoring policy does not authorize a scan or revision-zero overwrite",async()=>{
 const {readMonitoring}=require("../functions/platform-operations-monitor.js");
 const path="platform_operations/monitoring_policy",docs=new Map();let calls=0;
 const ref=path=>({path,get:async()=>({data:()=>docs.get(path)})});
 const db={doc:ref,runTransaction:async fn=>fn({get:r=>r.get(),set:(r,v)=>docs.set(r.path,v),create:()=>{throw Error("unexpected write");}})};
 const valid={revision:1,automatedChecks:true,automaticIncidents:false,dailyDigest:false};
 for(const invalid of [{...valid,revision:"1"},{...valid,revision:Number.MAX_SAFE_INTEGER},{...valid,automatedChecks:false,automaticIncidents:true},{...valid,cooldownMinutes:0},{...valid,dailyDigest:"true"}]){
  docs.set(path,invalid);
  assert.equal((await readMonitoring(db)).policy,null);
  assert.equal((await runMonitoring({db,diagnostics:{operationalSample:async()=>{calls++;}},now:()=>1000})).skipped,true);
  await assert.rejects(updateMonitoring({db,uid:"owner",input:{revision:0,automatedChecks:true,automaticIncidents:false,dailyDigest:false},purpose:REASON}),/changed/);
  assert.deepEqual(docs.get(path),invalid);
 }
 assert.equal(calls,0);
 docs.delete(path);assert.equal((await readMonitoring(db)).policy.revision,0);
});
test("new receipt integrity deployment step is recognized as exact deployment evidence",async()=>{
 const {inspectDeploymentSteps}=require("../functions/platform-operations-deployments.js");
 const run={kind:"backend",runId:19,runAttempt:2,sha:"a".repeat(40)};
 const result=await inspectDeploymentSteps({run,fetcher:async()=>({ok:true,json:async()=>({total_count:1,jobs:[{run_id:19,run_attempt:2,head_sha:run.sha,steps:[{name:"Deploy scheduled receipt integrity consumers",status:"completed",conclusion:"success"}]}]})})});
 assert.equal(result.state,"deployment_step_succeeded");
});

test("diagnostic retention receipts distinguish bounded completion from follow-up and never expose raw output",async()=>{
 const {readJobs,readJobReceipts}=require("../functions/platform-operations-insights.js");
 const name="platformDiagnosticRetention",path="platform_operations/job_"+name;
 const docs=new Map(),db={doc:path=>({path,get:async()=>({exists:docs.has(path),data:()=>docs.get(path)})}),runTransaction:async fn=>fn({get:async ref=>({data:()=>docs.get(ref.path)}),set:(ref,row)=>docs.set(ref.path,row)})};
 let clock=1000;
 const valid={deleted:4,accountsScanned:2,candidatesExamined:4,changedOrMissing:0,unverified:0,truncated:false,reachedEnd:true,checkpointAdvanced:false,checkpointConflict:false};
 const run=async result=>recordJob({db,name,run:async()=>result,now:()=>++clock});
 const read=async()=> (await readJobs(db,clock)).find(x=>x.name===name);
 const partial={...valid,candidatesExamined:6,changedOrMissing:1,unverified:1,truncated:true,reachedEnd:false,checkpointAdvanced:true,accountId:"private-account",cursor:"private-cursor"};
 assert.equal(await run(partial),partial);
 let row=await read();
 assert.equal(row.status,"returned");assert.equal(row.retentionState,"follow_up_needed");assert.equal(row.retention.deleted,4);
 assert.deepEqual(row.retention,(await readJobReceipts(db,clock)).find(x=>x.name===name).latest.retention);
 assert.doesNotMatch(JSON.stringify([row,docs.get(path)]),/private-account|private-cursor/);
 await run(valid);assert.equal((await read()).retentionState,"scan_finished");
 await run({...valid,deleted:9});assert.equal((await read()).retentionState,"not_recorded");
 docs.set(path,{...docs.get(path),retention:{...valid,checkpointConflict:true}});
 assert.equal((await read()).retentionState,"invalid");
 await assert.rejects(recordJob({db,name,run:async()=>{throw Error("cleanup failed");},now:()=>++clock}),/cleanup failed/);
 row=await read();assert.equal(row.status,"failed");assert.equal(row.retention,null);
 await recordJob({db,name:"pilotResearchRetention",run:async()=>valid,now:()=>++clock});
 assert.equal(docs.get("platform_operations/job_pilotResearchRetention").retention,undefined);
});

test("research and attachment outcomes use separate allowlisted receipt contracts",async()=>{
 const {readJobs,readJobReceipts}=require("../functions/platform-operations-insights.js");
 const docs=new Map(),db={doc:path=>({path,get:async()=>({exists:docs.has(path),data:()=>docs.get(path)})}),runTransaction:async fn=>fn({get:async ref=>({data:()=>docs.get(ref.path)}),set:(ref,row)=>docs.set(ref.path,row)})};
 let clock=1000;
 const research={removed:2,schoolsScanned:1,examined:4,changedOrMissing:1,unverified:1,truncated:true,reachedEnd:false,checkpointAdvanced:true,checkpointConflict:false,schoolId:"private-school"};
 const attachment={examined:3,expired:2,skipped:1,failed:0,storagePath:"private-path"};
 const run=(name,result)=>recordJob({db,name,run:async()=>result,now:()=>++clock});
 await run("pilotResearchRetention",research);await run("schoolFileRetentionCleanup",attachment);
 let rows=await readJobs(db,clock);
 const p=rows.find(x=>x.name==="pilotResearchRetention"),a=rows.find(x=>x.name==="schoolFileRetentionCleanup");
 assert.equal(p.retentionState,"follow_up_needed");assert.equal(a.retentionState,"reported_only");
 assert.equal(a.retention.expired,2);assert.doesNotMatch(JSON.stringify([...docs.values(),...rows]),/private-school|private-path/);
 assert.deepEqual((await readJobReceipts(db,clock)).find(x=>x.name===p.name).latest.retention,p.retention);
 await run(p.name,{...research,removed:8});await run(a.name,{...attachment,examined:1});
 rows=await readJobs(db,clock);
 assert.equal(rows.find(x=>x.name===p.name).retentionState,"not_recorded");
 assert.equal(rows.find(x=>x.name===a.name).retentionState,"not_recorded");
});
