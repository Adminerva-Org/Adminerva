"use strict";
const {deriveInsights,readJobs,recordJob}=require("./platform-operations-insights.js");
const {observeDeployments,correlateDeployments}=require("./platform-operations-deployments.js");
const {asPolicy,fail}=require("./platform-operations-model.js");
const POLICY="platform_operations/monitoring_policy",LEASE="platform_operations/monitoring_lease",LATEST="platform_operations/latest_monitoring",DIGEST="platform_operations/latest_digest";
const ACTOR="system:operations_monitor",HOUR=3600000,LEASE_MS=55*60000;
const leaseCurrent=(doc,startedAt,at)=>{const lease=doc.data();return lease?.startedAt===startedAt&&lease.nextAt===startedAt+LEASE_MS&&Number.isSafeInteger(at)&&at>=startedAt&&at<lease.nextAt;};
// Missing policy is the disabled default. A malformed stored policy is not a
// new revision-zero policy and must not authorize scheduled writes.
function checkedPolicy(raw){
 if(raw==null)return asPolicy(raw);
 if(typeof raw!=="object"||Array.isArray(raw)||!Number.isSafeInteger(raw.revision)||raw.revision<0||raw.revision>=Number.MAX_SAFE_INTEGER||!["automatedChecks","automaticIncidents","dailyDigest"].every(k=>typeof raw[k]==="boolean")||(!raw.automatedChecks&&(raw.automaticIncidents||raw.dailyDigest)))return null;
 const policy=asPolicy(raw);
 for(const key of ["failureThreshold","staleAfterMinutes","cooldownMinutes","criticalSupportThreshold","monthlyBudgetPHP"])if(Object.hasOwn(raw,key)&&raw[key]!==policy[key])return null;
 return policy;
}
async function readMonitoring(db){
 const names=["policy","latest","digest"];
 const reads=await Promise.allSettled([POLICY,LATEST,DIGEST].map(async path=>(await db.doc(path).get()).data()));
 const sources=Object.fromEntries(reads.map((read,i)=>[names[i],read.status==="fulfilled"?"available":"unavailable"]));
 const [policy,latest,digest]=reads.map(read=>read.status==="fulfilled"?read.value:null);
 const checked=sources.policy==="available"?checkedPolicy(policy):null;
 if(!checked)sources.policy="unavailable";
 return {sources,policy:checked,latest:latest||null,digest:digest||null};
}
async function updateMonitoring({db,FieldValue,uid,input,purpose}){
 if(typeof input.automatedChecks!=="boolean"||typeof input.automaticIncidents!=="boolean"||typeof input.dailyDigest!=="boolean"||
    (!input.automatedChecks&&(input.automaticIncidents||input.dailyDigest)))fail("invalid-argument","Enable scheduled checks before enabling incidents or digests.");
 const ref=db.doc(POLICY);let result;
 await db.runTransaction(async tx=>{
   const before=checkedPolicy((await tx.get(ref)).data());
   if(!before||input.revision!==before.revision||before.revision>=Number.MAX_SAFE_INTEGER-1)fail("failed-precondition","Monitoring policy changed; refresh first.");
   result={...before,automatedChecks:input.automatedChecks,automaticIncidents:input.automaticIncidents,dailyDigest:input.dailyDigest,revision:before.revision+1};
   tx.set(ref,result);
   tx.create(db.collection("platform_operations_audit").doc(),{action:"monitoring_policy_changed",actorUid:uid,reason:purpose,revision:result.revision,automatedChecks:result.automatedChecks,automaticIncidents:result.automaticIncidents,dailyDigest:result.dailyDigest,createdAt:FieldValue.serverTimestamp()});
 });
 return {policy:result};
}
function eligible(c,p,at){
 return /^[a-f0-9]{20}$/.test(c.key||"")&&c.serverFailures>=Math.max(3,p.failureThreshold)&&c.serverFailureAccounts>=2&&
 Number.isFinite(c.serverFirstAt)&&c.serverFirstAt>0&&c.serverFirstAt<=c.serverLastAt&&c.serverLastAt>=at-HOUR&&c.serverLastAt<=at;
}
async function recordCandidate({db,FieldValue,cluster:c,impact,policy,at,startedAt,now=Date.now}){
 if(!eligible(c,policy,at))return false;
 const ref=db.doc("platform_operations_incidents/pattern_"+c.key);
 return db.runTransaction(async tx=>{
   const active=checkedPolicy((await tx.get(db.doc(POLICY))).data()),lease=await tx.get(db.doc(LEASE)),existing=await tx.get(ref);
   const checkedAt=now();
   if(!active?.automatedChecks||!active.automaticIncidents||active.revision!==policy.revision||!leaseCurrent(lease,startedAt,checkedAt)||!eligible(c,active,checkedAt))return false;
   const old=existing.data()||{};
   const reopen=existing.exists&&old.source==="automated"&&old.status==="resolved"&&Number.isFinite(old.resolvedAt)&&c.serverFirstAt>old.resolvedAt+active.cooldownMinutes*60000;
   if(existing.exists&&!reopen)return false;
   const evidence={fingerprint:c.key,module:c.module,action:c.action,errorCode:c.errorCode||"",severity:"failure",observedAccounts:c.observedAccounts,observedEvents:c.observedEvents,firstAt:c.firstAt,lastAt:c.lastAt,windowHours:impact.windowHours,truncated:impact.truncated,eventsSampled:impact.eventsSampled,serverFailures:c.serverFailures,serverFailureAccounts:c.serverFailureAccounts,serverFirstAt:c.serverFirstAt,serverLastAt:c.serverLastAt};
   const revision=reopen?(old.revision||1)+1:1;
   if(reopen)tx.update(ref,{status:"open",resolvedAt:null,acknowledgedAt:null,assignedUid:null,revision,cycleOpenedAt:at,updatedAt:at,handoverReview:null,resolutionReview:null,lastDiagnosticEvidence:evidence});
   else tx.create(ref,{title:("Recurring backend failure: "+c.module+" / "+c.action).slice(0,150),description:"Repeated server-confirmed failure; investigate related diagnostic records. Not proof of a shared root cause.",severity:"high",serviceId:"",schoolId:"",source:"automated",status:"open",revision,createdAt:at,cycleOpenedAt:at,updatedAt:at,createdByUid:ACTOR,diagnosticEvidence:evidence});
   tx.create(db.collection("platform_operations_incidents/"+ref.id+"/history").doc(),{transition:reopen?"reopen":"created",from:reopen?"resolved":"",to:"open",note:"Automated recurrence threshold met.",at,actorUid:ACTOR,diagnosticEvidence:evidence});
   tx.create(db.collection("platform_operations_audit").doc(),{action:reopen?"incident_auto_reopened":"incident_auto_created",actorUid:ACTOR,resourceId:ref.id,reason:"Server-confirmed recurrence policy",createdAt:FieldValue.serverTimestamp()});
   return true;
 });
}
async function runMonitoring({db,FieldValue,diagnostics,now=Date.now,fetcher=fetch}){
 const startedAt=now(),leaseRef=db.doc(LEASE);
 const policy=await db.runTransaction(async tx=>{
   const policy=checkedPolicy((await tx.get(db.doc(POLICY))).data()),lease=(await tx.get(leaseRef)).data()||{};
   if(!policy?.automatedChecks||Number(lease.nextAt||0)>startedAt)return null;
   tx.set(leaseRef,{startedAt,nextAt:startedAt+LEASE_MS});
   tx.create(db.collection("platform_operations_audit").doc(),{action:"scheduled_monitoring_started",actorUid:ACTOR,policyRevision:policy.revision,createdAt:FieldValue.serverTimestamp()});
   return policy;
 });
 if(!policy)return {skipped:true};
 try{
   const {impact,trends}=await diagnostics.operationalSample(),at=now(),insights=deriveInsights(impact,trends,at),jobs=await readJobs(db,at);
   const deployments=await observeDeployments({fetcher,at});
   const deploymentLeads=correlateDeployments(deployments,trends);
   let created=0;
   if(policy.automaticIncidents){
     for(const cluster of (impact.clusters||[]).filter(c=>eligible(c,policy,at)).slice(0,12)){
       if(await recordCandidate({db,FieldValue,cluster,impact,policy,at,startedAt,now}))created++;
       if(created>=3)break;
     }
   }
   const day=new Date(at+8*HOUR).toISOString().slice(0,10);
   const report={startedAt,finishedAt:now(),status:"returned",policyRevision:policy.revision,insights,deployments,deploymentLeads,incidentsCreatedOrReopened:created,
     jobs:jobs.map(({name,status,stale,prolonged,consecutiveFailures})=>({name,status,stale,prolonged,consecutiveFailures})),
     coverage:{impactEvents:impact.eventsSampled,trendsEvents:trends.eventsSampled,impactTruncated:impact.truncated,trendsTruncated:trends.truncated}};
   const published=await db.runTransaction(async tx=>{
     const active=checkedPolicy((await tx.get(db.doc(POLICY))).data()),lease=await tx.get(leaseRef),last=await tx.get(db.doc(LATEST)),digest=await tx.get(db.doc(DIGEST));
     if(!active||active.revision!==policy.revision||!active.automatedChecks||!leaseCurrent(lease,startedAt,now())||Number(last.data()?.startedAt||0)>startedAt)return false;
     tx.set(db.doc(LATEST),report);
     if(active.dailyDigest&&digest.data()?.day!==day)tx.set(db.doc(DIGEST),{day,...report});
     return true;
   });
   return published?{created}:{skipped:true,created};
 }catch(error){
   await db.runTransaction(async tx=>{
     const active=checkedPolicy((await tx.get(db.doc(POLICY))).data()),lease=await tx.get(leaseRef),last=await tx.get(db.doc(LATEST)),at=now();
     if(active?.automatedChecks&&active.revision===policy.revision&&leaseCurrent(lease,startedAt,at)&&Number(last.data()?.startedAt||0)<=startedAt)tx.set(db.doc(LATEST),{startedAt,finishedAt:at,status:"failed",policyRevision:policy.revision});
   }).catch(()=>{});
   throw error;
 }
}
// Record invocation outcomes even when the scan is disabled or lease-suppressed.
async function runScheduledMonitoring(options){
 return recordJob({db:options.db,name:"platformOperationsMonitoring",now:options.now||Date.now,run:async()=>{
   const result=await runMonitoring(options);
   return result.skipped?"platform_job_skipped":result;
 }});
}
module.exports={readMonitoring,updateMonitoring,runMonitoring,runScheduledMonitoring,eligible,recordCandidate};
