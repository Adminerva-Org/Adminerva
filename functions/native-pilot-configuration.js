"use strict";
// A reviewed rollout is independent of Store registration or a successful build.
// Environment values are server-only. Never export them to a renderer or logs.
function nativePilotConfiguration(env=process.env){
 const secret=typeof env.ADMINERVA_NATIVE_HANDOFF_RATE_SECRET==="string"?env.ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"";
 const entries=typeof env.ADMINERVA_NATIVE_PILOT_UIDS==="string"?env.ADMINERVA_NATIVE_PILOT_UIDS.split(",").map(v=>v.trim()).filter(Boolean):[];
 const validUids=entries.length>0&&entries.every(uid=>uid.length<=128&&!/[\x00-\x1f\x7f]/.test(uid));
 const accounts=new Set(validUids?entries:[]);
 const platforms=new Set([
  ...(env.ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED==="true"?["desktop"]:[]),
  ...(env.ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED==="true"?["android"]:[]),
  ...(env.ADMINERVA_NATIVE_IOS_PILOT_ENABLED==="true"?["ios"]:[])
 ]);
 const enabled=env.ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED==="true"&&
  env.ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED==="true"&&Buffer.byteLength(secret,"utf8")>=32&&accounts.size>0&&platforms.size>0;
 return Object.freeze({
  enabled:()=>enabled,
  clientKindEnabled:kind=>enabled&&platforms.has(kind),
  pilotAccountAllowed:uid=>enabled&&typeof uid==="string"&&accounts.has(uid),
  rateSecret:secret
 });
}
module.exports={nativePilotConfiguration};
