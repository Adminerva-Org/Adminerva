"use strict";
/** Recovered Operations Center incident lifecycle, using the canonical diagnostic reader.
 * No telemetry emitter, academic data or additional event store. */
const {platformAuthority,checkedSchoolId,TenantAccessError}=require("./tenant-access.js");
const {SERVICE_CATALOG,SEVERITIES,INCIDENT_STATES,ACTIONS,fail,required,optional,docId,timestamp,enumValue,incidentSummary}=require("./platform-operations-model.js");
const {deriveInsights,readJobs}=require("./platform-operations-insights.js");
const {runCompiler}=require("./studio-compiler-relay.js");
const {readMonitoring,updateMonitoring}=require("./platform-operations-monitor.js");
const {readDirectoryMetrics}=require("./platform-directory-metrics.js");
const {readPlatformAudit,readPrivilegedAccess,readSecurityEvents,inspectAccount,readFeatureControls,readSchoolRollout,readSchoolIntegrity,readDirectoryFindings,readRecoveryReview,readRecoveryCases,readMonitoringHistory,previewMonitoringRollback,readMigrationReview,readDeploymentEvidence,readScheduledJobReview,readDependencyReview,readResourceReview,readResourceTrends,readBudgetReview,readUsageLimitReview,readInstitutionResources,readInstitutionOverview,readRollbackReadiness,readReleaseImpact,readMaintenanceReadiness,readPlatformSupport}=require("./platform-governance-read.js");
const INCIDENTS="platform_operations_incidents";
// Ordinary access is still audited by action, actor, scope and time. A typed note is reserved for consequential changes.
const ROUTINE_PURPOSE="Routine platform operations review";
const clean=(v,max=120)=>typeof v==="string"?v.trim().slice(0,max):"";
function createPlatformOperationsService({db,auth,diagnostics,FieldValue,fetcher=fetch,now=Date.now,cloudMetrics=async()=>({state:"not_configured",metrics:[]}),billingMetrics=async()=>({state:"not_configured",series:[]})}){
 const configuration=reader=>{try{const value=reader.configuration?.();return ["disabled","incomplete","configured"].includes(value)?value:"unknown";}catch{return "unknown";}};
 const audit=({action,uid,schoolId="",resourceId="",reason=""})=>({action,actorUid:uid,schoolId,resourceId,reason,createdAt:FieldValue.serverTimestamp()});
 const assertRevision=(expected,actual)=>{if(!Number.isInteger(expected)||expected!==actual)fail("failed-precondition","Incident changed; refresh before saving.");};
 async function assertSchool(id){const doc=await db.doc("platform_schools/"+checkedSchoolId(id)).get();if(!doc.exists)fail("not-found","School is not registered.");return doc;}
 async function overview(request,input,uid){
   const purpose=ROUTINE_PURPOSE;
   const windowHours=input.windowHours??24;
   if(![24,168,720,1440].includes(windowHours))fail("invalid-argument","Choose a supported monitoring window.");
   const names=["impact","trends","incidents","health","jobs","monitoring"];
   const reads=await Promise.allSettled([
     diagnostics.service({...request,data:{action:"global_impact",reason:purpose,windowHours}}),
     diagnostics.service({...request,data:{action:"global_trends",reason:purpose,windowHours}}),
     db.collection(INCIDENTS).orderBy("updatedAt","desc").limit(51).get(),
     db.doc("platform_operations/latest_probe").get(),readJobs(db,now()),readMonitoring(db)
   ]);
   const sources=Object.fromEntries(reads.map((read,i)=>[names[i],read.status==="fulfilled"?"available":"unavailable"]));
   const [impact,trends,incidents,health,jobs,monitoring]=reads.map(read=>read.status==="fulfilled"?read.value:null);
   return {sources,integrations:{infrastructure:configuration(cloudMetrics),billing:configuration(billingMetrics),presence:"not_implemented"},impact,trends,insights:impact&&trends?deriveInsights(impact,trends,now()):null,jobs,monitoring,incidents:incidents?incidents.docs.slice(0,50).map(incidentSummary):null,incidentsTruncated:incidents?incidents.size>50:null,health:health?.exists?health.data():null,generatedAt:now()};
 }
  async function createIncident(uid,input,request){
    const title=required(input.title,"Incident title",6,150);
    const description=required(input.description,"Incident description",12,750);
    const severity=enumValue(input.severity,SEVERITIES,"severity");
    const serviceId=optional(input.serviceId,50);
    if(serviceId&&!SERVICE_CATALOG.some(s=>s.id===serviceId))
      fail("invalid-argument","Select a registered service.");
    const schoolId=input.schoolId?checkedSchoolId(input.schoolId):"";
    if(schoolId)await assertSchool(schoolId);
    let evidence=null;
    if(input.fingerprint){
      if(typeof input.fingerprint!=="string"||!/^[a-f0-9]{20}$/.test(input.fingerprint))fail("invalid-argument","Invalid diagnostic signature.");
      const sample=await diagnostics.service({...request,data:{action:"global_impact",reason:"Incident evidence verification",windowHours:input.windowHours??24}});
      const cluster=sample.clusters.find(item=>item.key===input.fingerprint);
      if(!cluster)fail("failed-precondition","Pattern is no longer in the bounded sample. Refresh before creating an incident.");
      evidence={fingerprint:cluster.key,module:cluster.module,action:cluster.action,errorCode:cluster.errorCode,severity:cluster.severity,observedAccounts:cluster.observedAccounts,observedEvents:cluster.observedEvents,firstAt:cluster.firstAt,lastAt:cluster.lastAt,windowHours:sample.windowHours,truncated:sample.truncated,eventsSampled:sample.eventsSampled};
    }
    const ref=evidence?db.doc(INCIDENTS+"/pattern_"+evidence.fingerprint):db.collection(INCIDENTS).doc(),at=now();
    const row={title,description,severity,serviceId,schoolId,source:"manual",
      status:"open",revision:1,createdAt:at,updatedAt:at,createdByUid:uid,...(evidence?{diagnosticEvidence:evidence}:{})};
    await db.runTransaction(async tx=>{
      const previous=await tx.get(ref);
      if(previous.exists)fail("failed-precondition","An incident for this diagnostic signature already exists; open or reopen that incident.");
      tx.create(ref,row);
      tx.create(db.collection(INCIDENTS+"/"+ref.id+"/history").doc(),{
        transition:"created",from:"",to:"open",note:"Manual incident recorded.",at,actorUid:uid
      });
      tx.create(db.collection("platform_operations_audit").doc(),audit({
        action:"incident_created",uid,schoolId,resourceId:ref.id,reason:"Manual incident entry"
      }));
    });
    return {incident:incidentSummary({id:ref.id,data:()=>row})};
  }
  async function changeIncident(uid,input){
    const id=docId(input.incidentId),transition=String(input.transition||"");
    if(!Object.hasOwn(ACTIONS,transition))fail("invalid-argument","Unknown incident transition.");
    const ref=db.doc(INCIDENTS+"/"+id),at=now(),note=["acknowledge","investigate"].includes(transition)?(transition==="acknowledge"?"Incident acknowledged":"Investigation started"):required(input.note,"Resolution or reopening note",12,500);
    let changed;
    await db.runTransaction(async tx=>{
      const record=await tx.get(ref);
      if(!record.exists)fail("not-found","The incident no longer exists.");
      const before=record.data(),to=ACTIONS[transition];
      if(!INCIDENT_STATES.has(before.status))fail("failed-precondition","Incident state requires administrator review.");
      assertRevision(input.revision,before.revision||1);
      if(before.status===to || (before.status==="resolved"&&to!=="open")||
         (before.status!=="resolved"&&to==="open"))
        fail("failed-precondition","This transition is not valid for the current incident status.");
      const patch={status:to,revision:(before.revision||1)+1,updatedAt:at,
        ...(to==="acknowledged"?{acknowledgedAt:at}:{}),
        ...(to==="resolved"?{resolvedAt:at}:{}),
        ...(to==="open"?{resolvedAt:null}:{}),
        lastNote:note};
      tx.update(ref,patch);
      tx.create(db.collection(INCIDENTS+"/"+id+"/history").doc(),{
        transition,from:before.status,to,note,at,actorUid:uid
      });
      tx.create(db.collection("platform_operations_audit").doc(),audit({
        action:"incident_"+transition,uid,schoolId:before.schoolId||"",resourceId:id,reason:note
      }));
      changed={id,...before,...patch};
    });
    return {incident:incidentSummary({id,data:()=>changed})};
  }
  async function incidentHistory(uid,input){
    const purpose="Routine incident history review";
    const id=docId(input.incidentId),incident=await db.doc(INCIDENTS+"/"+id).get();
    if(!incident.exists)fail("not-found","The incident no longer exists.");
    const snapshot=await db.collection(INCIDENTS+"/"+id+"/history").orderBy("at","desc").limit(30).get();
    await db.collection("platform_operations_audit").add(audit({action:"incident_history_viewed",uid,resourceId:id,reason:purpose}));
    return {incidentId:id,history:snapshot.docs.map(event=>{
      const row=event.data()||{};
      return {id:event.id,transition:clean(row.transition,32),from:clean(row.from,24),
        to:clean(row.to,24),note:clean(row.note,500),at:timestamp(row.at)};
    })};
  }

 async function runProbes(uid,input){
   const purpose="Manual platform service check";
   const lease=db.doc("platform_operations/probe_lease"),at=now();
   await db.runTransaction(async tx=>{
     const old=await tx.get(lease);
     if(Number(old.data()?.nextAt||0)>at)fail("resource-exhausted","Wait one minute between platform probes.");
     tx.set(lease,{nextAt:at+60000});
     tx.create(db.collection("platform_operations_audit").doc(),audit({action:"service_probes_requested",uid,reason:purpose}));
   });
   const services=await probeServices({db,auth,fetcher,now});
   const result={at:now(),startedAt:at,services};
   await db.runTransaction(async tx=>{
     const latest=db.doc("platform_operations/latest_probe"),old=await tx.get(latest);
     if(Number(old.data()?.startedAt||0)<=at)tx.set(latest,result);
   });
   return result;
 }
 return async request=>{
   const authority=await platformAuthority({db,request});
   if(!authority.platformAdmin)throw new TenantAccessError("permission-denied","Verified System Administrator access is required.");
   const input=request.data||{},uid=authority.uid;
   switch(input.action||"overview"){
     case "overview":return overview(request,input,uid);
     case "governance_audit":{
       const reason=required(input.reason,"Audit review reason",12,300);
       const result=await readPlatformAudit(db);
       await db.collection("platform_operations_audit").add(audit({action:"governance_audit_viewed",uid,reason}));return result;
     }
     case "governance_security":{
       const reason=required(input.reason,"Security review reason",12,300);
       const result=await readSecurityEvents(db);
       await db.collection("platform_operations_audit").add(audit({action:"governance_security_viewed",uid,reason}));return result;
     }
     case "governance_permission":
     case "governance_session":{
       const sessionOnly=input.action==="governance_session",reason=required(input.reason,"Investigation reason",12,300);
       const result=await inspectAccount(db,auth,{targetUid:input.targetUid,schoolId:input.schoolId,sessionOnly});
       await db.collection("platform_operations_audit").add({...audit({action:sessionOnly?"governance_session_viewed":"governance_permission_viewed",uid,schoolId:sessionOnly?"":result.schoolId,reason}),targetUid:result.uid});
       return result;
     }
     case "governance_controls":
     case "governance_rollout":
     case "governance_integrity":{
       const reason=required(input.reason,"Investigation reason",12,300);
       const schoolId=input.action==="governance_controls"?"":checkedSchoolId(input.schoolId);
       const result=input.action==="governance_controls"?await readFeatureControls(db):input.action==="governance_rollout"?await readSchoolRollout(db,schoolId):await readSchoolIntegrity(db,schoolId);
       await db.collection("platform_operations_audit").add(audit({action:input.action+"_viewed",uid,schoolId,reason}));return result;
     }
     case "governance_directory_findings":{
       const reason=required(input.reason,"Investigation reason",12,300),schoolId=checkedSchoolId(input.schoolId);
       if(!["orphan","identity","enrollment","repair"].includes(input.mode))fail("invalid-argument","Choose a supported directory review.");
       const result=await readDirectoryFindings(db,request,schoolId,input.mode);
       await db.collection("platform_operations_audit").add(audit({action:"governance_directory_findings_viewed",uid,schoolId,resourceId:input.mode,reason}));return result;
     }
     case "governance_recovery_review":{
       const reason=required(input.reason,"Investigation reason",12,300),schoolId=checkedSchoolId(input.schoolId);
       if(!["academic","schema","storage","backup"].includes(input.mode))fail("invalid-argument","Choose a supported recovery review.");
       const result=await readRecoveryReview(db,request,schoolId,input.mode,now());
       await db.collection("platform_operations_audit").add(audit({action:"governance_recovery_reviewed",uid,schoolId,resourceId:input.mode,reason}));return result;
     }
     case "governance_migration_status":{
       const reason=required(input.reason,"Investigation reason",12,300),schoolId=checkedSchoolId(input.schoolId);
       const result=await readMigrationReview(db,schoolId,now());
       await db.collection("platform_operations_audit").add(audit({action:"governance_migration_status_viewed",uid,schoolId,reason}));return {...result,mode:"migration-status"};
     }
     case "governance_recovery_cases":
     case "governance_migration_review":{
       const reason=required(input.reason,"Investigation reason",12,300),schoolId=checkedSchoolId(input.schoolId);
       const result=input.action==="governance_recovery_cases"?await readRecoveryCases(db,schoolId):await readMigrationReview(db,schoolId,now());
       await db.collection("platform_operations_audit").add(audit({action:input.action+"_viewed",uid,schoolId,reason}));return result;
     }
     case "governance_config_history":
     case "governance_rollback_preview":{
       const reason=required(input.reason,"Investigation reason",12,300);
       const result=input.action==="governance_config_history"?await readMonitoringHistory(db):await previewMonitoringRollback(db,input);
       await db.collection("platform_operations_audit").add(audit({action:input.action+"_viewed",uid,resourceId:result.auditId||"monitoring_policy",reason}));return result;
     }
     case "governance_institution_overview":{
       const reason=required(input.reason,"Investigation reason",12,300),schoolId=checkedSchoolId(input.schoolId),mode=input.mode;
       if(!["readiness","school-health","module-config","school-comparison"].includes(mode))fail("invalid-argument","Choose a supported institution overview.");
       const comparisonSchoolId=mode==="school-comparison"?checkedSchoolId(input.comparisonSchoolId):null;
       const result=await readInstitutionOverview(db,schoolId,mode,comparisonSchoolId);
       await db.collection("platform_operations_audit").add(audit({action:"governance_institution_overview_reviewed",uid,schoolId,resourceId:mode,reason}));
       if(comparisonSchoolId)await db.collection("platform_operations_audit").add(audit({action:"governance_institution_overview_reviewed",uid,schoolId:comparisonSchoolId,resourceId:mode,reason}));
       return result;
     }
     case "governance_institution_resources":{
       const reason=required(input.reason,"Investigation reason",12,300),schoolId=checkedSchoolId(input.schoolId),mode=input.mode;
       if(!["institution-usage","institution-quotas","usage-warnings"].includes(mode))fail("invalid-argument","Choose a supported institution resource review.");
       const result=await readInstitutionResources(db,schoolId,mode);
       await db.collection("platform_operations_audit").add(audit({action:"governance_institution_resources_reviewed",uid,schoolId,resourceId:mode,reason}));return result;
     }
     case "governance_resource_review":{
       const reason=required(input.reason,"Investigation reason",12,300),mode=input.mode;
       if(!["resources","capacity","budget","limits","trends"].includes(mode))fail("invalid-argument","Choose a supported resource review.");
       const at=now();
       const result=mode==="budget"?await readBudgetReview(db,billingMetrics,at):mode==="limits"?await readUsageLimitReview(db,at):mode==="trends"?await readResourceTrends(cloudMetrics,at):await readResourceReview(cloudMetrics,mode,at);
       await db.collection("platform_operations_audit").add(audit({action:"governance_resource_reviewed",uid,resourceId:mode,reason}));return {...result,mode};
     }
     case "governance_support_review":{
       const reason=required(input.reason,"Investigation reason",12,300),mode=input.mode;
       if(!["support-queue","support-analytics"].includes(mode))fail("invalid-argument","Choose a supported platform support review.");
       const result=await readPlatformSupport(db,mode);
       await db.collection("platform_operations_audit").add(audit({action:"governance_support_reviewed",uid,resourceId:mode,reason}));return result;
     }
     case "governance_infrastructure_review":{
       const reason=required(input.reason,"Investigation reason",12,300),mode=input.mode;
       if(!["deployments","release","jobs","dependencies","environment-versions","app-distribution","version-compatibility","deployment-verification","rollback-readiness","release-impact","maintenance-mode"].includes(mode))fail("invalid-argument","Choose a supported infrastructure review.");
       const at=now();
       const result=mode==="jobs"?await readScheduledJobReview(db,at):mode==="dependencies"?await readDependencyReview(db,at):mode==="rollback-readiness"?await readRollbackReadiness(fetcher,at):mode==="release-impact"?await readReleaseImpact(fetcher,()=>diagnostics.service({...request,data:{action:"global_trends",reason,windowHours:24}}),at):mode==="maintenance-mode"?await readMaintenanceReadiness(db):await readDeploymentEvidence(fetcher,at,mode);
       await db.collection("platform_operations_audit").add(audit({action:"governance_infrastructure_reviewed",uid,resourceId:mode,reason}));return {...result,mode};
     }
     case "governance_pause_monitoring":{
       const purpose=required(input.reason,"Emergency pause reason",12,300);
       if(input.confirmPause!==true||!Number.isSafeInteger(input.revision)||input.revision<0)fail("invalid-argument","Review the current policy and explicitly confirm the pause.");
       if(authority.authoritySource!=="platform_admin_grant")fail("permission-denied","An explicit Platform Administrator grant is required to pause monitoring.");
       return updateMonitoring({db,FieldValue,uid,purpose,input:{revision:input.revision,automatedChecks:false,automaticIncidents:false,dailyDigest:false},authorizeTransaction:async tx=>{
         const grant=await tx.get(db.doc("platform_admins/"+uid));
         if(!grant.exists||grant.data()?.status!=="active"||grant.data()?.role!=="platform_admin")fail("permission-denied","Platform authority changed.");
       }});
     }
     case "governance_access":{
       const result=await readPrivilegedAccess(db,auth);
       await db.collection("platform_operations_audit").add(audit({action:"governance_access_reviewed",uid,reason:ROUTINE_PURPOSE}));return result;
     }
     case "directory_metrics":{
       await db.collection("platform_operations_audit").add(audit({action:"directory_metrics_viewed",uid,reason:ROUTINE_PURPOSE}));
       return readDirectoryMetrics({db,auth,now});
     }
     case "billing_metrics":{
       const hours=input.windowHours??24;if(![24,168,720,1440].includes(hours))fail("invalid-argument","Choose a supported monitoring window.");
       await db.collection("platform_operations_audit").add(audit({action:"billing_metrics_viewed",uid,reason:ROUTINE_PURPOSE}));
       return billingMetrics(hours);
     }
     case "infrastructure_metrics":{
       const hours=input.windowHours??24;if(![24,168,720,1440].includes(hours))fail("invalid-argument","Choose a supported monitoring window.");
       await db.collection("platform_operations_audit").add(audit({action:"infrastructure_metrics_viewed",uid,reason:ROUTINE_PURPOSE}));
       return cloudMetrics(hours);
     }
     case "create_incident":return createIncident(uid,input,request);
     case "change_incident":return changeIncident(uid,input);
     case "incident_history":return incidentHistory(uid,input);
     case "run_probes":return runProbes(uid,input);
     case "update_monitoring":return updateMonitoring({db,FieldValue,uid,input,purpose:required(input.reason,"Investigation reason",12,300)});
     default:fail("invalid-argument","Unknown Operations Center action.");
   }
 };
}
const ENDPOINTS=Object.freeze({
  github_status:"https://www.githubstatus.com/api/v2/status.json",
  google_cloud_status:"https://status.cloud.google.com/incidents.json",
  cloudflare_status:"https://www.cloudflarestatus.com/api/v2/status.json"
});
const MAX_PROBE_DURATION=4000;
function timeoutSignal(ms){return typeof AbortSignal!=="undefined"&&typeof AbortSignal.timeout==="function"?AbortSignal.timeout(ms):undefined;}
function stateFromIndicator(value){
  if(value==="none")return "healthy";
  if(value==="minor"||value==="maintenance")return "degraded";
  if(value==="major"||value==="critical")return "unavailable";
  return "degraded";
}
async function vendorProbe(id,fetcher,now){
  const start=now();
  try{
    const response=await fetcher(ENDPOINTS[id],{
      headers:{accept:"application/json"},signal:timeoutSignal(MAX_PROBE_DURATION)
    });
    if(!response.ok)return {id,state:"unavailable",latencyMs:now()-start,source:"public_status",note:"Public status endpoint did not respond successfully."};
    const body=await response.json();
    if(id==="google_cloud_status"){
      if(!Array.isArray(body))throw Error("Invalid status feed");
      const incidents=body;
      const active=incidents.filter(item=>{
        const end=Date.parse(item?.end||"");
        return !item?.end||!Number.isFinite(end)||end>now();
      });
      const unavailable=active.some(item=>item?.status_impact==="SERVICE_OUTAGE"||item?.severity==="high");
      return {id,state:active.length?(unavailable?"unavailable":"degraded"):"healthy",
        latencyMs:now()-start,source:"public_status",
        note:active.length?
          active.length+" active Google Cloud public incident"+(active.length===1?"":"s")+"; this does not verify the school Gemini key.":
          "No active incident in the Google Cloud public incident feed; school Gemini credentials are checked separately."};
    }
    const indicator=body?.status?.indicator;
    if(!["none","minor","maintenance","major","critical"].includes(indicator))throw Error("Invalid status feed");
    return {id,state:stateFromIndicator(indicator),latencyMs:now()-start,
      source:"public_status",note:"Vendor-wide status only; individual Adminerva credentials are not checked."};
  }catch{
    return {id,state:"unavailable",latencyMs:now()-start,source:"public_status",
      note:"Public status probe failed; this does not prove the Adminerva integration is down."};
  }
}
async function probeJudge0(fetcher,now){
  const start=now();let httpStatus=null;
  const observedFetch=async(url,options)=>{const response=await fetcher(url,options);httpStatus=response.status??null;return response;};
  try{
    const result=await runCompiler({language_id:62,source_code:"public class Main { public static void main(String[] args) { System.out.println(42); } }",stdin:"",cpu_time_limit:5,wall_time_limit:10},{fetchImpl:observedFetch,signal:timeoutSignal(38000)});
    const verified=result.status.id===3&&String(result.stdout||"").trim()==="42";
    return {id:"judge0_execution",state:verified?"healthy":"degraded",latencyMs:now()-start,source:"synthetic_execution",note:verified?"Synthetic Java program returned 42. Student assessment execution is not verified.":"Compiler returned a result but synthetic Java output did not match."};
  }catch(error){
    return {id:"judge0_execution",state:error.code==="resource-exhausted"?"degraded":"unavailable",latencyMs:now()-start,source:"synthetic_execution",note:"Synthetic Java execution was not confirmed"+(Number.isInteger(httpStatus)?" (last HTTP "+httpStatus+")":"")+". No student source sent."};
  }
}
async function probeServices({db,auth,fetcher=fetch,now=Date.now}){
  const probes=await Promise.all([
    (async()=>{
      const start=now();
      try{await db.doc("platform_operations/control").get();
        return {id:"firestore",state:"healthy",latencyMs:now()-start,source:"internal_read",note:"A single platform Firestore read succeeded."};
      }catch{return {id:"firestore",state:"unavailable",latencyMs:now()-start,source:"internal_read",note:"Platform Firestore read failed."};}
    })(),
    (async()=>{
      const start=now();
      try{await auth.listUsers(1);
        return {id:"firebase_auth",state:"healthy",latencyMs:now()-start,source:"admin_sdk",
          note:"Admin SDK identity list request succeeded; browser login is not probed."};
      }catch{return {id:"firebase_auth",state:"unavailable",latencyMs:now()-start,source:"admin_sdk",
        note:"Identity service request failed or lacks permission."};}
    })(),
    ...Object.keys(ENDPOINTS).map(id=>vendorProbe(id,fetcher,now)),probeJudge0(fetcher,now)
  ]);
  for(const service of SERVICE_CATALOG.filter(s=>s.category==="unmonitored"))
    probes.push({id:service.id,state:"not_monitored",latencyMs:null,source:"not_configured",note:service.source});
  return probes;
}

module.exports={createPlatformOperationsService,probeServices,vendorProbe,probeJudge0};
