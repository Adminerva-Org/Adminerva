"use strict";

// Canonical channel identity contract. The registry is deliberately shared with
// classroom access codes; no public department routes are enabled in this slice.
const {createHash,randomBytes}=require("node:crypto");
const {verifiedUid,checkedSchoolId,activeRoles,TenantAccessError}=require("./tenant-access.js");
const {accessCodeFormat,FORMATS}=require("./school-class-tv-access-code.js");
const ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const CHANNEL_ID=/^[a-f0-9]{32}$|^[a-f0-9]{64}$/;
const modes=Object.freeze(["information_tv","operational_tv","interactive_kiosk"]);
const definitions=Object.freeze({
 classroom:["operational_tv"],finance:modes,registrar:modes,clinic:modes,guidance:modes,canteen:modes,
 library:modes,school_store:modes,faculty:["information_tv","operational_tv"],
 lobby:["information_tv","interactive_kiosk"],school_admin:["information_tv","operational_tv"],custom:["information_tv"]
});
const names=Object.freeze({classroom:"Classroom",finance:"Finance",registrar:"Registrar",clinic:"Clinic",
 guidance:"Guidance",canteen:"Canteen",library:"Library",school_store:"School Store",faculty:"Faculty Room",
 lobby:"School Lobby",school_admin:"School Administration",custom:"Custom"});
const key=(yearId,sectionId)=>createHash("sha256").update(JSON.stringify([yearId,sectionId])).digest("hex");
const positive=value=>Number.isSafeInteger(value)&&value>0;
const validMode=(type,mode)=>typeof type==="string"&&Object.hasOwn(definitions,type)&&definitions[type].includes(mode);
function channelCatalog(){
 return Object.keys(definitions).map(type=>({channelType:type,label:names[type],modes:[...definitions[type]],
  available:type==="classroom",draftOnly:type!=="classroom"}));
}

// A pure classifier for server-loaded private index records. It does NOT
// authorize a channel or a device. Handler dispatch must independently check
// the canonical target, scope, generation, active status and ownership.
function resolveAccessCodeTarget(row,code){
 const format=accessCodeFormat(code);
 if(!format||!row||typeof row.schoolId!=="string"||!ID.test(row.schoolId)||!positive(row.pinEpoch))return null;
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
 if(untyped||channelId.length!==32||row.yearId!==undefined||row.sectionId!==undefined)return null;
 return {schoolId:row.schoolId,channelId,channelType,displayMode,pinEpoch:row.pinEpoch,codeFormat:format};
}

const ACTIONS=new Set(["display_channel_catalog","create_display_channel_draft","update_display_channel_draft","archive_display_channel_draft"]);
const deny=(code,message)=>{throw new TenantAccessError(code,message);};
const clean=(value,max,required=false)=>{
 if(typeof value!=="string"||/[\u0000-\u001f\u007f]/.test(value)||value.trim().length>max||(required&&!value.trim()))deny("invalid-argument","Enter valid channel details.");
 return value.trim();
};
function draftFields(input){
 if(!validMode(input.channelType,input.displayMode)||input.channelType==="classroom")deny("invalid-argument","Choose a planned departmental display type and mode.");
 return {channelType:input.channelType,displayMode:input.displayMode,name:clean(input.name,100,true),location:clean(input.location??"",120)};
}
const DRAFT_FIELDS=new Set(["schoolId","channelId","schemaVersion","revision","status","enabled","channelType","displayMode","name","location","createdAtMs","updatedAtMs"]);
function draftProjection(row,schoolId,id){
 if(!row||Object.keys(row).some(field=>!DRAFT_FIELDS.has(field))||row.schoolId!==schoolId||row.channelId!==id||typeof id!=="string"||! /^[a-f0-9]{32}$/.test(id)||
    row.schemaVersion!==1||!positive(row.revision)||!Number.isSafeInteger(row.createdAtMs)||row.createdAtMs<0||!Number.isSafeInteger(row.updatedAtMs)||row.updatedAtMs<row.createdAtMs||!["draft","archived"].includes(row.status)||row.enabled!==false||
    row.channelType==="classroom"||!validMode(row.channelType,row.displayMode)||
    typeof row.name!=="string"||!row.name.trim()||row.name.length>100||typeof row.location!=="string"||row.location.length>120)return null;
 return {channelId:id,channelType:row.channelType,displayMode:row.displayMode,name:row.name,location:row.location,
   locator:row.channelType.toUpperCase().replaceAll("_","-")+"-"+id.slice(0,8).toUpperCase(),revision:row.revision,status:row.status,enabled:false};
}
async function manageDisplayChannels({db,request,now}){
 const input=request.data,schoolId=checkedSchoolId(input.schoolId),uid=verifiedUid(request);
 if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(uid))deny("permission-denied","School administrator access required.");
 const prefix="schools/"+schoolId+"/";
 const collection=prefix+"display_channels";
 return db.runTransaction(async tx=>{
  const school=(await tx.get(db.doc("platform_schools/"+schoolId))).data();
  const member=(await tx.get(db.doc(prefix+"memberships/"+uid))).data();
  // Actual active school appointment only, not platform preview or a
  // caller-selected role. Future department delegation is a separate gate.
  if(!["active","pilot"].includes(school?.state)||member?.schoolId!==schoolId||!activeRoles(member).includes("school_admin"))
    deny("permission-denied","School administrator access required.");
  if(input.action==="display_channel_catalog"){
   const result=await tx.get(db.collection(collection).where("status","==","draft").limit(201));
   if(result.size>200)deny("resource-exhausted","The display directory needs review.");
   const channels=result.docs.map(doc=>draftProjection(doc.data(),schoolId,doc.id));
   if(channels.some(row=>!row))deny("failed-precondition","A channel record needs review.");
   return {schoolId,types:channelCatalog(),channels:channels.filter(row=>row.status==="draft"),activationAvailable:false};
  }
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
   const existing=await tx.get(db.collection(collection).where("status","==","draft").limit(200));
   if(existing.size>=200)deny("resource-exhausted","Archive an unused draft before creating another.");
  }
  const revision=create?1:prior.revision+1;
  const row={...(archive?prior:draftFields(input)),schoolId,channelId:id,schemaVersion:1,revision,
    enabled:false,status:archive?"archived":"draft",createdAtMs:prior?.createdAtMs??now,updatedAtMs:now};
  const result=draftProjection(row,schoolId,id);
  if(!result)deny("failed-precondition","Channel record needs review.");
  if(create)tx.create(ref,row);else tx.set(ref,row);
  tx.create(db.collection(prefix+"display_channel_audit").doc(),{schoolId,channelId:id,actorUid:uid,
   action:input.action,revision,createdAtMs:now});
  return {schoolId,channel:result};
 });
}
module.exports={ACTIONS,channelCatalog,resolveAccessCodeTarget,manageDisplayChannels};
