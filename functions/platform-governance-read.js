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
module.exports={readPlatformAudit,readPrivilegedAccess,readSecurityEvents,inspectAccount,readFeatureControls,readSchoolRollout,readSchoolIntegrity,projectDirectoryReview,readDirectoryFindings};
