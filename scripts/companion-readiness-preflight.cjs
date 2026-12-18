"use strict";
// Read-only configuration summary. Never serialize environment values,
// service identities, allowlists, credentials or provider errors.
function summarizeCompanionPreflight({assessment={},handoff={},ttlState}={}){
 const a=assessment.serviceConfig?.environmentVariables||{};
 const h=handoff.serviceConfig?.environmentVariables||{};
 const yes=(env,key)=>env[key]==="true";
 const list=(env,key,pattern,max)=>{
  const raw=env[key];
  if(typeof raw!=="string")return false;
  const entries=raw.split(",").map(v=>v.trim()).filter(Boolean);
  return entries.length>0&&entries.length<=max&&entries.every(v=>pattern.test(v));
 };
 const schoolListConfigured=list(a,"ADMINERVA_EXAM_COMPANION_PILOT_SCHOOLS",/^[A-Za-z0-9_-]{1,128}$/,20);
 const passwordUidListConfigured=list(a,"ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_PILOT_UIDS",/^[A-Za-z0-9_-]{1,128}$/,20);
 const result={
  assessmentFunctionActive:assessment.state==="ACTIVE",
  nativeHandoffFunctionActive:handoff.state==="ACTIVE",
  companionConnectionEnabled:yes(a,"ADMINERVA_EXAM_COMPANION_CONNECTION_ENABLED"),
  edgeControlsDeclaredVerified:yes(a,"ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED"),
  schoolListConfigured,passwordUidListConfigured,
  androidPasswordCompanionEnabled:yes(a,"ADMINERVA_EXAM_COMPANION_ANDROID_PASSWORD_ENABLED"),
  assessmentPasswordFlagsEnabled:yes(a,"ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED")&&yes(a,"ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED"),
  handoffPasswordFlagsEnabled:yes(h,"ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED")&&yes(h,"ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED"),
  legacyPairingEnabled:yes(h,"ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED"),
  readinessGrantTtlActive:ttlState==="ACTIVE"
 };
 return {...result,configurationPrerequisitesPresent:result.assessmentFunctionActive&&result.nativeHandoffFunctionActive&&result.companionConnectionEnabled&&result.edgeControlsDeclaredVerified&&result.schoolListConfigured&&result.passwordUidListConfigured&&result.androidPasswordCompanionEnabled&&result.assessmentPasswordFlagsEnabled&&result.handoffPasswordFlagsEnabled&&result.readinessGrantTtlActive,
  liveAccountOrDeviceVerified:false,monitoringAuthorized:false};
}
module.exports={summarizeCompanionPreflight};
