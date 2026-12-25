"use strict";
// Isolated credential-storage foundation. Do not expose as a callable until
// managed key provisioning, credential-safe transport and UI review are complete.
const {createCipheriv,createDecipheriv,randomBytes}=require("node:crypto");
const {TenantAccessError,platformAuthority,isDraftDemoSchool,readStagedDemoBinding,checkedSchoolId}=require("./tenant-access.js");
const {rosterEmailHash}=require("./school-roster-identity.js");

const MAX_PASSWORD_BYTES=1024,RECENT_AUTH_SECONDS=300;
function fail(code,message){throw new TenantAccessError(code,message);}
function validUid(uid){return typeof uid==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(uid);}
function passwordBytes(value){
  if(typeof value!=="string"||!value.length||Buffer.byteLength(value,"utf8")>MAX_PASSWORD_BYTES)
    fail("invalid-argument","Enter a nonempty demo password within the supported length.");
  return Buffer.from(value,"utf8");
}
function keyMaterial(material){
  if(!material||!Buffer.isBuffer(material.key)||material.key.length!==32||
     typeof material.id!=="string"||!/^[A-Za-z0-9_-]{1,64}$/.test(material.id))
    fail("unavailable","The demo credential vault encryption key is unavailable.");
  return material;
}
function associatedData(binding){
  return Buffer.from(JSON.stringify(["adminerva-demo-vault-v1",binding.ownerUid,binding.targetUid,
    binding.schoolId,binding.personId,binding.role,binding.emailHash,binding.reservationRevision]),"utf8");
}
function encryptDemoPassword(password,binding,material){
  const {key,id}=keyMaterial(material),plain=passwordBytes(password),iv=randomBytes(12);
  try{
    const cipher=createCipheriv("aes-256-gcm",key,iv);
    cipher.setAAD(associatedData(binding));
    const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
    return {version:1,keyId:id,iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),ciphertext:ciphertext.toString("base64")};
  }finally{plain.fill(0);}
}
function decode(value,max){
  if(typeof value!=="string"||value.length>Math.ceil(max/3)*4||
     !/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw Error("Invalid envelope");
  const bytes=Buffer.from(value,"base64");
  if(!bytes.length||bytes.length>max||bytes.toString("base64")!==value)throw Error("Invalid envelope");
  return bytes;
}
function decryptDemoPassword(envelope,binding,material){
  const {key,id}=keyMaterial(material);
  try{
    if(envelope?.version!==1||envelope.keyId!==id)throw Error("Invalid envelope");
    const iv=decode(envelope.iv,12),tag=decode(envelope.tag,16);
    if(iv.length!==12||tag.length!==16)throw Error("Invalid envelope");
    const decipher=createDecipheriv("aes-256-gcm",key,iv);
    decipher.setAAD(associatedData(binding));decipher.setAuthTag(tag);
    const plain=Buffer.concat([decipher.update(decode(envelope.ciphertext,MAX_PASSWORD_BYTES)),decipher.final()]);
    try{return plain.toString("utf8");}finally{plain.fill(0);}
  }catch{fail("failed-precondition","Saved demo credential cannot be opened. Review the account and replace or remove the saved copy.");}
}
function requireRecentAuth(request,now){
  const authTime=request?.auth?.token?.auth_time;
  const age=Math.floor(now/1000)-authTime;
  if(!Number.isSafeInteger(authTime)||age<0||age>RECENT_AUTH_SECONDS)
    fail("failed-precondition","Sign in again before using the demo credential vault.");
  return authTime;
}
async function liveUser(auth,uid){
  try{
    const user=await auth.getUser(uid);
    if(user?.uid===uid&&!user.disabled&&user.emailVerified===true&&typeof user.email==="string"&&user.email)return user;
  }catch{}
  fail("permission-denied","The verified account requires review.");
}
function exactBinding(left,right){
  return ["ownerUid","targetUid","schoolId","personId","role","emailHash","reservationRevision"].every(key=>left?.[key]===right[key]);
}
function createDemoCredentialVault({db,auth,FieldValue,resolveKey,clock=Date.now}){
  return async request=>{
    const now=clock(),authority=await platformAuthority({db,request});
    const ownerUid=authority.uid,input=request.data||{},targetUid=input.targetUid,action=input.action;
    if(authority.authoritySource!=="platform_admin_grant"||!validUid(ownerUid)||!validUid(targetUid)||ownerUid===targetUid)
      fail("permission-denied","Explicit System Administrator authority and a separate demo identity are required.");
    if(!["status","save","reveal","forget"].includes(action))fail("invalid-argument","Unknown demo credential operation.");
    const authTime=requireRecentAuth(request,now),actor=await liveUser(auth,ownerUid);
    if(actor.email.toLowerCase()!==String(request.auth.token.email||"").toLowerCase())
      fail("permission-denied","The System Administrator session requires review.");
    const validAfter=Date.parse(actor.tokensValidAfterTime||"");
    if(Number.isFinite(validAfter)&&authTime<Math.floor(validAfter/1000))
      fail("permission-denied","The System Administrator session requires review.");
    if(action!=="status"&&input.confirm!==true)
      fail("invalid-argument","Explicitly confirm this demo credential operation.");
    if(action!=="status"&&(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0))
      fail("invalid-argument","Refresh the saved credential status before continuing.");
    // Removal remains available to the owning administrator after a demo identity
    // has been quarantined, deleted or rebound. It never returns a password.
    const needsBinding=action==="save"||action==="reveal";
    const target=needsBinding?await liveUser(auth,targetUid):null;
    const schoolId=needsBinding?checkedSchoolId(input.schoolId):null;
    let material=null;
    if(needsBinding){
      try{material=keyMaterial(await resolveKey());}
      catch{fail("unavailable","The demo credential vault encryption key is unavailable.");}
    }
    const ref=db.doc("system_private/demo_credentials/owners/"+ownerUid+"/accounts/"+targetUid);
    return db.runTransaction(async tx=>{
      requireRecentAuth(request,clock());
      const read=ref=>tx.get(ref);
      const [grant,ownerDesignation,stored]=await Promise.all([
        read(db.doc("platform_admins/"+ownerUid)),read(db.doc("platform_test_accounts/"+ownerUid)),read(ref)]);
      if(!grant.exists||grant.data()?.role!=="platform_admin"||grant.data()?.status!=="active"||
         (ownerDesignation.exists&&ownerDesignation.data()?.kind==="demo"))
        fail("permission-denied","Explicit System Administrator authority is required.");
      const record=stored.exists?stored.data():null,revision=record?.revision??0;
      const previous=record?.retired===true?null:record;
      if(!Number.isSafeInteger(revision)||revision<0||(stored.exists&&(revision<1||!record||record.retired!==true&&!record.envelope)))
        fail("failed-precondition","Saved credential metadata requires review.");
      if(action!=="status"&&input.expectedRevision!==revision)
        fail("failed-precondition","Saved credential changed. Refresh before continuing.");
      let binding=null;
      if(needsBinding){
        const schoolSnap=await read(db.doc("platform_schools/"+schoolId));
        if(!schoolSnap.exists||!isDraftDemoSchool(schoolSnap.data()))
          fail("permission-denied","Only a designated non-production demo draft is eligible.");
        const staged=await readStagedDemoBinding({db,read,schoolId,school:schoolSnap.data(),uid:targetUid,email:target.email});
        binding={ownerUid,targetUid,schoolId,personId:staged.personId,role:staged.role,
          emailHash:rosterEmailHash(target.email),reservationRevision:staged.reservationRevision};
        if(previous&&!exactBinding(previous.binding,binding))
          fail("failed-precondition","Demo identity binding changed. Remove the stale saved copy before saving again.");
      }
      if(action==="status")return {targetUid,revision,saved:Boolean(previous),passwordVerified:false};
      if(action==="forget"&&!previous)return {targetUid,revision,saved:false};
      if(action==="reveal"&&!previous)fail("not-found","No password has been saved for this demo account.");
      const audit={actorUid:ownerUid,targetUid,action:"demo_credential_"+action,
        schoolId:binding?.schoolId||previous?.binding?.schoolId||null,revision:action==="save"||action==="forget"?revision+1:revision,
        createdAt:FieldValue.serverTimestamp()};
      let result;
      if(action==="save"){
        const envelope=encryptDemoPassword(input.password,binding,material);
        tx.set(ref,{binding,envelope,revision:revision+1,updatedAt:FieldValue.serverTimestamp()});
        result={targetUid,schoolId,revision:revision+1,saved:true,passwordVerified:false};
      }else if(action==="reveal"){
        result={targetUid,schoolId,revision,saved:true,passwordVerified:false,password:decryptDemoPassword(previous.envelope,binding,material)};
      }else{
        // Preserve only a monotonic revision, not the encrypted credential or
        // former school binding. Stale pre-removal save requests cannot replay.
        tx.set(ref,{retired:true,revision:revision+1,updatedAt:FieldValue.serverTimestamp()});
        result={targetUid,revision:revision+1,saved:false};
      }
      tx.create(db.collection("platform_audit").doc(),audit);
      return result;
    });
  };
}
module.exports={encryptDemoPassword,decryptDemoPassword,requireRecentAuth,createDemoCredentialVault};
