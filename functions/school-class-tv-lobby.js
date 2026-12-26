"use strict";

// Public-only read-only information channels share the global code
// budget, per-channel budget, device collection, pool and lease primitives.
const {informationTarget,sameInformationScope}=require("./school-display-channel-types.js");
const {informationProjection,presentation,currentServiceInfo}=require("./school-display-channels.js");
const {eligible:queueEligible,refFor:queueRef,publicQueue}=require("./school-display-queue.js");
const {brandingProjection}=require("./school-branding.js");
const {issueDevice,deviceAccepted,renewedDeviceExpiry}=require("./school-class-tv-pairing.js");
const {MAX_ACTIVE_DEVICES,activeLeases,devicePoolRef,deviceRef,validDeviceId}=require("./school-class-tv-device-store.js");

const unavailable=()=>({paired:false});
const prefix=scope=>"schools/"+scope.schoolId+"/";
async function activeLobby({db,tx,scope}){
 const target=informationTarget(scope);
 if(!target)return null;
 const school=(await tx.get(db.doc("platform_schools/"+target.schoolId))).data();
 if(school?.tenantPurpose==="demo"||!["active","pilot"].includes(school?.state))return null;
 const config=(await tx.get(db.doc(prefix(target)+"display_channels/"+target.channelId))).data();
 if(!informationProjection(config,target.schoolId,target.channelId)?.enabled||!sameInformationScope(config,target))return null;
 return {school,config};
}
function poolRecord(scope,config,leases){return {...scope,scopeId:scope.channelId,pinEpoch:config.pinEpoch,leases};}
function audit(db,tx,scope,action,deviceId,pinEpoch,now){
 tx.create(db.collection(prefix(scope)+"display_channel_audit").doc(),{...scope,action,deviceId,pinEpoch,createdAtMs:now});
}
// This function runs inside the canonical pairing transaction, AFTER its
// global code budget and private registry lookup. Never accept caller scope.
async function pairLobby({db,tx,target,lookup,secret,time,trustedSource,pairingBudget}){
 const scope=informationTarget(target);
 if(!scope)return unavailable();
 const active=await activeLobby({db,tx,scope});
 if(!active||active.config.accessCodeKey!==lookup||active.config.pinEpoch!==target.pinEpoch||
    active.config.accessCodeFormat!==target.codeFormat)return unavailable();
 const {config}=active;
 const quotaRef=db.doc(prefix(scope)+"class_tv_pair_attempts/"+scope.channelId);
 const previous=(await tx.get(quotaRef)).data();
 if(previous&&(!sameInformationScope(previous,scope)||previous.scopeId!==scope.channelId))return unavailable();
 const budget=pairingBudget(previous,time,trustedSource);
 if(!budget)return unavailable();
 const poolRef=devicePoolRef(db,scope,scope.channelId);
 const leases=activeLeases((await tx.get(poolRef)).data(),scope,scope.channelId,config.pinEpoch,time);
 const device=leases&&leases.length<MAX_ACTIVE_DEVICES?issueDevice({scope,config,secret,now:time}):null;
 tx.set(quotaRef,{...scope,scopeId:scope.channelId,...budget});
 if(!device)return unavailable();
 const {deviceId,expiresAtMs}=device.credential;
 tx.set(poolRef,poolRecord(scope,config,[...leases,{deviceId,expiresAtMs}]));
 tx.create(deviceRef(db,scope,deviceId),{...device.record,scopeId:scope.channelId});
 audit(db,tx,scope,"display_device_paired",deviceId,config.pinEpoch,time);
 return {paired:true,...scope,...device.credential};
}
async function authorizedLobby({db,tx,input,secret,now}){
 const scope=informationTarget(input);
 if(!scope||!validDeviceId(input.deviceId)||typeof input.token!=="string"||! /^[A-Za-z0-9_-]{43}$/.test(input.token))return null;
 const active=await activeLobby({db,tx,scope});
 if(!active)return null;
 const {config,school}=active;
 const ref=deviceRef(db,scope,input.deviceId),record=(await tx.get(ref)).data();
 if(record?.scopeId!==scope.channelId||!deviceAccepted({scope,config,record,secret,deviceId:input.deviceId,token:input.token,now}))return null;
 const poolRef=devicePoolRef(db,scope,scope.channelId);
 const leases=activeLeases((await tx.get(poolRef)).data(),scope,scope.channelId,config.pinEpoch,now);
 if(!leases?.some(row=>row.deviceId===input.deviceId&&row.expiresAtMs===record.expiresAtMs))return null;
 return {scope,config,school,ref,record,poolRef,leases};
}
const safeText=(value,max)=>typeof value==="string"?value.replace(/[\u0000-\u001f\u007f-\u009f]/g," ").trim().slice(0,max):"";
// Read only explicitly approved public-display notices from the canonical
// Communications collection. No internal audience or legacy scalar fallback.
async function publicDisplayNotices({db,tx,scope,now}){
 const page=await tx.get(db.collection(prefix(scope)+"school_announcements")
   .where("status","==","published").where("audiences","array-contains-any",["public_display"])
   .where("expiresAt",">",now).orderBy("expiresAt","asc").limit(48));
 const items=[];
 for(const doc of page.docs){
   const row=doc.data(),publishedAt=row?.publishedAt?.toMillis?.();
   if(row?.scope!=="school"||row.schoolId!==scope.schoolId||row.status!=="published"||
      !Array.isArray(row.audiences)||row.audiences.length!==1||row.audiences[0]!=="public_display"||
      !Number.isSafeInteger(publishedAt)||publishedAt<=0||publishedAt>now||
      !Number.isSafeInteger(row.expiresAt)||row.expiresAt<=now||
      (row.scheduledAt!=null&&(!Number.isSafeInteger(row.scheduledAt)||row.scheduledAt>now))||
      row.notify!==false||row.pinned!==false||row.tickerUntil!==null||
      typeof row.title!=="string"||row.title.length>100||typeof row.body!=="string"||row.body.length>300)continue;
   // Missing/null target is the original all-public-displays contract.
   // Invalid or unsupported explicit destinations fail closed.
   const targets=row.publicDisplayTargets;
   // Classroom is an explicit opt-in; legacy all-public notices retain their original audience.
   if(scope.channelType==="classroom"&&(!Array.isArray(targets)||!targets.includes("classroom")))continue;
   if(targets!=null){
     const supported=new Set(["classroom","lobby","faculty","registrar","finance","canteen","library","school_store","school_admin"]);
     if(!Array.isArray(targets)||!targets.length||targets.length>supported.size||new Set(targets).size!==targets.length||
        targets.some(type=>type!=="all"&&!supported.has(type))||(targets.includes("all")&&targets.length!==1)||
        !(targets.includes("all")||targets.includes(scope.channelType)))continue;
   }
   const title=safeText(row.title,100),body=safeText(row.body,300);
   let event=null;
    if(row.publicEvent!=null){
      const value=row.publicEvent;
      if(typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="endsAt,startsAt"||
         !Number.isSafeInteger(value.startsAt)||value.startsAt<=0||!Number.isSafeInteger(value.endsAt)||value.endsAt>8640000000000000||
         value.startsAt>=value.endsAt||value.endsAt-value.startsAt>31*86400000||value.endsAt<row.expiresAt||value.endsAt<=now)continue;
      event={startsAt:value.startsAt,endsAt:value.endsAt};
    }
    if(title&&body)items.push({title,body,visibleUntil:row.expiresAt,...(event?{event}:{})});
    if(items.length===12)break;
 }
 return items;
}
async function lobbyFeed({db,tx,input,secret,now,queueEnabled=false}){
 const lease=await authorizedLobby({db,tx,input,secret,now});
 if(!lease)return null;
 const {scope,config,school,ref,record,poolRef,leases}=lease;
 const profile=(await tx.get(db.doc(prefix(scope)+"configuration/profile"))).data();
 if(profile&&profile.schoolId!==scope.schoolId)return null;
 const branding=brandingProjection((await tx.get(db.doc(prefix(scope)+"configuration/branding"))).data(),scope.schoolId);
 // Institution identity and explicit public-display publications only.
 const schoolName=safeText(profile?.officialName,160)||safeText(school.displayName,160);
 if(!schoolName)return null;
 const timeZone=profile?.timezone||"Asia/Manila";
 if(typeof timeZone!=="string"||timeZone.length>80)return null;
 let date;
 try{
   const parts=Object.fromEntries(new Intl.DateTimeFormat("en",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(({type,value})=>[type,value]));
   date=parts.year+"-"+parts.month+"-"+parts.day;
 }catch{return null;}
 const items=await publicDisplayNotices({db,tx,scope,now});
  const serviceInfo=currentServiceInfo(config.serviceInfo,now);
  const queue=queueEnabled&&queueEligible(scope)?publicQueue((await tx.get(queueRef(db,scope))).data(),scope,now):null;
 const renewed=renewedDeviceExpiry(record,now),expiresAtMs=renewed??record.expiresAtMs;
 if(renewed){
   tx.set(ref,{...record,expiresAtMs,renewedAtMs:now});
   tx.set(poolRef,poolRecord(scope,config,leases.map(row=>row.deviceId===input.deviceId?{...row,expiresAtMs}:row)));
   audit(db,tx,scope,"display_device_renewed",input.deviceId,config.pinEpoch,now);
 }
 return {channelType:scope.channelType,displayMode:scope.displayMode,label:safeText(config.name,100),schoolName,schoolShortName:safeText(profile?.shortName,60),timeZone,date,
   schoolLogo:branding?.logo??null,presentation:presentation(config.presentation),serviceInfo,queue,serverNow:now,validUntil:Math.min(now+30000,expiresAtMs,serviceInfo?.statusUntil??Infinity,queue?.expiresAt??Infinity,...items.map(item=>item.visibleUntil)),leaseExpiresAtMs:expiresAtMs,itemState:"ready",items};
}
async function releaseLobby({db,tx,input,secret,now}){
 const lease=await authorizedLobby({db,tx,input,secret,now});
 if(!lease)return null;
 const {scope,config,record,ref,poolRef,leases}=lease;
 tx.set(ref,{...scope,scopeId:scope.channelId,deviceId:input.deviceId,pinEpoch:config.pinEpoch,state:"revoked",expiresAtMs:record.expiresAtMs,revokedAtMs:now});
 tx.set(poolRef,poolRecord(scope,config,leases.filter(row=>row.deviceId!==input.deviceId)));
 audit(db,tx,scope,"display_device_released",input.deviceId,config.pinEpoch,now);
 return {released:true};
}
module.exports={pairLobby,lobbyFeed,releaseLobby,publicDisplayNotices};
