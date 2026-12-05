/**
 * First-party operational diagnostics. Sent only for signed-in verified users.
 * Metadata only: no messages, stack traces, inputs, code, URLs with parameters,
 * clipboard contents, student work, marks, or notification bodies.
 */
import {app,auth} from "./firebase-core.js?v=1.3.0";
import {onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js";
const record=httpsCallable(getFunctions(app,"asia-southeast1"),"platformAccountDiagnostics");
let activeUid="",sessionId="",enabled=false,eventsSent=0,epoch=0,pendingRunOperationId="";
let pending=[],flushing=false,flushTimer=null,blockedUntil=0,consecutiveThrottle=0;const MAX_DELAYED_EVENTS=20;
let privacyTimer=null,privacyAttempt=0,privacyPending=false,privacyGeneration=0;
let errors=new Map();
const MAX_PAGE_EVENTS=90,MAX_PAGE_FAILURE_EVENTS=30;
let failureEventsSent=0;
const ID=()=>crypto.randomUUID();
let pageInstanceId="";
const allowedRoutes=/(?:^\/$|^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]{1,80}\.html$)/;
const allowedCodes=/^[-a-zA-Z0-9_./]{1,64}$/;
const release="v20261205-privacy-recovery"; // The emitter revision, not the full app release.
function environment(){
  // Convert the browser environment to coarse allowlisted categories; never
  // transmit a full user-agent string, fingerprint, IP address or screen size.
  const ua=String(navigator.userAgent||"");
  const osFamily=/iPad|iPhone|iPod/i.test(ua)?"ios":/Android/i.test(ua)?"android":
    /Windows/i.test(ua)?"windows":/Mac OS X|Macintosh/i.test(ua)?"macos":
    /Linux/i.test(ua)?"linux":"other";
  const browserFamily=/Edg\//i.test(ua)?"edge":/Firefox|FxiOS/i.test(ua)?"firefox":
    /Chrome|CriOS/i.test(ua)?"chrome":/Safari/i.test(ua)?"safari":"other";
  const width=Number(window.innerWidth)||0;
  const viewport=width<=0?"unknown":width<361?"xs":width<600?"sm":width<960?"md":
    width<1440?"lg":"xl";
  const deviceClass=/iPad|Tablet/i.test(ua)?"tablet":
    /iPhone|Android.*Mobile|iPod/i.test(ua)?"phone":
    /Android/i.test(ua)?"tablet":"desktop";
  return {osFamily,browserFamily,deviceClass,viewport};
}

