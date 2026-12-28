/** Presentation-only exam readiness; never authorizes monitoring, pairing, or grading. */
import {describeAppClient,CLIENT_PROTOCOL} from "./app-compatibility.mjs";
const id=(value,max=128)=>typeof value==="string"&&value.length<=max&&/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);
const validScope=value=>Boolean(value&&id(value.schoolId)&&id(value.offeringId,330)&&id(value.taskId)&&
 Number.isSafeInteger(value.sessionEpoch)&&value.sessionEpoch>0);
const sameScope=(a,b)=>validScope(a)&&validScope(b)&&["schoolId","offeringId","taskId","sessionEpoch"].every(key=>a[key]===b[key]);
/**
 * session and policy are presentation snapshots from the existing verified exam
 * service (not client claims). This module cannot establish server authority.
 * No device permissions are requested and no monitoring events are emitted.
 */
export function describeExamClientReadiness({client,session,policy,notice}={}){
 const descriptor=describeAppClient(client);
 const result=(reason)=>({clientKind:descriptor.kind,reason,monitoringActive:false,
  companionAvailable:false,studioBlocked:false});
 if(descriptor.kind!=="web"){
  if(descriptor.protocol!==CLIENT_PROTOCOL)return result("incompatible-client");
  if(descriptor.channel!=="release")return result("preview-or-unreleased-client");
  if(descriptor.kind!=="desktop")return result("mobile-companion-unsupported");
 }
 if(!validScope(session)||session.open!==true)return result("no-open-exam");
 if(!sameScope(session,policy)||policy.enabled!==true)return result("policy-unavailable");
 if(!sameScope(session,notice)||notice.acknowledged!==true||
    !id(policy.noticeRevision)||notice.noticeRevision!==policy.noticeRevision)return result("notice-required");
 // No authorized, signed Companion pairing or event endpoint is implemented.
 return result(descriptor.kind==="desktop"?"companion-not-paired":"browser-foundation-only");
}

/** Describes local client availability, never a verified connection or grant.
 * The optional host status contains no identity, device inventory or permissions.
 */
export function describeCompanionConnection({client,hostStatus}={}){
 const descriptor=describeAppClient(client);
 const result=(state,label,checkHost=false)=>({state,label,checkHost,monitoringActive:false,companionAvailable:false,studioBlocked:false});
 if(descriptor.kind==="web")return result("browser","Companion unavailable in the browser.");
 if(descriptor.protocol!==CLIENT_PROTOCOL)return result("incompatible","Companion unavailable: incompatible app version.");
 if(descriptor.channel==="public-preview"||descriptor.channel==="unknown")
  return result("preview","Companion unavailable in this preview.");
 const mobile=descriptor.kind==="android"||descriptor.kind==="ios";
 if(hostStatus?.protocol===CLIENT_PROTOCOL&&hostStatus.connection==="unavailable"&&
    hostStatus.reason==="monitoring-not-released"&&hostStatus.monitoringActive===false&&
    hostStatus.captureActive===false&&hostStatus.permissionsRequested===false)
  return mobile?result("mobile","Integrated mobile Companion is inactive; no capture is active. Mobile capabilities are limited."):
   result("disabled","Desktop app reports Companion is not released; no capture is active.");
 return mobile?result("mobile","Integrated mobile Companion is unavailable in this build; mobile capabilities are limited.",true):
  result("unavailable","Companion connection unavailable in this build.",true);
}

// Local, non-authoritative readiness lease. Never send this to a monitoring endpoint.
// Native host status is a diagnostic response, not attestation or OS permission.
export const COMPANION_READINESS_MS=30000;
export function createCompanionReadinessLease({now=()=>Date.now(),onChange=()=>{},schedule=(fn,ms)=>setTimeout(fn,ms),cancel=timer=>clearTimeout(timer)}={}){
 let lease=null,timer=null;
 function clear(){
  if(timer!==null)cancel(timer);timer=null;
  if(lease){lease=null;onChange(null);}
 }
 function current(scopeKey){
  if(lease&&(lease.scopeKey!==scopeKey||now()>=lease.expiresAt))clear();
  return lease;
 }
 function establish(scopeKey,client,hostStatus){
  clear();
  const status=describeCompanionConnection({client,hostStatus});
  if(typeof scopeKey!=="string"||!scopeKey||status.checkHost||
     !["disabled","mobile"].includes(status.state)||hostStatus?.reason!=="monitoring-not-released")return null;
  lease=Object.freeze({scopeKey,expiresAt:now()+COMPANION_READINESS_MS,clientKind:describeAppClient(client).kind,
    monitoringActive:false,companionAvailable:false,studioBlocked:false});
  timer=schedule(clear,COMPANION_READINESS_MS);onChange(lease);return lease;
 }
 return {establish,current,clear};
}
