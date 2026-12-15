"use strict";
/** Read-only exam context. No policy activation, collection, device access or grade writes. */
const {TenantAccessError}=require("./tenant-access.js");
const {randomBytes}=require("node:crypto");
const {checkId,rowKey}=require("./school-academics.js");
const {validateObservationProfile}=require("./exam-monitoring-model.js");
const deny=()=>{throw new TenantAccessError("permission-denied","Your verified access to this examination is not active.");};
const exists=(snapshot,predicate)=>snapshot.exists&&predicate(snapshot.data());
const activeSchoolRecord=(data,schoolId)=>data.schoolId===schoolId&&data.status==="active";
const CONNECTION_ACTIONS=new Set(["exam_companion_connect","exam_companion_connection_check","exam_companion_disconnect"]);
const CONNECTION_MS=60000;
const STOP_ACTION="exam_companion_stop_session";
const listed=(value,id)=>String(value||"").split(",").map(item=>item.trim()).filter(Boolean).includes(id);
// Match the native sign-in rollout switches without importing its rate-limit
// secret into the schoolAssessments service. Login claims and account revocation
// are checked independently before any connection grant can be created.
function readinessScopeAllowed(schoolId,env){
 return env.ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED==="true"&&
  env.ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED==="true"&&
  listed(env.ADMINERVA_EXAM_COMPANION_PILOT_SCHOOLS,schoolId);
}
function passwordPilotAccounts(env){
 const entries=typeof env.ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_PILOT_UIDS==="string"?
  env.ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_PILOT_UIDS.split(",").map(v=>v.trim()).filter(Boolean):[];
 return entries.length>0&&entries.length<=20&&entries.every(v=>/^[A-Za-z0-9_-]{1,128}$/.test(v))?new Set(entries):new Set();
}
function passwordReadinessEnabled(env){
 return env.ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_ENABLED==="true"&&
  env.ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED==="true"&&
  env.ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED==="true"&&passwordPilotAccounts(env).size>0;
}
function schoolConnectionPilotEnabled(schoolId,env=process.env){
 return readinessScopeAllowed(schoolId,env)&&
  (env.ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED==="true"||passwordReadinessEnabled(env));
}
function pilotConnectionAllowed({schoolId,uid,kind,password=false},env=process.env){
 if(!readinessScopeAllowed(schoolId,env))return false;
 // Independent opt-in for the direct password exchange. Never enable the
 // anonymous browser-pairing gate merely to test Companion on Android.
 if(password===true)return kind==="android"&&passwordReadinessEnabled(env)&&passwordPilotAccounts(env).has(uid);
 if(password!==false)return false;
 return env.ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED==="true"&&
  listed(env.ADMINERVA_NATIVE_PILOT_UIDS,uid)&&
  (kind==="desktop"&&env.ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED==="true"||
   kind==="android"&&env.ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED==="true"||
   kind==="ios"&&env.ADMINERVA_NATIVE_IOS_PILOT_ENABLED==="true");
}
function nativeLogin(request,uid){
 const auth=request?.auth,token=auth?.token;
 if(auth?.uid!==uid||token?.firebase?.sign_in_provider!=="custom"||token.adminerva_native_handoff!==1||
    !["desktop","android","ios"].includes(token.adminerva_native_kind)||
    !Number.isSafeInteger(token.auth_time)||token.auth_time<1)return null;
 // The Android password exchange mints a later custom token. Its original
 // password authentication time, not that later mint, is the revocation boundary.
 if(token.adminerva_native_password!==undefined||token.adminerva_native_password_at!==undefined){
  const original=token.adminerva_native_password_at;
  if(token.adminerva_native_password!==1||token.adminerva_native_kind!=="android"||
     !Number.isSafeInteger(original)||original<1||original>token.auth_time||
     token.email_verified!==true||typeof token.email!=="string"||!token.email)return null;
  return {kind:"android",authTime:token.auth_time,originalAuthTime:original,password:true,email:token.email};
 }
 return {kind:token.adminerva_native_kind,authTime:token.auth_time,originalAuthTime:token.auth_time,password:false};
}
function nativeAccountCurrent(person,uid,login){
 if(!person||!login||person.uid!==uid||person.disabled===true||person.emailVerified!==true)return false;
 const revoked=Date.parse(person.tokensValidAfterTime||"")||0;
 if(revoked>=login.originalAuthTime*1000)return false;
 if(login.password)return typeof person.email==="string"&&person.email.toLowerCase()===login.email.toLowerCase()&&
  Array.isArray(person.providerData)&&person.providerData.some(row=>row.providerId==="password");
 return true;
}
async function verifyNativeAccount(uid,login){
 const person=await require("firebase-admin/auth").getAuth().getUser(uid);
 return nativeAccountCurrent(person,uid,login);
}
function createExamIntegrityStatusService({db,serverTimestamp=()=>require("firebase-admin/firestore").FieldValue.serverTimestamp(),
 now=()=>Date.now(),connectionAllowed=pilotConnectionAllowed,schoolPilotEnabled=schoolConnectionPilotEnabled,verifyAccount=verifyNativeAccount,newConnectionId=()=>randomBytes(16).toString("hex")}){
 return async ({ctx,input,request})=>{
  const taskId=checkId(input.taskId,"Assessment task",128);
  const offeringId=checkId(input.offeringId,"Course offering",330);
  const role=input.examRole;
  const prepare=input.action==="exam_integrity_prepare_notice";
  const connectionAction=CONNECTION_ACTIONS.has(input.action),stopSession=input.action===STOP_ACTION;
  if((prepare||stopSession)&&role!=="teacher"||connectionAction&&role!=="student")deny();
  if(!["student","teacher"].includes(role))
   throw new TenantAccessError("invalid-argument","Choose an examination role.");
  const {schoolId,uid}=ctx,prefix="schools/"+schoolId+"/";
  const login=connectionAction?nativeLogin(request,uid):null;
  const disconnect=input.action==="exam_companion_disconnect";
  if(connectionAction&&(!login||!disconnect&&(!connectionAllowed({schoolId,uid,kind:login.kind,password:login.password})||await verifyAccount(uid,login)!==true)))deny();
  if(connectionAction&&(!Number.isSafeInteger(input.expectedSessionEpoch)||input.expectedSessionEpoch<1))throw new TenantAccessError("invalid-argument","Choose the current exam session.");
  if(connectionAction&&input.action==="exam_companion_connect"){
   if(input.confirmConnectionOnly!==true)throw new TenantAccessError("failed-precondition","Confirm the optional connection only; no observation is enabled.");
   checkId(input.attemptId,"Connection attempt",64);
  }
  const recoverAttempt=input.action==="exam_companion_connection_check"&&input.attemptId!==undefined;
  if(recoverAttempt){
   checkId(input.attemptId,"Connection attempt",64);
   if(input.connectionId!==undefined)throw new TenantAccessError("invalid-argument","Choose one readiness lookup.");
  }
  return db.runTransaction(async tx=>{
   const read=path=>tx.get(db.doc(path));
   const [school,member,task,offering]=await Promise.all([
    read("platform_schools/"+schoolId),read(prefix+"memberships/"+uid),
    read(prefix+"assessments/"+taskId),read(prefix+"course_offerings/"+offeringId)
   ]);
   // Explicit membership and assignment are required even for platform admins.
   // The outer verified context alone may contain synthetic override roles.
   if(!exists(school,data=>["active","pilot"].includes(data.state))||
      !exists(member,data=>activeSchoolRecord(data,schoolId)&&Array.isArray(data.roles)&&data.roles.includes(role))||
      !exists(task,data=>data.schoolId===schoolId&&data.offeringId===offeringId&&
        data.submissionSource==="studio"&&data.manualOpenRequired===true&&
        data.published===true&&(data.lifecycle||"active")==="active")||
      !exists(offering,data=>activeSchoolRecord(data,schoolId)))deny();
   const data=task.data();
   if(role==="teacher"){
    if((data.reviewerUid||data.ownerUid)!==uid)deny();
    const grant=await read(prefix+"staff_assignments/"+rowKey(uid,offeringId));
    if(!exists(grant,row=>activeSchoolRecord(row,schoolId)&&row.teacherUid===uid&&row.offeringId===offeringId))deny();
   }else{
    const personId=member.data().personId;
    try{checkId(personId,"Student person",128);}catch{deny();}
    const [person,enrollment]=await Promise.all([
     read(prefix+"people/"+personId),read(prefix+"enrollments/"+rowKey(personId,offeringId))
    ]);
    if(!exists(person,row=>activeSchoolRecord(row,schoolId)&&row.kind==="student"&&row.authUid===uid)||
       !exists(enrollment,row=>activeSchoolRecord(row,schoolId)&&row.personId===personId&&row.offeringId===offeringId))deny();
   }
   const sessionEpoch=Number.isSafeInteger(data.manualSessionEpoch)&&data.manualSessionEpoch>0?
    data.manualSessionEpoch:0;
   const open=data.manualAccessState==="open"&&sessionEpoch>0;
   const result={
    session:{schoolId,offeringId,taskId,sessionEpoch,open},
    policy:{schoolId,offeringId,taskId,sessionEpoch,enabled:false},
    monitoringActive:false,companionAvailable:false,studioBlocked:false,
    reason:open?"policy-not-enabled":"no-open-exam"
   };
   const approvalRef=db.doc(prefix+"exam_integrity_config/approved_notice");
   const stopRef=open?db.doc(prefix+"exam_integrity_preparations/"+taskId+"/sessions/"+sessionEpoch+"/connection_controls/stop"):null;
   const stopSnap=stopRef?await tx.get(stopRef):null;
   // Any existing stop marker fails closed. Only the next canonical exam epoch can start afresh.
   const stopped=stopSnap?.exists===true;
   if(stopSession){
    if(!open||input.expectedSessionEpoch!==sessionEpoch)throw new TenantAccessError("failed-precondition","The examination session changed.");
    if(!stopped){
     tx.create(stopRef,{schoolId,offeringId,taskId,sessionEpoch,stoppedByUid:uid,stoppedAt:serverTimestamp(),monitoringActive:false});
     tx.create(db.collection(prefix+"assessment_audit").doc(),{schoolId,offeringId,taskId,sessionEpoch,actorUid:uid,action:"exam_companion_session_stopped",createdAt:serverTimestamp()});
    }
    return {...result,connectionPilotStopped:true};
   }
   // Student-facing notices are informational only and are not consent or monitoring permission.
   if(role==="student"){
    if(connectionAction&&input.expectedSessionEpoch!==sessionEpoch)throw new TenantAccessError("failed-precondition","The exam session changed.");
    if(!open&&!disconnect){if(connectionAction)throw new TenantAccessError("failed-precondition","The exam session is not open.");return result;}
    const [preparedSnap,approvalSnap]=await Promise.all([
     tx.get(db.doc(prefix+"exam_integrity_preparations/"+taskId+"/sessions/"+sessionEpoch)),tx.get(approvalRef)
    ]);
    const prepared=preparedSnap.exists?preparedSnap.data():null;
    const approval=approvalSnap.exists?approvalSnap.data():null;
    const approvedNotice=prepared?.status==="prepared_notice"&&prepared.schoolId===schoolId&&prepared.offeringId===offeringId&&prepared.taskId===taskId&&prepared.sessionEpoch===sessionEpoch&&prepared.enabled===false&&validNotice(prepared)&&matchesApproval(approval,schoolId,prepared.draftRevision,prepared);
    if(open&&approvedNotice)result.notice={text:prepared.notice,draftRevision:prepared.draftRevision,sessionEpoch,informationalOnly:true};
    if(!connectionAction){
     const native=nativeLogin(request,uid);
     if(native){
      const state=stopped?"stopped":!schoolPilotEnabled(schoolId)?"pilot-disabled":
       !approvedNotice?"notice-required":!connectionAllowed({schoolId,uid,kind:native.kind,password:native.password})?"client-not-eligible":"eligible";
      // Presentation only; Connect still checks current account revocation and
      // every authoritative scope again. Never disclose allowlist contents.
      result.connectionReadiness={state,monitoringActive:false};
      if(state==="eligible")result.connectionPilot={eligible:true,nativeKind:native.kind,monitoringAuthorized:false};
     }
     return result;
    }
    // An explicit, expiring connection-only pilot grant, not device attestation,
    // observation authorization or a token accepted by other services.
    // Canonical enrollment was checked above; never trust a renderer's UID/kind.
    const ref=db.doc(prefix+"exam_integrity_preparations/"+taskId+"/sessions/"+sessionEpoch+"/exam_companion_connections/"+rowKey(uid,offeringId));
    const snap=await tx.get(ref),previous=snap.exists?snap.data():null;
    const clock=now();
    const exact=previous&&previous.schoolId===schoolId&&previous.offeringId===offeringId&&previous.taskId===taskId&&
      previous.sessionEpoch===sessionEpoch&&previous.uid===uid&&previous.kind===login.kind&&previous.authTime===login.authTime&&
      (previous.password??false)===login.password&&(!login.password||previous.originalAuthTime===login.originalAuthTime)&&
      previous.monitoringActive===false&&typeof previous.connectionId==="string";
    const matches=exact&&input.connectionId===previous.connectionId;
    const view=(state,row)=>({...result,connection:{state,connectionId:row?.connectionId||null,expiresAtMs:row?.expiresAtMs||null,remainingMs:row?Math.max(0,row.expiresAtMs-clock):0,
      nativeKind:login.kind,nativeLoginVerified:true,deviceAttested:false,monitoringAuthorized:false}});
    if(disconnect){
     if(matches)tx.delete(ref);
     return view("disconnected",null);
    }
    if(stopped||!approvedNotice||!open||!connectionAllowed({schoolId,uid,kind:login.kind,password:login.password}))throw new TenantAccessError("failed-precondition","The connection pilot or prepared informational notice is not available.");
    if(input.action==="exam_companion_connection_check"){
     // An interrupted connect response may be recovered by its exact attempt,
     // but this lookup never creates, renews or transfers a grant.
     const lookupMatches=recoverAttempt?exact&&previous.attemptId===input.attemptId:matches;
     if(!lookupMatches||!Number.isSafeInteger(previous.expiresAtMs)||previous.expiresAtMs<=clock||previous.expiresAtMs>clock+CONNECTION_MS||previous.noticeRevision!==prepared.draftRevision)return view("unavailable",null);
     return view("connected",previous);
    }
    if(previous&&Number.isSafeInteger(previous.expiresAtMs)&&previous.expiresAtMs>clock){
     if(exact&&previous.noticeRevision===prepared.draftRevision&&previous.attemptId===input.attemptId)return view("connected",previous);
     throw new TenantAccessError("failed-precondition","A previous connection is still active. Disconnect it or allow it to expire before trying again.");
    }
    // Fixed short lifetime and one record per enrollment/session. No event history,
    // hardware identifier, foreground activity, grades or screenshot data.
    const row={schoolId,offeringId,taskId,sessionEpoch,uid,kind:login.kind,authTime:login.authTime,
      ...(login.password?{password:true,originalAuthTime:login.originalAuthTime}:{}),
      noticeRevision:prepared.draftRevision,attemptId:input.attemptId,connectionId:newConnectionId(),expiresAtMs:clock+CONNECTION_MS,
      expiresAt:new Date(clock+CONNECTION_MS),monitoringActive:false};
    tx.set(ref,row);
    return view("connected",row);
   }
   const targetEpoch=open?sessionEpoch:sessionEpoch+1;
   if(!Number.isSafeInteger(targetEpoch)||targetEpoch<1)throw new TenantAccessError("failed-precondition","Invalid examination session epoch.");
   const assessmentRevision=data.revision||1;
   const draftRef=db.doc(prefix+"exam_integrity_config/policy_draft");
   const snapshotPath=prefix+"exam_integrity_preparations/"+taskId+"/sessions/"+targetEpoch;
   const snapshotRef=db.doc(snapshotPath);
   const [draftSnap,frozenSnap,approvalSnap]=await Promise.all([tx.get(draftRef),tx.get(snapshotRef),tx.get(approvalRef)]);
   const draft=draftSnap.exists?draftSnap.data():null;
   const frozen=frozenSnap.exists?frozenSnap.data():null;
   const approval=approvalSnap.exists?approvalSnap.data():null;
   const validDraft=draft&&draft.schoolId===schoolId&&draft.status==="draft"&&draft.enabled===false&&Number.isSafeInteger(draft.revision)&&draft.revision>0&&validNotice(draft);
   if(frozen&&(!validNotice(frozen)||frozen.schoolId!==schoolId||frozen.offeringId!==offeringId||frozen.taskId!==taskId||frozen.sessionEpoch!==targetEpoch||frozen.enabled!==false||!["prepared_draft","prepared_notice"].includes(frozen.status)||!Number.isSafeInteger(frozen.draftRevision)||frozen.draftRevision<1||(frozen.preparationRevision!==undefined&&(!Number.isSafeInteger(frozen.preparationRevision)||frozen.preparationRevision<1))))
    throw new TenantAccessError("failed-precondition","The prepared draft requires reconciliation.");
   const preparationRevision=frozen?(frozen.preparationRevision||1):0;
   const approved=Boolean(validDraft&&matchesApproval(approval,schoolId,draft.revision,draft));
   const nextStatus=approved?"prepared_notice":"prepared_draft";
   // Pre-existing preparations contain the notice only. A closed session can
   // explicitly prepare the current draft again to attach its planning snapshot.
   // Never infer a frozen proposal from the current school draft after opening.
   const changed=!frozen||validDraft&&(frozen.draftRevision!==draft.revision||frozen.status!==nextStatus||frozen.planningSnapshot===undefined);
   const canPrepare=!open&&Boolean(validDraft&&changed);
   const view=row=>row?{notice:row.notice,retentionDays:row.retentionDays,draftRevision:row.draftRevision||row.revision,
     approvedNotice:matchesApproval(approval,schoolId,row.draftRevision||row.revision,row)&&(row===draft||row.status==="prepared_notice"),
     planningSnapshot:row===draft?makePlanningSnapshot(row):readPlanningSnapshot(row)}:null;
   const preparation={targetEpoch,assessmentRevision,preparationRevision,prepared:view(frozen),candidate:canPrepare?view(draft):null,canPrepare};
   if(!prepare){
    const pilot=schoolPilotEnabled(schoolId);
    const releaseReadiness=teacherReleaseReadiness(preparation,{stopped,pilot,open,canStop:open&&!stopped&&pilot,draft:validDraft?draft:null});
    if(open&&pilot&&!stopped&&preparation.prepared?.approvedNotice===true){
     const clock=now(),limit=100;
     // Bounded, on-demand aggregate of existing grants only, not a device inventory,
     // attendance register, live heartbeat, or individual observation report.
     const snapshot=await tx.get(db.collection(snapshotPath+"/exam_companion_connections").limit(limit+1));
     if(snapshot.docs.length<=limit){
      const counts={desktop:0,android:0,ios:0};
      const eligible=snapshot.docs.filter(doc=>{
       const row=doc.data();
       return row.schoolId===schoolId&&row.offeringId===offeringId&&row.taskId===taskId&&row.sessionEpoch===sessionEpoch&&
        typeof row.uid==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(row.uid)&&
        doc.id===rowKey(row.uid,offeringId)&&Object.hasOwn(counts,row.kind)&&row.monitoringActive===false&&
        row.noticeRevision===frozen.draftRevision&&Number.isSafeInteger(row.expiresAtMs)&&row.expiresAtMs>clock&&
        row.expiresAtMs<=clock+CONNECTION_MS&&
        (row.password===undefined||row.password===false||row.password===true&&row.kind==="android"&&Number.isSafeInteger(row.originalAuthTime)&&row.originalAuthTime>0&&row.originalAuthTime<=row.authTime)&&
        connectionAllowed({schoolId,uid:row.uid,kind:row.kind,password:row.password??false});
      });
      // Recheck canonical school membership and enrollment; never trust a cached grant as a roster.
      const identities=await Promise.all(eligible.map(async doc=>{
       const row=doc.data(),m=await read(prefix+"memberships/"+row.uid);
       if(!exists(m,v=>activeSchoolRecord(v,schoolId)&&Array.isArray(v.roles)&&v.roles.includes("student")))return null;
       const personId=m.data().personId;
       try{checkId(personId,"Student person",128);}catch{return null;}
       const [person,enrollment]=await Promise.all([read(prefix+"people/"+personId),read(prefix+"enrollments/"+rowKey(personId,offeringId))]);
       return exists(person,v=>activeSchoolRecord(v,schoolId)&&v.kind==="student"&&v.authUid===row.uid)&&
        exists(enrollment,v=>activeSchoolRecord(v,schoolId)&&v.personId===personId&&v.offeringId===offeringId)?row.kind:null;
      }));
      // Return only a total. No platform breakdown, UID, login time, or connection ID.
      releaseReadiness.connectionGrantSummary={state:"snapshot",unexpiredGrants:identities.filter(Boolean).length,checkedAtMs:clock,
       livePresenceVerified:false,accountRevocationRechecked:false,monitoringActive:false};
     }else releaseReadiness.connectionGrantSummary={state:"unavailable",reason:"bounded-read-limit",monitoringActive:false};
    }
    return {...result,preparation,releaseReadiness};
   }
   if(!canPrepare||input.expectedSessionEpoch!==targetEpoch||input.expectedAssessmentRevision!==assessmentRevision||input.expectedDraftRevision!==draft.revision||(input.expectedPreparationRevision??0)!==preparationRevision||input.enabled!==undefined&&input.enabled!==false)
    throw new TenantAccessError("failed-precondition","The examination or school notice changed. Refresh readiness before preparing or correcting the notice.");
   const row={schoolId,offeringId,taskId,sessionEpoch:targetEpoch,draftRevision:draft.revision,notice:draft.notice,retentionDays:draft.retentionDays,status:nextStatus,enabled:false,planningSnapshot:makePlanningSnapshot(draft),preparationRevision:preparationRevision+1,preparedByUid:uid,preparedAt:serverTimestamp()};
   if(frozen){
    tx.create(db.doc(snapshotPath+"/revisions/"+preparationRevision),{...frozen,preparationRevision,supersededAt:serverTimestamp()});
    tx.set(snapshotRef,row);
   }else tx.create(snapshotRef,row);
   tx.create(db.collection(prefix+"assessment_audit").doc(),{schoolId,offeringId,taskId,actorUid:uid,action:frozen?"exam_notice_preparation_corrected":"exam_notice_draft_prepared",sessionEpoch:targetEpoch,draftRevision:draft.revision,preparationRevision:row.preparationRevision,createdAt:serverTimestamp()});
   const saved={...preparation,preparationRevision:row.preparationRevision,prepared:view(row),candidate:null,canPrepare:false};
   return {...result,preparation:saved,releaseReadiness:teacherReleaseReadiness(saved,{pilot:schoolPilotEnabled(schoolId),open,draft:validDraft?draft:null})};
  });
 };
}

