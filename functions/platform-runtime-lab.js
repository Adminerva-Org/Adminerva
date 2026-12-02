"use strict";
const {randomBytes,createHash,timingSafeEqual}=require("node:crypto");
const {platformAuthority,TenantAccessError}=require("./tenant-access.js");
const FIXTURES=new Set(["hello","scanner","multifile","compile_error"]);
const digest=s=>createHash("sha256").update(s).digest("hex");
const fail=(code,message)=>{throw new TenantAccessError(code,message);};
const denied=()=>fail("permission-denied","Runtime lab grant is invalid, expired or already used.");
const grantRef=(db,uid)=>db.doc("system_private/runtime_lab_"+digest(uid));
function parseGrant(value){
 if(typeof value!=="string"||value.length>240)denied();
 const parts=value.split(".");
 if(parts.length!==2||! /^[A-Za-z0-9_-]{1,180}$/.test(parts[0])||! /^[A-Za-z0-9_-]{43}$/.test(parts[1]))denied();
 const uid=Buffer.from(parts[0],"base64url").toString("utf8");
 if(!uid||Buffer.byteLength(uid)>128||Buffer.from(uid).toString("base64url")!==parts[0])denied();
 return uid;
}
function createRuntimeLab({db,resolveUser,now=Date.now,random=()=>randomBytes(32).toString("base64url")}){
 async function admin(request){
  const a=await platformAuthority({db,request});
  if(!a.platformAdmin)fail("permission-denied","Platform Administrator access required.");
  return a;
 }
 async function service(request){
  const {uid}=await admin(request),input=request.data||{};
  if(input.action==="status"&&Object.keys(input).length===1)return {enabled:true,fixtures:[...FIXTURES],nativeMode:"fixed_synthetic_only",browserMode:"existing_developer_evaluation"};
  if(input.action!=="issue"||!FIXTURES.has(input.fixture)||Object.keys(input).some(k=>!["action","fixture"].includes(k)))fail("invalid-argument","Choose a supported fixed Java test.");
  const grant=Buffer.from(uid).toString("base64url")+"."+random(),at=now(),ref=grantRef(db,uid);
  await db.runTransaction(async tx=>{
   const old=(await tx.get(ref)).data()||{};
   if(Number(old.issuedAt||0)>at-5000)fail("resource-exhausted","Wait five seconds before issuing another test grant.");
   tx.set(ref,{hash:digest(grant),fixture:input.fixture,issuedAt:at,expiresAt:at+120000,used:false});
  });
  return {grant,expiresAt:at+120000};
 }
 async function redeem(request){
  const input=request.data||{};
  if(Object.keys(input).length!==1||!Object.hasOwn(input,"grant"))denied();
  const uid=parseGrant(input.grant),ref=grantRef(db,uid),hash=digest(input.grant);
  const matches=row=>row&&row.used===false&&row.expiresAt>now()&&FIXTURES.has(row.fixture)&&typeof row.hash==="string"&&/^[a-f0-9]{64}$/.test(row.hash)&&timingSafeEqual(Buffer.from(row.hash,"hex"),Buffer.from(hash,"hex"));
  // Reject invalid capabilities before any Auth lookup; recheck current platform grant.
  if(!matches((await ref.get()).data()))denied();
  let user;try{user=await resolveUser(uid);}catch{denied();}
  if(user.disabled||!user.emailVerified)denied();
  const authority=await platformAuthority({db,request:{auth:{uid,token:{email:user.email,email_verified:true}}}});
  if(!authority.platformAdmin)denied();
  return db.runTransaction(async tx=>{
   const row=(await tx.get(ref)).data();
   if(!matches(row))denied();
   tx.set(ref,{...row,hash:null,used:true,redeemedAt:now()});
   return {fixture:row.fixture};
  });
 }
 return {service,redeem};
}
module.exports={createRuntimeLab};
