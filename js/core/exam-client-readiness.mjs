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
