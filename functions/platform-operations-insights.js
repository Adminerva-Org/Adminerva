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
// Validate each worker contract separately; never persist raw scheduler output.
function diagnosticRetentionEvidence(value){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const keys=["deleted","accountsScanned","candidatesExamined","changedOrMissing","unverified"];
 const limits=[8000,1000,8000,8000,9000];
 const out={};
 for(let i=0;i<keys.length;i++){
  const n=value[keys[i]];
  if(!Number.isSafeInteger(n)||n<0||n>limits[i])return null;
  out[keys[i]]=n;
 }
 for(const key of ["truncated","reachedEnd","checkpointAdvanced","checkpointConflict"]){
  if(typeof value[key]!=="boolean")return null;
  out[key]=value[key];
 }
 if(out.deleted+out.changedOrMissing>out.candidatesExamined||
    out.unverified>out.candidatesExamined+out.accountsScanned||
    out.checkpointAdvanced&&out.checkpointConflict||
    (!out.reachedEnd||out.changedOrMissing>0||out.unverified>0||out.checkpointConflict)&&!out.truncated)return null;
 return out;
}
const retentionJobs=new Set(["platformDiagnosticRetention","pilotResearchRetention","schoolFileRetentionCleanup"]);
function retentionEvidence(name,value){
 if(name==="platformDiagnosticRetention")return diagnosticRetentionEvidence(value);
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const research=name==="pilotResearchRetention";
 if(!research&&name!=="schoolFileRetentionCleanup")return null;
 const keys=research?["removed","schoolsScanned","examined","changedOrMissing","unverified"]:["examined","expired","skipped","failed"];
 const limits=research?[8000,100,8000,8000,8000]:[100,100,100,100];
 const out={};
 for(let i=0;i<keys.length;i++){
  const n=value[keys[i]];
  if(!Number.isSafeInteger(n)||n<0||n>limits[i])return null;
  out[keys[i]]=n;
 }
 if(!research){
  // Existing attachment worker may count a no-op transition as expired.
  // Keep this explicitly reported-only until the deletion handoff is verified.
  if(out.expired+out.skipped+out.failed!==out.examined)return null;
  return out;
 }
 for(const key of ["truncated","reachedEnd","checkpointAdvanced","checkpointConflict"]){
  if(typeof value[key]!=="boolean")return null;
  out[key]=value[key];
 }
 if(out.removed+out.changedOrMissing+out.unverified>out.examined||
    out.checkpointAdvanced&&out.checkpointConflict||
    (!out.reachedEnd||out.changedOrMissing>0||out.unverified>0||out.checkpointConflict)&&!out.truncated)return null;
 return out;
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
      const retention=retentionJobs.has(name)&&status==="returned"?retentionEvidence(name,result):null;
      tx.set(ref,{name,status,startedAt,finishedAt,durationMs,invocationId,...(retention?{retention}:{}),
        consecutiveFailures:status==="failed"?Math.min(Number.MAX_SAFE_INTEGER,consecutiveFailures+1):status==="returned"?0:consecutiveFailures,
        history:finishedAt===null?history:[{startedAt,finishedAt,status,durationMs},...history.filter(x=>x?.startedAt!==startedAt)].slice(0,10)});
    });
   }catch{/* telemetry failure must not change the scheduled operation */}
 };
 await receipt("running");
 try{const result=await run();await receipt(result==="platform_job_skipped"?"skipped":"returned",now(),result);return result==="platform_job_skipped"?undefined:result;}
 catch(error){await receipt("failed",now());throw error;}
}
// One allowlisted receipt projection for Operations Center and Governance.
const receiptStatuses=["returned","failed","skipped"];
function jobEntry(row,now,allowRunning=false){
 const at=v=>{const n=typeof v?.toMillis==="function"?v.toMillis():v;return Number.isSafeInteger(n)&&n>0&&n<=now?n:null;};
 const start=at(row?.startedAt),end=at(row?.finishedAt),status=row?.status;
 if(start===null)return null;
 if(allowRunning&&status==="running")return row.finishedAt==null&&row.durationMs==null?{status,startedAt:start,finishedAt:null,durationMs:null}:null;
 if(!receiptStatuses.includes(status)||end===null||end<start||(row.durationMs!=null&&row.durationMs!==end-start))return null;
 return {status,startedAt:start,finishedAt:end,durationMs:end-start};
}
async function readJobReceipts(db,now){
 return Promise.all(Object.entries(JOBS).map(async ([name,minutes])=>{
  const base={name,expectedIntervalMinutes:minutes,state:"not_recorded",latest:null,history:[],historyState:"not_recorded",consecutiveFailures:null,stale:null,prolonged:null,recoveryState:"unknown",lastFailureAt:null,returnedAfterFailureAt:null};
  let snap;try{snap=await db.doc("platform_operations/job_"+name).get();}catch{return {...base,state:"unavailable"};}
  const d=snap.data();if(snap.exists===false||d==null)return base;
  const latest=d?.name===name?jobEntry(d,now,true):null;
  if(!latest)return {...base,state:"invalid"};
  const history=[],seen=new Set();let invalid=!Array.isArray(d.history)||d.history.length>10;
  if(Array.isArray(d.history))for(const raw of d.history.slice(0,10)){
   const item=jobEntry(raw,now);
   if(!item||item.startedAt>latest.startedAt||seen.has(item.startedAt)||(latest.status==="running"&&item.startedAt===latest.startedAt)){invalid=true;continue;}
   seen.add(item.startedAt);history.push(item);
  }
  history.sort((a,b)=>b.startedAt-a.startedAt);
  if(latest.status!=="running"&&!history.some(x=>x.startedAt===latest.startedAt&&x.finishedAt===latest.finishedAt&&x.status===latest.status))invalid=true;
  const historyState=invalid?"partial":history.length?"recorded":"not_recorded";
  const lastFailure=history.find(x=>x.status==="failed"),laterReturn=lastFailure&&history.find(x=>x.status==="returned"&&x.startedAt>lastFailure.startedAt);
  const recoveryState=invalid?"unknown":!lastFailure?"no_failure_in_sample":laterReturn?"return_after_failure_observed":"no_later_return_observed";
  if(retentionJobs.has(name)&&latest.status==="returned"){
   const retention=retentionEvidence(name,d.retention);
   latest.retention=retention;
   latest.retentionState=retention?(name==="schoolFileRetentionCleanup"?"reported_only":retention.truncated?"follow_up_needed":"scan_finished"):d.retention==null?"not_recorded":"invalid";
  }
  return {...base,state:"recorded",latest,history,historyState,consecutiveFailures:Number.isSafeInteger(d.consecutiveFailures)&&d.consecutiveFailures>=0?d.consecutiveFailures:null,stale:now-latest.startedAt>(minutes*2+15)*60000,prolonged:latest.status==="running"&&now-latest.startedAt>10*60000,recoveryState,lastFailureAt:invalid?null:lastFailure?.finishedAt??null,returnedAfterFailureAt:invalid?null:laterReturn?.finishedAt??null};
 }));
}
async function readJobs(db,now){
 return (await readJobReceipts(db,now)).map(({state,latest,...row})=>({...row,status:latest?.status??(state==="invalid"?"unverified":state==="not_recorded"?"not_observed":"unavailable"),startedAt:latest?.startedAt??null,finishedAt:latest?.finishedAt??null,durationMs:latest?.durationMs??null,...(retentionJobs.has(row.name)?{retention:latest?.retention??null,retentionState:latest?.retentionState??"not_recorded"}:{})}));
}
module.exports={deriveInsights,recordJob,readJobs,readJobReceipts,JOBS};
