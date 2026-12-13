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
module.exports={readPlatformAudit,readPrivilegedAccess,readSecurityEvents,inspectAccount,readFeatureControls,readSchoolRollout,readSchoolIntegrity};
