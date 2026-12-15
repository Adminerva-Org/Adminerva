"use strict";
const {activeRoles,checkedSchoolId,TenantAccessError}=require("./tenant-access.js");
const {asPolicy}=require("./platform-operations-model.js");
const {evaluateSchoolOnboardingReadiness}=require("./school-onboarding-readiness.js");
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
 let identities=new Map(),identityState="available";
 try{if(ids.length){const result=await auth.getUsers(ids.map(uid=>({uid})));if(!Array.isArray(result.users))throw Error("Identity unavailable");identities=new Map(result.users.map(u=>[u.uid,u]));}}catch{identityState="unavailable";}
 return {capped:snap.docs.length>LIMIT,identityState,grants:grants.map(g=>{const user=identities.get(g.uid);return {...g,identity:identityState==="unavailable"?"unavailable":!user?"not_found":user.disabled?"disabled":user.emailVerified?"enabled_verified":"enabled_unverified"};}),coverage:"explicit_platform_grants_only"};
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
// Review exact records, not impersonated tokens, effective resource ACLs or live sessions.
async function inspectAccount(db,auth,{targetUid,schoolId,sessionOnly=false}){
 if(!identifier(targetUid)||targetUid==="."||targetUid==="..")throw new TenantAccessError("invalid-argument","Enter an exact account UID.");
 if(!sessionOnly)checkedSchoolId(schoolId);
 const result=await auth.getUsers([{uid:targetUid}]);
 if(!Array.isArray(result.users))throw new TenantAccessError("unavailable","Account lookup unavailable.");
 const user=result.users.find(u=>u.uid===targetUid);
 const identity=!user?"not_found":user.disabled?"disabled":user.emailVerified?"enabled_verified":"enabled_unverified";
 const stamp=value=>{const n=typeof value==="string"?Date.parse(value):NaN;return Number.isFinite(n)&&n>0?n:null;};
 if(sessionOnly)return {uid:targetUid,identity,lastSignInAt:stamp(user?.metadata?.lastSignInTime),tokensValidAfter:stamp(user?.tokensValidAfterTime),coverage:"auth_metadata_only",activeSessions:null};
 const [school,member,grant]=await Promise.all([db.doc("platform_schools/"+schoolId).get(),db.doc("schools/"+schoolId+"/memberships/"+targetUid).get(),db.doc("platform_admins/"+targetUid).get()]);
 if(!school.exists)throw new TenantAccessError("not-found","School is not registered.");
 const s=school.data()||{},m=member.exists?member.data():null,g=grant.exists?grant.data():null;
 const roles=m?.schoolId===schoolId?activeRoles(m):[];
 const schoolState=["active","pilot","draft","suspended","archived"].includes(s.state)?s.state:"unknown";
 const schoolMembership= !m?"not_found":m.schoolId!==schoolId?"scope_mismatch":m.status!=="active"?"inactive":roles.length?"active":"no_recognized_roles";
 const explicitPlatformGrant=g?.role==="platform_admin"&&g.status==="active"?"active":g?"not_active":"not_found";
 const ordinarySchoolAccess=identity==="enabled_verified"&&["active","pilot"].includes(schoolState)&&schoolMembership==="active";
 return {uid:targetUid,schoolId,identity,schoolState,schoolMembership,roles,explicitPlatformGrant,ordinarySchoolAccess,coverage:"membership_and_explicit_grant_only"};
}
async function readFeatureControls(db){
 const policy=asPolicy((await db.doc("platform_operations/monitoring_policy").get()).data());
 return {coverage:"operations_monitoring_policy_only",revision:policy.revision,automatedChecks:policy.automatedChecks,automaticIncidents:policy.automaticIncidents,dailyDigest:policy.dailyDigest};
}
async function readSchoolRollout(db,schoolId){
 checkedSchoolId(schoolId);
 const snap=await db.doc("platform_schools/"+schoolId).get();
 if(!snap.exists)throw new TenantAccessError("not-found","School is not registered.");
 const s=snap.data()||{};
 const flag=v=>typeof v==="boolean"?v:null;
 return {schoolId,coverage:"registry_configuration_only",state:["draft","pilot","active","suspended","archived"].includes(s.state)?s.state:"unknown",productionAuthorized:flag(s.productionAuthorized),compatibilityMode:["v4_only","legacy_allowed"].includes(s.compatibilityMode)?s.compatibilityMode:"unknown",provisioningMode:["standard","legacy_migration"].includes(s.provisioningMode)?s.provisioningMode:"unknown",aiEnabled:flag(s.aiEnabled),storageEnabled:flag(s.storageEnabled)};
}
async function readSchoolIntegrity(db,schoolId){
 checkedSchoolId(schoolId);
 const report=await evaluateSchoolOnboardingReadiness({db,schoolId,includeOptionalConfiguration:false});
 const ids=new Set(["institution","school_admin","people","teacher_access","student_access","academic_catalog","course_offerings","teaching_assignments","student_enrollments"]);
 return {schoolId,coverage:"bounded_setup_relationship_review",progress:report.progress,steps:report.steps.filter(s=>ids.has(s.id)).map(({id,label,status,detail,count})=>({id,label,status,detail,...(Number.isInteger(count)?{count}:{})}))};
}
// Reuse the canonical school directory reconciliation, not a competing identity or placement authority.
// All labels and counts below are projections; no person IDs, account IDs or mutation payloads leave this reader.
const DIRECTORY_FINDINGS=Object.freeze({
 duplicate_auth_person_link:["identity","Account linked to multiple person records","Review canonical identity and account history in People & Access."],
 inactive_person_active_membership:["orphan","Inactive person with active membership","Review membership and person lifecycle in People & Access."],
 inactive_person_active_assignment:["orphan","Inactive person with teaching assignment","Review staff appointment and teaching assignment."],
 inactive_person_active_adviser_assignment:["orphan","Inactive person with adviser assignment","Review adviser appointment."],
 inactive_person_active_enrollment:["enrollment","Inactive person with active enrollment","Review student placement and enrollment history."],
 inactive_person_active_registration:["enrollment","Inactive person with active registration","Review registration lifecycle with the Registrar."],
 student_access_missing:["orphan","Student account membership mismatch","Review verified student login and membership links."],
 membership_person_mismatch:["orphan","Membership person mismatch","Review canonical person and membership links."],
 student_role_person_kind_mismatch:["identity","Student role and person kind conflict","Review identity classification and role assignment."],
 teacher_role_person_kind_mismatch:["identity","Teacher role and person kind conflict","Review identity classification and role assignment."],
 registrar_role_person_kind_mismatch:["identity","Registrar role and person kind conflict","Review identity classification and role assignment."],
 student_teacher_role_conflict:["identity","Student and staff role conflict","Review the assigned school roles."],
 active_membership_without_role:["orphan","Active membership without role","Review role authority; do not grant a role automatically."],
 enrollment_dependency:["enrollment","Enrollment dependency missing or inactive","Review the authoritative student and course offering."],
 assignment_dependency:["orphan","Teaching assignment dependency missing or inactive","Review the teacher membership and offering."],
 adviser_dependency:["orphan","Adviser assignment dependency incomplete","Review the adviser membership and section/year reference."],
 invitation_inactive_person:["orphan","Pending invitation references unavailable person","Review the invitation and canonical person before account linking."],
 registration_dependency:["enrollment","Registration dependency missing or incomplete","Review student identity and registration scope."],
 duplicate_period_registration:["enrollment","Multiple active registrations in a period","Review official placement and movement history; preserve historical records."],
 enrollment_scope_mismatch:["enrollment","Enrollment and offering scope mismatch","Compare official placement with course offering metadata."],
 duplicate_active_class_enrollment:["enrollment","Repeated active class enrollment","Review course relationship and academic evidence before correcting."],
 selective_registration_link:["enrollment","Selective class has official registration ownership","Review selective roster and registration linkage."],
 enrollment_registration_mismatch:["enrollment","Automatic enrollment registration mismatch","Review authoritative registration and linked course."],
 automatic_class_without_registration:["enrollment","Automatic class lacks unique official placement","Review canonical registration; never infer a missing placement."],
 conflicting_compatibility_sections:["enrollment","Compatibility placement spans multiple sections","Review legacy-compatible placement before migration."],
 student_registration_without_classes:["enrollment","Official registration without automatic classes","Review course offering coverage; not necessarily an error."]
});
function projectDirectoryReview(report,schoolId,mode){
 if(report?.schoolId!==schoolId||!Array.isArray(report.issues)||typeof report.truncated!=="boolean")throw new TenantAccessError("failed-precondition","Directory review scope could not be verified.");
 if(!["orphan","identity","enrollment","repair"].includes(mode))throw new TenantAccessError("invalid-argument","Choose a supported directory review.");
 const counts=new Map();let unclassified=0;
 for(const issue of report.issues){
  if(!Object.hasOwn(DIRECTORY_FINDINGS,issue?.type)){unclassified++;continue;}
  counts.set(issue.type,(counts.get(issue.type)||0)+1);
 }
 const findings=Object.entries(DIRECTORY_FINDINGS).filter(([type,[category]])=>(mode==="repair"||category===mode)&&(counts.get(type)||0)>0).map(([type,[category,label,guidance]])=>({type,category,label,observedCount:counts.get(type),guidance}));
 return {schoolId,mode,coverage:"canonical_directory_findings_sample",sampledIssues:report.issues.length,totalDirectoryIssues:Number.isSafeInteger(report.counts?.total)&&report.counts.total>=report.issues.length?report.counts.total:null,truncated:report.truncated,unclassified,findings,repairExecutable:false};
}
async function readDirectoryFindings(db,request,schoolId,mode){
 checkedSchoolId(schoolId);
 const {createPeopleDirectoryService}=require("./people-directory.js");
 const report=await createPeopleDirectoryService({db})({auth:request.auth,data:{schoolId,action:"reconcile_directory"}});
 return projectDirectoryReview(report,schoolId,mode);
}
// Metadata-only recovery readiness. Do not download an export, read grade cells,
// inspect file contents, or use a policy receipt as evidence of a restorable backup.
const recoveryRow=(id,label,state,detail)=>({id,label,state,detail});
function storagePolicyRows(schoolId,school,data){
 const {POLICY_SCHEMA,RETENTION_DAYS,MAX_BYTES}=require("./school-file-policy.js");
 const valid=Boolean(data&&data.schema===POLICY_SCHEMA&&data.schoolId===schoolId&&
   typeof data.enabled==="boolean"&&typeof data.supportAttachmentsEnabled==="boolean"&&
   (!data.supportAttachmentsEnabled||data.enabled)&&RETENTION_DAYS.has(data.retentionDays)&&MAX_BYTES.has(data.maxBytes)&&Number.isSafeInteger(data.revision)&&data.revision>0);
 const configured=valid&&data.enabled&&data.supportAttachmentsEnabled;
 return [
  recoveryRow("file_policy_schema","School file policy",!data?"not_recorded":valid?"reviewed":"attention",!data?"No file-policy record is present.":valid?"Recognized school-bound policy schema and supported retention and size parameters.":"Policy schema, school binding or supported fields require review."),
  recoveryRow("storage_registry","Registry and attachment policy",typeof school.storageEnabled!=="boolean"?"not_recorded":data&&!valid?"attention":school.storageEnabled===Boolean(configured)?"reviewed":"attention",school.storageEnabled===true?"Registry storage flag is enabled; attachment policy must agree.":"Registry storage flag is disabled or not recorded; no runtime access inferred."),
  recoveryRow("retention","Configured support attachment retention",valid?"reviewed":"not_verified",valid?(data.retentionDays===0?"Retain until policy changes.":data.retentionDays+" days for the configured support attachment policy."):"No verified retention setting."),
  recoveryRow("objects","Storage object inventory","not_measured","Object ownership, missing blobs, file sizes and actual deletion/retention outcomes are not inspected.")
 ];
}
function continuityReceiptRows(schoolId,data,now){
 const {EXPORT_SCHEMA,CATEGORY_NAMES}=require("./school-data-export.js");
 const hash=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
 const integrity=data?.categoryIntegrity;
 const valid=Boolean(data&&data.schoolId===schoolId&&data.schema===EXPORT_SCHEMA&&hash(data.bundleSha256)&&
   Number.isSafeInteger(data.revision)&&data.revision>0&&integrity&&CATEGORY_NAMES.every(key=>Number.isSafeInteger(integrity[key]?.count)&&integrity[key].count>=0&&hash(integrity[key]?.sha256)));
 const at=time(data?.preparedAt),fresh=valid&&at!==null&&at<=now&&now-at<=86400000;
 return [
  recoveryRow("receipt_schema","Continuity export receipt",!data?"not_recorded":valid?"reviewed":"attention",!data?"No continuity export receipt is recorded.":valid?"Recognized school-bound receipt and category integrity metadata.":"Receipt schema, scope or category integrity metadata requires review."),
  recoveryRow("receipt_freshness","24-hour cutover receipt window",!valid?"not_verified":fresh?"reviewed":"attention",fresh?"A receipt is recorded within the existing cutover freshness window.":valid?"Receipt is stale, future-dated or has no usable timestamp.":"Receipt freshness cannot be verified."),
  recoveryRow("backup_availability","Protected backup and restore verification","not_measured","A receipt does not verify that the exported artifact is still available, complete, or restorable. No backup files or cloud recovery configuration were queried.")
 ];
}
async function readRecoveryReview(db,request,schoolId,mode,now=Date.now()){
 checkedSchoolId(schoolId);
 if(!["academic","schema","storage","backup"].includes(mode))throw new TenantAccessError("invalid-argument","Choose a supported recovery review.");
 const snap=await db.doc("platform_schools/"+schoolId).get();
 if(!snap.exists)throw new TenantAccessError("not-found","School is not registered.");
 const school=snap.data()||{},prefix="schools/"+schoolId+"/private_config/";
 let rows=[];
 if(mode==="academic"){
  const {createSchoolClassRecordAdminService}=require("./school-class-record-admin.js");
  const report=await createSchoolClassRecordAdminService({db})({auth:request.auth,data:{schoolId,action:"overview"}});
  if(!Array.isArray(report?.records))throw new TenantAccessError("unavailable","Class Record oversight unavailable.");
  const records=report.records;
  const count=(id,label,predicate,detail)=>recoveryRow(id,label,!records.length?"not_recorded":records.some(predicate)?"attention":"reviewed",records.filter(predicate).length+" of "+records.length+" returned class records. "+detail);
  rows=[
   recoveryRow("record_coverage","Class Records returned",records.length?"reviewed":"not_recorded",records.length+" Class Record layouts in the existing bounded oversight view."),
   count("missing_policy","Missing grading policy",r=>r.gradingPolicy?.state==="missing","Review subject and period applicability."),
   count("ambiguous_policy","Ambiguous grading policy",r=>r.gradingPolicy?.state==="ambiguous","Review equally applicable policies."),
   count("layout_revision","Layout changed since finalization",r=>r.finalization?.layoutChangedSinceFinalization===true,"Review the finalized revision; this is not evidence of an incorrect grade."),
   recoveryRow("grade_evidence","Individual grades and evidence","not_measured","Registration history, score calculations, released revision contents and student evidence are not reconciled here.")
  ];
 }else{
  if(mode==="storage"||mode==="schema"){
   const policy=await db.doc(prefix+"file_policy").get();
   const storage=storagePolicyRows(schoolId,school,policy.exists?policy.data():null);
   rows.push(...(mode==="schema"?storage.filter(r=>r.id==="file_policy_schema"):storage));
  }
  if(mode==="backup"||mode==="schema"){
   const receipt=await db.doc(prefix+"continuity_export").get();
   const continuity=continuityReceiptRows(schoolId,receipt.exists?receipt.data():null,now);
   rows.push(...(mode==="schema"?continuity.filter(r=>r.id==="receipt_schema"):continuity));
  }
  if(mode==="schema"){
   const {evaluateCutoverDecisionRecord}=require("./school-cutover-policy.js");
   const decision=await db.doc("platform_schools/"+schoolId+"/private_config/cutover_decisions").get();
   const check=evaluateCutoverDecisionRecord(decision.exists?decision.data():null,{schoolId,firstAdminUid:school.firstAdminUid||null});
   rows.push(recoveryRow("cutover_decisions","Cutover decision record",!decision.exists?"not_recorded":check.ok?"reviewed":"attention",!decision.exists?"No decision record is present.":check.ok?"Recognized schema and required institutional decision fields.":"Required fields or institutional bindings require review."));
   rows.push(recoveryRow("schema_scope","General record schemas","not_measured","Only three known configuration and receipt contracts are reviewed; academic, financial, health and other record schemas are outside this view."));
  }
 }
 return {schoolId,mode,coverage:"bounded_recovery_metadata_review",rows,repairExecutable:false};
}
// Recovery cases reuse existing incident records; no parallel case lifecycle.
async function readRecoveryCases(db,schoolId){
 checkedSchoolId(schoolId);
 if(!(await db.doc("platform_schools/"+schoolId).get()).exists)throw new TenantAccessError("not-found","School is not registered.");
 const snap=await db.collection("platform_operations_incidents").orderBy("updatedAt","desc").limit(51).get();
 if(!Array.isArray(snap.docs))throw new TenantAccessError("unavailable","Incident records unavailable.");
 const docs=snap.docs.slice(0,50),cases=docs.filter(d=>d.data()?.schoolId===schoolId).map(d=>{
  const row=d.data()||{};
  return {id:identifier(d.id),status:["open","acknowledged","investigating","resolved"].includes(row.status)?row.status:"unknown",severity:["critical","high","medium","low"].includes(row.severity)?row.severity:"unknown",revision:Number.isSafeInteger(row.revision)&&row.revision>0?row.revision:null,updatedAt:time(row.updatedAt),source:row.source==="manual"||row.source==="automated"?row.source:"unknown"};
 }).filter(row=>row.id);
 return {schoolId,coverage:"recent_incident_sample",scanned:docs.length,truncated:snap.docs.length>50,cases};
}
// Platform support is restricted to the canonical platform incident collection.
async function readPlatformSupport(db,mode){
 const snap=await db.collection("platform_operations_incidents").orderBy("updatedAt","desc").limit(51).get();
 if(!Array.isArray(snap.docs))throw new TenantAccessError("unavailable","Incident records unavailable.");
 const sample=snap.docs.slice(0,50),cases=[];
 for(const d of sample){
  const x=d.data()||{},id=identifier(d.id);
  if(!id)continue;
  const schoolId=x.schoolId===""?"":typeof x.schoolId==="string"&&/^[a-z][a-z0-9-]{1,63}$/.test(x.schoolId)?x.schoolId:null;
  cases.push({id,schoolId,status:["open","acknowledged","investigating","resolved"].includes(x.status)?x.status:"unknown",severity:["critical","high","medium","low"].includes(x.severity)?x.severity:"unknown",updatedAt:time(x.updatedAt),source:["manual","automated"].includes(x.source)?x.source:"unknown"});
 }
 const count=(key,values)=>Object.fromEntries(values.map(value=>[value,cases.filter(c=>c[key]===value).length]));
 return {mode,coverage:"platform_incident_support_sample",scanned:sample.length,projected:cases.length,truncated:snap.docs.length>50,statusCounts:count("status",["open","acknowledged","investigating","resolved","unknown"]),severityCounts:count("severity",["critical","high","medium","low","unknown"]),cases:mode==="support-queue"?cases.filter(c=>c.status!=="resolved"):[],schoolReportsIncluded:false,assignmentAvailable:false};
}
const monitoringFlags=["automatedChecks","automaticIncidents","dailyDigest"];
function monitoringSnapshot(row){
 if(!row||!Number.isSafeInteger(row.revision)||row.revision<1||monitoringFlags.some(k=>typeof row[k]!=="boolean")||(!row.automatedChecks&&(row.automaticIncidents||row.dailyDigest)))return null;
 return {revision:row.revision,...Object.fromEntries(monitoringFlags.map(k=>[k,row[k]]))};
}
async function readMonitoringHistory(db){
 const current=await readFeatureControls(db);
 const snap=await db.collection("platform_operations_audit").orderBy("createdAt","desc").limit(101).get();
 if(!Array.isArray(snap.docs))throw new TenantAccessError("unavailable","Configuration audit unavailable.");
 const sample=snap.docs.slice(0,100),records=[];
 for(const doc of sample){
  const row=doc.data()||{};
  if(row.action!=="monitoring_policy_changed")continue;
  const flags=monitoringSnapshot(row),id=identifier(doc.id);
  records.push({id,at:time(row.createdAt),revision:Number.isSafeInteger(row.revision)?row.revision:null,flags,previewAvailable:Boolean(id&&flags&&flags.revision<current.revision)});
 }
 return {coverage:"monitoring_audit_sample",current,records,scanned:sample.length,truncated:snap.docs.length>100};
}
async function previewMonitoringRollback(db,{auditId,expectedRevision}){
 if(!identifier(auditId)||auditId==="."||auditId===".."||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)
  throw new TenantAccessError("invalid-argument","Select a historical monitoring revision and current revision.");
 const [doc,current]=await Promise.all([db.doc("platform_operations_audit/"+auditId).get(),readFeatureControls(db)]);
 if(current.revision!==expectedRevision)throw new TenantAccessError("failed-precondition","Monitoring configuration changed. Reload history.");
 const row=doc.exists?doc.data():null,previous=row?.action==="monitoring_policy_changed"?monitoringSnapshot(row):null;
 if(!previous||previous.revision>=current.revision)throw new TenantAccessError("failed-precondition","Selected audit record is not a valid earlier monitoring configuration.");
 return {coverage:"monitoring_rollback_preview",auditId,currentRevision:current.revision,historicalRevision:previous.revision,changes:monitoringFlags.map(key=>({key,current:current[key],proposed:previous[key],changed:current[key]!==previous[key]})),enablesMonitoring:monitoringFlags.some(key=>!current[key]&&previous[key]),executable:false};
}
async function readMigrationReview(db,schoolId,now=Date.now()){
 checkedSchoolId(schoolId);
 const school=await db.doc("platform_schools/"+schoolId).get();
 if(!school.exists)throw new TenantAccessError("not-found","School is not registered.");
 const data=school.data()||{},mode=data.provisioningMode|| (data.compatibilityMode==="v4_only"?"standard":"legacy_migration");
 const rows=[recoveryRow("provisioning","Provisioning mode",["standard","legacy_migration"].includes(mode)?"reviewed":"attention",["standard","legacy_migration"].includes(mode)?mode:"Unrecognized provisioning mode."),
 recoveryRow("compatibility","Compatibility mode",["legacy_allowed","v4_only"].includes(data.compatibilityMode)?"reviewed":"not_verified",["legacy_allowed","v4_only"].includes(data.compatibilityMode)?data.compatibilityMode:"No recognized compatibility mode recorded.")];
 if(mode==="legacy_migration"){
  const receipt=await db.doc("schools/"+schoolId+"/private_config/continuity_export").get();
  rows.push(...continuityReceiptRows(schoolId,receipt.exists?receipt.data():null,now));
  const {evaluateCutoverDecisionRecord}=require("./school-cutover-policy.js");
  const decision=await db.doc("platform_schools/"+schoolId+"/private_config/cutover_decisions").get();
  const check=evaluateCutoverDecisionRecord(decision.exists?decision.data():null,{schoolId,firstAdminUid:data.firstAdminUid||null});
  rows.push(recoveryRow("decisions","Institutional cutover decision record",check.ok?"reviewed":"attention",check.ok?"Required institutional decision metadata recorded.":"Decision record or bindings require review."));
  for(const [key,label] of [["continuityBackupCaptured","Backup captured"],["migrationReconciled","Migration reconciled"],["rollbackReviewed","Rollback reviewed"],["v4RoutesValidated","V4 routes validated"]]){
   const recorded=data.cutoverAttestations?.[key]===true;
   rows.push(recoveryRow(key,label,recorded?"reviewed":"not_recorded",recorded?"Historical cutover attestation recorded; independent evidence not checked.":"No affirmative cutover attestation recorded."));
  }
 }else rows.push(recoveryRow("legacy_scope","Legacy cutover",mode==="standard"?"not_applicable":"not_verified",mode==="standard"?"Standard provisioning does not require legacy migration attestations.":"Verify provisioning before reviewing a legacy cutover."));
 rows.push(recoveryRow("migration_evidence","Source/destination migration evidence","not_measured","Migration ledger, artifact availability, pilot-specific package requirements, and live cutover readiness are not validated here. Use the existing institution cutover workflow."));
 return {schoolId,mode:"migration",coverage:"bounded_recovery_metadata_review",rows,repairExecutable:false};
}
// Fixed canonical operational readers; never accept provider endpoints or job names from clients.
async function readDeploymentEvidence(fetcher,now,mode){
 const {observeDeployments,inspectDeploymentSteps}=require("./platform-operations-deployments.js");
 const observation=await observeDeployments({fetcher,at:now});
 const runs=observation.runs.filter(row=>["frontend","backend"].includes(row.kind));
 const latest=Object.fromEntries(["frontend","backend"].map(kind=>[kind,runs.find(row=>row.kind===kind)||null]));
 const relationship=latest.frontend&&latest.backend?(latest.frontend.sha===latest.backend.sha?"matching_workflow_sha":"different_workflow_sha"):"insufficient_evidence";
 const base={mode,coverage:"successful_main_workflow_sample",state:observation.state,observedAt:observation.observedAt,runs:mode==="deployments"?runs:[],latest,relationship,installedVersionVerified:false,releaseCertified:false};
 if(mode==="deployment-verification"){
  const checks=await Promise.all(["frontend","backend"].map(async kind=>latest[kind]?inspectDeploymentSteps({fetcher,run:latest[kind]}):{kind,runId:null,sha:null,state:"not_observed",steps:[],runtimeVerified:false}));
  return {...base,deploymentSteps:checks};
 }
 return base;
}
// Prior successful workflow source is a review candidate, never a rollback authorization.
async function readRollbackReadiness(fetcher,now){
 const {observeDeployments,inspectDeploymentSteps}=require("./platform-operations-deployments.js");
 const observation=await observeDeployments({fetcher,at:now});
 const components=await Promise.all(["frontend","backend"].map(async kind=>{
  const runs=observation.runs.filter(r=>r.kind===kind),current=runs[0]||null,prior=runs.find(r=>current&&r.sha!==current.sha&&r.completedAt<current.completedAt)||null;
  const evidence=prior?await inspectDeploymentSteps({fetcher,run:prior}):null;
  return {kind,current,prior,evidence};
 }));
 return {coverage:"prior_distinct_workflow_candidates",sourceState:observation.state,observedAt:now,components,rollbackExecutable:false,recoveryVerified:false};
}
async function readReleaseImpact(fetcher,readTrends,now){
 const {observeDeployments,correlateDeployments}=require("./platform-operations-deployments.js");
 const [deployment,trendResult]=await Promise.all([observeDeployments({fetcher,at:now}),Promise.resolve().then(readTrends).catch(()=>null)]);
 const t=trendResult,hour=3600000,fields=["serverReturned","serverFailures","serverWarnings","clientObserved","clientFailures"];
 const valid=t?.scope==="bounded_global_diagnostic_trends"&&t.windowHours===24&&t.bucketHours===1&&typeof t.truncated==="boolean"&&Number.isSafeInteger(t.windowEndAt)&&Math.abs(t.windowEndAt-now)<=60000&&t.windowStartAt===t.windowEndAt-24*hour&&(!t.truncated||Number.isSafeInteger(t.oldestSampleAt)&&t.oldestSampleAt>=t.windowStartAt&&t.oldestSampleAt<=t.windowEndAt)&&Array.isArray(t.series)&&t.series.length===24&&t.series.every((b,i)=>b?.at===t.windowStartAt+i*hour&&fields.every(k=>Number.isSafeInteger(b[k])&&b[k]>=0&&b[k]<=800)&&b.clientFailures<=b.clientObserved);
 const rows=valid?correlateDeployments(deployment,t):[];
 return {coverage:"bounded_release_diagnostic_correlation",sourceState:deployment.state,diagnosticsState:valid?"available":"unavailable_or_invalid",windowHours:24,truncated:valid?t.truncated:null,observedAt:now,rows,causalityVerified:false,rollbackExecutable:false};
}
async function readMaintenanceReadiness(db){
 const monitoring=await readFeatureControls(db);
 return {coverage:"maintenance_prerequisite_review",monitoring,maintenanceConfigured:false,activationExecutable:false,activeWorkVerified:false,requirements:[
  {id:"assessment",label:"Active assessments and exam sessions",state:"not_verified",detail:"Preserve in-progress attempts, submission receipts and accommodation windows."},
  {id:"studio",label:"Unsaved Studio and classroom work",state:"not_verified",detail:"Require durable save or recovery before interruptions."},
  {id:"grades",label:"Grade submission and evidence",state:"not_verified",detail:"Preserve locks, revisions and authoritative grade records."},
  {id:"finance",label:"Financial transactions and receipts",state:"not_verified",detail:"Protect in-flight transactions and reconciliation."},
  {id:"scope",label:"Maintenance scope and communications",state:"not_verified",detail:"Require approved school/service scope, notice, access exceptions and expiry."},
  {id:"recovery",label:"Recovery and resume",state:"not_verified",detail:"Require tested recovery, authorization, and audit evidence."}
 ]};
}
async function readScheduledJobReview(db,now){
 const {readJobs}=require("./platform-operations-insights.js");
 const jobs=await readJobs(db,now);
 const validTime=v=>Number.isFinite(v)&&v>0&&v<=now?v:null;
 const duration=v=>Number.isFinite(v)&&v>=0?v:null;
 const status=v=>["running","returned","failed","skipped","unavailable","not_observed"].includes(v)?v:"not_observed";
 return {coverage:"registered_job_receipts",observedAt:now,jobs:jobs.map(row=>{
  const startedAt=validTime(row.startedAt),state=startedAt===null&&row.status!=="unavailable"?"not_observed":status(row.status);
  return {name:row.name,expectedIntervalMinutes:row.expectedIntervalMinutes,status:state,startedAt,finishedAt:validTime(row.finishedAt),durationMs:duration(row.durationMs),consecutiveFailures:startedAt===null?null:Number.isSafeInteger(row.consecutiveFailures)&&row.consecutiveFailures>=0?row.consecutiveFailures:null,stale:startedAt===null?null:row.stale===true,prolonged:startedAt===null?null:row.prolonged===true,history:(row.history||[]).filter(x=>validTime(x?.startedAt)&&validTime(x?.finishedAt)&&x.finishedAt>=x.startedAt&&["returned","failed","skipped"].includes(x.status)).slice(0,10).map(x=>({startedAt:x.startedAt,finishedAt:x.finishedAt,status:x.status,durationMs:duration(x.durationMs)}))};
 }),schedulerConfigurationVerified:false};
}
const DEPENDENCY_CONTEXT=Object.freeze({
 firestore:"School data, operational records and server-side authorization reads",
 firebase_auth:"Verified account identity and sign-in authority",
 github_status:"GitHub public service signal; repository and OAuth integrations are separate",
 google_cloud_status:"Broad provider signal; individual Cloud Run, Gemini and Firebase workloads are separate",
 cloudflare_status:"Broad edge-provider signal; individual deployed services and routes are separate",
 judge0_execution:"Synthetic Java execution path; not individual student execution",
 fcm_delivery:"Push delivery path; device receipt not measured",
 cloud_billing:"Billing and quota reporting; provider export configuration is separate"
});
async function readDependencyReview(db,now){
 const {SERVICE_CATALOG}=require("./platform-operations-model.js");
 let probe=null,sourceState="not_recorded";
 try{const doc=await db.doc("platform_operations/latest_probe").get();if(doc.exists){probe=doc.data();sourceState="available";}}
 catch{sourceState="unavailable";}
 const at=time(probe?.at),valid=at!==null&&at<=now&&Array.isArray(probe?.services);
 if(sourceState==="available"&&!valid)sourceState="invalid_receipt";
 const services=SERVICE_CATALOG.map(service=>{
  const recorded=valid?probe.services.filter(row=>row?.id===service.id):[],row=recorded.length===1?recorded[0]:null;
  const state=["healthy","degraded","unavailable","not_monitored"].includes(row?.state)?row.state:"not_observed";
  return {id:service.id,label:service.label,context:DEPENDENCY_CONTEXT[service.id]||"Registered service",category:service.category,state,latencyMs:Number.isFinite(row?.latencyMs)&&row.latencyMs>=0?row.latencyMs:null};
 });
 return {coverage:"registered_service_probe_receipt",sourceState,probeAt:valid?at:null,olderThanHour:valid?now-at>3600000:null,services,liveTopologyVerified:false};
}
// Resource/cost review is an explicit projection of the existing project-scoped readers.
async function readResourceReview(cloudMetrics,mode,now){
 const {CATALOG}=require("./platform-cloud-metrics.js");
 const result=await cloudMetrics(24);
 const states=["available","partial","no_data","permission_denied","unavailable","incomplete","not_configured"];
 const sourceState=states.includes(result?.state)?result.state:"unavailable";
 const validScope=result?.scope==="configured_project_only",end=time(result?.windowEndAt);
 const validWindow=validScope&&end!==null&&end<=now&&result.windowStartAt===end-86400000;
 const metrics=CATALOG.filter(([id])=>mode!=="capacity"||["cpu","memory","requests","storage"].includes(id)).map(([id,label,,,unit,statistic="sum"])=>{
  const matches=validWindow&&Array.isArray(result.metrics)?result.metrics.filter(m=>m?.id===id):[];
  const row=matches.length===1?matches[0]:null;
  const state=row&&states.includes(row.state)?row.state:"not_observed";
  const value=row?.summaryValue??row?.total;
  const observed=["available","partial"].includes(state)&&Number.isFinite(value)&&value>=0&&row.unit===unit&&row.statistic===statistic;
  return {id,label,unit,statistic,state:observed?state:state==="available"||state==="partial"?"not_observed":state,value:observed?value:null,summaryAt:observed?time(row.summaryAt):null,observedIntervals:observed&&Array.isArray(row.points)?row.points.filter(p=>Number.isFinite(p?.value)&&p.value>=0).length:null,expectedIntervals:observed&&Array.isArray(row.points)?row.points.length:null};
 });
 return {coverage:"project_resource_observations",mode,sourceState:validWindow?sourceState:sourceState==="available"||sourceState==="partial"?"unavailable":sourceState,windowEndAt:validWindow?end:null,metrics,tenantAllocationVerified:false,capacityLimitVerified:false};
}
// Compare two equal, completed UTC weeks from the fixed daily project reader.
// A repeat-week scenario is an arithmetic baseline, not a predictive model or quota.
async function readResourceTrends(cloudMetrics,now){
 const {CATALOG}=require("./platform-cloud-metrics.js");
 const day=86400000,base={coverage:"project_weekly_resource_trends",windowEndAt:null,sourceState:"unavailable",stale:null,metrics:[],scenarioDays:7,tenantAllocationVerified:false,capacityLimitVerified:false};
 const result=await cloudMetrics(720);
 const states=["available","partial","no_data","permission_denied","unavailable","incomplete","not_configured"];
 const sourceState=states.includes(result?.state)?result.state:"unavailable";
 if(!["available","partial"].includes(sourceState))return {...base,sourceState};
 const end=result.windowEndAt;
 if(result.scope!=="configured_project_only"||!Number.isSafeInteger(end)||end<30*day||end>now||end%day!==0||result.windowStartAt!==end-30*day||result.bucketSeconds!==86400||!Array.isArray(result.metrics))return {...base,sourceState:"incomplete"};
 const stale=now-end>2*day;
 const metrics=CATALOG.map(([id,label,,,unit,statistic="sum"])=>{
  const matches=result.metrics.filter(r=>r?.id===id),row=matches.length===1?matches[0]:null;
  const empty={id,label,unit,statistic,state:"not_observed",previous:null,recent:null,previousDays:0,recentDays:0,changePercent:null,repeatWeekScenario:null};
  if(!row||row.unit!==unit||row.statistic!==statistic)return empty;
  if(!["available","partial"].includes(row.state))return {...empty,state:states.includes(row.state)?row.state:"not_observed"};
  if(!Array.isArray(row.points)||row.points.length!==30||!row.points.every((p,i)=>p?.at===end-(29-i)*day&&(p.value===null||Number.isFinite(p.value)&&p.value>=0)))return {...empty,state:"incomplete"};
  const summarize=points=>{
   const values=points.filter(p=>p.value!==null).map(p=>p.value);
   if(values.length!==7)return {days:values.length,value:null};
   const value=statistic==="sum"?values.reduce((a,b)=>a+b,0):statistic==="peak_p95"?Math.max(...values):values.at(-1);
   return {days:7,value:Number.isFinite(value)?value:null};
  };
  const previous=summarize(row.points.slice(-14,-7)),recent=summarize(row.points.slice(-7));
  const change=previous.value>0&&recent.value!==null?(recent.value-previous.value)/previous.value*100:null;
  return {...empty,state:previous.value!==null&&recent.value!==null?"available":previous.days||recent.days?"partial":"no_data",previous:previous.value,recent:recent.value,previousDays:previous.days,recentDays:recent.days,changePercent:Number.isFinite(change)?change:null,repeatWeekScenario:!stale&&statistic==="sum"?recent.value:null};
 });
 return {...base,sourceState:metrics.every(r=>r.state==="available")?"available":"partial",windowEndAt:end,stale,metrics};
}
async function readBudgetReview(db,billingMetrics,now){
 const policy=asPolicy((await db.doc("platform_operations/monitoring_policy").get()).data());
 const today=new Date(now).toISOString().slice(0,10),monthStart=today.slice(0,7)+"-01",days=Math.round((Date.parse(today)-Date.parse(monthStart))/86400000);
 const base={coverage:"project_month_to_date_reported_cost",budgetPHP:policy.monthlyBudgetPHP,policyRevision:policy.revision,monthStart,endExclusive:today,expectedDays:days,reportedDays:0,totals:[],comparison:"not_comparable",finalInvoiceVerified:false};
 if(days===0)return {...base,state:"no_completed_days"};
 const result=await billingMetrics(720);
 if(result?.state!=="reported")return {...base,state:["not_configured","no_data","permission_denied","incomplete","unavailable"].includes(result?.state)?result.state:"unavailable"};
 if(result.scope!=="configured_project_usage_cost"||result.endExclusive!==today||typeof result.start!=="string"||result.start>monthStart||!Array.isArray(result.series))return {...base,state:"incomplete"};
 const seen=new Set(),byCurrency=new Map();
 for(const row of result.series){
  if(typeof row?.day!=="string"||row.day<monthStart||row.day>=today)continue;
  const key=row.day+" "+row.currency;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(row.day)||!Number.isFinite(Date.parse(row.day))||new Date(Date.parse(row.day)).toISOString().slice(0,10)!==row.day||!(/^[A-Z]{3}$/).test(row.currency)||!Number.isFinite(row.gross)||!Number.isFinite(row.credits)||seen.has(key))return {...base,state:"incomplete"};
  seen.add(key);const item=byCurrency.get(row.currency)||{currency:row.currency,gross:0,credits:0,net:0,days:0};
  item.gross+=row.gross;item.credits+=row.credits;item.net+=row.gross+row.credits;item.days++;byCurrency.set(row.currency,item);
 }
 const totals=[...byCurrency.values()];
 if(!totals.length)return {...base,state:"no_data"};
 const php=byCurrency.get("PHP"),comparable=totals.length===1&&php?.days===days&&policy.monthlyBudgetPHP!==null;
 return {...base,state:totals.every(r=>r.days===days)?"reported":"partial",totals,reportedDays:php?.days??0,comparison:comparable?(php.net>=policy.monthlyBudgetPHP?"reported_at_or_above_budget":"reported_below_budget"):"not_comparable",reportedBudgetPercent:comparable?php.net/policy.monthlyBudgetPHP*100:null};
}
// Institution usage is limited to an existing bounded, school-owned manifest.
// This is logical registered payload size, never object inventory or billable bytes.
// Administrative overview reuses setup, registry and incident evidence, not a second readiness authority.
async function readInstitutionOverview(db,schoolId,mode,comparisonSchoolId){
 checkedSchoolId(schoolId);
 if(!["readiness","school-health","module-config","school-comparison"].includes(mode))throw new TenantAccessError("invalid-argument","Choose a supported institution overview.");
 if(mode==="school-comparison"){
  checkedSchoolId(comparisonSchoolId);
  if(schoolId===comparisonSchoolId)throw new TenantAccessError("invalid-argument","Choose two different schools.");
 }
 const overview=async id=>{
  const registry=await readSchoolRollout(db,id);
  let setup;
  try{
   const report=await readSchoolIntegrity(db,id);
   if(report.schoolId!==id)throw new TenantAccessError("failed-precondition","Institution setup scope requires review.");
   setup={state:"recorded",progress:report.progress,steps:report.steps};
  }catch(e){
   if(e?.code!=="resource-exhausted")throw e;
   setup={state:"bounded_review_exceeded",progress:null,steps:[]};
  }
  return {schoolId:id,registry,setup};
 };
 const base={schoolId,mode,coverage:"institution_registry_and_bounded_setup",activationChanged:false,operationalHealthVerified:false};
 if(mode==="module-config"){
  const registry=await readSchoolRollout(db,schoolId);
  const doc=await db.doc("schools/"+schoolId+"/private_config/file_policy").get(),p=doc.exists?doc.data():null;
  const rows=storagePolicyRows(schoolId,registry,p),valid=rows.find(r=>r.id==="file_policy_schema").state==="reviewed";
  return {...base,coverage:"institution_recorded_configuration",registry,attachmentPolicy:{state:rows.find(r=>r.id==="file_policy_schema").state,registryAgreement:rows.find(r=>r.id==="storage_registry").state,enabled:valid?p.enabled:null,supportAttachmentsEnabled:valid?p.supportAttachmentsEnabled:null},otherModulesState:"not_evaluated"};
 }
 if(mode==="school-comparison"){
  const schools=await Promise.all([overview(schoolId),overview(comparisonSchoolId)]);
  return {...base,comparisonSchoolId,schools,rankingAvailable:false};
 }
 const institution=await overview(schoolId);
 if(mode==="readiness")return {...base,institution};
 const cases=await readRecoveryCases(db,schoolId);
 const counts={open:0,investigating:0,acknowledged:0,resolved:0,unknown:0};
 for(const row of cases.cases)counts[Object.hasOwn(counts,row.status)?row.status:"unknown"]++;
 return {...base,institution,incidentSample:{counts,scanned:cases.scanned,truncated:cases.truncated,scope:"recent_global_sample_filtered_to_school"}};
}
async function readInstitutionResources(db,schoolId,mode){
 checkedSchoolId(schoolId);
 const {manageSchoolDisplayMedia,MAX_ASSETS,MAX_BYTES:MEDIA_BYTES}=require("./school-display-media.js");
 return db.runTransaction(async tx=>{
  const school=await tx.get(db.doc("platform_schools/"+schoolId));
  if(!school.exists)throw new TenantAccessError("not-found","School is not registered.");
  const s=school.data()||{};
  const policySnap=await tx.get(db.doc("schools/"+schoolId+"/private_config/file_policy"));
  const policy=policySnap.exists?policySnap.data():null;
  const rows=storagePolicyRows(schoolId,s,policy);
  const policyState=rows.find(r=>r.id==="file_policy_schema").state;
  const filePolicy={state:policyState,registryAgreement:rows.find(r=>r.id==="storage_registry").state,
   enabled:policyState==="reviewed"?policy.enabled:null,supportAttachmentsEnabled:policyState==="reviewed"?policy.supportAttachmentsEnabled:null,
   maxBytes:policyState==="reviewed"?policy.maxBytes:null,retentionDays:policyState==="reviewed"?policy.retentionDays:null,revision:policyState==="reviewed"?policy.revision:null};
  let media={state:"not_recorded",revision:null,registeredAssets:null,registeredBytes:null,retiredAssets:null,reviewedAssets:null,draftAssets:null,assetLimit:MAX_ASSETS,perAssetBytes:MEDIA_BYTES};
  try{
   const manifest=await manageSchoolDisplayMedia({db,tx,schoolId,input:{action:"display_media_list"}});
   if(manifest.schoolId!==schoolId||manifest.limit!==MAX_ASSETS)throw new TenantAccessError("failed-precondition","Media scope requires review.");
   if(manifest.revision>0){
    const assets=manifest.assets;
    media={...media,state:"recorded",revision:manifest.revision,registeredAssets:assets.length,registeredBytes:assets.reduce((n,a)=>n+a.byteLength,0),
     retiredAssets:assets.filter(a=>a.status==="retired").length,reviewedAssets:assets.filter(a=>a.status==="reviewed").length,draftAssets:assets.filter(a=>a.status==="draft").length};
   }
  }catch(error){if(error?.code!=="failed-precondition")throw error;media={...media,state:"invalid"};}
  const warnings=[];
  if(media.state==="recorded"&&media.registeredAssets>=Math.ceil(MAX_ASSETS*0.8))warnings.push({id:"media_capacity",level:media.registeredAssets>=MAX_ASSETS?"limit_reached":"advisory",observed:media.registeredAssets,limit:MAX_ASSETS});
  if(media.state==="invalid")warnings.push({id:"media_registry",level:"review_required"});
  if(filePolicy.state==="attention"||filePolicy.registryAgreement==="attention")warnings.push({id:"file_policy",level:"review_required"});
  return {schoolId,mode,coverage:"school_registered_media_and_file_policy",schoolState:["draft","pilot","active","suspended","archived"].includes(s.state)?s.state:"unknown",media,filePolicy,warnings,advisoryThresholdPercent:80,providerUsageVerified:false,costAttributionVerified:false,enforcementChanged:false};
 });
}
async function readUsageLimitReview(db,now){
 const {PER_ACCOUNT_DAILY_LIMIT}=require("./platform-account-diagnostics.js");
 const {MAX_BYTES,RETENTION_DAYS}=require("./school-file-policy.js");
 const snap=await db.doc("platform_operations/latest_monitoring").get(),data=snap.exists?snap.data():null;
 const quota=data?.insights?.collection?.quotaCoverage,at=time(data?.finishedAt);
 const fields=["accountsSampled","accountsWithCounters","observedAccounts","totalCapReached","normalCapReached"];
 const valid=data?.status==="returned"&&at!==null&&at<=now&&quota&&typeof quota.day==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(quota.day)&&fields.every(k=>Number.isSafeInteger(quota[k])&&quota[k]>=0)&&quota.accountsSampled<=50&&quota.accountsWithCounters<=quota.accountsSampled&&quota.accountsSampled<=quota.observedAccounts&&quota.totalCapReached<=quota.accountsWithCounters&&quota.normalCapReached<=quota.accountsWithCounters;
 return {coverage:"known_application_limits_and_recorded_quota_sample",diagnosticDailyLimit:PER_ACCOUNT_DAILY_LIMIT,attachmentSizeOptionsBytes:[...MAX_BYTES].sort((a,b)=>a-b),attachmentRetentionOptionsDays:[...RETENTION_DAYS].sort((a,b)=>a-b),quotaSample:valid?{day:quota.day,observedAt:at,...Object.fromEntries(fields.map(k=>[k,quota[k]])),olderThanHour:now-at>3600000,currentUtcDay:quota.day===new Date(now).toISOString().slice(0,10)}:null,providerQuotasVerified:false,schoolEntitlementsVerified:false};
}
module.exports={readPlatformAudit,readPrivilegedAccess,readSecurityEvents,inspectAccount,readFeatureControls,readSchoolRollout,readSchoolIntegrity,projectDirectoryReview,readDirectoryFindings,readRecoveryReview,storagePolicyRows,continuityReceiptRows,readRecoveryCases,readMonitoringHistory,previewMonitoringRollback,readMigrationReview,readDeploymentEvidence,readScheduledJobReview,readDependencyReview,readResourceReview,readResourceTrends,readBudgetReview,readUsageLimitReview,readInstitutionResources,readInstitutionOverview,readRollbackReadiness,readReleaseImpact,readMaintenanceReadiness,readPlatformSupport};
