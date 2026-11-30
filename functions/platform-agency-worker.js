"use strict";
// A one-shot read-only preflight capability, never a generic execution API.
// Credentials are scoped to one task and one handoff, stored only as hashes.
const {randomBytes,randomUUID,createHash,timingSafeEqual}=require("node:crypto");
const {platformAuthority,TenantAccessError}=require("./tenant-access.js");
const PAIR_MS=5*60*1000,RUN_MS=60*1000,WORKSPACE_MS=120*1000;
const REVIEW_MS=180000,REVIEW_MODEL="gpt-6.2-sol";
const REVIEW_PHASES=["request_initiated","response_open","output_received"];
const RUNNER_MS=8*60*60*1000,RUNNER_FRESH_MS=120000,VM_ENROLL_MS=30*24*60*60*1000;
const vmMatches=(row,credential,time)=>row?.enrollmentId===credential.taskId&&matches(row,credential)&&row.revoked!==true&&time<row.expiresAt;
function vmView(row,time,uid,runner){if(!row||row.actorUid!==uid)return null;const active=runner?.enrollmentId===row.enrollmentId&&runner.actorUid===uid&&runner.stopped!==true&&time<runner.expiresAt,lastSeen=active?runner.lastSeen:row.lastSeen;return {enrolled:row.revoked!==true&&time<row.expiresAt,online:row.revoked!==true&&time<row.expiresAt&&Number.isFinite(lastSeen)&&time-lastSeen<RUNNER_FRESH_MS,expiresAt:row.expiresAt,lastSeen:lastSeen||null};}
const runnerMatches=(row,credential,time)=>row?.sessionId===credential.taskId&&matches(row,credential)&&row.stopped!==true&&time<row.expiresAt;
const runnerConnected=(row,time)=>row?.stopped!==true&&time<row?.expiresAt&&typeof row.lastSeen==="number"&&time-row.lastSeen<RUNNER_FRESH_MS;
function runnerView(row,time,uid){return !row||row.actorUid!==uid?null:{connected:runnerConnected(row,time),expiresAt:row.expiresAt,stopped:row.stopped===true,lastSeen:row.lastSeen||null,taskId:row.taskId||null,runtimeKind:row.runtimeKind||"local",pendingTaskIds:(row.pending||[]).map(entry=>entry.id),waveObjectiveId:row.waveObjectiveId||null,waveOutcome:row.waveOutcome||null};}
const WORKER_KINDS=["git_preflight","workspace_prepare","plan_review"];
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
function reviewNeedsStop(w){return w?.kind==="plan_review"&&!!w.reviewStartedAt&&!w.externalStopConfirmedAt&&w.receipt?.outcome!=="completed";}
function reviewPrompt(value){
 if(typeof value!=="string"||!value.trim()||value.length>12000||/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value))deny("invalid-argument","Provide a sanitized review prompt (up to 12000 characters).");
 return value.trim();
}
const promptHash=value=>createHash("sha256").update(value,"utf8").digest("hex");
function receipt(input,kind="git_preflight",baseSha=null){
 if(kind==="plan_review"){
   const fields=["outcome","promptHash","model","responseId","summary","inputTokens","outputTokens","totalTokens","elapsedMs"];
   if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==fields.length||Object.keys(input).some(k=>!fields.includes(k))||!["completed","declined","quota_or_rate_limit","authorization","billing_blocked","provider_unavailable","provider_failed","unsupported_capability","cancelled","timeout","connection_or_protocol_failure","model_unavailable","output_limit","invalid_stream","incomplete","unexpected_tool","stream_limit","start_not_confirmed"].includes(input.outcome)||input.promptHash!==baseSha||! /^[a-f0-9]{64}$/.test(baseSha||"")||input.model!==REVIEW_MODEL||!Number.isSafeInteger(input.elapsedMs)||input.elapsedMs<0||input.elapsedMs>180000)deny("invalid-argument","Invalid review receipt.");
   for(const k of ["inputTokens","outputTokens","totalTokens"])if(input[k]!==null&&(!Number.isSafeInteger(input[k])||input[k]<0||input[k]>10000000))deny("invalid-argument","Invalid reported usage.");
   if(input.outcome==="completed"){
     if(typeof input.responseId!=="string"||!/^resp_[a-zA-Z0-9_-]{1,200}$/.test(input.responseId)||typeof input.summary!=="string"||!input.summary.trim()||input.summary.length>6000||/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(input.summary))deny("invalid-argument","Invalid completed review output.");
   }else if(input.responseId!==null||input.summary!==null||["inputTokens","outputTokens","totalTokens"].some(k=>input[k]!==null))deny("invalid-argument","Failed review cannot report a completed result.");
   return Object.fromEntries(fields.map(k=>[k,input[k]]));
 }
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
 const tasks=db.collection("platform_agency").doc("headquarters").collection("tasks"),control=db.doc("platform_agency/control"),runner=db.doc("platform_agency/runner"),vm=db.doc("platform_agency/private_vm");
 return async request=>{
   const input=request.data||{},action=input.action;
   if(["runner_poll","runner_disconnect"].includes(action)){
     const credential=parseCredential(input.credential),service=input.runtimeKind==="private_vm_service",initial=(await (service?vm:runner).get()).data();
     if(!(service?vmMatches(initial,credential,now()):runnerMatches(initial,credential,now())))deny("permission-denied","Runner session ended. Connect again.");
     let user;try{user=await resolveUser(initial.actorUid);}catch{deny("permission-denied","Runner authority unavailable.");}
     if(!user||user.uid!==initial.actorUid||user.disabled||!user.emailVerified)deny("permission-denied","Runner authority unavailable.");
     const authority=await platformAuthority({db,request:{auth:{uid:user.uid,token:{email:user.email,email_verified:true}}}});
     if(!authority.platformAdmin)deny("permission-denied","Runner authority unavailable.");
     return db.runTransaction(async tx=>{
       const [rs,ctl,admin,vs]=await Promise.all([tx.get(runner),tx.get(control),tx.get(db.doc("platform_admins/"+authority.uid)),...(service?[tx.get(vm)]:[])]);
       if(authority.authoritySource==="platform_admin_grant"&&(!admin.exists||admin.data().status!=="active"||admin.data().role!=="platform_admin"))deny("permission-denied","Runner authority unavailable.");
       const row=rs.data(),time=now();
       if(service){
         const enrolled=vs.data();
         if(!vmMatches(enrolled,credential,time)||enrolled.actorUid!==authority.uid)deny("permission-denied","Private VM enrollment ended.");
         const active=row?.enrollmentId===enrolled.enrollmentId&&row.actorUid===authority.uid&&row.runtimeKind==="private_vm_service"&&row.stopped!==true&&time<row.expiresAt;
         if(!active){
           if(action==="runner_poll")tx.update(vm,{lastSeen:time});
           return {state:"standby"};
         }
         // Defer heartbeat write until after reads below, to retain Firestore's
         // all-reads-before-writes transaction rule. Active liveness uses runner.
       }else if(!runnerMatches(row,credential,time)||row.actorUid!==authority.uid||(row.runtimeKind||"local")!==(input.runtimeKind||"local"))deny("permission-denied","Runner session ended.");
       if(action==="runner_disconnect"){
         if(service&&input.expectedSessionId!==row.sessionId)return {state:"standby"};
         tx.update(runner,{stopped:true,lastSeen:time,pending:[],waveOutcome:row.pending?.length?"stopped":row.waveOutcome||null});
         tx.create(db.collection("platform_audit").doc(),{actorUid:authority.uid,authoritySource:authority.authoritySource,action:"agency_runner_disconnect",createdAt:FieldValue.serverTimestamp()});
         return {state:"stopped"};
       }
       // Dispatch only a previously approved exact prompt. Pending entries are
       // execution authorizations, not a second task registry. No provider calls
       // are made on the server. One transaction issues at most one grant.
       if(!row.taskId&&row.pending?.length){
         const stopWave=outcome=>{tx.update(runner,{pending:[],waveOutcome:outcome,lastSeen:time});return {state:"idle",expiresAt:row.expiresAt,...(service?{sessionId:row.sessionId}:{})};};
         if(ctl.data()?.paused===true){tx.update(runner,{lastSeen:time});return {state:"paused",expiresAt:row.expiresAt,...(service?{sessionId:row.sessionId}:{})};}
         if(row.expiresAt-time<PAIR_MS)return stopWave("session_expiring");
         const entry=row.pending[0],ref=tasks.doc(entry.id),snap=await tx.get(ref),task=snap.data();
         const deps=await Promise.all(entry.prerequisites.map(dep=>tx.get(tasks.doc(dep.id))));
         if(!task||task.objectiveId!==row.waveObjectiveId||task.status!=="queued"||task.revision!==entry.revision||promptHash(entry.prompt)!==entry.promptHash||task.dependencies?.length!==entry.prerequisites.length||!(task.dependencies||[]).every(dep=>entry.prerequisites.some(p=>p.id===dep))||deps.some((dep,j)=>!dep.exists||dep.data().status!=="approved"||dep.data().revision!==entry.prerequisites[j].revision))return stopWave("assignment_changed");
         if((ctl.data()?.openHandoffs||[]).length)return stopWave("reservation_conflict");
         const grant=makeCredential(ref.id),handoffRevision=task.revision+1,expiresAt=Math.min(row.expiresAt,time+PAIR_MS);
         const next={...task,status:"handed_off",provider:"codex",handoffRevision,handoffContext:null,preflight:null,output:null,decision:null,preparedAt:FieldValue.serverTimestamp(),worker:{leaseId:grant.leaseId,state:"paired",kind:"plan_review",baseSha:null,approvedPrompt:entry.prompt,promptHash:entry.promptHash,runnerId:row.sessionId,delivery:"runner_delivered",pairedAt:time,expiresAt}};
         tx.set(ref.collection("worker_grants").doc("current"),{leaseId:grant.leaseId,hash:grant.hash,actorUid:authority.uid,handoffRevision,kind:"plan_review",baseSha:null,promptHash:entry.promptHash,expiresAt,runnerId:row.sessionId});
         writeWorkerRevision({tx,db,ref,task,next,action:"runner_wave_dispatch",actorUid:authority.uid,authoritySource:authority.authoritySource,FieldValue});
         tx.set(control,{openHandoffs:[ref.id],updatedAt:FieldValue.serverTimestamp()},{merge:true});
         tx.update(runner,{taskId:ref.id,pending:row.pending.slice(1),waveOutcome:"running",lastSeen:time});
         return {state:"assignment",credential:grant.token,expiresAt:row.expiresAt,...(service?{sessionId:row.sessionId}:{})};
       }
       const ref=row.taskId?tasks.doc(row.taskId):null,snap=ref?await tx.get(ref):null,task=snap?.data(),w=task?.worker;
       const same=task?.status==="handed_off"&&w?.runnerId===row.sessionId;
       if(row.taskId&&same&&workerState(w,time)!=="claimed"&&workerState(w,time)!=="paired"){
         tx.update(runner,{lastSeen:time,stopped:true,pending:[],waveOutcome:"attention"});return {state:"attention",...(service?{sessionId:row.sessionId}:{})};
       }
       if(row.taskId&&row.waveObjectiveId&&!same&&!["review","approved"].includes(task?.status)){
         tx.update(runner,{lastSeen:time,taskId:null,pending:[],waveOutcome:"assignment_changed"});return {state:"idle",expiresAt:row.expiresAt,...(service?{sessionId:row.sessionId}:{})};
       }
       if(!same||!["paired","claimed"].includes(workerState(w,time))){
         tx.update(runner,{lastSeen:time,taskId:null,...(row.waveObjectiveId&&!row.pending?.length&&row.waveOutcome==="running"?{waveOutcome:"completed"}:{})});return {state:ctl.data()?.paused===true?"paused":"idle",expiresAt:row.expiresAt,...(service?{sessionId:row.sessionId}:{})};
       }
       if(ctl.data()?.paused===true||w.delivery!=="runner_waiting"){
         tx.update(runner,{lastSeen:time});return {state:ctl.data()?.paused===true?"paused":"busy",expiresAt:row.expiresAt,...(service?{sessionId:row.sessionId}:{})};
       }
       if(row.expiresAt-time<PAIR_MS||w.expiresAt-time<REVIEW_MS){
         tx.update(runner,{lastSeen:time,taskId:null,pending:[],waveOutcome:"attention",stopped:true});return {state:"attention",...(service?{sessionId:row.sessionId}:{})};
       }
       const grant=makeCredential(ref.id),next={...task,worker:{...w,leaseId:grant.leaseId,delivery:"runner_delivered",expiresAt:Math.min(row.expiresAt,time+PAIR_MS)}};
       tx.set(ref.collection("worker_grants").doc("current"),{leaseId:grant.leaseId,hash:grant.hash,actorUid:authority.uid,handoffRevision:task.handoffRevision,kind:"plan_review",baseSha:null,promptHash:w.promptHash,expiresAt:next.worker.expiresAt,runnerId:row.sessionId});
       writeWorkerRevision({tx,db,ref,task,next,action:"runner_deliver",actorUid:authority.uid,authoritySource:authority.authoritySource,FieldValue});
       tx.update(runner,{lastSeen:time});
       return {state:"assignment",credential:grant.token,expiresAt:row.expiresAt,...(service?{sessionId:row.sessionId}:{})};
     });
   }
   if(!["claim","start_review","review_progress","complete"].includes(action))deny("invalid-argument","Unsupported worker action.");
   const credential=parseCredential(input.credential),ref=tasks.doc(credential.taskId),grantRef=ref.collection("worker_grants").doc("current");
   const initial=(await grantRef.get()).data();
   if(!matches(initial,credential)||now()>=initial.expiresAt)deny("permission-denied","Invalid or expired worker credential.");
   // Recheck the issuing account, never accept an identity asserted by the worker.
   let user;
   try{user=await resolveUser(initial.actorUid);}catch{deny("permission-denied","Worker authorization is no longer available.");}
   if(!user||user.uid!==initial.actorUid||user.disabled||!user.emailVerified)deny("permission-denied","Worker authorization is no longer available.");
   const authority=await platformAuthority({db,request:{auth:{uid:user.uid,token:{email:user.email,email_verified:true}}}});
   if(!authority.platformAdmin)deny("permission-denied","Worker authorization is no longer available.");
   const result=action==="complete"?receipt(input.receipt,initial.kind,initial.kind==="plan_review"?initial.promptHash:initial.baseSha):null;
   return db.runTransaction(async tx=>{
     const [snapshot,grantSnapshot,ctl,admin]=await Promise.all([tx.get(ref),tx.get(grantRef),tx.get(control),tx.get(db.doc("platform_admins/"+authority.uid))]);
     if(authority.authoritySource==="platform_admin_grant"&&(!admin.exists||admin.data().status!=="active"||admin.data().role!=="platform_admin"))deny("permission-denied","Worker authorization is no longer available.");
     const grant=grantSnapshot.data(),task=snapshot.data(),time=now(),w=task?.worker;
     if(!matches(grant,credential)||grant.actorUid!==authority.uid||time>=grant.expiresAt||!snapshot.exists||w?.leaseId!==credential.leaseId||grant.handoffRevision!==task.handoffRevision)deny("permission-denied","Invalid or expired worker credential.");
     // A repeated identical completion may acknowledge a lost response; never write a second receipt.
     if(action==="complete"&&w.state==="completed"&&Object.keys(result).every(k=>w.receipt?.[k]===result[k]))return {state:"completed",revision:task.revision,replayed:true};
     if(task.status!=="handed_off")deny("failed-precondition","Handoff is no longer active.");
     const state=workerState(w,time);
     let next;
     if(action==="claim"){
       if(ctl.data()?.paused===true)deny("failed-precondition","Agency handoffs are paused.");
       if(w.kind==="plan_review"&&input.expectedKind!=="plan_review"||input.expectedKind!==undefined&&input.expectedKind!==w.kind)deny("failed-precondition","Use the command for this worker mode.");
       const duration=w.kind==="plan_review"?REVIEW_MS:w.kind==="workspace_prepare"?WORKSPACE_MS:RUN_MS;
       if(state!=="paired"||w.expiresAt-time<duration)deny("failed-precondition","Worker grant is already claimed, revoked or too close to expiry.");
       next={...task,worker:{...w,state:"claimed",claimedAt:time,runDeadline:Math.min(w.expiresAt,time+duration)}};
     }else if(action==="start_review"){
       if(w.runnerId){const rs=await tx.get(runner),row=rs.data();if(row?.sessionId!==w.runnerId||row.actorUid!==authority.uid||row.stopped===true||time>=row.expiresAt)deny("failed-precondition","Connected runner session ended.");
         if(row.runtimeKind==="private_vm_service"){const vs=await tx.get(vm),enrolled=vs.data();if(enrolled?.enrollmentId!==row.enrollmentId||enrolled.actorUid!==authority.uid||enrolled.revoked===true||time>=enrolled.expiresAt)deny("failed-precondition","Private VM enrollment ended.");}
       }
       if(ctl.data()?.paused===true||state!=="claimed"||w.kind!=="plan_review"||w.reviewStartedAt||input.promptHash!==w.promptHash||w.runDeadline-time<115000)deny("failed-precondition","Review cannot start: paused, expired, already started or prompt changed.");
       next={...task,worker:{...w,reviewStartedAt:time}};
     }else if(action==="review_progress"){
       if(state!=="claimed"||w.kind!=="plan_review"||!w.reviewStartedAt||input.promptHash!==w.promptHash)deny("failed-precondition","No started review for this grant.");
       if(Object.keys(input).some(k=>!["action","credential","promptHash","phase"].includes(k))||!REVIEW_PHASES.includes(input.phase))deny("invalid-argument","Invalid review progress.");
       if(REVIEW_PHASES.indexOf(input.phase)<=REVIEW_PHASES.indexOf(w.phase))return {state:"claimed",revision:task.revision,replayed:true};
       next={...task,worker:{...w,phase:input.phase,phaseAt:time}};
     }else{
       if(state!=="claimed")deny("failed-precondition","No active worker lease. Refresh Headquarters.");
       next={...task,worker:{...w,state:"completed",completedAt:time,receipt:result,provenance:"capability_authenticated_worker_report"},...(w.kind==="git_preflight"?{preflight:{...result,handoffRevision:task.handoffRevision}}:{})};
       if(w.kind==="plan_review"){
         if(result.outcome!=="completed"&&w.runnerId){
           const rs=await tx.get(runner),row=rs.data();
           if(row?.sessionId===w.runnerId&&row.taskId===ref.id&&row.actorUid===authority.uid){
             tx.update(runner,{stopped:true,pending:[],waveOutcome:row.waveObjectiveId?"attention":null,lastSeen:time});
           }
         }
         if(result.outcome==="completed"&&!w.reviewStartedAt)deny("failed-precondition","Review was not authorized to start.");
         if(result.outcome==="completed"){
           next.status="review";next.output={summary:result.summary,checks:"Read-only model analysis of the approved prompt only. No repository access, tools, tests or deployment. Verify all findings independently.",evidenceUrl:"",provenance:"capability_authenticated_worker_report",handoffRevision:task.handoffRevision,model:result.model,responseId:result.responseId,promptHash:result.promptHash,inputTokens:result.inputTokens,outputTokens:result.outputTokens,totalTokens:result.totalTokens};next.decision=null;
           tx.set(control,{openHandoffs:(ctl.data()?.openHandoffs||[]).filter(id=>id!==ref.id),updatedAt:FieldValue.serverTimestamp()},{merge:true});
         }
       }
     }
     writeWorkerRevision({tx,db,ref,task,next,action:"worker_"+action,actorUid:authority.uid,authoritySource:authority.authoritySource,FieldValue});
     return {state:next.worker.state,revision:next.revision,...(action==="start_review"?{started:true}:{}),...(action==="claim"?{runDeadline:next.worker.runDeadline,kind:next.worker.kind,...(next.worker.kind==="workspace_prepare"?{baseSha:next.worker.baseSha}:{}),...(next.worker.kind==="plan_review"?{prompt:next.worker.approvedPrompt,promptHash:next.worker.promptHash,model:REVIEW_MODEL}:{}),additionalAiBudgetPhp:0}:{})};
   });
 };
}
module.exports={VM_ENROLL_MS,vmView,RUNNER_MS,RUNNER_FRESH_MS,runnerConnected,runnerView,PAIR_MS,RUN_MS,WORKSPACE_MS,REVIEW_MS,REVIEW_MODEL,WORKER_KINDS,reviewNeedsStop,reviewPrompt,promptHash,makeCredential,parseCredential,workerState,receipt,writeWorkerRevision,createPlatformAgencyWorker};
