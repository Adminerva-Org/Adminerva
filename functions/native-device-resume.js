"use strict";
const {createPublicKey,randomBytes,createHash,verify}=require("node:crypto");
const ID=/^[A-Za-z0-9_-]{43}$/;
const SIGNATURE=/^[A-Za-z0-9_-]{80,120}$/;
const KEY=/^[A-Za-z0-9_-]{100,140}$/;
const LIFE=7*24*60*60*1000, CHALLENGE_LIFE=120000;
const root="native_device_credentials/";
function fail(code,message){throw Object.assign(Error(message),{code});}
function checkedKey(value){
 if(typeof value!=="string"||!KEY.test(value))fail("invalid-argument","Invalid device key.");
 try{
  const bytes=Buffer.from(value,"base64url"),key=createPublicKey({key:bytes,format:"der",type:"spki"});
  if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1"||
     key.export({format:"der",type:"spki"}).toString("base64url")!==value)throw Error();
  return key;
 }catch{fail("invalid-argument","Invalid device key.");}
}
function digest(value){return createHash("sha256").update(value).digest("hex");}
function challengeText(id,nonce){return "adminerva-native-resume-v1:"+id+":"+nonce;}
function createNativeDeviceResume({db,Timestamp,auth,validatePassword,validateStored,limit,enabled=()=>false,accountAllowed=()=>true,now=Date.now}){
 if(!db||!Timestamp||!auth||typeof validatePassword!=="function"||typeof validateStored!=="function"||typeof limit!=="function")throw Error("Native resume dependencies unavailable.");
 async function live(row){
  if(!row||row.state!=="active"||row.kind!=="android"||accountAllowed(row.uid)!==true||!Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=now())return false;
  return await validateStored(row)==="valid";
 }
 async function validateClaim(request){
  const id=request?.auth?.token?.adminerva_native_resume_id,uid=request?.auth?.uid;
  if(!enabled()||typeof id!=="string"||!ID.test(id)||!uid||accountAllowed(uid)!==true)return {state:"revoked"};
  const snapshot=await db.doc(root+id).get(),row=snapshot.exists?snapshot.data():null;
  if(row?.uid!==uid||row?.passwordAt!==request.auth.token.adminerva_native_password_at||
     row.state!=="active"||row.kind!=="android"||!Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=now())return {state:"revoked"};
  return {state:"valid"};
 }
 async function handle(request){
  const data=request?.data,action=data?.action,clock=now();
  if(action==="native_resume_status"){
   if(data.clientKind!=="android"||Object.keys(data).some(key=>!["action","clientKind"].includes(key)))fail("invalid-argument","Invalid device status request.");
   return {available:enabled()===true};
  }
  if(action!=="revoke_native_resume"&&enabled()!==true)fail("failed-precondition","Persistent device sign-in is not enabled.");
  if(!Number.isSafeInteger(clock)||clock<0||!data||data.clientKind!=="android"||typeof data.credentialId!=="string"||!ID.test(data.credentialId))
   fail("invalid-argument","Invalid device sign-in reference.");
  const id=data.credentialId,ref=db.doc(root+id);
  if(!["enroll_native_resume","begin_native_resume","redeem_native_resume","revoke_native_resume"].includes(action))fail("invalid-argument","Invalid device sign-in request.");
  const fields={enroll_native_resume:["action","clientKind","credentialId","expectedUid","publicKey"],begin_native_resume:["action","clientKind","credentialId"],redeem_native_resume:["action","clientKind","credentialId","nonce","signature"],revoke_native_resume:["action","clientKind","credentialId","expectedUid"]}[action];
  if(!fields||Object.keys(data).some(key=>!fields.includes(key)))fail("invalid-argument","Invalid device sign-in request.");
  if(action==="enroll_native_resume"){
   const uid=request.auth?.uid,token=request.auth?.token;
   if(typeof uid!=="string"||!uid||uid.length>128||/[\/\x00-\x1f\x7f]/.test(uid)||uid!==data.expectedUid||token?.firebase?.sign_in_provider!=="password"||
      token.email_verified!==true||typeof token.email!=="string"||!token.email||!Number.isSafeInteger(token.auth_time)||
      token.auth_time<=0||token.auth_time*1000>clock+30000||clock-token.auth_time*1000>300000)
    fail("unauthenticated","Recent verified password sign-in required.");
   checkedKey(data.publicKey);
   if(accountAllowed(uid)!==true||await validatePassword(request)!=="valid")fail("permission-denied","Device enrollment unavailable.");
   const expiresAtMs=clock+LIFE;
   await db.runTransaction(async tx=>{
    if((await tx.get(ref)).exists)fail("already-exists","Device enrollment already exists.");
    tx.set(ref,{uid,kind:"android",publicKey:data.publicKey,passwordAt:token.auth_time,email:token.email,
     state:"active",createdAtMs:clock,expiresAtMs,expiresAt:Timestamp.fromMillis(expiresAtMs)});
   });
   return {state:"enrolled",credentialId:id,expiresAtMs};
  }
  if(action==="revoke_native_resume"){
   const uid=request.auth?.uid,claims=request.auth?.token;
   if(typeof uid!=="string"||uid!==data.expectedUid||claims?.adminerva_native_handoff!==1||
      claims.adminerva_native_kind!=="android"||claims.firebase?.sign_in_provider!=="custom")
    fail("unauthenticated","Verified Android account required.");
   await limit(request,"password_validate",clock);
   await db.runTransaction(async tx=>{
    const snapshot=await tx.get(ref);
    if(!snapshot.exists)return;
    if(snapshot.data().uid!==uid)fail("permission-denied","Device enrollment belongs to another account.");
    tx.delete(ref);
   });
   return {state:"revoked"};
  }
  if(request.auth)fail("invalid-argument","Use the signed-out device sign-in flow.");
  await limit(request,action==="begin_native_resume"?"resume_begin":"resume_redeem",clock);
  if(action==="begin_native_resume"){
   const nonce=randomBytes(32).toString("base64url");
   const snapshot=await ref.get(),row=snapshot.exists?snapshot.data():null;
   if(!await live(row))return {state:"unavailable"};
   const result=await db.runTransaction(async tx=>{
    const current=await tx.get(ref),record=current.exists?current.data():null;
    if(!record||record.state!=="active"||record.expiresAtMs<=now()||record.uid!==row.uid||record.publicKey!==row.publicKey)return false;
    // Do not invalidate a pending prompt merely because another begin arrives.
    if(Number(record.challengeExpiresAtMs||0)>now())return false;
    tx.set(ref,{...record,challengeDigest:digest(nonce),challengeExpiresAtMs:Math.min(clock+CHALLENGE_LIFE,record.expiresAtMs),attempts:0});
    return true;
   });
   return result?{state:"challenge",nonce}:{state:"unavailable"};
  }
  if(typeof data.nonce!=="string"||!ID.test(data.nonce)||typeof data.signature!=="string"||!SIGNATURE.test(data.signature))
   fail("invalid-argument","Invalid device signature.");
  const outcome=await db.runTransaction(async tx=>{
   const snapshot=await tx.get(ref),row=snapshot.exists?snapshot.data():null;
   if(!row||row.state!=="active"||row.expiresAtMs<=now()||
      !Number.isSafeInteger(row.challengeExpiresAtMs)||row.challengeExpiresAtMs<=now()||
      !Number.isSafeInteger(row.attempts)||row.attempts<0||row.attempts>=5||row.challengeDigest!==digest(data.nonce))return null;
   let correct=false;
   try{correct=verify("sha256",Buffer.from(challengeText(id,data.nonce)),checkedKey(row.publicKey),Buffer.from(data.signature,"base64url"));}catch{}
   if(!correct){tx.set(ref,{...row,attempts:row.attempts+1});return null;}
   const {challengeDigest,challengeExpiresAtMs,attempts,...rest}=row;
   tx.set(ref,rest);
   return rest;
  });
  // A signature consumes the challenge even if live access or signing fails.
  if(!outcome)return {state:"unavailable"};
  const latest=await ref.get(),record=latest.exists?latest.data():null;
  if(!record||record.uid!==outcome.uid||record.publicKey!==outcome.publicKey||record.passwordAt!==outcome.passwordAt||!await live(record))return {state:"unavailable"};
  const customToken=await auth.createCustomToken(outcome.uid,{adminerva_native_handoff:1,adminerva_native_kind:"android",adminerva_native_password:1,adminerva_native_password_at:outcome.passwordAt,adminerva_native_resume_id:id});
  return {state:"authorized",uid:outcome.uid,customToken};
 }
 return {handle,validateClaim};
}
module.exports={createNativeDeviceResume,challengeText,LIFE,CHALLENGE_LIFE};