/** Teacher-facing release boundary: no client inventory or student observation. */
function teacherReleaseReadiness(preparation,{stopped=false,pilot=false,open=false,canStop=false,draft=null}={}){
 const noticeReady=preparation.prepared?.approvedNotice===true;
 const connectionPilotState=stopped?"stopped":!pilot?"pilot-disabled":!noticeReady?"notice-required":!open?"waiting-session":"eligible-clients-only";
 const plan=validateSafeguardPlan(draft?.safeguardPlan);
 // Planning summary is school-draft-only and never a frozen session policy.
 return {informationalNoticePrepared:noticeReady,connectionPilotState,
  observationPlanning:{proposedProfile:draft?.observationProfile||"none",draftRevision:draft?.revision||0,
   safeguardsAddressed:Object.values(plan).filter(Boolean).length,safeguardsTotal:SAFEGUARD_PLAN_KEYS.length,observationAuthorized:false},
  nativeDistribution:"not-released",monitoringAuthorization:"not-configured",
  companionConnection:"not-authorized",evidenceRetention:"not-enforced",
  monitoringActive:false,studentConnectionCountsAvailable:false,connectionPilotStopped:stopped,canStopConnectionPilot:canStop};
}

// Revision-bound planning checklist, not evidence of institutional approval.
// Older drafts and clients default to unchecked; nothing here can start observation.
const SAFEGUARD_PLAN_KEYS=Object.freeze(["noticeAndChoice","accommodations","retentionAndAccess","humanReviewAndAppeal"]);
function validateSafeguardPlan(value){
 if(value!==undefined&&(!value||typeof value!=="object"||Array.isArray(value)||
    Object.keys(value).some(key=>!SAFEGUARD_PLAN_KEYS.includes(key))||
    SAFEGUARD_PLAN_KEYS.some(key=>Object.hasOwn(value,key)&&typeof value[key]!=="boolean")))
  throw new TenantAccessError("invalid-argument","Choose only the supported draft safeguard planning items.");
 return Object.fromEntries(SAFEGUARD_PLAN_KEYS.map(key=>[key,value?.[key]===true]));
}
// A frozen planning snapshot is never authorization, even when every
// planning item is marked addressed. It is separate from notice approval.
function makePlanningSnapshot(draft){
 return {draftRevision:draft.revision,proposedProfile:validateObservationProfile(draft.observationProfile),
  safeguardPlan:validateSafeguardPlan(draft.safeguardPlan),observationAuthorized:false};
}
function readPlanningSnapshot(row){
 const snapshot=row.planningSnapshot;
 if(snapshot===undefined)return null;
 try{
  if(!snapshot||snapshot.draftRevision!==row.draftRevision||snapshot.observationAuthorized!==false||
     !Object.hasOwn(snapshot,"proposedProfile")||!Object.hasOwn(snapshot,"safeguardPlan"))return null;
  return {draftRevision:row.draftRevision,proposedProfile:validateObservationProfile(snapshot.proposedProfile),
   safeguardPlan:validateSafeguardPlan(snapshot.safeguardPlan),observationAuthorized:false};
 }catch{return null;}
}
/** Institutional draft only: not a monitoring policy or evidence of consent. */
function validateExamPolicyDraft(input){
 const notice=typeof input.notice==="string"?input.notice.trim():"";
 if(!notice||notice.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(notice)||
    !Number.isSafeInteger(input.retentionDays)||input.retentionDays<1||input.retentionDays>30||
    input.enabled!==undefined&&input.enabled!==false)
  throw new TenantAccessError("invalid-argument","Provide a draft notice and proposed retention of 1–30 days. Monitoring must remain disabled.");
 let observationProfile;
 try{observationProfile=validateObservationProfile(input.observationProfile);}catch{throw new TenantAccessError("invalid-argument","Choose no observation or a proposed in-app status scope. Screen and other application observation are not available.");}
 const safeguardPlan=validateSafeguardPlan(input.safeguardPlan);
 return {notice,retentionDays:input.retentionDays,observationProfile,safeguardPlan,status:"draft",enabled:false};
}
function validNotice(row){try{validateExamPolicyDraft(row);return true;}catch{return false;}}
function matchesApproval(approval,schoolId,revision,row){
 return Boolean(approval&&approval.schoolId===schoolId&&approval.status==="approved_notice"&&approval.enabled===false&&approval.informationalOnly===true&&Number.isSafeInteger(revision)&&revision>0&&approval.draftRevision===revision&&approval.notice===row.notice&&approval.retentionDays===row.retentionDays&&validNotice(approval));
}
function createExamPolicyDraftService({db,serverTimestamp=()=>require("firebase-admin/firestore").FieldValue.serverTimestamp()}){
 return async ({ctx,input})=>{
  const {schoolId,uid}=ctx,prefix="schools/"+schoolId+"/";
  if(!["exam_policy_draft_get","exam_policy_draft_save","exam_policy_notice_approve","exam_policy_notice_withdraw"].includes(input.action))
   throw new TenantAccessError("invalid-argument","Unsupported policy action.");
  const saving=input.action==="exam_policy_draft_save",approving=input.action==="exam_policy_notice_approve",withdrawing=input.action==="exam_policy_notice_withdraw";
  const ref=db.doc(prefix+"exam_integrity_config/policy_draft"),approvalRef=db.doc(prefix+"exam_integrity_config/approved_notice");
  return db.runTransaction(async tx=>{
   const [school,member,current,approved]=await Promise.all([
    tx.get(db.doc("platform_schools/"+schoolId)),tx.get(db.doc(prefix+"memberships/"+uid)),tx.get(ref),tx.get(approvalRef)
   ]);
   if(!exists(school,row=>["active","pilot"].includes(row.state))||
      !exists(member,row=>activeSchoolRecord(row,schoolId)&&Array.isArray(row.roles)&&row.roles.includes("school_admin")))deny();
   const previous=current.exists?current.data():null;
   if(previous&&(previous.schoolId!==schoolId||previous.status!=="draft"||previous.enabled!==false||
      !Number.isSafeInteger(previous.revision)||previous.revision<1||!validNotice(previous)))
    throw new TenantAccessError("failed-precondition","The policy draft requires administrative reconciliation.");
   const revision=previous?.revision||0;
   let approval=approved.exists?approved.data():null;
   if(approval&&(approval.schoolId!==schoolId||!["approved_notice","withdrawn_notice"].includes(approval.status)||approval.enabled!==false||approval.informationalOnly!==true||!Number.isSafeInteger(approval.draftRevision)||approval.draftRevision<1||!validNotice(approval)))
    throw new TenantAccessError("failed-precondition","The notice approval requires reconciliation.");
   const view=row=>({schoolId,revision:row?.revision||0,notice:row?.notice||"",
     retentionDays:row?.retentionDays||7,observationProfile:row?.observationProfile||"none",safeguardPlan:validateSafeguardPlan(row?.safeguardPlan),
     status:"draft",enabled:false,monitoringActive:false,observationAuthorized:false,
     approvedRevision:approval?.status==="approved_notice"?approval.draftRevision:0,
     lastApprovedRevision:approval?.draftRevision||0});
   if(approving||withdrawing){
    if(input.confirmInformationalOnly!==true||input.enabled!==undefined&&input.enabled!==false||
       input.expectedRevision!==revision||input.expectedApprovedRevision!==(approval?.draftRevision||0))
     throw new TenantAccessError("failed-precondition","Refresh the current draft and confirm that this is informational only.");
    if(approving){
     if(!previous||!validNotice(previous)||revision<=(approval?.draftRevision||0))
      throw new TenantAccessError("failed-precondition","Save a new draft revision before approving its notice.");
     approval={schoolId,draftRevision:revision,notice:previous.notice,retentionDays:previous.retentionDays,status:"approved_notice",enabled:false,informationalOnly:true,approvedByUid:uid,approvedAt:serverTimestamp()};
     tx.create(db.doc(prefix+"exam_integrity_config/approved_notice/revisions/"+revision),approval);
    }else{
     if(approval?.status!=="approved_notice")throw new TenantAccessError("failed-precondition","No current approved notice to withdraw.");
     approval={...approval,status:"withdrawn_notice",withdrawnByUid:uid,withdrawnAt:serverTimestamp()};
    }
    tx.set(approvalRef,approval);
    tx.create(db.collection(prefix+"directory_audit").doc(),{schoolId,actorUid:uid,action:approving?"exam_informational_notice_approved":"exam_informational_notice_withdrawn",revision:approval.draftRevision,createdAt:serverTimestamp()});
    return view(previous);
   }
   if(!saving)return view(previous);
   if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==revision)
    throw new TenantAccessError("failed-precondition","The policy draft changed. Reload before saving.");
   const draft=validateExamPolicyDraft(input);
   const row={...draft,schoolId,revision:revision+1,updatedByUid:uid,updatedAt:serverTimestamp()};
   tx.set(ref,row);
   tx.create(db.collection(prefix+"directory_audit").doc(),{schoolId,actorUid:uid,
    action:"exam_policy_draft_saved",revision:row.revision,createdAt:serverTimestamp()});
   return view(row);
  });
 };
}

module.exports={createExamIntegrityStatusService,createExamPolicyDraftService,validateExamPolicyDraft,pilotConnectionAllowed,schoolConnectionPilotEnabled,nativeLogin,nativeAccountCurrent};
