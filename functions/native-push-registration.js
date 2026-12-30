"use strict";
const {createHash,randomBytes,timingSafeEqual}=require("node:crypto");
const DEVICE_ID=/^[a-f0-9]{40}$/;
const LEASE_MS=24*60*60*1000;
const PROOF_MS=2*60*1000, MAX_PROOF_ATTEMPTS=5;
const NONCE=/^[A-Za-z0-9_-]{43}$/;
function proofDigest(nonce){return createHash("sha256").update(nonce,"utf8").digest("hex");}
function matchesProof(nonce,digest){
 if(!NONCE.test(nonce)||typeof digest!=="string"||!/^[a-f0-9]{64}$/.test(digest))return false;
 return timingSafeEqual(Buffer.from(proofDigest(nonce),"hex"),Buffer.from(digest,"hex"));
}
class NativePushRegistrationError extends Error{
 constructor(code,message){super(message);this.code=code;this.name="NativePushRegistrationError";}
}
function refuse(code,message){throw new NativePushRegistrationError(code,message);}
function tokenId(token){return createHash("sha256").update(token,"utf8").digest("hex").slice(0,40);}
function session(request,now){
 const uid=request?.auth?.uid,claims=request?.auth?.token,kind=claims?.adminerva_native_kind,epoch=claims?.auth_time;
 if(typeof uid!=="string"||!uid||uid.length>128||/[\/\x00-\x1f\x7f]/.test(uid)||
    claims?.adminerva_native_handoff!==1||!["android","ios"].includes(kind)||
    claims.firebase?.sign_in_provider!=="custom"||claims.email_verified!==true||
    !Number.isSafeInteger(epoch)||epoch<=0||epoch*1000>now+30000||
    request?.data?.expectedUid!==uid||request?.data?.clientKind!==kind)
  refuse("unauthenticated","Verified native account required.");
 return {uid,kind,epoch,transport:"native-"+kind};
}
function nativeOwned(row,identity){
 return row?.ownerUid===identity.uid&&row.transport===identity.transport;
}
function createNativePushRegistration({db,Timestamp,validateSession,limitRevocation,sendProof,enabled=()=>false,accountAllowed=()=>true,deliveryEnabled=()=>false,now=()=>Date.now()}){
 if(!db||!Timestamp||typeof validateSession!=="function")throw Error("Native push requires canonical server dependencies.");
 return async request=>{
  // No deployment-time default enables registration. Delivery is separate and
  // remains disabled even if a reviewed registration pilot is later enabled.
  const action=request?.data?.action;
  if(action==="native_push_status"){
   const clock=now(),identity=session(request,clock);
   if(Object.keys(request.data).some(key=>!["action","expectedUid","clientKind"].includes(key)))refuse("invalid-argument","Invalid device status request.");
   if(enabled()!==true||accountAllowed(identity.uid,identity.kind)!==true)return {available:false};
   const status=await validateSession({...request,data:{action:"validate",expectedUid:identity.uid,clientKind:identity.kind}});
   return {available:status?.state==="valid",delivery:status?.state==="valid"&&deliveryEnabled()===true};
  }
  if(action!=="revoke_native_push"&&enabled()!==true)refuse("failed-precondition","Native push registration is not enabled.");
  const clock=now();
  if(!Number.isSafeInteger(clock)||clock<0)throw Error("Invalid server clock.");
  const data=request?.data,identity=session(request,clock);
  const register=data.action==="register_native_push",revoke=data.action==="revoke_native_push";
  const challenge=data.action==="request_native_push_proof",confirm=data.action==="confirm_native_push",activate=data.action==="activate_native_push";
  if(!register&&!revoke&&!challenge&&!confirm&&!activate)refuse("invalid-argument","Unsupported native push action.");
  const allowed=register?["action","expectedUid","clientKind","consent","token","previousDeviceId"]:
   ["action","expectedUid","clientKind","deviceId",...(confirm?["nonce"]:[])];
  if(Object.keys(data).some(key=>!allowed.includes(key)))refuse("invalid-argument","Invalid native push request.");
  if(revoke){
   // Removing one's own exact-session candidate must remain possible when
   // registration is disabled or school admission has been withdrawn.
   // The authenticated native provenance and quota still apply.
   if(typeof data.deviceId!=="string"||!DEVICE_ID.test(data.deviceId))refuse("invalid-argument","Invalid device reference.");
   if(typeof limitRevocation!=="function")refuse("unavailable","Device cleanup unavailable.");
   await limitRevocation(request,clock);
   const ref=db.doc("push_devices/"+data.deviceId);
   return db.runTransaction(async tx=>{
    const snapshot=await tx.get(ref);
    if(!snapshot.exists)return {state:"revoked"};
    const row=snapshot.data();
    if(!nativeOwned(row,identity)||row.authEpoch!==identity.epoch)refuse("permission-denied","Device registration belongs to another session.");
    tx.delete(ref);
    return {state:"revoked"};
   });
  }
  // Only new or rotated registration requires live canonical admission.
  if(accountAllowed(identity.uid,identity.kind)!==true)refuse("permission-denied","Native push is not enabled for this account.");
  const validation=await validateSession({...request,data:{action:"validate",expectedUid:identity.uid,clientKind:identity.kind}});
  if(validation?.state!=="valid")refuse("permission-denied","Native account access is unavailable.");
  if(activate){
   if(deliveryEnabled()!==true)refuse("failed-precondition","Native push delivery is not enabled.");
   if(typeof data.deviceId!=="string"||!DEVICE_ID.test(data.deviceId))refuse("invalid-argument","Invalid device reference.");
   const ref=db.doc("push_devices/"+data.deviceId);
   return db.runTransaction(async tx=>{
    const snapshot=await tx.get(ref),row=snapshot.exists?snapshot.data():null;
    if(!nativeOwned(row,identity)||row.authEpoch!==identity.epoch||row.consent!==true||
       !["verified-inactive","verified-active"].includes(row.state)||!Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=now()||
       typeof row.token!=="string"||tokenId(row.token)!==data.deviceId)
     refuse("permission-denied","Verified device registration required.");
    tx.set(ref,{...row,state:"verified-active",enabled:true});
    return {state:"active",deviceId:data.deviceId,expiresAtMs:row.expiresAtMs};
   });
  }
  if(challenge||confirm){
   if(typeof data.deviceId!=="string"||!DEVICE_ID.test(data.deviceId)||
      (confirm&&(typeof data.nonce!=="string"||!NONCE.test(data.nonce))))
    refuse("invalid-argument","Invalid device verification reference.");
   const ref=db.doc("push_devices/"+data.deviceId);
   const requireCandidate=row=>{
    if(!nativeOwned(row,identity)||row.authEpoch!==identity.epoch||row.consent!==true||
       row.enabled!==false||row.state!=="pending-verification"||
       !Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=now()||
       typeof row.token!=="string"||row.token.length<=20||row.token.length>4096||
       tokenId(row.token)!==data.deviceId)
     refuse("permission-denied","Device verification is unavailable.");
   };
   if(challenge){
    if(typeof sendProof!=="function")refuse("unavailable","Device verification transport unavailable.");
    const nonce=randomBytes(32).toString("base64url"),expiresAtMs=clock+PROOF_MS;
    const delivery=await db.runTransaction(async tx=>{
     const snapshot=await tx.get(ref),row=snapshot.exists?snapshot.data():null;
     requireCandidate(row);
     if(Number(row.proofExpiresAtMs||0)>now())
      refuse("failed-precondition","Wait for the current verification request to expire before retrying.");
     const deadline=Math.min(expiresAtMs,row.expiresAtMs);
     tx.set(ref,{...row,proofDigest:proofDigest(nonce),proofExpiresAtMs:deadline,proofAttempts:0});
     return {token:row.token,expiresAtMs:deadline};
    });
    // Only the device transport gets the random secret. The authenticated
    // request's response never contains it. Failure leaves a disabled candidate.
    try{await sendProof({kind:identity.kind,token:delivery.token,nonce});}
    catch{refuse("unavailable","Device verification delivery could not be confirmed. Retry after the current request expires.");}
    return {state:"proof-requested",deviceId:data.deviceId,expiresAtMs:delivery.expiresAtMs};
   }
   const outcome=await db.runTransaction(async tx=>{
    const snapshot=await tx.get(ref),row=snapshot.exists?snapshot.data():null;
    requireCandidate(row);
    const attempts=row.proofAttempts;
    if(!Number.isSafeInteger(attempts)||attempts<0||attempts>=MAX_PROOF_ATTEMPTS||
       !Number.isSafeInteger(row.proofExpiresAtMs)||row.proofExpiresAtMs<=now())return "expired";
    if(!matchesProof(data.nonce,row.proofDigest)){
     tx.set(ref,{...row,proofAttempts:attempts+1});
     return "incorrect";
    }
    const {proofDigest:discardDigest,proofExpiresAtMs:discardExpiry,proofAttempts:discardAttempts,...candidate}=row;
    tx.set(ref,{...candidate,state:"verified-inactive",enabled:false,verifiedAt:Timestamp.fromMillis(now())});
    return "verified";
   });
   if(outcome!=="verified")refuse(outcome==="incorrect"?"permission-denied":"failed-precondition","Device verification did not complete.");
   return {state:"verified-inactive",deviceId:data.deviceId};
  }
  if(data.consent!==true||typeof data.token!=="string"||data.token.length<=20||data.token.length>4096||
     !/^[A-Za-z0-9_:\-.]+$/.test(data.token))refuse("invalid-argument","Explicit consent and valid device registration required.");
  const id=tokenId(data.token),previous=data.previousDeviceId;
  if(previous!==undefined&&(typeof previous!=="string"||!DEVICE_ID.test(previous)))refuse("invalid-argument","Invalid previous device reference.");
  const ref=db.doc("push_devices/"+id);
  const oldRef=previous&&previous!==id?db.doc("push_devices/"+previous):null;
  return db.runTransaction(async tx=>{
   const existing=await tx.get(ref),old=oldRef?await tx.get(oldRef):null;
   if(existing.exists){
    const row=existing.data();
    if(!nativeOwned(row,identity)||!Number.isSafeInteger(row.authEpoch)||row.authEpoch>identity.epoch||row.token!==data.token)
     refuse("permission-denied","Device registration is already bound.");
   }
   if(old?.exists){
    const row=old.data();
    if(!nativeOwned(row,identity)||row.authEpoch!==identity.epoch)
     refuse("permission-denied","Previous device belongs to another session.");
   }
   const expiresAtMs=clock+LEASE_MS;
   // Server-owned candidate only. No sender currently consumes native records.
   tx.set(ref,{ownerUid:identity.uid,token:data.token,transport:identity.transport,
    platform:identity.kind,authEpoch:identity.epoch,enabled:false,
    // Server-verified original auth provenance, never a caller-supplied school or role.
    authEmail:request.auth.token.email||"",passwordAt:request.auth.token.adminerva_native_password===1?request.auth.token.adminerva_native_password_at:null,
    resumeId:typeof request.auth.token.adminerva_native_resume_id==="string"?request.auth.token.adminerva_native_resume_id:null,
    consent:true,state:"pending-verification",updatedAt:Timestamp.fromMillis(clock),nativeLeaseExpiresAt:Timestamp.fromMillis(expiresAtMs),expiresAtMs});
   if(old?.exists)tx.delete(oldRef);
   return {state:"pending-verification",deviceId:id,expiresAtMs};
  });
 };
}
module.exports={createNativePushRegistration,NativePushRegistrationError,LEASE_MS,PROOF_MS};
