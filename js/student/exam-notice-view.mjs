/** Informational text only. Never starts observation or blocks Studio. */
import {describeCompanionConnection,createCompanionReadinessLease} from "../core/exam-client-readiness.mjs?v=20261204-companion-lease1";
const readinessLabels=Object.freeze({
 "pilot-disabled":"Readiness connection is not enabled for this school.",
 "notice-required":"An approved informational notice is required for this session.",
 "client-not-eligible":"This account or app is not eligible for the restricted readiness pilot.",
 "stopped":"The teacher stopped readiness connections for this session.",
 "eligible":"Optional readiness connection available; account access is rechecked when you connect."
});
const key=scope=>scope?JSON.stringify([scope.schoolId,scope.offeringId,scope.taskId,scope.sessionEpoch,scope.uid,scope.projectId]):"";
export function createExamNoticeView({scope,read,render,client=()=>undefined,readHost,renderCompanion=()=>{},renderIntegrity=()=>{},leaseOptions={},connectionAction,renderConnection=()=>{},now=()=>Date.now(),makeAttemptId=()=>crypto.randomUUID()}){
 let generation=0,activeKey="",eligible=null,connected=null,pendingAttempt=null,busy=false,expiry=null;
 const stopExpiry=()=>{if(expiry!==null)clearTimeout(expiry);expiry=null;};
 function showConnection(){renderConnection(eligible?{connected:Boolean(connected),recovering:Boolean(pendingAttempt),busy,kind:eligible.nativeKind}:null);}
 function release(record){if(record&&typeof connectionAction==="function")Promise.resolve().then(()=>connectionAction(record.scope,"exam_companion_disconnect",{connectionId:record.id})).catch(()=>{});}
 function resetConnection(){const old=connected;connected=null;pendingAttempt=null;eligible=null;busy=false;stopExpiry();showConnection();release(old);}
 function validReply(reply,expected){const s=reply?.session;return reply?.monitoringActive===false&&reply?.studioBlocked===false&&s?.open===true&&s.schoolId===expected.schoolId&&s.offeringId===expected.offeringId&&s.taskId===expected.taskId&&s.sessionEpoch===expected.sessionEpoch;}
 function validConnection(c,kind){return c?.state==="connected"&&c.nativeKind===kind&&c.nativeLoginVerified===true&&c.deviceAttested===false&&c.monitoringAuthorized===false&&typeof c.connectionId==="string"&&Boolean(c.connectionId)&&Number.isSafeInteger(c.remainingMs)&&c.remainingMs>0&&c.remainingMs<=60000;}
 async function toggleConnection(){
  refreshScope();
  if(!eligible||busy||typeof connectionAction!=="function"||key(scope())!==activeKey)return;
  if(!connected&&!lease.current(activeKey))return;
  const turn=generation,current=scope(),old=connected,startedAt=now();busy=true;showConnection();
  try{
   if(old){connected=null;stopExpiry();await connectionAction(current,"exam_companion_disconnect",{connectionId:old.id});if(turn===generation&&key(scope())===activeKey)renderCompanion("Disconnected. Monitoring is off.");return;}
   const recovering=Boolean(pendingAttempt);
   const attempt=pendingAttempt||{id:makeAttemptId(),startedAt};
   pendingAttempt=attempt;
   const reply=await connectionAction(current,recovering?"exam_companion_connection_check":"exam_companion_connect",recovering?{attemptId:attempt.id}:{confirmConnectionOnly:true,attemptId:attempt.id});
   const c=reply?.connection,record=typeof c?.connectionId==="string"&&c.connectionId?{scope:current,id:c.connectionId}:null;
   if(turn!==generation||key(scope())!==activeKey){release(record);return;}
   pendingAttempt=null;
   if(!validReply(reply,current)||!validConnection(c,eligible.nativeKind)||!record){release(record);eligible=null;renderCompanion("No verified readiness connection. Close and reopen to check again. Monitoring is off.");return;}
   const remaining=Math.max(0,Math.min(c.remainingMs-Math.max(0,now()-startedAt),60000-Math.max(0,now()-attempt.startedAt)));
   if(!remaining){release(record);eligible=null;renderCompanion("Connection expired in transit. Close and reopen to check again. Monitoring is off.");return;}
   connected={...record,expiresAt:now()+remaining};
   expiry=setTimeout(()=>{if(turn!==generation)return;connected=null;expiry=null;eligible=null;renderCompanion("Connection expired. Close and reopen to check again. Monitoring is off.");showConnection();},remaining);
   renderCompanion("Connected for exam readiness only. Monitoring is off.");
  }catch{if(turn===generation&&key(scope())===activeKey){connected=null;stopExpiry();if(!pendingAttempt)eligible=null;renderCompanion(pendingAttempt?"Connection result not confirmed. Check the existing attempt; no new connection will be created. Exam access and saving are unchanged.":"Disconnection could not be confirmed; any grant expires automatically. Exam access and saving are unchanged.");}}
  finally{if(turn===generation){busy=false;if(!connected&&!lease.current(activeKey)){pendingAttempt=null;eligible=null;}showConnection();}}
 }
 const lease=createCompanionReadinessLease({...leaseOptions,onChange:state=>{
  if(!state&&activeKey&&!connected&&!busy){eligible=null;pendingAttempt=null;showConnection();renderCompanion("Native readiness check expired. Close and reopen to check again. Monitoring is off.");}
 }});
 function clear(){generation++;activeKey="";resetConnection();lease.clear();render("");renderCompanion("");renderIntegrity("");}
 function refreshScope(){
  if(activeKey&&activeKey!==key(scope()))clear();
  else if(activeKey){lease.current(activeKey);if(connected&&now()>=connected.expiresAt){connected=null;eligible=null;stopExpiry();renderCompanion("Connection expired. Close and reopen to check again. Monitoring is off.");showConnection();}}
 }
 function dismiss(){if(!connected)clear();}
 async function open(){
  refreshScope();
  if(busy)return;
  if(connected&&key(scope())===activeKey){
   const current=scope(),old=connected,turn=generation,startedAt=now();busy=true;showConnection();
   try{
    const reply=await connectionAction(current,"exam_companion_connection_check",{connectionId:old.id});
    if(turn!==generation||key(scope())!==activeKey||connected!==old)return;
    const c=reply?.connection;
    if(!validReply(reply,current)||!validConnection(c,eligible?.nativeKind)||c.connectionId!==old.id||now()>=old.expiresAt||c.remainingMs<=Math.max(0,now()-startedAt))throw Error("Connection unavailable");
    renderCompanion("Connected for exam readiness only. Monitoring is off.");
   }catch{if(turn===generation&&connected===old){resetConnection();renderIntegrity("Integrity status could not be reverified. No observation is started by this check.");renderCompanion("Connection no longer verified. Close and reopen to check availability.");}}
   finally{if(turn===generation){busy=false;showConnection();}}
   return;
  }
  clear();
  const current=scope();
  if(!current){render("School notice is available once the exam session is verified.");return;}
  const turn=++generation;activeKey=key(current);render("Checking the school notice…");renderIntegrity("Checking examination integrity status…");
  try{
   const result=await read(current);
   if(turn!==generation||key(scope())!==activeKey)return;
   const session=result?.session;
   if(result?.monitoringActive!==false||session?.open!==true||session.schoolId!==current.schoolId||
      session.offeringId!==current.offeringId||session.taskId!==current.taskId||session.sessionEpoch!==current.sessionEpoch){
    render("School notice could not be verified. Exam controls are unchanged.");renderIntegrity("Integrity status could not be verified. No observation is started by this check.");return;
   }
   renderIntegrity("Monitoring off · readiness is not observation. The integrity incident review interface is not available for this session.");
   const notice=result.notice;
   if(notice?.informationalOnly===true&&notice.sessionEpoch===current.sessionEpoch&&Number.isSafeInteger(notice.draftRevision)&&notice.draftRevision>0&&typeof notice.text==="string"&&notice.text.length>0&&notice.text.length<=2000)
    render("School notice · informational only (revision "+notice.draftRevision+")\n"+notice.text);
   else render("No approved school notice for this session.");
   // The notice never depends on a native bridge response. No device identifier,
   // user identity or session token is passed to the optional status method.
   const local=client(),initial=describeCompanionConnection({client:local});
   renderCompanion(initial.label);
   if(initial.checkHost&&typeof readHost==="function"){
    try{
     const hostStatus=await readHost();
     if(turn===generation&&key(scope())===activeKey){
      const status=describeCompanionConnection({client:local,hostStatus});
      const ready=lease.establish(activeKey,local,hostStatus);
      const readiness=result.connectionReadiness;
      const explanation=readiness?.monitoringActive===false&&Object.hasOwn(readinessLabels,readiness.state)?readinessLabels[readiness.state]:"";
      renderCompanion(ready?"Native app status checked · "+status.label+(explanation?" "+explanation:""):status.label);
      if(ready&&(!result.connectionReadiness||result.connectionReadiness.state==="eligible"&&result.connectionReadiness.monitoringActive===false)&&result.connectionPilot?.eligible===true&&result.connectionPilot.monitoringAuthorized===false&&result.connectionPilot.nativeKind===ready.clientKind&&typeof connectionAction==="function"){eligible=result.connectionPilot;showConnection();}
     }
    }catch{/* An absent or failed host leaves the conservative unavailable state. */}
   }
  }catch{
   if(turn===generation&&key(scope())===activeKey){render("School notice unavailable. Close and reopen to retry. Exam controls are unchanged.");renderIntegrity("Integrity status unavailable. No observation is started by this check.");}
  }
 }
 return {open,clear,dismiss,refreshScope,toggleConnection};
}
