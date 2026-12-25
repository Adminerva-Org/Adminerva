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
async function recordJob({db,name,run,now=Date.now}){
 if(!Object.hasOwn(JOBS,name))throw Error("Unknown scheduled job");
 const ref=db.doc("platform_operations/job_"+name),startedAt=now(),invocationId=randomUUID();
 const receipt=async(status,finishedAt=null)=>{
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
      tx.set(ref,{name,status,startedAt,finishedAt,durationMs,invocationId,
        consecutiveFailures:status==="failed"?Math.min(Number.MAX_SAFE_INTEGER,consecutiveFailures+1):status==="returned"?0:consecutiveFailures,
        history:finishedAt===null?history:[{startedAt,finishedAt,status,durationMs},...history.filter(x=>x?.startedAt!==startedAt)].slice(0,10)});
    });
   }catch{/* telemetry failure must not change the scheduled operation */}
 };
 await receipt("running");
 try{const result=await run();await receipt(result==="platform_job_skipped"?"skipped":"returned",now());return result==="platform_job_skipped"?undefined:result;}
 catch(error){await receipt("failed",now());throw error;}
}
async function readJobs(db,now){
 return Promise.all(Object.entries(JOBS).map(async ([name,minutes])=>{
   let doc;try{doc=await db.doc("platform_operations/job_"+name).get();}catch{
     return {name,expectedIntervalMinutes:minutes,status:"unavailable",startedAt:null,finishedAt:null,durationMs:null,consecutiveFailures:null,history:[],stale:null,prolonged:null};
   }
   const row=doc.data()||{};
   const startedAt=Number.isFinite(row.startedAt)?row.startedAt:null;
   const status=["running","returned","failed","skipped"].includes(row.status)?row.status:"not_observed";
   return {name,expectedIntervalMinutes:minutes,status,startedAt,finishedAt:Number.isFinite(row.finishedAt)?row.finishedAt:null,durationMs:Number.isFinite(row.durationMs)?row.durationMs:null,
     consecutiveFailures:Number.isInteger(row.consecutiveFailures)?row.consecutiveFailures:0,history:Array.isArray(row.history)?row.history.slice(0,10):[],
     stale:startedAt!==null&&now-startedAt>(minutes*2+15)*60000,prolonged:status==="running"&&startedAt!==null&&now-startedAt>10*60000};
 }));
}
module.exports={deriveInsights,recordJob,readJobs,JOBS};
