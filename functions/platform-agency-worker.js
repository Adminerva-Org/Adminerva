"use strict";
// A one-shot read-only preflight capability, never a generic execution API.
// Credentials are scoped to one task and one handoff, stored only as hashes.
const {randomBytes,randomUUID,createHash,timingSafeEqual}=require("node:crypto");
const {platformAuthority,TenantAccessError}=require("./tenant-access.js");
const PAIR_MS=5*60*1000,RUN_MS=60*1000,WORKSPACE_MS=120*1000;
const WORKER_KINDS=["git_preflight","workspace_prepare"];
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SHA=/^[a-f0-9]{40}$/;
const secretHash=secret=>createHash("sha256").update(secret).digest("hex");
function makeCredential(taskId){
 const leaseId=randomUUID(),secret=randomBytes(32).toString("base64url");
 return {leaseId,hash:secretHash(secret),token:taskId+"."+leaseId+"."+secret};
}
function parseCredential(token){
 const parts=typeof token==="string"&&token.length<=150?token.split("."):[];
 if(parts.length!==3||!UUID.test(parts[0])||!UUID.test(parts[1])||!/^[a-zA-Z0-9_-]{43}$/.test(parts[2]))deny("permission-denied","Invalid or expired worker credential.");
 return {taskId:parts[0],leaseId:parts[1],hash:secretHash(parts[2])};
}
function matches(grant,credential){
 return grant?.leaseId===credential.leaseId&&typeof grant?.hash==="string"&&/^[a-f0-9]{64}$/.test(grant.hash)&&timingSafeEqual(Buffer.from(grant.hash,"hex"),Buffer.from(credential.hash,"hex"));
}
function workerState(w,now){
 if(!w)return "none";
 if(w.state==="paired"&&now>=w.expiresAt)return "expired";
 if(w.state==="claimed"&&now>=w.runDeadline)return "expired";
 return w.state;
}
function receipt(input,kind="git_preflight",baseSha=null){
 if(kind==="workspace_prepare"){
   if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!["outcome","baseSha","elapsedMs"].includes(k))||!["prepared","preflight_required","base_mismatch","workspace_failed"].includes(input.outcome)||input.baseSha!==baseSha||!SHA.test(baseSha||"")||!Number.isSafeInteger(input.elapsedMs)||input.elapsedMs<0||input.elapsedMs>90000)deny("invalid-argument","Invalid workspace receipt.");
   return {outcome:input.outcome,baseSha:input.baseSha,elapsedMs:input.elapsedMs};
 }
 const allowed=["outcome","headSha","cachedMainSha","clean","onMain","elapsedMs"];
 if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))deny("invalid-argument","Invalid preflight receipt.");
 const outcomes=["ready","dirty_checkout","wrong_repository","no_cached_main","unsupported_git_config","git_failed"];
 if(!outcomes.includes(input.outcome)||!Number.isInteger(input.elapsedMs)||input.elapsedMs<0||input.elapsedMs>45000)deny("invalid-argument","Invalid preflight outcome.");
 for(const k of ["headSha","cachedMainSha"])if(input[k]!==null&&(typeof input[k]!=="string"||!SHA.test(input[k])))deny("invalid-argument","Invalid commit SHA.");
 for(const k of ["clean","onMain"])if(input[k]!==null&&typeof input[k]!=="boolean")deny("invalid-argument","Invalid checkout observation.");
 if(input.outcome==="ready"&&(!input.headSha||!input.cachedMainSha||input.clean!==true))deny("invalid-argument","Ready requires a clean checkout and cached main SHA.");
 if(input.outcome==="dirty_checkout"&&(!input.headSha||input.clean!==false))deny("invalid-argument","Dirty checkout requires a head SHA and dirty observation.");
 return Object.fromEntries(allowed.map(k=>[k,input[k]]));
}
function writeWorkerRevision({tx,db,ref,task,next,action,actorUid,authoritySource,FieldValue}){
 next.revision=task.revision+1;next.updatedAt=FieldValue.serverTimestamp();
 tx.set(ref,next);
 tx.create(ref.collection("revisions").doc(String(next.revision)),{...next,action,actorUid,recordedAt:FieldValue.serverTimestamp()});
 tx.create(db.collection("platform_audit").doc(),{actorUid,authoritySource,action:"agency_"+action,taskId:ref.id,revision:next.revision,createdAt:FieldValue.serverTimestamp()});
}
function createPlatformAgencyWorker({db,FieldValue,resolveUser,now=Date.now}){
 const tasks=db.collection("platform_agency").doc("headquarters").collection("tasks"),control=db.doc("platform_agency/control");
 return async request=>{
   const input=request.data||{},action=input.action;
   if(!["claim","complete"].includes(action))deny("invalid-argument","Unsupported worker action.");
   const credential=parseCredential(input.credential),ref=tasks.doc(credential.taskId),grantRef=ref.collection("worker_grants").doc("current");
   const initial=(await grantRef.get()).data();
   if(!matches(initial,credential)||now()>=initial.expiresAt)deny("permission-denied","Invalid or expired worker credential.");
   // Recheck the issuing account, never accept an identity asserted by the worker.
   let user;
   try{user=await resolveUser(initial.actorUid);}catch{deny("permission-denied","Worker authorization is no longer available.");}
   if(!user||user.uid!==initial.actorUid||user.disabled||!user.emailVerified)deny("permission-denied","Worker authorization is no longer available.");
   const authority=await platformAuthority({db,request:{auth:{uid:user.uid,token:{email:user.email,email_verified:true}}}});
   if(!authority.platformAdmin)deny("permission-denied","Worker authorization is no longer available.");
   const result=action==="complete"?receipt(input.receipt,initial.kind,initial.baseSha):null;
   return db.runTransaction(async tx=>{
     const [snapshot,grantSnapshot,ctl,admin]=await Promise.all([tx.get(ref),tx.get(grantRef),tx.get(control),tx.get(db.doc("platform_admins/"+authority.uid))]);
     if(authority.authoritySource==="platform_admin_grant"&&(!admin.exists||admin.data().status!=="active"||admin.data().role!=="platform_admin"))deny("permission-denied","Worker authorization is no longer available.");
     const grant=grantSnapshot.data(),task=snapshot.data(),time=now(),w=task?.worker;
     if(!matches(grant,credential)||grant.actorUid!==authority.uid||time>=grant.expiresAt||!snapshot.exists||task.status!=="handed_off"||w?.leaseId!==credential.leaseId||grant.handoffRevision!==task.handoffRevision)deny("permission-denied","Invalid or expired worker credential.");
     // A repeated identical completion may acknowledge a lost response; never write a second receipt.
     if(action==="complete"&&w.state==="completed"&&Object.keys(result).every(k=>w.receipt?.[k]===result[k]))return {state:"completed",revision:task.revision,replayed:true};
     const state=workerState(w,time);
     let next;
     if(action==="claim"){
       if(ctl.data()?.paused===true)deny("failed-precondition","Agency handoffs are paused.");
       const duration=w.kind==="workspace_prepare"?WORKSPACE_MS:RUN_MS;
       if(state!=="paired"||w.expiresAt-time<duration)deny("failed-precondition","Worker grant is already claimed, revoked or too close to expiry.");
       next={...task,worker:{...w,state:"claimed",claimedAt:time,runDeadline:Math.min(w.expiresAt,time+duration)}};
     }else{
       if(state!=="claimed")deny("failed-precondition","No active worker lease. Refresh Headquarters.");
       next={...task,worker:{...w,state:"completed",completedAt:time,receipt:result,provenance:"capability_authenticated_worker_report"},...(w.kind==="git_preflight"?{preflight:{...result,handoffRevision:task.handoffRevision}}:{})};
     }
     writeWorkerRevision({tx,db,ref,task,next,action:"worker_"+action,actorUid:authority.uid,authoritySource:authority.authoritySource,FieldValue});
     return {state:next.worker.state,revision:next.revision,...(action==="claim"?{runDeadline:next.worker.runDeadline,kind:next.worker.kind,...(next.worker.kind==="workspace_prepare"?{baseSha:next.worker.baseSha}:{}),additionalAiBudgetPhp:0}:{})};
   });
 };
}
module.exports={PAIR_MS,RUN_MS,WORKSPACE_MS,WORKER_KINDS,makeCredential,parseCredential,workerState,receipt,writeWorkerRevision,createPlatformAgencyWorker};
