"use strict";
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
 return {capped:snap.docs.length>LIMIT,identityState,grants:grants.map(g=>{const user=identities.get(g.uid);return {...g,identity:identityState==="unavailable"?"unavailable":!user?(missing.has(g.uid)?"not_found":"unknown"):user.disabled?"disabled":user.emailVerified?"enabled_verified":"enabled_unverified"};}),coverage:"explicit_platform_grants_only"};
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

module.exports={readPlatformAudit,readPrivilegedAccess,readSecurityEvents};