const controls=new Set(["runBtn","studioConfirmSubmit","evidenceSubmit","evidenceWithdraw","manualReviewAnalyze","newCodeProjectBtn","archivedCodeProjectsBtn","legacyDraftProjectBtn","refreshEarlierProjectsBtn","studioTaskSubmitShortcut","studioTaskOpenDesktop","studioMobileTask","backToProjectsBtn","saveProjectBtn","cloudSaveProjectBtn","cloudLoadProjectBtn","loadProjectBtn","undoRestoreBtn","restoreSubmittedSourceBtn","importZipBtn","exportZipBtn","resetBtn","snapshotBtn","legacyImportBtn","studioSubmitAssessment","aiTutorBtn","projectSettingsBtn","studioPreferencesBtn","studioMobileRun","studioCancelQueueBtn","cancelRunBtn","stopDesktopBtn","stopCheerpjBtn","saveDesignBtn","renderDesignBtn","enableProjectDbBtn","dbNewTableBtn","dbExportCsvBtn","dbInsertRowBtn","dbRunBtn","evidenceRefresh","projectWizardCreate","projectSettingsSave","studioReadinessJoin","pu-create","pu-refresh","pu-save-profile","pu-reset-password","pu-platform-authority","pu-lifecycle","pu-test-toggle","pu-test-grant","pu-create-submit"]);
const processes=new Map();
const studioReasons=new Set(["STUDIO_ASSESSMENT_UNAVAILABLE","STUDIO_EXAM_STATE_CHANGED","STUDIO_EXAM_SESSION_EXPIRED","STUDIO_EXAM_CLOSED","STUDIO_FINAL_CHECKPOINT_REQUIRED","STUDIO_FINAL_CHECKPOINT_CONFLICT","STUDIO_FINAL_CHECKPOINT_EXPIRED","STUDIO_PROJECT_ARCHIVED","STUDIO_EMPTY_SNAPSHOT_REJECTED","STUDIO_REVISION_REQUIRED","STUDIO_REVISION_CONFLICT","STUDIO_EXAM_PROJECT_PROTECTED","STUDIO_NOT_ARCHIVED"]);
const processNames=new Set(["studio_cloud_save","studio_api_sync","studio_api_get","studio_api_submit","studio_api_archive","studio_api_restore","studio_api_variant_assign","studio_revision_recovery","assessment_draft_save","assessment_response_submit","assessment_revision_request","assessment_studio_revision_request","assessment_github_submit","assessment_github_revision_request","gradebook_draft_save","gradebook_publish","gradebook_bulk_publish","gradebook_correct","gradebook_legacy_convert","gradebook_legacy_published_convert","class_record_scheme_save","class_record_scheme_archive","class_record_scheme_restore","class_record_layout_save","class_record_scores_save","class_record_status_save","class_record_finalize","class_record_release","class_record_withdraw","class_record_custody_approve","class_record_custody_revoke"]);
const MAX_TRACKED=24,PROLONGED_MS=60000;
const saveStages=new Set(["scope_verification","school_sync","legacy_transaction","cloud_confirmed","newer_snapshot_pending","save_failed"]);
const elapsed=start=>Math.min(3600000,Math.max(0,Math.round(performance.now()-start)));
function snapshotContext(extra={}){
  const active=[...processes].slice(0,6).map(([id,p])=>({name:p.name,id,ageMs:elapsed(p.start)}));
  return {clientAt:Date.now(),...(pageInstanceId?{pageInstanceId}:{}),visibility:["visible","hidden"].includes(document.visibilityState)?document.visibilityState:"other",
    network:navigator.onLine===false?"offline":"online",focus:document.hasFocus()?"focused":"unfocused",
    ready:["loading","interactive","complete"].includes(document.readyState)?document.readyState:"other",
    dialog:document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]:not([hidden])[aria-hidden="false"]')?"open":"none",
    busy:document.querySelector('[aria-busy="true"]')?"busy":"idle",active,overflow:Math.max(0,processes.size-active.length),...extra};
}
function beginProcess(name,metadata={}){
  if(!enabled||!processNames.has(name)||processes.size>=MAX_TRACKED)return ()=>{};
  const id=ID(),start=performance.now(),turn=epoch;
  const module=name.startsWith("assessment_")?"assessments":name.startsWith("gradebook_")||name.startsWith("class_record_")?"grades":"studio";
  const parent=processes.has(metadata.parentOperationId)?metadata.parentOperationId:"";
  const parentContext=parent?{parentOperationId:parent}:{};
  const correlation=Object.freeze({sessionId,operationId:id,...parentContext});
  const tracked={name,start,timer:null};
  processes.set(id,tracked);
  let saveStage="",retryAttempt=Number.isInteger(metadata.retryAttempt)&&metadata.retryAttempt>=0&&metadata.retryAttempt<=4?metadata.retryAttempt:undefined;
  const fixedContext={process:name,...parentContext,...(["personal","assessment","unknown"].includes(metadata.projectCategory)?{projectCategory:metadata.projectCategory}:{}),...(retryAttempt!==undefined?{retryAttempt}:{})};
  const stageContext=()=>saveStage?{saveStage}:{};
  const observeProlonged=()=>{
    if(turn!==epoch||processes.get(id)!==tracked)return;
    const age=elapsed(start);
    if(age<PROLONGED_MS){tracked.timer=setTimeout(observeProlonged,Math.max(1,PROLONGED_MS-age));return;}
    try{emit("process_prolonged",{kind:"system",module,state:"unavailable",operationId:id,phase:"observed",context:{...fixedContext,...stageContext(),elapsedMs:elapsed(start)}});}catch{}
  };
  tracked.timer=setTimeout(observeProlonged,PROLONGED_MS);
  try{emit("process_started",{module,operationId:id,phase:"started",context:fixedContext});}catch{}
  let finished=false;
  const finish=(success,errorCode,reasonCode,outcome={})=>{
    if(finished)return;finished=true;
    if(turn!==epoch)return;
    clearTimeout(tracked.timer);
    const context={...fixedContext,...stageContext(),...(Number.isInteger(outcome.waitingRequests)&&outcome.waitingRequests>=0&&outcome.waitingRequests<=100?{waitingRequests:outcome.waitingRequests}:{}),elapsedMs:elapsed(start),...(["available","unavailable","unknown"].includes(outcome.deviceBackup)?{deviceBackup:outcome.deviceBackup}:{}),...(["scheduled","not_scheduled"].includes(outcome.retryState)?{retryState:outcome.retryState}:{}),...(["revision_lookup","not_attempted","matched","mismatch","lookup_failed"].includes(outcome.recovery)?{recovery:outcome.recovery}:{}),...(studioReasons.has(reasonCode)?{reasonCode}:{}),...(["personal","assessment","unknown"].includes(metadata.projectCategory)?{projectCategory:metadata.projectCategory}:{})};
    processes.delete(id);
    emit(success===true?"process_finished":"process_failed",{module,kind:success===true?"action":"error",
      state:success===true?"ok":"error",operationId:id,phase:success===true?"completed":"failed",
      errorCode:success===true?"":code(errorCode)||(name==="studio_cloud_save"?"cloud_save_failed":"unavailable"),context});
  };
  finish.progress=(stage)=>{
    if(finished||turn!==epoch||name!=="studio_cloud_save"||!saveStages.has(stage)||stage===saveStage)return;
    saveStage=stage;
    // Emit only meaningful stages, never every editor change.
    try{emit("process_progress",{module,state:"info",operationId:id,phase:"observed",context:{...fixedContext,saveStage,elapsedMs:elapsed(start)}});}catch{}
  };
  finish.correlation=correlation;
  return finish;
}
function queueDelayed(event){
  if(pending.length<MAX_DELAYED_EVENTS){pending.push(event);return;}
  // Preserve limited error evidence over normal interaction events.
  if(event.kind==="error"){
    const index=pending.findIndex(item=>item.kind!=="error");
    if(index>=0){pending.splice(index,1);pending.push(event);}
  }
}
function throttleDelay(streak){
  return Math.min(15*60000,60000*2**Math.min(4,Math.max(0,streak-1)));
}
function scheduleFlush(){
  if(!enabled||!pending.length||navigator.onLine===false||flushTimer!==null||flushing)return;
  const turn=epoch;
  flushTimer=setTimeout(()=>{
    if(turn!==epoch)return;
    flushTimer=null;void flushPending();
  },Math.max(0,blockedUntil-Date.now()));
}
async function flushPending(){
  if(flushing||!enabled||navigator.onLine===false||!pending.length)return;
  if(Date.now()<blockedUntil){scheduleFlush();return;}
  flushing=true;const flushEpoch=epoch,uid=activeUid;
  try{
    while(pending.length&&enabled&&epoch===flushEpoch&&auth.currentUser?.uid===uid&&navigator.onLine!==false){
      if(Date.now()<blockedUntil)break;
      const event=pending.shift();
      try{
        const result=await record({action:"record",event});
        if(epoch!==flushEpoch||auth.currentUser?.uid!==uid||!enabled)return;
        if(result.data?.disabled===true){pauseCollection();return;}
        consecutiveThrottle=0;
      }catch(error){
        if(epoch!==flushEpoch||auth.currentUser?.uid!==uid||!enabled)return;
        const raw=String(error?.code||"");
        if(/permission-denied|unauthenticated/.test(raw)){pauseCollection();return;}
        if(/invalid-argument/.test(raw))continue;
        // Drop a quota-rejected event; preserve future error slots and never
        // hammer the endpoint. Transient failures keep the same event ID.
        if(/resource-exhausted/.test(raw)){
          consecutiveThrottle++;blockedUntil=Date.now()+throttleDelay(consecutiveThrottle);
        }else{
          queueDelayed(event);blockedUntil=Date.now()+30000;
        }
        break;
      }
    }
  }finally{
    if(epoch===flushEpoch){flushing=false;scheduleFlush();}
  }
}
function route(){
  const candidate=location.pathname||"/";
  return allowedRoutes.test(candidate)?candidate:"";
}
function moduleForRoute(){
  const path=route().toLowerCase();
  if(/login|register|auth/.test(path))return "auth";
  if(/platform-logs|platform-operations/.test(path))return "platform";
  if(/studio|playground/.test(path))return "studio";
  if(/assessment|exam|quiz/.test(path))return "assessments";
  if(/classroom|subject|lesson/.test(path))return "classroom";
  if(/games|practice|mission/.test(path))return "games";
  if(/grade|record/.test(path))return "grades";
  if(/notification/.test(path))return "notifications";
  if(/setting|profile/.test(path))return "settings";
  if(/owner|system-users|admin-analytics/.test(path))return "platform";
  if(/school|people|enroll|registrar/.test(path))return "school";
  if(/home|index/.test(path))return "home";
  return "other";
}
function code(value){
  const raw=String(value||"").replace(/^functions\//,"");
  return allowedCodes.test(raw)?raw:"";
}
function send(event){
  if(!enabled||!activeUid||auth.currentUser?.uid!==activeUid||(event.kind==="error"?failureEventsSent>=MAX_PAGE_FAILURE_EVENTS:eventsSent>=MAX_PAGE_EVENTS))return;
  if(event.kind==="error")failureEventsSent++;else eventsSent++;
  queueDelayed(event);scheduleFlush();
}
function emit(action,{kind="action",module=moduleForRoute(),state="info",errorCode="",operationId="",phase="",context={}}={}){
  if(!enabled||!activeUid||!sessionId||(kind==="error"?failureEventsSent>=MAX_PAGE_FAILURE_EVENTS:eventsSent>=MAX_PAGE_EVENTS))return;
  const event={eventId:ID(),sessionId,kind,module,action,state,
    errorCode:kind==="error"?code(errorCode):"",route:route(),release,
    ...environment(),context:snapshotContext(context),
    ...(operationId?{operationId}:{}),...(phase?{phase}:{})};
  void send(event);
}
function diagnosticError(action,value,module=moduleForRoute(),operationId="",reasonCode=""){
  const errorCode=code(value)||"unknown";
  const safeReason=studioReasons.has(reasonCode)?reasonCode:"";
  const key=action+"|"+errorCode+"|"+safeReason+"|"+route(),now=Date.now();
  if(now-(errors.get(key)||0)<60000)return;
  errors.set(key,now);
  if(errors.size>40)errors=new Map([...errors].slice(-25));
  emit(action,{kind:"error",module,state:"error",errorCode,operationId,phase:"failed",context:safeReason?{reasonCode:safeReason}:{}});
}
function initializeSession(user){
  const key="Adminerva_diagnostic_session_"+user.uid;
  let id="",fresh=false;
  try{id=sessionStorage.getItem(key)||"";}catch{}
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){
    id=ID();fresh=true;
    try{sessionStorage.setItem(key,id);}catch{}
  }
  sessionId=id;
  if(fresh)emit("session_started",{kind:"session",state:"ok",phase:"observed"});
}
function stopPrivacyCheck(){privacyGeneration++;clearTimeout(privacyTimer);privacyTimer=null;privacyPending=false;privacyAttempt=0;}
function pauseCollection(){stopPrivacyCheck();enabled=false;pending=[];clearTimeout(flushTimer);flushTimer=null;blockedUntil=0;consecutiveThrottle=0;for(const p of processes.values())clearTimeout(p.timer);processes.clear();}
// Fail closed until a fresh server preference is confirmed. Retry only transient
// initialization failures; never collect or replay observations before authorization.
async function initializePrivacy(user,turn,check){
  const current=()=>turn===epoch&&check===privacyGeneration&&auth.currentUser?.uid===user.uid&&activeUid===user.uid;
  if(!current()||enabled||privacyPending)return;
  if(navigator.onLine===false){
    privacyTimer=setTimeout(()=>{privacyTimer=null;void initializePrivacy(user,turn,check);},60000);
    return;
  }
  privacyPending=true;
  try{
    const result=await record({action:"privacy_status"});
    if(!current()||result.data?.browserEnabled!==true)return;
    enabled=true;pageInstanceId=ID();privacyAttempt=0;
    initializeSession(user);
    emit("auth_session_observed",{kind:"session",module:"auth",state:"ok",phase:"observed"});
    emit("page_open",{kind:"navigation",state:"ok",phase:"observed"});
  }catch(error){
    if(!current()||!/unavailable|deadline-exceeded|internal|resource-exhausted|network|timeout/.test(String(error?.code||"")))return;
    if(privacyAttempt>=3)return;
    const delay=60000*2**privacyAttempt++;
    privacyTimer=setTimeout(()=>{privacyTimer=null;void initializePrivacy(user,turn,check);},delay);
  }finally{if(current())privacyPending=false;}
}
onAuthStateChanged(auth,user=>{
  stopPrivacyCheck();
  epoch++;activeUid="";sessionId="";enabled=false;eventsSent=0;failureEventsSent=0;pendingRunOperationId="";pending=[];flushing=false;clearTimeout(flushTimer);flushTimer=null;blockedUntil=0;consecutiveThrottle=0;errors.clear();for(const p of processes.values())clearTimeout(p.timer);processes.clear();
  if(!user?.emailVerified)return;
  activeUid=user.uid;void initializePrivacy(user,epoch,privacyGeneration);
});
document.addEventListener("adminerva:browser-diagnostics-disabled",()=>pauseCollection());
window.addEventListener("error",event=>{
  if(event?.target&&event.target!==window){
    diagnosticError("resource_error",String(event.target?.tagName||"resource").toLowerCase());
    return;
  }
  diagnosticError("javascript_error",event?.error?.name||"javascript_error");
},true);
window.addEventListener("unhandledrejection",event=>{
  diagnosticError("promise_error",event?.reason?.code||event?.reason?.name||"promise_error");
});
window.addEventListener("offline",()=>emit("network_offline",{kind:"system",state:"unavailable"}));
window.addEventListener("online",()=>{
  if(privacyTimer!==null&&privacyAttempt===0&&!privacyPending){
    clearTimeout(privacyTimer);privacyTimer=null;
    const user=auth.currentUser;if(user?.emailVerified)void initializePrivacy(user,epoch,privacyGeneration);
  }
  emit("network_online",{kind:"system",state:"ok",phase:"completed"});
  void flushPending();
});
document.addEventListener("adminerva:role-ready",event=>{
  if(event?.detail?.schoolId)emit("school_switched",{kind:"action",module:"school",state:"ok"});
});
document.addEventListener("adminerva:v4-project-synced",()=>emit("cloud_save_confirmed",{module:"studio",state:"ok"}));
document.addEventListener("adminerva:studio-cloud-confirmed",()=>emit("cloud_save_confirmed",{module:"studio",state:"ok"}));
document.addEventListener("adminerva:notification-opened",()=>emit("notification_opened",{kind:"notification",module:"notifications",state:"ok"}));
document.addEventListener("adminerva:studio-submitted",()=>emit("assessment_submitted",{module:"assessments",state:"ok"}));
window.addEventListener("adminerva:studio-run-recorded",event=>{
  const run=event.detail||{};
  // Completion evidence is asynchronous and does not carry the original run ID.
  // Do not infer a match to the latest click when executions can overlap.
  const operationId="";pendingRunOperationId="";
  if(run.compileSucceeded===false)diagnosticError("studio_run_failed","compile_error","studio",operationId);
  else if(run.runSucceeded===false)diagnosticError("studio_run_failed","runtime_error","studio",operationId);
  else if(run.runSucceeded===true)emit("studio_run_completed",{module:"studio",state:"ok",operationId,phase:"completed"});
});
const buttonActions={
  runBtn:["studio_run_requested","studio"],
  studioConfirmSubmit:["assessment_submit_requested","assessments"],
  evidenceSubmit:["assessment_submit_requested","assessments"],
  evidenceWithdraw:["assessment_withdraw_requested","assessments"],
  manualReviewAnalyze:["assessment_evaluate_requested","assessments"]
};
document.addEventListener("click",event=>{
  const button=event.target?.closest?.("button");
  if(!event.isTrusted||!button||button.disabled||!controls.has(button.id))return;
  const [action,module]=buttonActions[button.id]||["control_clicked",moduleForRoute()];
  const operationId=ID();
  if(action==="studio_run_requested")pendingRunOperationId=operationId;
  emit(action,{module,state:"info",operationId,phase:action==="control_clicked"?"observed":"started",context:{control:button.id}});
},true);
document.addEventListener("adminerva:diagnostic-event",event=>{
  const data=event?.detail||{};
  if(data.action==="cloud_save_failed")diagnosticError("cloud_save_failed",data.errorCode||"unavailable","studio","",data.reasonCode);
  else if(data.action==="api_failed")diagnosticError("api_failed",data.errorCode||"unavailable",
    ["studio","assessments","classroom","school","games","grades","notifications","settings","api"].includes(data.module)?data.module:"api","",data.reasonCode);
  else if(data.action==="support_report_submitted")emit("support_report_submitted",{module:"other",state:"ok"});
});
window.AdminervaDiagnostic=Object.freeze({emit,beginProcess,apiFailed:(error,module="api")=>{
  diagnosticError("api_failed",error?.code||error?.name||"unavailable",module);
}});
