"use strict";
const {activeRoles,checkedSchoolId,TenantAccessError,isDemoIdentityReservation}=require("./tenant-access.js");
const SOURCES=["platform_audit","platform_operations_audit"];
const LIMIT=100;
const identifier=v=>typeof v==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v)?v:null;
const time=v=>{const n=typeof v?.toMillis==="function"?v.toMillis():typeof v==="number"?v:0;return Number.isFinite(n)&&n>0?n:null;};
function auditRow(doc,source){
 const d=doc.data()||{};
 return {id:identifier(doc.id),source,action:identifier(d.action)||"unknown",actorUid:identifier(d.actorUid),targetUid:identifier(d.targetUid),schoolId:identifier(d.schoolId),resourceId:identifier(d.resourceId)||identifier(d.taskId),at:time(d.createdAt),revision:Number.isSafeInteger(d.revision)&&d.revision>=0?d.revision:null};
}
async function readPlatformAudit(db){
 const results=await Promise.allSettled(SOURCES.map(async source=>{
  const snap=await db.collection(source).orderBy("createdAt","desc").limit(LIMIT+1).get();
  if(!Array.isArray(snap.docs))throw Error("Audit unavailable");
  return {source,state:"available",capped:snap.docs.length>LIMIT,rows:snap.docs.slice(0,LIMIT).map(doc=>auditRow(doc,source))};
 }));
 const sources=results.map((r,i)=>r.status==="fulfilled"?r.value:{source:SOURCES[i],state:"unavailable",capped:null,rows:[]});
 return {sources:sources.map(({source,state,capped})=>({source,state,capped})),rows:sources.flatMap(s=>s.rows).sort((a,b)=>(b.at||0)-(a.at||0)||String(a.id).localeCompare(String(b.id))),limitPerSource:LIMIT};
}
async function readPrivilegedAccess(db,auth){
 const snap=await db.collection("platform_admins").limit(LIMIT+1).get();
 if(!Array.isArray(snap.docs))throw Error("Grant directory unavailable");
 const grants=snap.docs.slice(0,LIMIT).map(doc=>{const d=doc.data()||{};return {uid:identifier(doc.id),role:d.role==="platform_admin"?"platform_admin":"unknown",status:["active","archived","retired","suspended"].includes(d.status)?d.status:"unknown",revision:Number.isSafeInteger(d.revision)?d.revision:null};});
 const ids=grants.map(g=>g.uid).filter(Boolean);
 let identities=new Map(),missing=new Set(),identityState="available";
 try{if(ids.length){const result=await auth.getUsers(ids.map(uid=>({uid})));if(!Array.isArray(result.users)||!Array.isArray(result.notFound))throw Error("Identity unavailable");
 const expected=new Set(ids);for(const u of result.users){if(!expected.has(u?.uid)||identities.has(u.uid)||typeof u.disabled!=="boolean"||typeof u.emailVerified!=="boolean")throw Error("Identity response incomplete");identities.set(u.uid,u);}
 for(const item of result.notFound){if(!expected.has(item?.uid)||identities.has(item.uid)||missing.has(item.uid))throw Error("Identity response incomplete");missing.add(item.uid);}
 if(identities.size+missing.size!==expected.size)throw Error("Identity response incomplete");}}catch{identityState="unavailable";}
 const rows=grants.map(g=>{const user=identities.get(g.uid);return {...g,identity:identityState==="unavailable"?"unavailable":!user?(missing.has(g.uid)?"not_found":"unknown"):user.disabled?"disabled":user.emailVerified?"enabled_verified":"enabled_unverified",demoState:"not_checked"};});
 // Only candidates with an active explicit grant and verified identity need
 // designation reads. Bound to the existing sample, no directory-wide scans.
 const candidates=rows.filter(g=>g.role==="platform_admin"&&g.status==="active"&&g.identity==="enabled_verified");
 for(let i=0;i<candidates.length;i+=10)await Promise.all(candidates.slice(i,i+10).map(async g=>{
  if(!g.uid||[".",".."].includes(g.uid)||/^__.*__$/.test(g.uid)){g.demoState="unavailable";return;}
  try{const doc=await db.doc("platform_test_accounts/"+g.uid).get();g.demoState=doc.exists&&isDemoIdentityReservation(doc.data())?"reserved":"not_reserved";}
  catch{g.demoState="unavailable";}
 }));
 const eligible=candidates.filter(g=>g.demoState==="not_reserved").length,reserved=candidates.filter(g=>g.demoState==="reserved").length;
 const uncertain=rows.filter(g=>!g.uid||g.role==="unknown"||g.status==="unknown"||(g.role==="platform_admin"&&g.status==="active"&&["unavailable","unknown"].includes(g.identity))).length+candidates.filter(g=>g.demoState==="unavailable").length;
 const capped=snap.docs.length>LIMIT,complete=!capped&&identityState==="available"&&uncertain===0;
 const continuity={state:!complete?"incomplete":eligible===0?"no_candidate_observed":eligible===1?"single_candidate_observed":"multiple_candidates_observed",eligible,reserved,uncertain,complete,recoveryVerified:false,effectiveAccessVerified:false};
 return {capped,identityState,grants:rows,coverage:"explicit_platform_grants_only",continuity};
}
// Only documented administrative security actions; never infer authentication failures.
const SECURITY_ACTIONS=new Map([
 ["platform_admin_granted","privileged_access"],["platform_admin_archived","privileged_access"],["platform_admin_restored","privileged_access"],
 ["school_admin_granted","privileged_access"],["school_admin_suspended","privileged_access"],["school_admin_recovered","privileged_access"],
 ["platform_account_disabled","account_status"],["platform_account_restored","account_status"],
 ["platform_account_password_reset_link_generated","account_recovery"],
 ["school_suspended","institution_access"],["school_resumed","institution_access"],["school_archived","institution_access"],["school_archived_restored","institution_access"]
]);
async function readSecurityEvents(db){
 const audit=await readPlatformAudit(db);
 return {...audit,scannedRows:audit.rows.length,coverage:"administrative_audit_sample_only",
  rows:audit.rows.filter(row=>SECURITY_ACTIONS.has(row.action)).map(row=>({...row,category:SECURITY_ACTIONS.get(row.action)}))};
}

