"use strict";

// Canonical channel identity contract. The registry is deliberately shared with
// classroom access codes; no public department routes are enabled in this slice.
const {createHash,randomBytes}=require("node:crypto");
const {verifiedUid,checkedSchoolId,activeRoles,TenantAccessError}=require("./tenant-access.js");
const {accessCodeFormat,FORMATS,allocateCode,recoverCode,codeRef,codeKey,codeIndexRecord,retiredCodeIndexRecord}=require("./school-class-tv-access-code.js");
const {activeLeases,devicePoolRef,deviceRef,validDeviceId,MAX_ACTIVE_DEVICES}=require("./school-class-tv-device-store.js");
const {sameInformationScope}=require("./school-display-channel-types.js");
const {authorizedDisplayDepartments}=require("./staff-appointments.js");
const ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const CHANNEL_ID=/^[a-f0-9]{32}$|^[a-f0-9]{64}$/;
const {validMode,channelCatalog,departmentalScope,informationTarget,informationRuntimeAllowed}=require("./school-display-channel-types.js");
const key=(yearId,sectionId)=>createHash("sha256").update(JSON.stringify([yearId,sectionId])).digest("hex");
const positive=value=>Number.isSafeInteger(value)&&value>0;

// A pure classifier for server-loaded private index records. It does NOT
// authorize a channel or a device. Handler dispatch must independently check
// the canonical target, scope, generation, active status and ownership.
function resolveAccessCodeTarget(row,code){
 const format=accessCodeFormat(code);
 if(!format||!row||(row.state!==undefined&&row.state!=="active")||typeof row.schoolId!=="string"||!ID.test(row.schoolId)||!positive(row.pinEpoch))return null;
 const untyped=row.schemaVersion===undefined;
 let channelType=row.channelType,displayMode=row.displayMode,channelId=row.channelId;
 if(untyped){
  if(format!==FORMATS.numeric||row.codeFormat!==undefined||channelId!==undefined||
     !((channelType===undefined&&displayMode===undefined)||(channelType==="classroom"&&displayMode==="operational_tv")))return null;
  channelType="classroom";displayMode="operational_tv";
 }else if(row.schemaVersion!==2||row.codeFormat!==format||!validMode(channelType,displayMode)||
    typeof channelId!=="string"||!CHANNEL_ID.test(channelId)||!Number.isSafeInteger(row.issuedAtMs)||row.issuedAtMs<0)return null;
 if(channelType==="classroom"){
  if(typeof row.yearId!=="string"||!ID.test(row.yearId)||typeof row.sectionId!=="string"||!ID.test(row.sectionId))return null;
  const expected=key(row.yearId,row.sectionId);
  if(!untyped&&channelId!==expected)return null;
  return {schoolId:row.schoolId,channelId:expected,channelType,displayMode,yearId:row.yearId,sectionId:row.sectionId,pinEpoch:row.pinEpoch,codeFormat:format};
 }
 // Future non-classroom codes may only use the dedicated stable channel ID;
 // classroom-shaped fields never imply or grant access.
 const department=departmentalScope(row);
 if(untyped||!department||format!==FORMATS.alphanumeric)return null;
 return {...department,pinEpoch:row.pinEpoch,codeFormat:format};
}

