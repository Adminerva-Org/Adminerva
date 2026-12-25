"use strict";
const {randomUUID}=require("node:crypto");
// Derived observations, not a second event store or automated incident mutation.
const JOBS=Object.freeze({platformOperationsMonitoring:60,platformDiagnosticRetention:1440,pilotResearchRetention:60,monitoringMaintenance:60,schoolFileRetentionCleanup:360,scheduledAnnouncements:5});
function deriveInsights(impact,trends,now){
 const patterns=(impact.clusters||[]).filter(x=>x.observedEvents>=3&&x.observedAccounts>=2).map(x=>({
  fingerprint:x.key,module:x.module,action:x.action,events:x.observedEvents,accounts:x.observedAccounts,serverFailures:x.serverFailures||0,
  kind:(x.serverFailures>=3&&x.serverFailureAccounts>=2)?"server_failure_candidate":"observed_pattern"
 }));
 const width=(trends.bucketHours||1)*3600000;
 const covered=(trends.series||[]).filter(b=>b.at+width<=trends.windowEndAt&&(!trends.truncated||b.at>trends.oldestSampleAt));
 const recent=covered.at(-1),prior=covered.slice(-7,-1),anomalies=[];
 if(recent&&prior.length>=3){
   const count=b=>b.serverReturned+b.serverFailures+b.serverWarnings;
   const baseN=prior.reduce((s,b)=>s+count(b),0),baseF=prior.reduce((s,b)=>s+b.serverFailures,0);
   const n=count(recent),rate=n?recent.serverFailures/n:0,baseline=baseN?baseF/baseN:0;
   if(n>=20&&baseN>=60&&recent.serverFailures>=5&&rate>=Math.max(.1,baseline*2,baseline+.05))
     anomalies.push({kind:"server_failure_rate",current:rate,baseline,sample:n,baselineSample:baseN,at:recent.at});
   const qualified=prior.filter(b=>b.backendDurationSample>=20&&Number.isFinite(b.backendDurationP95Ms));
   const latencies=qualified.map(b=>b.backendDurationP95Ms).sort((a,b)=>a-b),latencyBase=latencies[Math.floor(latencies.length/2)];
   if(qualified.length>=3&&recent.backendDurationSample>=20&&Number.isFinite(recent.backendDurationP95Ms)&&recent.backendDurationP95Ms>=Math.max(500,latencyBase*2,latencyBase+250))
     anomalies.push({kind:"backend_latency_p95",current:recent.backendDurationP95Ms,baseline:latencyBase,sample:recent.backendDurationSample,baselineBuckets:qualified.length,at:recent.at});
 }
 const releases=trends.clientReleases||[],releaseLeads=[];
 for(const row of releases){
   const peers=releases.filter(x=>x.release!==row.release&&x.events>=20);
   const n=peers.reduce((s,x)=>s+x.events,0),f=peers.reduce((s,x)=>s+x.failures,0);
   if(row.events>=20&&row.failures>=5&&row.observedAccounts>=2&&n>=40&&row.failures/row.events>=Math.max(.1,2*f/n,f/n+.05))
     releaseLeads.push({release:row.release,events:row.events,failures:row.failures,rate:row.failures/row.events,peerRate:f/n,peerEvents:n});
 }
 return {patterns,anomalies,releaseLeads,releases,coveredBuckets:covered.length,
  collection:{latestClientAt:trends.latestClientAt||null,latestServerAt:trends.latestServerAt||null,unknownReleaseEvents:trends.unknownReleaseEvents||0,releasesObserved:trends.releasesObserved||0,truncated:!!trends.truncated,quotaState:trends.quotaCoverage?"sampled_counters":"not_measured",quotaCoverage:trends.quotaCoverage||null,expectedRelease:"not_verified"},
  summary:{recurringPatterns:patterns.length,serverCandidates:patterns.filter(x=>x.kind==="server_failure_candidate").length,anomalies:anomalies.length,releaseLeads:releaseLeads.length,generatedAt:now}};
}
// Only this scheduler's known aggregate return contract is persisted.
// Never store arbitrary handler results, account IDs or cursor positions.
function retentionSummary(value){
 const counts={deleted:8000,accountsScanned:1000,candidatesExamined:8000,changedOrMissing:8000,unverified:9000};
 const flags=["truncated","reachedEnd","checkpointAdvanced","checkpointConflict"];
 if(!value||!Object.entries(counts).every(([key,max])=>Number.isSafeInteger(value[key])&&value[key]>=0&&value[key]<=max)||!flags.every(k=>typeof value[k]==="boolean"))return null;
 if(value.deleted+value.changedOrMissing>value.candidatesExamined||value.unverified>value.candidatesExamined+value.accountsScanned||value.checkpointAdvanced&&value.checkpointConflict||(!value.truncated&&(!value.reachedEnd||value.changedOrMissing||value.unverified||value.checkpointConflict)))return null;
 return {schema:"diagnostic_retention_summary_v1",...Object.fromEntries(Object.keys(counts).map(k=>[k,value[k]])),...Object.fromEntries(flags.map(k=>[k,value[k]]))};
}
async function recordJob({db,name,run,now=Date.now}){
 if(!Object.hasOwn(JOBS,name))throw Error("Unknown scheduled job");
 const ref=db.doc("platform_operations/job_"+name),startedAt=now(),invocationId=randomUUID();
 const receipt=async(status,finishedAt=null,result=null)=>{
   try{
    if(!Number.isSafeInteger(startedAt)||startedAt<=0||(finishedAt!==null&&(!Number.isSafeInteger(finishedAt)||finishedAt<startedAt)))return;
    await db.runTransaction(async tx=>{
      const before=(await tx.get(ref)).data()||{};
      if(status==="running"){
        // Equal clock ticks are ambiguous: retain the first recorded invocation.
        if(Number.isSafeInteger(before.startedAt)&&before.startedAt>=startedAt)return;
      }else if(before.startedAt!==startedAt||before.invocationId!==invocationId||before.status!=="running")return;
      const durationMs=finishedAt===null?null:finishedAt-startedAt;
      const history=Array.isArray(before.history)?before.history.slice(0,10):[];
      const consecutiveFailures=Number.isSafeInteger(before.consecutiveFailures)&&before.consecutiveFailures>=0?before.consecutiveFailures:0;
      const summary=name==="platformDiagnosticRetention"&&status==="returned"?retentionSummary(result):null;
      const details=summary?{retentionSummary:summary}:{};
      tx.set(ref,{name,status,startedAt,finishedAt,durationMs,invocationId,...details,
        consecutiveFailures:status==="failed"?Math.min(Number.MAX_SAFE_INTEGER,consecutiveFailures+1):status==="returned"?0:consecutiveFailures,
        history:finishedAt===null?history:[{startedAt,finishedAt,status,durationMs,...details},...history.filter(x=>x?.startedAt!==startedAt)].slice(0,10)});
    });
   }catch{/* telemetry failure must not change the scheduled operation */}
 };
 await receipt("running");
 try{const result=await run();await receipt(result==="platform_job_skipped"?"skipped":"returned",now(),result);return result==="platform_job_skipped"?undefined:result;}
 catch(error){await receipt("failed",now());throw error;}
}
// One allowlisted receipt projection for Operations Center and Governance.
const receiptStatuses=["returned","failed","skipped"];
function jobEntry(row,now,allowRunning=false,name=""){
 const at=v=>{const n=typeof v?.toMillis==="function"?v.toMillis():v;return Number.isSafeInteger(n)&&n>0&&n<=now?n:null;};
 const start=at(row?.startedAt),end=at(row?.finishedAt),status=row?.status;
 if(start===null)return null;
 if(allowRunning&&status==="running")return row.finishedAt==null&&row.durationMs==null?{status,startedAt:start,finishedAt:null,durationMs:null}:null;
 if(!receiptStatuses.includes(status)||end===null||end<start||(row.durationMs!=null&&row.durationMs!==end-start))return null;
 const out={status,startedAt:start,finishedAt:end,durationMs:end-start};
 if(name==="platformDiagnosticRetention"&&status==="returned"){
  const raw=row.retentionSummary;
  const summary=raw?.schema==="diagnostic_retention_summary_v1"?retentionSummary(raw):null;
  out.retentionState=summary?"recorded":raw==null?"not_recorded":"unverified";
  if(summary)out.retentionSummary=summary;
 }
 return out;
}
async function readJobReceipts(db,now){
 return Promise.all(Object.entries(JOBS).map(async ([name,minutes])=>{
  const base={name,expectedIntervalMinutes:minutes,state:"not_recorded",latest:null,history:[],historyState:"not_recorded",consecutiveFailures:null,stale:null,prolonged:null,recoveryState:"unknown",lastFailureAt:null,returnedAfterFailureAt:null};
  let snap;try{snap=await db.doc("platform_operations/job_"+name).get();}catch{return {...base,state:"unavailable"};}
  const d=snap.data();if(snap.exists===false||d==null)return base;
  const latest=d?.name===name?jobEntry(d,now,true,name):null;
  if(!latest)return {...base,state:"invalid"};
  const history=[],seen=new Set();let invalid=!Array.isArray(d.history)||d.history.length>10;
  if(Array.isArray(d.history))for(const raw of d.history.slice(0,10)){
   const item=jobEntry(raw,now,false,name);
   if(!item||item.startedAt>latest.startedAt||seen.has(item.startedAt)||(latest.status==="running"&&item.startedAt===latest.startedAt)){invalid=true;continue;}
   seen.add(item.startedAt);history.push(item);
  }
  history.sort((a,b)=>b.startedAt-a.startedAt);
  if(latest.status!=="running"&&!history.some(x=>x.startedAt===latest.startedAt&&x.finishedAt===latest.finishedAt&&x.status===latest.status&&x.retentionState===latest.retentionState&&JSON.stringify(x.retentionSummary)===JSON.stringify(latest.retentionSummary)))invalid=true;
  const historyState=invalid?"partial":history.length?"recorded":"not_recorded";
  const lastFailure=history.find(x=>x.status==="failed"),laterReturn=lastFailure&&history.find(x=>x.status==="returned"&&x.startedAt>lastFailure.startedAt);
  const recoveryState=invalid?"unknown":!lastFailure?"no_failure_in_sample":laterReturn?"return_after_failure_observed":"no_later_return_observed";
  return {...base,state:"recorded",latest,history,historyState,consecutiveFailures:Number.isSafeInteger(d.consecutiveFailures)&&d.consecutiveFailures>=0?d.consecutiveFailures:null,stale:now-latest.startedAt>(minutes*2+15)*60000,prolonged:latest.status==="running"&&now-latest.startedAt>10*60000,recoveryState,lastFailureAt:invalid?null:lastFailure?.finishedAt??null,returnedAfterFailureAt:invalid?null:laterReturn?.finishedAt??null};
 }));
}
async function readJobs(db,now){
 return (await readJobReceipts(db,now)).map(({state,latest,...row})=>({...row,status:latest?.status??(state==="invalid"?"unverified":state==="not_recorded"?"not_observed":"unavailable"),startedAt:latest?.startedAt??null,finishedAt:latest?.finishedAt??null,durationMs:latest?.durationMs??null,...(row.name==="platformDiagnosticRetention"?{retentionState:latest?.retentionState??"not_recorded",retentionSummary:latest?.retentionSummary??null}:{})}));
}
module.exports={deriveInsights,recordJob,readJobs,readJobReceipts,JOBS};