// Exact account review only. Never accept a caller-provided token, email, or role.
async function inspectAccount(db,auth,{targetUid,reviewSchoolId,mode,now}){
 if(!identifier(targetUid)||[".",".."].includes(targetUid)||/^__.*__$/.test(targetUid))throw new TenantAccessError("invalid-argument","Enter an exact account UID.");
 if(!["permission","session","recovery"].includes(mode))throw new TenantAccessError("invalid-argument","Unknown account review.");
 const schoolId=mode==="permission"?checkedSchoolId(reviewSchoolId):null;
 if(mode!=="permission"&&reviewSchoolId!==undefined)throw new TenantAccessError("invalid-argument","This review does not accept a school.");
 let user=null,identity="unavailable";
 try{
  const result=await auth.getUsers([{uid:targetUid}]);
  if(!Array.isArray(result?.users)||!Array.isArray(result?.notFound))throw Error("Incomplete identity result");
  if(result.users.length===1&&result.notFound.length===0&&result.users[0]?.uid===targetUid&&typeof result.users[0].disabled==="boolean"&&typeof result.users[0].emailVerified==="boolean"){
   user=result.users[0];identity=user.disabled?"disabled":user.emailVerified?"enabled_verified":"enabled_unverified";
  }else if(result.users.length===0&&result.notFound.length===1&&result.notFound[0]?.uid===targetUid)identity="not_found";
 }catch{/* A provider error is not an absent account. */}
 const stamp=v=>{const n=typeof v==="string"?Date.parse(v):NaN;return Number.isFinite(n)&&n>0&&n<=now?n:null;};
 const base={uid:targetUid,identity,observedAt:now,mode};
 if(mode!=="permission"){
  return {...base,coverage:"auth_metadata_only",lastSignInAt:stamp(user?.metadata?.lastSignInTime),tokensValidAfter:stamp(user?.tokensValidAfterTime),activeSessions:null,
   ...(mode==="recovery"?{recoveryState:identity==="unavailable"?"retry_identity_lookup":identity==="not_found"?"identity_not_found":identity==="disabled"?"review_disabled_account":identity==="enabled_unverified"?"review_email_verification":"review_existing_account",passwordConfigured:null,recoveryPerformed:false}:{})};
 }
 const [school,member,grant]=await Promise.all([db.doc("platform_schools/"+schoolId).get(),db.doc("schools/"+schoolId+"/memberships/"+targetUid).get(),db.doc("platform_admins/"+targetUid).get()]);
 if(!school.exists)throw new TenantAccessError("not-found","School is not registered.");
 const s=school.data()||{},m=member.exists?member.data():null,g=grant.exists?grant.data():null;
 const roles=m?.schoolId===schoolId?activeRoles(m):[];
 const schoolState=["active","pilot","draft","suspended","archived"].includes(s.state)?s.state:"unknown";
 const membershipState=!member.exists?"not_found":!m||m.schoolId!==schoolId?"scope_mismatch":m.status!=="active"?"inactive":roles.length?"active":"no_recognized_roles";
 const explicitPlatformGrant=g?.role==="platform_admin"&&g.status==="active"?"active":grant.exists?"not_active":"not_found";
 const demo=s.tenantPurpose==="demo",demoInvalid=demo&&(s.state!=="draft"||s.productionAuthorized!==false||s.compatibilityMode!=="v4_only"||s.provisioningMode!=="standard"||s.activatedAt||s.activatedByUid||s.pilot);
 const membershipEligible=identity==="unavailable"||schoolState==="unknown"?null:!demo&&identity==="enabled_verified"&&["active","pilot"].includes(schoolState)&&membershipState==="active";
 const draftAdminEligible=identity==="unavailable"||schoolState==="unknown"?null:!demoInvalid&&identity==="enabled_verified"&&schoolState==="draft"&&membershipState==="active"&&roles.includes("school_admin");
 return {...base,schoolId,schoolState,membershipState,roles,explicitPlatformGrant,membershipEligible,draftAdminEligible,demoState:demo?(demoInvalid?"review_required":"draft_only"):"not_demo",coverage:"membership_and_explicit_grant_only",effectiveAccessVerified:false};
}
// A verified receipt is metadata evidence, not proof of stored or restorable backup.
async function readContinuityReview(db,{reviewSchoolId,mode,now}){
 const schoolId=checkedSchoolId(reviewSchoolId);
 if(!["backup","disaster"].includes(mode))throw new TenantAccessError("invalid-argument","Choose a continuity review.");
 const {EXPORT_SCHEMA,CATEGORY_NAMES}=require("./school-data-export.js");
 const [school,receipt,decision]=await Promise.all([
  db.doc("platform_schools/"+schoolId).get(),
  db.doc("schools/"+schoolId+"/private_config/continuity_export").get(),
  mode==="disaster"?db.doc("platform_schools/"+schoolId+"/private_config/cutover_decisions").get():Promise.resolve(null)
 ]);
 if(!school.exists)throw new TenantAccessError("not-found","School is not registered.");
 const s=school.data()||{},d=receipt.exists?receipt.data():null,hash=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
 const valid=Boolean(d&&d.schoolId===schoolId&&d.schema===EXPORT_SCHEMA&&hash(d.bundleSha256)&&Number.isSafeInteger(d.revision)&&d.revision>0&&d.categoryIntegrity&&typeof d.categoryIntegrity==="object"&&!Array.isArray(d.categoryIntegrity)&&CATEGORY_NAMES.every(key=>Object.hasOwn(d.categoryIntegrity,key)&&Number.isSafeInteger(d.categoryIntegrity[key]?.count)&&d.categoryIntegrity[key].count>=0&&hash(d.categoryIntegrity[key]?.sha256)));
 const at=valid?time(d.preparedAt):null,usable=at!==null&&at<=now;
 const receiptState=!receipt.exists?"not_recorded":!valid?"invalid":!usable?"timestamp_unverified":now-at>86400000?"stale":"recorded_within_cutover_window";
 const rows=[
  {id:"continuity_receipt",label:"Continuity export receipt",state:receiptState,detail:valid?"Recognized school-bound receipt and category metadata.":"No valid school-bound receipt confirmed."},
  {id:"artifact",label:"Protected backup artifact",state:"not_verified",detail:"No backup file, storage inventory, provider backup or checksum of stored bytes was queried."},
  {id:"restore",label:"Restore test",state:"not_verified",detail:"No restore execution or recovered data reconciliation was performed."}
 ];
 if(mode==="disaster"){
  const {evaluateCutoverDecisionRecord}=require("./school-cutover-policy.js");
  const review=evaluateCutoverDecisionRecord(decision.exists?decision.data():null,{schoolId,firstAdminUid:s.firstAdminUid||null});
  rows.push({id:"policy",label:"Institutional cutover decision record",state:!decision.exists?"not_recorded":review.ok?"recorded":"review_required",detail:"Historical institutional policy metadata only; no provider or current recovery approval inferred."});
  for(const [key,label] of [["continuityBackupCaptured","Backup captured"],["migrationReconciled","Migration reconciled"],["rollbackReviewed","Rollback reviewed"],["v4RoutesValidated","V4 routes validated"]]){
   rows.push({id:key,label,state:s.cutoverAttestations?.[key]===true?"attested":"not_recorded",detail:"Historical cutover attestation, not an independent recovery test."});
  }
  rows.push({id:"objectives",label:"Recovery objectives and dependencies",state:"not_verified",detail:"RPO, RTO, credentials, provider continuity, protected artifacts and tested restoration remain to be verified."});
 }
 return {schoolId,mode,observedAt:now,coverage:"school_continuity_metadata_only",receiptState,receiptRevision:valid?d.revision:null,preparedAt:usable?at:null,categoryCoverage:valid?CATEGORY_NAMES.length:null,expectedCategories:CATEGORY_NAMES.length,rows,backupVerified:false,restoreVerified:false,executable:false};
}
const monitoringFlags=["automatedChecks","automaticIncidents","dailyDigest"];
function monitoringSnapshot(row,min=1){
 if(!row||!Number.isSafeInteger(row.revision)||row.revision<min||!monitoringFlags.every(k=>typeof row[k]==="boolean")||!row.automatedChecks&&(row.automaticIncidents||row.dailyDigest))return null;
 return {revision:row.revision,...Object.fromEntries(monitoringFlags.map(k=>[k,row[k]]))};
}
function currentMonitoring(doc){
 if(!doc.exists)return {state:"not_recorded",snapshot:null};
 const snapshot=monitoringSnapshot(doc.data(),0);
 return {state:snapshot?"recorded":"invalid",snapshot};
}
const safeAuditId=v=>Boolean(identifier(v)&&![".",".."].includes(v)&&!/^__.*__$/.test(v));
async function readMonitoringHistory(db,now){
 const [doc,snap]=await Promise.all([db.doc("platform_operations/monitoring_policy").get(),db.collection("platform_operations_audit").orderBy("createdAt","desc").limit(LIMIT+1).get()]);
 if(!Array.isArray(snap.docs))throw new TenantAccessError("unavailable","Configuration audit unavailable.");
 const current=currentMonitoring(doc),records=[];
 for(const event of snap.docs.slice(0,LIMIT)){
  const d=event.data()||{};if(d.action!=="monitoring_policy_changed")continue;
  const flags=monitoringSnapshot(d),at=time(d.createdAt),id=safeAuditId(event.id)?event.id:null,valid=Boolean(flags&&at!==null&&at<=now);
  records.push({id,at:at!==null&&at<=now?at:null,revision:flags?.revision??null,flags:valid?flags:null,previewAvailable:Boolean(id&&valid&&current.snapshot&&flags.revision<current.snapshot.revision)});
 }
 return {coverage:"monitoring_flag_audit_sample",current,records,scanned:Math.min(snap.docs.length,LIMIT),truncated:snap.docs.length>LIMIT,observedAt:now};
}
async function previewMonitoringRollback(db,{auditId,expectedRevision,now}){
 if(!safeAuditId(auditId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)throw new TenantAccessError("invalid-argument","Select a valid historical audit record and current revision.");
 return db.runTransaction(async tx=>{
  const [doc,event]=await Promise.all([tx.get(db.doc("platform_operations/monitoring_policy")),tx.get(db.doc("platform_operations_audit/"+auditId))]);
  const current=currentMonitoring(doc).snapshot;
  if(!current||current.revision!==expectedRevision)throw new TenantAccessError("failed-precondition","Monitoring configuration changed or is unverified. Reload history.");
  const d=event.exists?event.data():null,previous=d?.action==="monitoring_policy_changed"?monitoringSnapshot(d):null,at=time(d?.createdAt);
  if(!previous||at===null||at>now||previous.revision>=current.revision)throw new TenantAccessError("failed-precondition","Selected audit record is not a valid earlier monitoring configuration.");
  return {coverage:"monitoring_flag_rollback_preview",auditId,currentRevision:current.revision,historicalRevision:previous.revision,changes:monitoringFlags.map(key=>({key,current:current[key],proposed:previous[key],changed:current[key]!==previous[key]})),enablesMonitoring:monitoringFlags.some(key=>!current[key]&&previous[key]),executable:false};
 });
}
// Fixed-scope review projections. No arbitrary provider queries, credentials or topology discovery.
const DEPENDENCY_CONTEXT=Object.freeze({
 firestore:"School records and server-side authorization reads",
 firebase_auth:"Verified account identity and sign-in authority",
 github_status:"Public provider status; repository and OAuth access are separate",
 google_cloud_status:"Broad provider status; individual Cloud Run, Gemini and Firebase workloads are separate",
 cloudflare_status:"Broad provider status; deployed routes and edge settings are separate",
 judge0_execution:"Synthetic Java execution path; not student executions",
 fcm_delivery:"Push delivery; device receipt is not measured",
 cloud_billing:"Billing reporting; provider quotas and export availability are separate"
});
const configurationState=reader=>{try{const value=reader.configuration?.();return ["disabled","incomplete","configured"].includes(value)?value:"unknown";}catch{return "unknown";}};
async function readIntegrationReview(db,cloudMetrics,billingMetrics,now){
 const {SERVICE_CATALOG}=require("./platform-operations-model.js");
 let probe=null,sourceState="not_recorded";
 try{const doc=await db.doc("platform_operations/latest_probe").get();if(doc.exists){probe=doc.data();sourceState="available";}}catch{sourceState="unavailable";}
 const at=time(probe?.at),valid=at!==null&&at<=now&&Array.isArray(probe?.services);
 if(sourceState==="available"&&!valid)sourceState="invalid_receipt";
 const freshness=valid?(now-at>=86400000?"stale":"recent"):"unknown";
 const services=SERVICE_CATALOG.map(service=>{
  const matches=valid?probe.services.filter(row=>row?.id===service.id):[],row=matches.length===1?matches[0]:null;
  const state=["healthy","degraded","unavailable","not_monitored"].includes(row?.state)?row.state:"not_observed";
  return {id:service.id,label:service.label,category:service.category,context:DEPENDENCY_CONTEXT[service.id],state,latencyMs:state!=="not_observed"&&Number.isFinite(row?.latencyMs)&&row.latencyMs>=0?row.latencyMs:null};
 });
 return {coverage:"registered_integration_evidence",observedAt:now,sourceState,probeAt:valid?at:null,freshness,services,configuration:{infrastructure:configurationState(cloudMetrics),billing:configurationState(billingMetrics),presence:"not_implemented"},liveTopologyVerified:false,providerAccessVerified:false,configurationChanged:false};
}
const METRIC_STATES=["available","partial","no_data","permission_denied","unavailable","incomplete","not_configured"];
async function readCapacityReview(cloudMetrics,now){
 const {CATALOG}=require("./platform-cloud-metrics.js");
 const result=await cloudMetrics(24),state=METRIC_STATES.includes(result?.state)?result.state:"unavailable",end=result?.windowEndAt;
 const valid=result?.scope==="configured_project_only"&&Number.isSafeInteger(end)&&end>0&&end<=now&&result.windowStartAt===end-86400000&&result.bucketSeconds===3600&&Array.isArray(result.metrics);
 const metrics=CATALOG.map(([id,label,,,unit,statistic="sum"])=>{
  const base={id,label,unit,statistic,state:"not_observed",value:null,observedIntervals:null,expectedIntervals:24};
  const matches=valid?result.metrics.filter(x=>x?.id===id):[],row=matches.length===1?matches[0]:null;
  if(!row||row.unit!==unit||row.statistic!==statistic)return base;
  if(!["available","partial"].includes(row.state))return {...base,state:METRIC_STATES.includes(row.state)?row.state:"not_observed"};
  if(!Array.isArray(row.points)||row.points.length!==24||!row.points.every((p,i)=>p?.at===end-(23-i)*3600000&&(p.value===null||Number.isFinite(p.value)&&p.value>=0)))return {...base,state:"incomplete"};
  const values=row.points.filter(p=>p.value!==null).map(p=>p.value),n=values.length;
  const value=!n?null:statistic==="sum"?values.reduce((x,y)=>x+y,0):statistic==="peak_p95"?Math.max(...values):values.at(-1);
  if(!n||!Number.isFinite(value)||row.state!==(n===24?"available":"partial"))return {...base,state:"incomplete"};
  return {...base,state:row.state,value,observedIntervals:n};
 });
 return {coverage:"project_capacity_observations",sourceState:valid?(state==="available"&&!metrics.every(m=>m.state==="available")?"partial":state):["available","partial"].includes(state)?"incomplete":state,windowEndAt:valid?end:null,observedAt:now,metrics,capacityLimitVerified:false,tenantAllocationVerified:false};
}
async function readBudgetReview(db,billingMetrics,now){
 const doc=await db.doc("platform_operations/monitoring_policy").get(),policy=doc.exists?doc.data():null;
 const budget=Number.isSafeInteger(policy?.monthlyBudgetPHP)&&policy.monthlyBudgetPHP>=1&&policy.monthlyBudgetPHP<=100000000?policy.monthlyBudgetPHP:null;
 const end=new Date(now).toISOString().slice(0,10),start=end.slice(0,7)+"-01",expectedDays=(Date.parse(end)-Date.parse(start))/86400000;
 const {PER_ACCOUNT_DAILY_LIMIT}=require("./platform-account-diagnostics.js");
 const {MAX_BYTES,RETENTION_DAYS}=require("./school-file-policy.js");
 const base={coverage:"project_month_to_date_reported_cost",monthStart:start,endExclusive:end,expectedDays,budgetPHP:budget,observedAt:now,totals:[],comparison:"not_comparable",reportedBudgetPercent:null,finalInvoiceVerified:false,providerQuotaVerified:false,tenantAllocationVerified:false,applicationLimits:{diagnosticDailyLimit:PER_ACCOUNT_DAILY_LIMIT,attachmentSizeOptionsBytes:[...MAX_BYTES].sort((a,b)=>a-b),attachmentRetentionOptionsDays:[...RETENTION_DAYS].sort((a,b)=>a-b)}};
 if(!expectedDays)return {...base,state:"no_completed_days"};
 const result=await billingMetrics(720);
 if(result?.state!=="reported")return {...base,state:["not_configured","no_data","permission_denied","incomplete","unavailable"].includes(result?.state)?result.state:"unavailable"};
 if(result.scope!=="configured_project_usage_cost"||result.endExclusive!==end||result.start!==new Date(Date.parse(end)-30*86400000).toISOString().slice(0,10)||result.start>start||!Array.isArray(result.series)||result.series.length>240)return {...base,state:"incomplete"};
 const seen=new Set(),totals=new Map();
 for(const row of result.series){
  if(typeof row?.day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(row.day)||!Number.isFinite(Date.parse(row.day))||new Date(Date.parse(row.day)).toISOString().slice(0,10)!==row.day||row.day<result.start||row.day>=end||typeof row.currency!=="string"||!/^[A-Z]{3}$/.test(row.currency)||!Number.isFinite(row.gross)||!Number.isFinite(row.credits)||!Number.isFinite(row.gross+row.credits))return {...base,state:"incomplete"};
  const key=row.day+" "+row.currency;if(seen.has(key))return {...base,state:"incomplete"};seen.add(key);
  if(row.day<start)continue;
  const item=totals.get(row.currency)||{currency:row.currency,gross:0,credits:0,net:0,days:0};item.gross+=row.gross;item.credits+=row.credits;item.net+=row.gross+row.credits;item.days++;totals.set(row.currency,item);
 }
 const rows=[...totals.values()];if(rows.some(x=>![x.gross,x.credits,x.net].every(Number.isFinite)))return {...base,state:"incomplete"};
 if(!rows.length)return {...base,state:"no_data"};
 const php=totals.get("PHP"),comparable=rows.length===1&&php?.days===expectedDays&&budget!==null,percent=comparable?php.net/budget*100:null;
 return {...base,state:rows.every(x=>x.days===expectedDays)?"reported":"partial",totals:rows,comparison:comparable?(php.net>=budget?"reported_at_or_above_budget":"reported_below_budget"):"not_comparable",reportedBudgetPercent:Number.isFinite(percent)?percent:null};
}
// School-specific metadata only; use the canonical media list validation without reading image bytes.
function projectFilePolicy(schoolId,s,policySnap){
 const {POLICY_SCHEMA,MAX_BYTES,RETENTION_DAYS}=require("./school-file-policy.js"),p=policySnap.exists?policySnap.data():null;
  const valid=Boolean(p&&p.schema===POLICY_SCHEMA&&p.schoolId===schoolId&&Number.isSafeInteger(p.revision)&&p.revision>0&&typeof p.enabled==="boolean"&&typeof p.supportAttachmentsEnabled==="boolean"&&(p.enabled||!p.supportAttachmentsEnabled)&&MAX_BYTES.has(p.maxBytes)&&RETENTION_DAYS.has(p.retentionDays));
  return {state:!policySnap.exists?"not_recorded":valid?"recorded":"invalid",registryAgreement:valid&&typeof s.storageEnabled==="boolean"?(s.storageEnabled===(p.enabled&&p.supportAttachmentsEnabled)?"agrees":"review_required"):"unknown",enabled:valid?p.enabled:null,supportAttachmentsEnabled:valid?p.supportAttachmentsEnabled:null,maxBytes:valid?p.maxBytes:null,retentionDays:valid?p.retentionDays:null,revision:valid?p.revision:null};
}
async function readInstitutionResources(db,{reviewSchoolId,now}){
 const schoolId=checkedSchoolId(reviewSchoolId),{manageSchoolDisplayMedia,MAX_ASSETS,MAX_BYTES:MEDIA_BYTES}=require("./school-display-media.js");
 return db.runTransaction(async tx=>{
  const [school,policySnap]=await Promise.all([tx.get(db.doc("platform_schools/"+schoolId)),tx.get(db.doc("schools/"+schoolId+"/private_config/file_policy"))]);
  if(!school.exists)throw new TenantAccessError("not-found","School is not registered.");
  const s=school.data()||{};
  const filePolicy=projectFilePolicy(schoolId,s,policySnap);
  let media={state:"not_recorded",revision:null,registeredAssets:null,registeredBytes:null,retiredAssets:null,reviewedAssets:null,draftAssets:null,assetLimit:MAX_ASSETS,perAssetBytes:MEDIA_BYTES};
  try{
   const manifest=await manageSchoolDisplayMedia({db,tx,schoolId,input:{action:"display_media_list"}});
   if(manifest.schoolId!==schoolId||manifest.limit!==MAX_ASSETS)throw new TenantAccessError("failed-precondition","Media scope requires review.");
   if(manifest.revision>0){const assets=manifest.assets;media={...media,state:"recorded",revision:manifest.revision,registeredAssets:assets.length,registeredBytes:assets.reduce((n,a)=>n+a.byteLength,0),retiredAssets:assets.filter(a=>a.status==="retired").length,reviewedAssets:assets.filter(a=>a.status==="reviewed").length,draftAssets:assets.filter(a=>a.status==="draft").length};}
  }catch(error){if(error?.code!=="failed-precondition")throw error;media={...media,state:"invalid"};}
  const warnings=[];
  if(media.state==="recorded"&&media.registeredAssets>=Math.ceil(MAX_ASSETS*.8))warnings.push({id:"media_capacity",level:media.registeredAssets>=MAX_ASSETS?"limit_reached":"advisory",observed:media.registeredAssets,limit:MAX_ASSETS});
  if(media.state==="invalid")warnings.push({id:"media_registry",level:"review_required"});
  if(filePolicy.state==="invalid"||filePolicy.registryAgreement==="review_required")warnings.push({id:"file_policy",level:"review_required"});
  return {schoolId,coverage:"school_registered_media_and_file_policy",observedAt:now,schoolState:["draft","pilot","active","suspended","archived"].includes(s.state)?s.state:"unknown",tenantPurpose:s.tenantPurpose==="demo"?"demo":"not_designated_demo",media,filePolicy,warnings,advisoryThresholdPercent:80,providerUsageVerified:false,costAttributionVerified:false,enforcementChanged:false};
 });
}
async function readResourceTrends(cloudMetrics,now){
 const {CATALOG}=require("./platform-cloud-metrics.js"),day=86400000;
 const base={coverage:"project_weekly_resource_trends",windowEndAt:null,sourceState:"unavailable",stale:null,metrics:[],tenantAllocationVerified:false,capacityLimitVerified:false};
 const result=await cloudMetrics(720),state=METRIC_STATES.includes(result?.state)?result.state:"unavailable";
 if(!["available","partial"].includes(state))return {...base,sourceState:state};
 const end=result.windowEndAt;
 if(result.scope!=="configured_project_only"||!Number.isSafeInteger(end)||end<30*day||end>now||end%day!==0||result.windowStartAt!==end-30*day||result.bucketSeconds!==86400||!Array.isArray(result.metrics))return {...base,sourceState:"incomplete"};
 const stale=now-end>2*day;
 const metrics=CATALOG.map(([id,label,,,unit,statistic="sum"])=>{
  const matches=result.metrics.filter(r=>r?.id===id),row=matches.length===1?matches[0]:null;
  const empty={id,label,unit,statistic,state:"not_observed",previous:null,recent:null,previousDays:0,recentDays:0,changePercent:null,repeatWeekScenario:null};
  if(!row||row.unit!==unit||row.statistic!==statistic)return empty;
  if(!["available","partial"].includes(row.state))return {...empty,state:METRIC_STATES.includes(row.state)?row.state:"not_observed"};
  if(!Array.isArray(row.points)||row.points.length!==30||!row.points.every((p,i)=>p?.at===end-(29-i)*day&&(p.value===null||Number.isFinite(p.value)&&p.value>=0)))return {...empty,state:"incomplete"};
  const summarize=points=>{const values=points.filter(p=>p.value!==null).map(p=>p.value);if(values.length!==7)return {days:values.length,value:null};const value=statistic==="sum"?values.reduce((a,b)=>a+b,0):statistic==="peak_p95"?Math.max(...values):values.at(-1);return {days:7,value:Number.isFinite(value)?value:null};};
  const previous=summarize(row.points.slice(-14,-7)),recent=summarize(row.points.slice(-7));
  const change=previous.value>0&&recent.value!==null?(recent.value-previous.value)/previous.value*100:null;
  return {...empty,state:previous.value!==null&&recent.value!==null?"available":previous.days||recent.days?"partial":"no_data",previous:previous.value,recent:recent.value,previousDays:previous.days,recentDays:recent.days,changePercent:Number.isFinite(change)?change:null,repeatWeekScenario:!stale&&statistic==="sum"?recent.value:null};
 });
 return {...base,sourceState:metrics.every(r=>r.state==="available")?"available":"partial",windowEndAt:end,stale,metrics};
}
// Only project existing recorded release evidence. A historical successful
// workflow is not proof that its artifact is installed or safe to restore.
function projectReleaseRecovery(runs,receipt,sourceState,stale){
 const empty={components:[],state:"unavailable",rollbackExecutable:false,recoveryVerified:false,causalityVerified:false};
 if(sourceState!=="observed")return empty;
 const raw=receipt?.deploymentLeads,validList=Array.isArray(raw)&&raw.length<=2;
 const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=800,rate=n=>Number.isFinite(n)&&n>=0&&n<=1;
 const exact=(lead,run)=>lead?.kind===run.kind&&lead.runId===run.runId&&lead.sha===run.sha&&lead.completedAt===run.completedAt;
 const components=["frontend","backend"].map(kind=>{
  const ordered=runs.filter(r=>r.kind===kind),latest=ordered[0]||null;
  if(!latest)return {kind,latest:null,prior:null,priorState:"not_observed",impact:{state:"not_observed"}};
  const ambiguous=ordered.filter(r=>r.completedAt===latest.completedAt).length!==1;
  const candidate=ordered.find(r=>r.completedAt<latest.completedAt&&r.sha!==latest.sha)||null;
  const tied=candidate&&ordered.filter(r=>r.completedAt===candidate.completedAt).length!==1;
  const prior=ambiguous||tied?null:candidate;
  const priorState=ambiguous||tied?"ambiguous_order":prior?prior.evidence==="deployment_step_succeeded"?"historical_step_confirmed":"historical_workflow_only":"not_observed";
  let impact={state:"not_recorded"};
  if(ambiguous)impact={state:"ambiguous_order"};
  else if(latest.evidence!=="deployment_step_succeeded")impact={state:"deployment_not_confirmed"};
  else if(raw!==undefined){
   const matches=validList?raw.filter(l=>l?.kind===kind):[];
   const lead=matches[0];
   impact={state:"invalid"};
   if(validList&&matches.length===0)impact={state:"not_recorded"};
   if(matches.length===1&&exact(lead,latest)&&count(lead.beforeSample)&&count(lead.afterSample)&&lead.beforeSample+lead.afterSample<=800){
    const {beforeSample,afterSample,beforeRate,afterRate,state}=lead;
    if(state==="insufficient_coverage"&&beforeRate===null&&afterRate===null)impact={state,beforeSample,afterSample,beforeRate:null,afterRate:null};
    else if(beforeSample>=20&&afterSample>=20&&rate(beforeRate)&&rate(afterRate)){
     const beforeFailures=beforeRate*beforeSample,afterFailures=afterRate*afterSample;
     const validCounts=Math.abs(beforeFailures-Math.round(beforeFailures))<1e-7&&Math.abs(afterFailures-Math.round(afterFailures))<1e-7;
     const expected=Math.round(afterFailures)>=5&&afterRate>=Math.max(.1,beforeRate*2,beforeRate+.05)?"regression_lead":"threshold_not_crossed";
     if(validCounts&&state===expected)impact={state,beforeSample,afterSample,beforeRate,afterRate};
    }
   }
  }
  return {kind,latest,prior,priorState,impact};
 });
 return {...empty,state:stale?"historical":"recorded",components};
}
function releaseSourceComparison(recovery){
 const empty={state:"unverified",frontendSha:null,backendSha:null,compatibilityVerified:false,runtimeVerified:false};
 if(recovery?.state!=="recorded")return {...empty,state:recovery?.state==="historical"?"historical":"unverified"};
 const components=recovery.components;
 if(!Array.isArray(components)||components.length!==2)return empty;
 const frontend=components.find(x=>x.kind==="frontend"),backend=components.find(x=>x.kind==="backend");
 if(![frontend,backend].every(x=>x?.priorState!=="ambiguous_order"&&x?.latest?.evidence==="deployment_step_succeeded"))return empty;
 return {...empty,state:frontend.latest.sha===backend.latest.sha?"same_recorded_source":"different_recorded_sources",frontendSha:frontend.latest.sha,backendSha:backend.latest.sha};
}
async function readDeploymentReadiness(db,now){
 const [receipt,policy]=await Promise.all([db.doc("platform_operations/latest_monitoring").get(),db.doc("platform_operations/monitoring_policy").get()]);
 const d=receipt.exists?receipt.data():null,observed=d?.deployments,at=time(observed?.observedAt);
 const valid=d?.status==="returned"&&observed?.state==="observed"&&observed.source==="successful_github_workflow"&&at!==null&&at<=now&&Array.isArray(observed.runs)&&observed.runs.length<=20;
 const seen=new Set(),runs=[];
 if(valid)for(const row of observed.runs){
  if(!["frontend","backend"].includes(row?.kind)||!Number.isSafeInteger(row.runId)||row.runId<1||seen.has(row.runId)||!/^[a-f0-9]{40}$/.test(row.sha)||!Number.isFinite(row.completedAt)||row.completedAt<=0||row.completedAt>at)continue;
  seen.add(row.runId);
  const evidence=["deployment_step_succeeded","recognized_steps_skipped","deployment_step_not_confirmed","no_recognized_steps","not_observed","incomplete","unavailable"].includes(row.evidence?.state)?row.evidence.state:"not_observed";
  runs.push({kind:row.kind,runId:row.runId,sha:row.sha,completedAt:row.completedAt,evidence,runtimeVerified:false});
 }
 const monitoring=currentMonitoring(policy),requirements=[
 ["assessment","Active assessments and exam sessions","Preserve in-progress attempts, submissions and accommodation windows."],
 ["studio","Unsaved classroom and Studio work","Require durable saves and recovery before interruptions."],
 ["grades","Grade submissions and evidence","Preserve locks, revisions and authoritative records."],
 ["finance","Financial transactions and receipts","Protect in-flight transactions and reconciliation."],
 ["scope","Maintenance scope and communication","Require approved service and school scope, notice, access exceptions and expiry."],
 ["recovery","Recovery and resume","Require tested recovery, authorization and audit evidence."]
 ].map(([id,label,detail])=>({id,label,detail,state:"not_verified"}));
 const sourceState=!receipt.exists?"not_recorded":!valid?"unverified":runs.length!==observed.runs.length?"partial":"observed",stale=valid?now-at>=86400000:null;
 runs.sort((a,b)=>b.completedAt-a.completedAt);
 const releaseRecovery=projectReleaseRecovery(runs,d,sourceState,stale);
 return {coverage:"recorded_workflow_and_maintenance_prerequisites",sourceState,observedAt:valid?at:null,stale,runs,monitoring,requirements,releaseRecovery,sourceComparison:releaseSourceComparison(releaseRecovery),runtimeVerified:false,activeWorkVerified:false,maintenanceExecutable:false};
}
// Read exact, explicitly selected school registry metadata; never return raw school or person documents.
async function institutionRegistry(db,schoolId){
 checkedSchoolId(schoolId);
 const snap=await db.doc("platform_schools/"+schoolId).get();
 if(!snap.exists)throw new TenantAccessError("not-found","School is not registered.");
 const s=snap.data()||{},flag=v=>typeof v==="boolean"?v:null;
 return {schoolId,state:["draft","pilot","active","suspended","archived"].includes(s.state)?s.state:"unknown",tenantPurpose:s.tenantPurpose==="demo"?"demo":"not_designated_demo",productionAuthorized:flag(s.productionAuthorized),compatibilityMode:["v4_only","legacy_allowed"].includes(s.compatibilityMode)?s.compatibilityMode:"unknown",provisioningMode:["standard","legacy_migration"].includes(s.provisioningMode)?s.provisioningMode:"unknown",aiEnabled:flag(s.aiEnabled),storageEnabled:flag(s.storageEnabled)};
}
async function institutionSetup(db,registry){
 if(registry.tenantPurpose==="demo")return {state:"demo_excluded",progress:null,steps:[]};
 if(registry.state!=="active")return {state:"non_active_excluded",progress:null,steps:[]};
 const {evaluateSchoolOnboardingReadiness}=require("./school-onboarding-readiness.js");
 try{
  const result=await evaluateSchoolOnboardingReadiness({db,schoolId:registry.schoolId,includeOptionalConfiguration:false,strictScope:true});
  const expected=["institution","school_admin","people","teacher_access","student_access","academic_catalog","course_offerings","teaching_assignments","student_enrollments"];
  if(result.schoolId!==registry.schoolId||!Array.isArray(result.steps)||result.steps.length!==expected.length||expected.some(id=>result.steps.filter(s=>s.id===id&&["complete","attention"].includes(s.status)&&s.blocking===true).length!==1))throw new TenantAccessError("failed-precondition","Setup evidence requires review.");
  const steps=expected.map(id=>{const s=result.steps.find(x=>x.id===id);return {id,label:s.label,status:s.status,detail:s.detail,...(Number.isSafeInteger(s.count)&&s.count>=0?{count:s.count}:{})};});
  const completedRequired=steps.filter(s=>s.status==="complete").length;
  if(result.progress?.completedRequired!==completedRequired||result.progress?.totalRequired!==steps.length)throw new TenantAccessError("failed-precondition","Setup evidence requires review.");
  const current=await institutionRegistry(db,registry.schoolId);
  if(JSON.stringify(current)!==JSON.stringify(registry))return {state:"registry_changed",progress:null,steps:[]};
  return {state:"recorded",progress:{completedRequired,totalRequired:steps.length},steps};
 }catch(e){return {state:e?.code==="resource-exhausted"?"bounded_review_exceeded":e?.code==="failed-precondition"?"scope_or_evidence_review_required":"unavailable",progress:null,steps:[]};}
}
async function schoolIncidentCoverage(db,schoolId){
 try{
  const snap=await db.collection("platform_operations_incidents").where("schoolId","==",schoolId).limit(51).get();
  if(!Array.isArray(snap.docs)||snap.docs.length>51||snap.docs.some(doc=>doc.data()?.schoolId!==schoolId))return {state:"scope_or_evidence_review_required",counts:null,sampled:null};
  const counts={open:0,acknowledged:0,investigating:0,resolved:0,unknown:0};
  for(const doc of snap.docs.slice(0,50)){const status=doc.data().status;counts[Object.hasOwn(counts,status)?status:"unknown"]++;}
  return {state:snap.docs.length>50?"partial":counts.unknown?"review_required":"recorded",counts,sampled:Math.min(50,snap.docs.length)};
 }catch{return {state:"unavailable",counts:null,sampled:null};}
}
async function readInstitutionOversight(db,{reviewSchoolId,comparisonSchoolId,mode,now}){
 if(!["readiness","health","modules","comparison"].includes(mode))throw new TenantAccessError("invalid-argument","Choose an institutional review.");
 const schoolId=checkedSchoolId(reviewSchoolId);
 if(mode==="comparison"){
  checkedSchoolId(comparisonSchoolId);
  if(schoolId===comparisonSchoolId)throw new TenantAccessError("invalid-argument","Choose two different schools.");
 }else if(comparisonSchoolId!==undefined)throw new TenantAccessError("invalid-argument","This review accepts one institution.");
 const registry=await institutionRegistry(db,schoolId);
 const base={schoolId,mode,coverage:"institution_registry_and_bounded_setup",observedAt:now,operationalHealthVerified:false,activationChanged:false};
 if(mode==="modules"){
  const resources=await readInstitutionResources(db,{reviewSchoolId:schoolId,now});
  return {...base,coverage:"institution_recorded_configuration",registry,attachmentPolicy:resources.filePolicy,mediaRegistryState:resources.media.state,otherModulesState:"not_evaluated",providerAccessVerified:false};
 }
 if(mode==="comparison"){
  const peer=await institutionRegistry(db,comparisonSchoolId);
  const eligible=r=>r.tenantPurpose!=="demo"&&r.state==="active"&&r.productionAuthorized===true&&r.provisioningMode!=="unknown"&&r.compatibilityMode!=="unknown";
  if(!eligible(registry)||!eligible(peer)||registry.provisioningMode!==peer.provisioningMode||registry.compatibilityMode!==peer.compatibilityMode)throw new TenantAccessError("failed-precondition","Compare two active production-authorized non-demo schools with matching provisioning and compatibility modes.");
  // Sequential, manual, at most two exact school reviews; no fleet scans.
  const first=await institutionSetup(db,registry),second=await institutionSetup(db,peer);
  return {...base,comparisonSchoolId,schools:[{registry,setup:first},{registry:peer,setup:second}],comparable:first.state==="recorded"&&second.state==="recorded",rankingAvailable:false};
 }
 const setup=await institutionSetup(db,registry);
 return {...base,institution:{registry,setup},...(mode==="health"?{incidents:await schoolIncidentCoverage(db,schoolId),coverageNote:"Explicitly school-tagged incidents only; global incidents, uptime and unresolved unrecorded problems are not measured."}:{})};
}
// Fixed labels only; no person IDs, names, emails, account links or raw issue text.
const DIRECTORY_TYPES=Object.freeze({
 duplicate_auth_person_link:["identity","Account linked to multiple people"],
 inactive_person_active_membership:["identity","Inactive person with active membership"],
 student_access_missing:["identity","Student membership mismatch"],
 membership_person_mismatch:["identity","Membership and person mismatch"],
 student_role_person_kind_mismatch:["identity","Student role and person kind mismatch"],
 teacher_role_person_kind_mismatch:["identity","Teacher role and person kind mismatch"],
 registrar_role_person_kind_mismatch:["identity","Registrar role and person kind mismatch"],
 student_teacher_role_conflict:["identity","Conflicting student and staff roles"],
 active_membership_without_role:["identity","Active membership without role"],
 student_account_unlinked:["identity","Student account unlinked"],
 staff_account_unlinked:["identity","Staff account unlinked (may be intentional)"],
 invitation_inactive_person:["identity","Invitation targets missing or inactive person"],
 expired_invitation:["identity","Expired pending invitation"],
 inactive_person_active_assignment:["relationships","Inactive person with teaching assignment"],
 inactive_person_active_adviser_assignment:["relationships","Inactive person with adviser assignment"],
 inactive_person_active_enrollment:["relationships","Inactive person with enrollment"],
 inactive_person_active_registration:["relationships","Inactive person with registration"],
 student_no_enrollment:["relationships","Student placement needs review"],
 teacher_no_assignment:["relationships","Teacher without assignment"],
 enrollment_dependency:["relationships","Enrollment dependency"],
 assignment_dependency:["relationships","Teaching assignment dependency"],
 adviser_dependency:["relationships","Adviser assignment dependency"],
 registration_dependency:["relationships","Registration dependency"],
 duplicate_period_registration:["relationships","Multiple active period registrations"],
 enrollment_scope_mismatch:["relationships","Enrollment and offering scope mismatch"],
 duplicate_active_class_enrollment:["relationships","Duplicate active class enrollment"],
 selective_registration_link:["relationships","Selective enrollment registration link"],
 enrollment_registration_mismatch:["relationships","Enrollment registration mismatch"],
 automatic_class_without_registration:["relationships","Automatic class without official registration"],
 conflicting_compatibility_sections:["relationships","Conflicting compatibility sections"],
 student_registration_without_classes:["relationships","Registration without automatic classes"]
});
async function readDirectoryGovernance(db,request,{reviewSchoolId,mode,now}){
 const registry=await institutionRegistry(db,reviewSchoolId),schoolId=registry.schoolId;
 const base={schoolId,mode,registry,coverage:"canonical_directory_aggregate",observedAt:now,findings:[],counts:null,unclassified:null,repairExecutable:false,identityProviderVerified:false};
 if(registry.tenantPurpose==="demo"||!["active","pilot","draft"].includes(registry.state))return {...base,state:"excluded_lifecycle"};
 try{
  const {createPeopleDirectoryService}=require("./people-directory.js");
  const report=await createPeopleDirectoryService({db,platformSummaryOnly:true})({auth:request.auth,data:{schoolId,action:"reconcile_directory"}});
  const validCount=n=>Number.isSafeInteger(n)&&n>=0,counts=report?.counts;
  if(report?.schoolId!==schoolId||!["canonical","compatibility"].includes(report.enrollmentMode)||!Array.isArray(report.findings)||!counts||!["integrity","attention","review","total"].every(k=>validCount(counts[k]))||counts.integrity+counts.attention+counts.review!==counts.total)throw new TenantAccessError("failed-precondition","Directory evidence invalid.");
  const findings=[],seen=new Set(),sums={integrity:0,attention:0,review:0};let unclassified=0;
  for(const item of report.findings){
   const key=item?.type+"|"+item?.severity;
   if(typeof item?.type!=="string"||!Object.hasOwn(sums,item.severity)||!validCount(item.count)||!item.count||seen.has(key))throw new TenantAccessError("failed-precondition","Directory evidence invalid.");
   seen.add(key);sums[item.severity]+=item.count;
   if(!Object.hasOwn(DIRECTORY_TYPES,item.type)){unclassified+=item.count;continue;}
   const [category,label]=DIRECTORY_TYPES[item.type];
   if(mode==="integrity"||category==="identity")findings.push({category,label,severity:item.severity,count:item.count});
  }
  if(Object.keys(sums).some(k=>sums[k]!==counts[k]))throw new TenantAccessError("failed-precondition","Directory counts do not reconcile.");
  return {...base,state:unclassified?"review_required":"recorded",counts:{integrity:counts.integrity,attention:counts.attention,review:counts.review,total:counts.total},findings,unclassified,enrollmentMode:report.enrollmentMode};
 }catch(e){if(e?.code==="permission-denied"||e?.code==="unauthenticated")throw e;return {...base,state:e?.code==="resource-exhausted"?"bounded_review_exceeded":e?.code==="failed-precondition"?"scope_or_evidence_review_required":"unavailable"};}
}
async function readPolicyGovernance(db,{reviewSchoolId,mode,now}){
 const schoolId=checkedSchoolId(reviewSchoolId),{evaluateCutoverDecisionRecord}=require("./school-cutover-policy.js");
 const result=await db.runTransaction(async tx=>{
  const [school,decision,policy]=await Promise.all([tx.get(db.doc("platform_schools/"+schoolId)),tx.get(db.doc("platform_schools/"+schoolId+"/private_config/cutover_decisions")),tx.get(db.doc("schools/"+schoolId+"/private_config/file_policy"))]);
  if(!school.exists)throw new TenantAccessError("not-found","School is not registered.");
  const s=school.data()||{},d=decision.exists?decision.data():null,evaluation=evaluateCutoverDecisionRecord(d,{schoolId,firstAdminUid:s.firstAdminUid||null});
  const bound=Boolean(d&&d.schoolId===schoolId&&d.firstAdminUid&&d.firstAdminUid===s.firstAdminUid&&!evaluation.missing.includes("decision_record"));
  const status=key=>!decision.exists?"not_recorded":!bound?"binding_unverified":evaluation.missing.includes(key)?"review_required":"recorded";
  const decisions={state:!decision.exists?"not_recorded":!bound?"binding_unverified":evaluation.ok?"recorded":"review_required",privacyReference:status("privacyPolicyReference"),authorityReference:status("institutionalAuthorityReference"),retentionReference:status("retentionPolicyReference"),backupReference:status("backupPolicyReference"),dataSteward:status("dataStewardRole"),firstAdminAcknowledgement:status("firstAdminAcknowledged"),configurationReview:status("schoolAdminConfigurationReviewed"),retentionMode:bound&&!evaluation.missing.includes("retentionMode")?d.retentionMode:null,aiPermission:bound&&!evaluation.missing.includes("aiPermission")?d.aiPermission:null,repositoryPermission:bound&&!evaluation.missing.includes("repositoryPermission")?d.repositoryPermission:null};
  const attestations=Object.fromEntries(["institutionalDataAuthority","provenanceVerified","privacyPolicyApproved","calendarConfigured"].map(key=>[key,typeof s.readiness?.[key]==="boolean"?s.readiness[key]:null]));
  return {schoolId,mode,coverage:"school_recorded_policy_metadata",observedAt:now,tenantPurpose:s.tenantPurpose==="demo"?"demo":"not_designated_demo",decisions,attestations,filePolicy:projectFilePolicy(schoolId,s,policy),legalComplianceVerified:false,policyChanged:false,deletionExecuted:false};
 });
 if(mode!=="retention")return result;
 let job={state:"unavailable",startedAt:null,finishedAt:null,stale:null};
 try{
  const snap=await db.doc("platform_operations/job_schoolFileRetentionCleanup").get(),d=snap.exists?snap.data():null;
  const started=time(d?.startedAt),finished=time(d?.finishedAt),valid=started!==null&&started<=now&&["running","returned","failed","skipped"].includes(d?.status)&&d.name==="schoolFileRetentionCleanup"&&(d.status==="running"?d.finishedAt==null:finished!==null&&finished>=started&&finished<=now);
  job=!snap.exists?{state:"not_recorded",startedAt:null,finishedAt:null,stale:null}:valid?{state:d.status,startedAt:started,finishedAt:finished,stale:now-started>(2*360+15)*60000}:{state:"invalid",startedAt:null,finishedAt:null,stale:null};
 }catch{/* Keep unavailable distinct from absent. */}
 return {...result,job,cleanupCoverage:"global_scheduler_receipt_only",schoolDeletionVerified:false,legalHoldVerified:false};
}
// Existing policy evidence is an administrative prerequisite, not legal compliance certification.
async function readComplianceReadiness(db,{reviewSchoolId,now}){
 const policy=await readPolicyGovernance(db,{reviewSchoolId,mode:"privacy",now});
 const registry=await institutionRegistry(db,policy.schoolId),d=policy.decisions,p=policy.filePolicy;
 const rows=[
  ...Object.entries(policy.attestations).map(([id,value])=>({id,state:value===true?"attested":value===false?"review_required":"not_recorded"})),
  ...["authorityReference","privacyReference","retentionReference","backupReference","dataSteward","firstAdminAcknowledgement","configurationReview"].map(id=>({id,state:d[id]})),
  {id:"attachmentPolicy",state:p.state},{id:"storageRegistryAgreement",state:p.registryAgreement},
  ...["currentLegalApproval","consentCoverage","legalHold","restorationTest","statutoryReporting"].map(id=>({id,state:"not_verified"}))
 ];
 return {schoolId:policy.schoolId,coverage:"recorded_compliance_prerequisites",observedAt:now,registry,rows,decisionState:d.state,legalComplianceVerified:false,activationChanged:false};
}
const receiptStatuses=["returned","failed","skipped"];
function jobEntry(row,now,allowRunning=false){
 const start=time(row?.startedAt),end=time(row?.finishedAt),status=row?.status;
 if(start===null||start>now)return null;
 if(allowRunning&&status==="running")return row.finishedAt==null?{status,startedAt:start,finishedAt:null,durationMs:null}:null;
 if(!receiptStatuses.includes(status)||end===null||end<start||end>now)return null;
 return {status,startedAt:start,finishedAt:end,durationMs:end-start};
}
async function readJobExecutionReview(db,now){
 const {JOBS}=require("./platform-operations-insights.js");
 const jobs=await Promise.all(Object.entries(JOBS).map(async ([name,minutes])=>{
  const base={name,expectedIntervalMinutes:minutes,state:"not_recorded",latest:null,history:[],historyState:"not_recorded",consecutiveFailures:null,stale:null,prolonged:null};
  let snap;try{snap=await db.doc("platform_operations/job_"+name).get();}catch{return {...base,state:"unavailable"};}
  if(!snap.exists)return base;
  const d=snap.data(),latest=d?.name===name?jobEntry(d,now,true):null;
  if(!latest)return {...base,state:"invalid"};
  const history=[],seen=new Set();let invalid=!Array.isArray(d.history)||d.history.length>10;
  if(Array.isArray(d.history))for(const raw of d.history.slice(0,10)){
   const item=jobEntry(raw,now);
   if(!item||item.startedAt>latest.startedAt||seen.has(item.startedAt)){invalid=true;continue;}
   seen.add(item.startedAt);history.push(item);
  }
  if(latest.status!=="running"&&!history.some(x=>x.startedAt===latest.startedAt&&x.finishedAt===latest.finishedAt&&x.status===latest.status))invalid=true;
  return {...base,state:"recorded",latest,history:history.sort((a,b)=>b.startedAt-a.startedAt),historyState:invalid?"partial":"recorded",consecutiveFailures:Number.isSafeInteger(d.consecutiveFailures)&&d.consecutiveFailures>=0?d.consecutiveFailures:null,stale:now-latest.startedAt>(minutes*2+15)*60000,prolonged:latest.status==="running"&&now-latest.startedAt>10*60000};
 }));
 return {coverage:"registered_job_receipts",observedAt:now,jobs,schedulerConfigurationVerified:false,executionTriggered:false};
}
async function readRolloutGovernance(db,{reviewSchoolId,now}){
 const registry=await institutionRegistry(db,reviewSchoolId);
 const snap=await db.doc("platform_operations/monitoring_policy").get(),monitoring=currentMonitoring(snap);
 return {schoolId:registry.schoolId,coverage:"recorded_monitoring_and_school_rollout",observedAt:now,registry,monitoring,otherFeatureControls:"not_evaluated",runtimeAccessVerified:false,rolloutChanged:false};
}
async function readSupportEscalation(db,now){
 const snap=await db.collection("platform_operations_incidents").orderBy("updatedAt","desc").limit(51).get();
 if(!Array.isArray(snap.docs)||snap.docs.length>51)throw new TenantAccessError("unavailable","Incident sample unavailable.");
 const sample=snap.docs.slice(0,50),counts={open:0,acknowledged:0,investigating:0,resolved:0,unknown:0},cases=[];
 let unverified=0;
 for(const doc of sample){
  const d=doc.data()||{},id=identifier(doc.id),state=Object.hasOwn(counts,d.status)?d.status:"unknown",at=time(d.updatedAt);
  counts[state]++;
  if(!id||id==="."||id===".."||/^__.*__$/.test(id)||at===null||at>now||!(d.schoolId===""||typeof d.schoolId==="string"&&/^[a-z][a-z0-9-]{1,63}$/.test(d.schoolId))){unverified++;continue;}
  if(state==="resolved")continue;
  const severity=["critical","high","medium","low"].includes(d.severity)?d.severity:"unknown";
  cases.push({id,schoolId:d.schoolId,status:state,severity,updatedAt:at,source:["manual","automated"].includes(d.source)?d.source:"unknown"});
 }
 const rank={critical:0,high:1,medium:2,low:3,unknown:4};
 cases.sort((a,b)=>rank[a.severity]-rank[b.severity]||b.updatedAt-a.updatedAt);
 return {coverage:"platform_incident_escalation_sample",observedAt:now,scanned:sample.length,truncated:snap.docs.length>50,unverified,counts,cases,privateSchoolReportsIncluded:false,assignmentAvailable:false,notificationSent:false};
}
module.exports={readPlatformAudit,readPrivilegedAccess,readSecurityEvents,inspectAccount,readContinuityReview,readMonitoringHistory,previewMonitoringRollback,readIntegrationReview,readCapacityReview,readBudgetReview,readInstitutionResources,readResourceTrends,readDeploymentReadiness,readInstitutionOversight,readDirectoryGovernance,readPolicyGovernance,readComplianceReadiness,readJobExecutionReview,readRolloutGovernance,readSupportEscalation};