const {QUEUE_ACTIONS,eligible:queueEligible,manageQueue,closeOnDisable}=require("./school-display-queue.js");
const ACTIONS=new Set([...QUEUE_ACTIONS,"display_channel_catalog","create_display_channel_draft","update_display_channel_draft","archive_display_channel_draft","activate_display_channel","rotate_display_channel_code","reveal_display_channel_code","disable_display_channel","display_channel_devices","revoke_display_channel_device","update_display_channel_presentation","update_display_channel_service_info"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const clean=(value,max,required=false)=>{
 if(typeof value!=="string"||/[\u0000-\u001f\u007f]/.test(value)||value.trim().length>max||(required&&!value.trim()))deny("invalid-argument","Enter valid channel details.");
 return value.trim();
};
function draftFields(input){
 if(!validMode(input.channelType,input.displayMode)||input.channelType==="classroom")deny("invalid-argument","Choose a planned departmental display type and mode.");
 return {channelType:input.channelType,displayMode:input.displayMode,name:clean(input.name,100,true),location:clean(input.location??"",120)};
}
const THEMES=new Set(["midnight","ocean","forest","burgundy","light"]);
const LAYOUTS=new Set(["board","spotlight"]);
const DEFAULT_PRESENTATION=Object.freeze({welcome:"Welcome",theme:"midnight",layout:"board",rotationSeconds:15});
function presentation(value){
 if(value===undefined)return {...DEFAULT_PRESENTATION};
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="layout,rotationSeconds,theme,welcome"||
    typeof value.welcome!=="string"||!value.welcome.trim()||value.welcome!==value.welcome.trim()||value.welcome.length>100||/[\u0000-\u001f\u007f]/.test(value.welcome)||!THEMES.has(value.theme)||!LAYOUTS.has(value.layout)||!Number.isInteger(value.rotationSeconds)||value.rotationSeconds<10||value.rotationSeconds>60)return null;
 return {welcome:value.welcome,theme:value.theme,layout:value.layout,rotationSeconds:value.rotationSeconds};
}
const SERVICE_STATES=new Set(["information_only","open","limited","closed"]);
function serviceInfo(value){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="hours,instructions,status,statusUntil")return null;
 if(typeof value.hours!=="string"||value.hours.length>120||value.hours!==value.hours.trim()||
    typeof value.instructions!=="string"||value.instructions.length>180||value.instructions!==value.instructions.trim()||
    /[\u0000-\u001f\u007f-\u009f]/.test(value.hours+value.instructions)||!SERVICE_STATES.has(value.status))return null;
 if(value.status==="information_only"?value.statusUntil!==null||(!value.hours&&!value.instructions):
    !Number.isSafeInteger(value.statusUntil)||value.statusUntil<=0||value.statusUntil>8640000000000000)return null;
 return {hours:value.hours,instructions:value.instructions,status:value.status,statusUntil:value.statusUntil};
}
function currentServiceInfo(value,now){
 const settings=serviceInfo(value);
 if(!settings)return null;
 if(settings.statusUntil!==null&&settings.statusUntil<=now){
   if(!settings.hours&&!settings.instructions)return null;
   return {...settings,status:"information_only",statusUntil:null};
 }
 return settings;
}
const DRAFT_FIELDS=new Set(["schoolId","channelId","schemaVersion","revision","status","enabled","channelType","displayMode","name","location","createdAtMs","updatedAtMs","presentation","serviceInfo"]);
function draftProjection(row,schoolId,id){
 if(!row||Object.keys(row).some(field=>!DRAFT_FIELDS.has(field))||row.schoolId!==schoolId||row.channelId!==id||typeof id!=="string"||! /^[a-f0-9]{32}$/.test(id)||
    row.schemaVersion!==1||!positive(row.revision)||!Number.isSafeInteger(row.createdAtMs)||row.createdAtMs<0||!Number.isSafeInteger(row.updatedAtMs)||row.updatedAtMs<row.createdAtMs||!["draft","archived"].includes(row.status)||row.enabled!==false||
    row.channelType==="classroom"||!validMode(row.channelType,row.displayMode)||
    typeof row.name!=="string"||!row.name.trim()||row.name.length>100||typeof row.location!=="string"||row.location.length>120||
    (row.presentation!==undefined&&(!informationTarget(row)||!presentation(row.presentation)))||
    (row.serviceInfo!==undefined&&(!informationTarget(row)||!serviceInfo(row.serviceInfo))))return null;
 return {channelId:id,channelType:row.channelType,displayMode:row.displayMode,name:row.name,location:row.location,
   locator:row.channelType.toUpperCase().replaceAll("_","-")+"-"+id.slice(0,8).toUpperCase(),revision:row.revision,status:row.status,enabled:false,...(informationTarget(row)?{presentation:presentation(row.presentation),...(row.serviceInfo?{serviceInfo:serviceInfo(row.serviceInfo)}:{})}:{})};
}
// Explicitly enabled, public-only information TV.
// Disabled channels retain their stable identity and last generation.
const LIFECYCLE_FIELDS=new Set([...DRAFT_FIELDS,"pinEpoch","accessCodeKey","accessCodeCipher","accessCodeFormat"]);
function informationProjection(row,schoolId,id){
 const target=informationTarget(row);
 if(!target||target.schoolId!==schoolId||target.channelId!==id||!positive(row.pinEpoch)||
   Object.keys(row).some(field=>!LIFECYCLE_FIELDS.has(field))||!["active","disabled"].includes(row.status)||
   row.enabled!==(row.status==="active"))return null;
 const base=Object.fromEntries(Object.entries(row).filter(([field])=>DRAFT_FIELDS.has(field)));
 const projected=draftProjection({...base,enabled:false,status:"draft"},schoolId,id);
 if(!projected)return null;
 const credentials=["accessCodeKey","accessCodeCipher","accessCodeFormat"];
 if(row.enabled?row.accessCodeFormat!==FORMATS.alphanumeric||
   typeof row.accessCodeKey!=="string"||! /^[A-Za-z0-9_-]{43}$/.test(row.accessCodeKey)||
   typeof row.accessCodeCipher!=="string"||! /^[A-Za-z0-9_-]{48}$/.test(row.accessCodeCipher):
   credentials.some(field=>Object.hasOwn(row,field)))return null;
 return {...projected,status:row.status,enabled:row.enabled,hasAccessCode:row.enabled};
}
function channelProjection(row,schoolId,id){return draftProjection(row,schoolId,id)||informationProjection(row,schoolId,id);}
async function lifecycle({db,tx,schoolId,uid,input,now,secret,activationEnabled,departmentActivationEnabled}){
 const action=input.action,activate=action==="activate_display_channel",rotate=action==="rotate_display_channel_code",
   reveal=action==="reveal_display_channel_code",disable=action==="disable_display_channel";
 // Allow an authorized admin to disable an existing display even after the
 // feature flag is turned off. No activation, reveal or rotation when off.
 // Runtime policy is evaluated against the verified stored channel below.
 const allowed=new Set(["action","schoolId","platformMode","channelId","expectedRevision"]);
 if(Object.keys(input).some(field=>!allowed.has(field))||typeof input.channelId!=="string"||
   !/^[a-f0-9]{32}$/.test(input.channelId)||!positive(input.expectedRevision))deny("invalid-argument","Review the channel details.");
 const id=input.channelId,prefix="schools/"+schoolId+"/",ref=db.doc(prefix+"display_channels/"+id);
 const row=(await tx.get(ref)).data(),target=informationTarget(row),projection=channelProjection(row,schoolId,id);
 if(!target||!projection||projection.status==="archived"||row.revision!==input.expectedRevision||
   row.revision===Number.MAX_SAFE_INTEGER)deny("failed-precondition","Channel changed or is not eligible. Reload before continuing.");
 if(!disable&&!informationRuntimeAllowed(target,activationEnabled,departmentActivationEnabled))deny("failed-precondition","Information display activation is not available yet.");
 if(activate?!["draft","disabled"].includes(row.status):row.status!=="active")deny("failed-precondition","Review channel status before continuing.");
 let oldRef,retired;
 if(row.status==="active"){
   oldRef=codeRef(db,row.accessCodeKey);
   const index=(await tx.get(oldRef)).data();
   // Do not replace a reservation belonging to another institution or generation.
   if(index){
     const expected=codeIndexRecord({scope:target,epoch:row.pinEpoch,format:FORMATS.alphanumeric,now:index.issuedAtMs});
     if(!expected||(index.state!==undefined&&index.state!=="active")||
       Object.entries(expected).some(([field,value])=>index[field]!==value)||
       index.sectionId!==undefined||index.yearId!==undefined)deny("failed-precondition","Channel credential needs review.");
   }
   if(reveal){
     const code=recoverCode({scope:target,config:row,secret});
     if(!index||!code||codeKey(secret,code)!==row.accessCodeKey)deny("failed-precondition","Channel credential needs review.");
     return {schoolId,channel:projection,code};
   }
   retired=retiredCodeIndexRecord({scope:target,epoch:row.pinEpoch,format:FORMATS.alphanumeric,now});
   if(!retired)deny("failed-precondition","Channel credential needs review.");
 }
 const epoch=row.pinEpoch??0;
 if(epoch===Number.MAX_SAFE_INTEGER)deny("failed-precondition","Channel credential generation exhausted.");
 let allocation,index;
 if(activate||rotate){
   allocation=await allocateCode({db,tx,scope:target,epoch:epoch+1,secret,format:FORMATS.alphanumeric});
   if(!allocation)deny("unavailable","Could not allocate display access code.");
   index=codeIndexRecord({scope:target,epoch:epoch+1,format:FORMATS.alphanumeric,now});
   if(!index)deny("failed-precondition","Channel credential needs review.");
 }
 const base=Object.fromEntries(Object.entries(row).filter(([field])=>DRAFT_FIELDS.has(field)));
 const next={...base,revision:row.revision+1,updatedAtMs:now,status:disable?"disabled":"active",enabled:!disable,
   pinEpoch:disable?epoch:epoch+1,...(allocation?allocation.fields:{})};
 const result=informationProjection(next,schoolId,id);
 if(!result)deny("failed-precondition","Channel record needs review.");
 if(disable)await closeOnDisable({db,tx,scope:target,uid,now});
 if(oldRef)tx.set(oldRef,retired);
 if(allocation)tx.create(allocation.ref,index);
 tx.set(ref,next);
 tx.create(db.collection(prefix+"display_channel_audit").doc(),{schoolId,channelId:id,actorUid:uid,
   action,revision:next.revision,pinEpoch:next.pinEpoch,createdAtMs:now});
 return {schoolId,channel:result,...(allocation?{code:allocation.code}:{})};
}
// Called only inside the school-admin membership transaction. Leases denote
// current authorization, not proof that a screen is presently online.
async function manageChannelDevices({db,tx,schoolId,uid,input,now}){
 const revoke=input.action==="revoke_display_channel_device";
 const allowed=new Set(["action","schoolId","platformMode","channelId","expectedRevision",...(revoke?["deviceId"]:[])]);
 if(Object.keys(input).some(field=>!allowed.has(field))||typeof input.channelId!=="string"||
    !/^[a-f0-9]{32}$/.test(input.channelId)||!positive(input.expectedRevision)||
    (revoke&&!validDeviceId(input.deviceId)))deny("invalid-argument","Review the channel and device details.");
 const id=input.channelId,root="schools/"+schoolId+"/";
 const row=(await tx.get(db.doc(root+"display_channels/"+id))).data(),scope=informationTarget(row);
 const channel=informationProjection(row,schoolId,id);
 if(!scope||!channel?.enabled||row.revision!==input.expectedRevision)
   deny("failed-precondition","Channel changed. Refresh before managing devices.");
 const poolRef=devicePoolRef(db,scope,id);
 const leases=activeLeases((await tx.get(poolRef)).data(),scope,id,row.pinEpoch,now);
 if(!leases)deny("failed-precondition","Device list requires review.");
 const records=await Promise.all(leases.map(async lease=>({lease,ref:deviceRef(db,scope,lease.deviceId),
   record:(await tx.get(deviceRef(db,scope,lease.deviceId))).data()})));
 if(records.some(({lease,record})=>!sameInformationScope(record,scope)||record.scopeId!==id||
    record.deviceId!==lease.deviceId||record.state!=="active"||record.pinEpoch!==row.pinEpoch||
    record.expiresAtMs!==lease.expiresAtMs||!Number.isSafeInteger(record.createdAtMs)||record.createdAtMs<0||record.createdAtMs>now))
   deny("failed-precondition","Device records require review.");
 const result={schoolId,channel,maxDevices:MAX_ACTIVE_DEVICES,devices:records.map(({record})=>({
    deviceId:record.deviceId,pairedAtMs:record.createdAtMs,expiresAtMs:record.expiresAtMs}))};
 if(!revoke)return result;
 const selected=records.find(({lease})=>lease.deviceId===input.deviceId);
 if(!selected)deny("failed-precondition","Device authorization changed. Refresh before revoking.");
 tx.set(selected.ref,{...scope,scopeId:id,deviceId:input.deviceId,pinEpoch:row.pinEpoch,state:"revoked",
    expiresAtMs:selected.record.expiresAtMs,revokedAtMs:now});
 tx.set(poolRef,{...scope,scopeId:id,pinEpoch:row.pinEpoch,leases:leases.filter(lease=>lease.deviceId!==input.deviceId)});
 tx.create(db.collection(root+"display_channel_audit").doc(),{...scope,actorUid:uid,action:input.action,
    deviceId:input.deviceId,pinEpoch:row.pinEpoch,createdAtMs:now});
 return {...result,devices:result.devices.filter(device=>device.deviceId!==input.deviceId)};
}
async function manageDisplayChannels({db,request,now,secret,activationEnabled=false,departmentActivationEnabled=false,departmentRuntimeAvailable=departmentActivationEnabled,queueEnabled=false}){
 const input=request.data,schoolId=checkedSchoolId(input.schoolId),uid=verifiedUid(request);
 if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(uid))deny("permission-denied","School administrator access required.");
 const prefix="schools/"+schoolId+"/";
 const collection=prefix+"display_channels";
 return db.runTransaction(async tx=>{
  const school=(await tx.get(db.doc("platform_schools/"+schoolId))).data();
  const member=(await tx.get(db.doc(prefix+"memberships/"+uid))).data();
  if(!["active","pilot"].includes(school?.state)||member?.schoolId!==schoolId||member.status!=="active"||input.platformMode==="assist")
    deny("permission-denied","Active school access required.");
  const admin=activeRoles(member).includes("school_admin");
  const departments=admin?[]:await authorizedDisplayDepartments({db,tx,schoolId,uid,membership:member});
  if(!admin){
    if(!departments.length)deny("permission-denied","School administrator or delegated display operator access required.");
    // Operators may edit public appearance/service information and operate anonymous queues,
    // never manage credentials, devices, channel lifecycle or school-wide content.
    if(input.action!=="display_channel_catalog"){
      if(!QUEUE_ACTIONS.has(input.action)&&!["update_display_channel_presentation","update_display_channel_service_info"].includes(input.action))
        deny("permission-denied","This action requires a School Administrator.");
      if(typeof input.channelId!=="string"||!/^[a-f0-9]{32}$/.test(input.channelId))deny("invalid-argument","Choose a valid display channel.");
      const row=(await tx.get(db.doc(collection+"/"+input.channelId))).data(),target=informationTarget(row);
      if(!target||target.schoolId!==schoolId||target.channelId!==input.channelId||!departments.includes(target.channelType)||!channelProjection(row,schoolId,input.channelId)||row.status!=="active")
        deny("permission-denied","This display is outside your active department assignment.");
      // Do not grant operations while the departmental runtime is suspended.
      if(!departmentRuntimeAvailable)deny("failed-precondition","Department display operations are not available.");
    }
  }
  if(input.action==="display_channel_catalog"){
   const result=await tx.get(db.collection(collection).where("status","in",["draft","active","disabled"]).limit(201));
   if(result.size>200)deny("resource-exhausted","The display directory needs review.");
   const visible=admin?result.docs:result.docs.filter(doc=>{const row=doc.data();return row.status==="active"&&departments.includes(row.channelType)&&Boolean(informationTarget(row));});
   const channels=visible.map(doc=>channelProjection(doc.data(),schoolId,doc.id));
   if(channels.some(row=>!row))deny("failed-precondition","A channel record needs review.");
   return {schoolId,access:admin?"school_admin":"department_operator",types:admin?channelCatalog():channelCatalog().filter(type=>departments.includes(type.channelType)),channels:admin?channels:departmentRuntimeAvailable?channels:[],activationAvailable:admin&&activationEnabled,departmentActivationAvailable:admin&&departmentActivationEnabled,queueAvailable:queueEnabled,departmentOperationsAvailable:departmentRuntimeAvailable};
  }
  if(QUEUE_ACTIONS.has(input.action)){
   if(typeof input.channelId!=="string"||!/^[a-f0-9]{32}$/.test(input.channelId))deny("invalid-argument","Choose a valid display channel.");
   const row=(await tx.get(db.doc(collection+"/"+input.channelId))).data(),scope=informationTarget(row),channel=channelProjection(row,schoolId,input.channelId);
   if(!scope||!channel||!queueEligible(scope)||!channel.enabled||channel.status!=="active")deny("failed-precondition","Activate an eligible information channel first.");
   return manageQueue({db,tx,scope,uid,input,now,enabled:queueEnabled});
  }
  if(input.action==="update_display_channel_presentation"){
   const allowed=new Set(["action","schoolId","platformMode","channelId","expectedRevision","presentation"]);
   if(Object.keys(input).some(field=>!allowed.has(field))||typeof input.channelId!=="string"||! /^[a-f0-9]{32}$/.test(input.channelId)||!positive(input.expectedRevision)||input.presentation===undefined)
     deny("invalid-argument","Review the presentation settings.");
   const settings=presentation(input.presentation);
   if(!settings)deny("invalid-argument","Choose valid presentation settings.");
   const ref=db.doc(collection+"/"+input.channelId),row=(await tx.get(ref)).data(),prior=channelProjection(row,schoolId,input.channelId);
   if(!prior||!informationTarget(row)||!["draft","active","disabled"].includes(row.status)||row.revision!==input.expectedRevision||row.revision===Number.MAX_SAFE_INTEGER)
     deny("failed-precondition","Channel changed. Reload before saving.");
   const next={...row,presentation:settings,revision:row.revision+1,updatedAtMs:now};
   const channel=channelProjection(next,schoolId,input.channelId);
   if(!channel)deny("failed-precondition","Channel record needs review.");
   tx.set(ref,next);
   tx.create(db.collection(prefix+"display_channel_audit").doc(),{schoolId,channelId:input.channelId,actorUid:uid,action:input.action,revision:next.revision,createdAtMs:now});
   return {schoolId,channel};
  }
  if(input.action==="update_display_channel_service_info"){
   const allowed=new Set(["action","schoolId","platformMode","channelId","expectedRevision","serviceInfo"]);
   if(Object.keys(input).some(field=>!allowed.has(field))||typeof input.channelId!=="string"||! /^[a-f0-9]{32}$/.test(input.channelId)||!positive(input.expectedRevision)||input.serviceInfo===undefined)
     deny("invalid-argument","Review public service information.");
   const settings=input.serviceInfo===null?null:serviceInfo(input.serviceInfo);
   if(input.serviceInfo!==null&&(!settings||(settings.statusUntil!==null&&(settings.statusUntil<=now||settings.statusUntil>now+86400000))))
     deny("invalid-argument","Use public-safe operating hours and instructions; an open, limited or closed status must expire within 24 hours.");
   const ref=db.doc(collection+"/"+input.channelId),row=(await tx.get(ref)).data(),prior=channelProjection(row,schoolId,input.channelId);
   if(!prior||!informationTarget(row)||!["draft","active","disabled"].includes(row.status)||row.revision!==input.expectedRevision||row.revision===Number.MAX_SAFE_INTEGER)
     deny("failed-precondition","Channel changed. Reload before saving.");
   const next={...row,revision:row.revision+1,updatedAtMs:now};
   if(settings)next.serviceInfo=settings;else delete next.serviceInfo;
   const channel=channelProjection(next,schoolId,input.channelId);
   if(!channel)deny("failed-precondition","Channel record needs review.");
   tx.set(ref,next);
   tx.create(db.collection(prefix+"display_channel_audit").doc(),{schoolId,channelId:input.channelId,actorUid:uid,action:input.action,revision:next.revision,createdAtMs:now});
   return {schoolId,channel};
  }
  if(["display_channel_devices","revoke_display_channel_device"].includes(input.action))
    return manageChannelDevices({db,tx,schoolId,uid,input,now});
  if(["activate_display_channel","rotate_display_channel_code","reveal_display_channel_code","disable_display_channel"].includes(input.action))
    return lifecycle({db,tx,schoolId,uid,input,now,secret,activationEnabled,departmentActivationEnabled});
  const create=input.action==="create_display_channel_draft";
  const archive=input.action==="archive_display_channel_draft";
  if(!create&&!archive&&input.action!=="update_display_channel_draft")deny("invalid-argument","Unsupported channel action.");
  const allowed=new Set(["action","schoolId","platformMode","expectedRevision",...(create?[]:["channelId"]),...(archive?[]:["channelType","displayMode","name","location"])]);
  if(Object.keys(input).some(field=>!allowed.has(field)))deny("invalid-argument","Unsupported channel property.");
  if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||(create&&input.expectedRevision!==0))
    deny("invalid-argument","Review the channel revision.");
  const id=create?randomBytes(16).toString("hex"):input.channelId;
  if(typeof id!=="string"||!/^[a-f0-9]{32}$/.test(id))deny("invalid-argument","Choose a valid display channel.");
  const ref=db.doc(collection+"/"+id),prior=(await tx.get(ref)).data();
  if(create?Boolean(prior):!draftProjection(prior,schoolId,id)||prior.status!=="draft"||
    prior.revision!==input.expectedRevision||prior.revision===Number.MAX_SAFE_INTEGER)
    deny("failed-precondition","Channel changed. Reload before saving.");
  if(create){
   const existing=await tx.get(db.collection(collection).where("status","in",["draft","active","disabled"]).limit(200));
   if(existing.size>=200)deny("resource-exhausted","Archive an unused draft before creating another.");
  }
  const revision=create?1:prior.revision+1;
  const row={...(archive?prior:draftFields(input)),...(!archive&&prior?.presentation!==undefined&&informationTarget({...input,schoolId,channelId:id})?{presentation:prior.presentation}:{}),...(!archive&&prior?.serviceInfo!==undefined&&prior.channelType===input.channelType&&informationTarget({...input,schoolId,channelId:id})?{serviceInfo:prior.serviceInfo}:{}),schoolId,channelId:id,schemaVersion:1,revision,
    enabled:false,status:archive?"archived":"draft",createdAtMs:prior?.createdAtMs??now,updatedAtMs:now};
  const result=draftProjection(row,schoolId,id);
  if(!result)deny("failed-precondition","Channel record needs review.");
  if(create)tx.create(ref,row);else tx.set(ref,row);
  tx.create(db.collection(prefix+"display_channel_audit").doc(),{schoolId,channelId:id,actorUid:uid,
   action:input.action,revision,createdAtMs:now});
  return {schoolId,channel:result};
 });
}
module.exports={ACTIONS,channelCatalog,resolveAccessCodeTarget,manageDisplayChannels,informationTarget,informationProjection,presentation,serviceInfo,currentServiceInfo};
