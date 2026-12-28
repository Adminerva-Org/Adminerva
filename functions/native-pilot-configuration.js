"use strict";
const {activeRoles,platformAuthority,listVerifiedSchools,isDemoIdentityReservation}=require("./tenant-access.js");
// A reviewed rollout is independent of Store registration or a successful build.
// Environment values are server-only. Never export them to a renderer or logs.
function nativePilotConfiguration(env=process.env,{db}={}){
 const secret=typeof env.ADMINERVA_NATIVE_HANDOFF_RATE_SECRET==="string"?env.ADMINERVA_NATIVE_HANDOFF_RATE_SECRET:"";
 function exactPilotUids(name){
  const entries=typeof env[name]==="string"?env[name].split(",").map(v=>v.trim()).filter(Boolean):[];
  return new Set(entries.length>0&&entries.length<=20&&entries.every(uid=>uid.length<=128&&!/[\/\x00-\x1f\x7f]/.test(uid))?entries:[]);
 }
 const pushUids=exactPilotUids("ADMINERVA_NATIVE_PUSH_UIDS"),resumeUids=exactPilotUids("ADMINERVA_NATIVE_RESUME_UIDS");
 const edge=env.ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED==="true"&&Buffer.byteLength(secret,"utf8")>=32;
 const entries=typeof env.ADMINERVA_NATIVE_PILOT_UIDS==="string"?env.ADMINERVA_NATIVE_PILOT_UIDS.split(",").map(v=>v.trim()).filter(Boolean):[];
 const validUids=entries.length>0&&entries.every(uid=>uid.length<=128&&!/[\x00-\x1f\x7f]/.test(uid));
 const accounts=new Set(validUids?entries:[]);
 const platforms=new Set([
  ...(env.ADMINERVA_NATIVE_DESKTOP_PILOT_ENABLED==="true"?["desktop"]:[]),
  ...(env.ADMINERVA_NATIVE_ANDROID_PILOT_ENABLED==="true"?["android"]:[]),
  ...(env.ADMINERVA_NATIVE_IOS_PILOT_ENABLED==="true"?["ios"]:[])
 ]);
 // A school-scoped production rollout is Android-only and independent of
 // the legacy per-UID pilot. No client-supplied school or role is trusted.
 const schoolEntries=typeof env.ADMINERVA_NATIVE_ANDROID_RELEASE_SCHOOLS==="string"?env.ADMINERVA_NATIVE_ANDROID_RELEASE_SCHOOLS.split(",").map(v=>v.trim()).filter(Boolean):[];
 const releaseSchools=schoolEntries.length>0&&schoolEntries.length<=20&&schoolEntries.every(id=>/^[a-z][a-z0-9-]{1,63}$/.test(id))?[...new Set(schoolEntries)]:[];
 const releaseAndroid=env.ADMINERVA_NATIVE_ANDROID_RELEASE_ENABLED==="true"&&releaseSchools.length>0&&typeof db?.doc==="function";
 const enabled=env.ADMINERVA_NATIVE_AUTH_HANDOFF_ENABLED==="true"&&
  env.ADMINERVA_NATIVE_EDGE_CONTROLS_VERIFIED==="true"&&Buffer.byteLength(secret,"utf8")>=32&&((accounts.size>0&&platforms.size>0)||releaseAndroid);
 // Existing verified platform administrators may test native password admission
 // independently of school-wide rollout. No school membership or role is granted.
 const ownerPasswordPilot=env.ADMINERVA_NATIVE_ANDROID_OWNER_PASSWORD_PILOT_ENABLED==="true"&&typeof db?.doc==="function";
 // Password-only rollout follows canonical verified memberships, never opens anonymous pairing.
 const schoolPasswordRollout=env.ADMINERVA_NATIVE_ANDROID_SCHOOL_PASSWORD_ENABLED==="true"&&typeof db?.doc==="function"&&typeof db?.collection==="function";
 const passwordEnabled=env.ADMINERVA_NATIVE_ANDROID_PASSWORD_ENABLED==="true"&&Buffer.byteLength(secret,"utf8")>=32&&((accounts.size>0&&platforms.has("android"))||releaseAndroid||ownerPasswordPilot||schoolPasswordRollout);
 async function accountAllowed(uid,kind){
  if(typeof uid!=="string"||!uid||uid.length>128||/[\/\x00-\x1f\x7f]/.test(uid))return false;
  if(db?.doc){
   const designation=await db.doc("platform_test_accounts/"+uid).get();
   if(designation.exists&&isDemoIdentityReservation(designation.data()))return false;
  }
  if(kind==="android"&&releaseAndroid){
   // Existing canonical school and membership records only; no platform-admin
   // synthetic override and no email-domain inference. A login grants no role.
   const grants=await Promise.all(releaseSchools.map(async schoolId=>{
    const [school,member]=await Promise.all([db.doc("platform_schools/"+schoolId).get(),db.doc("schools/"+schoolId+"/memberships/"+uid).get()]);
    const s=school.exists?school.data():null,m=member.exists?member.data():null;
    return s?.tenantPurpose!=="demo"&&["active","pilot"].includes(s?.state)&&s.productionAuthorized===true&&m?.schoolId===schoolId&&activeRoles(m).length>0;
   }));
   return grants.some(Boolean);
  }
  return platforms.has(kind)&&accounts.has(uid);
 }
 return Object.freeze({
  enabled:()=>enabled,
  clientKindEnabled:kind=>enabled&&((accounts.size>0&&platforms.has(kind))||(kind==="android"&&releaseAndroid)),
  nativeAccountAllowed:async(uid,kind)=>enabled&&await accountAllowed(uid,kind),
  passwordEnabled:()=>passwordEnabled,
  passwordAccountAllowed:async(uid,request)=>{
   if(!passwordEnabled||request?.auth?.uid!==uid||request?.auth?.token?.email_verified!==true)return false;
   if(await accountAllowed(uid,"android"))return true;
   if(ownerPasswordPilot&&(await platformAuthority({db,request})).platformAdmin===true)return true;
   if(!schoolPasswordRollout)return false;
   const schools=await listVerifiedSchools({db,request});
   // The operator enabled password-only pilot access for existing members.
   // Pilot schools deliberately have productionAuthorized=false; do not promote
   // them or impose production-only requirements on their existing web access.
   return schools.some(s=>s.platformOverride!==true&&
    (s.schoolState==="pilot"||(s.schoolState==="active"&&s.productionAuthorized===true))&&
    s.roles.some(r=>["school_admin","registrar","teacher","student"].includes(r)));
  },
  nativePushEnabled:()=>edge&&env.ADMINERVA_NATIVE_PUSH_REGISTRATION_ENABLED==="true"&&pushUids.size>0&&(enabled||passwordEnabled),
  nativePushDeliveryEnabled:()=>edge&&env.ADMINERVA_NATIVE_PUSH_REGISTRATION_ENABLED==="true"&&env.ADMINERVA_NATIVE_PUSH_DELIVERY_ENABLED==="true"&&pushUids.size>0&&(enabled||passwordEnabled),
  nativePushAccountAllowed:(uid,kind)=>kind==="android"&&pushUids.has(uid),
  persistentResumeEnabled:()=>edge&&passwordEnabled&&env.ADMINERVA_NATIVE_DEVICE_RESUME_ENABLED==="true"&&resumeUids.size>0,
  persistentResumeAccountAllowed:uid=>resumeUids.has(uid),
  pilotAccountAllowed:uid=>enabled&&typeof uid==="string"&&accounts.has(uid),
  rateSecret:secret
 });
}
module.exports={nativePilotConfiguration};
