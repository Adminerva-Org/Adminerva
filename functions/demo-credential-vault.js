"use strict";
// Credential storage uses a dedicated callable with no request diagnostics.
// Keep the release gated until managed key provisioning and acceptance are complete.
const {createCipheriv,createDecipheriv,randomBytes,createHash,randomUUID}=require("node:crypto");
const {TenantAccessError,platformAuthority,isDraftDemoSchool,readStagedDemoBinding,checkedSchoolId}=require("./tenant-access.js");
const {rosterEmailHash}=require("./school-roster-identity.js");

const MAX_PASSWORD_BYTES=1024,RECENT_AUTH_SECONDS=300;
// Exceeds the callable's 120-second deadline; never automatically releases a pending target.
const RESET_RETRY_DELAY_MS=300000;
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
// Secret Manager value is an exact 32-byte base64 key; never trim or log
// arbitrary secret material. A derived identifier detects key replacement.
function parseDemoVaultKey(value){
  if(typeof value!=="string"||!/^[A-Za-z0-9+/]{43}=$/.test(value))
    fail("unavailable","The demo credential vault encryption key is unavailable.");
  const key=Buffer.from(value,"base64");
  if(key.length!==32||key.toString("base64")!==value)
    fail("unavailable","The demo credential vault encryption key is unavailable.");
  return {key,id:createHash("sha256").update(key).digest("hex").slice(0,32)};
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
// School administrators of a demo draft use an ordinary canonical membership
// rather than the staged teacher/student reservation. Revalidate exclusivity;
// a mailbox alias is never eligibility and a production grant fails closed.
async function readDemoAdminBinding({db,read,schoolId,school,uid,email,customClaims}){
  const deny=()=>fail("permission-denied","This account requires review as an exclusive demo School Administrator.");
  if(!isDraftDemoSchool(school)||!validUid(uid)||typeof email!=="string"||
     !/^[a-z0-9]+(?:\.[a-z0-9]+)*\+[a-z0-9._+\-]+@gmail\.com$/.test(email)||Object.keys(customClaims||{}).length)deny();
  const root="schools/"+schoolId+"/";
  const [member,index,designation,privileged,legacyStaff,legacyStudent,legacyPeople,legacyRequest,registry]=await Promise.all([
    read(db.doc(root+"memberships/"+uid)),
    read(db.collection("platform_users/"+uid+"/memberships").limit(2)),
    read(db.doc("platform_test_accounts/"+uid)),read(db.doc("platform_admins/"+uid)),
    read(db.doc("staff_access/"+email)),read(db.doc("student_access/"+uid)),
    read(db.collection("students").where("email","==",email).limit(1)),read(db.doc("account_requests/"+uid)),
    read(db.collection("platform_schools").limit(101))
  ]);
  const row=member.data(),pointer=index.docs?.[0];
  const valid=row=>row?.schoolId===schoolId&&row.status==="active"&&Array.isArray(row.roles)&&
    row.roles.length===1&&row.roles[0]==="school_admin"&&Number.isSafeInteger(row.revision)&&row.revision>0;
  if(!member.exists||!valid(row)||index.size!==1||pointer?.id!==schoolId||!valid(pointer.data())||
     pointer.data().revision!==row.revision||designation.exists||privileged.exists||legacyStaff.exists||
     legacyStudent.exists||legacyPeople.size>0||
     (legacyRequest.exists&&!["pending","rejected"].includes(legacyRequest.data()?.status)))deny();
  if(!Array.isArray(registry.docs)||registry.docs.length!==registry.size||registry.size>100||
     !registry.docs.some(doc=>doc.id===schoolId))deny();
  for(const doc of registry.docs)checkedSchoolId(doc.id);
  // Check canonical membership AND person records even if a foreign index is
  // missing. Historical/ambiguous links require review, not an inferred grant.
  for(let start=0;start<registry.docs.length;start+=8){
    const foreign=registry.docs.slice(start,start+8).filter(doc=>doc.id!==schoolId);
    const conflicts=await Promise.all(foreign.map(async doc=>{
      const prefix="schools/"+doc.id+"/";
      const [membership,people,roster,invites]=await Promise.all([
        read(db.doc(prefix+"memberships/"+uid)),
        read(db.collection(prefix+"people").where("authUid","==",uid).limit(1)),
        read(db.collection(prefix+"people").where("activationEmailHash","==",rosterEmailHash(email)).limit(1)),
        read(db.collection(prefix+"invitations").where("email","==",email).limit(1))]);
      return membership.exists||people.size>0||roster.size>0||invites.size>0;
    }));
    if(conflicts.some(Boolean))deny();
  }
  return {personId:null,role:"school_admin",reservationRevision:row.revision};
}
// Recheck exclusivity for password mutations, including staged demo logins.
// Existing read-only binding is not by itself a password-reset authorization.
async function assertStagedResetExclusive({db,read,schoolId,uid,email,customClaims}){
  const deny=()=>fail("permission-denied","The demo login is not exclusive to this school.");
  if(Object.keys(customClaims||{}).length)deny();
  const [index,staff,student,people,request,registry]=await Promise.all([
    read(db.collection("platform_users/"+uid+"/memberships").limit(2)),
    read(db.doc("staff_access/"+email)),read(db.doc("student_access/"+uid)),
    read(db.collection("students").where("email","==",email).limit(1)),
    read(db.doc("account_requests/"+uid)),read(db.collection("platform_schools").limit(101))]);
  if(index.size!==1||index.docs?.[0]?.id!==schoolId||staff.exists||student.exists||people.size>0||
     (request.exists&&!["pending","rejected"].includes(request.data()?.status))||
     !Array.isArray(registry.docs)||registry.size!==registry.docs.length||registry.size>100||
     !registry.docs.some(doc=>doc.id===schoolId))deny();
  for(const doc of registry.docs){
    checkedSchoolId(doc.id);
    if(doc.id===schoolId)continue;
    const root="schools/"+doc.id+"/";
    const [m,p,h,i]=await Promise.all([read(db.doc(root+"memberships/"+uid)),
      read(db.collection(root+"people").where("authUid","==",uid).limit(1)),
      read(db.collection(root+"people").where("activationEmailHash","==",rosterEmailHash(email)).limit(1)),
      read(db.collection(root+"invitations").where("email","==",email).limit(1))]);
    if(m.exists||p.size||h.size||i.size)deny();
  }
}
function createDemoCredentialVault({db,auth,FieldValue,resolveKey,clock=Date.now}){
  return async request=>{
    const now=clock(),authority=await platformAuthority({db,request});
    const ownerUid=authority.uid,input=request.data||{},targetUid=input.targetUid,action=input.action;
    if(authority.authoritySource!=="platform_admin_grant"||!validUid(ownerUid)||!validUid(targetUid)||ownerUid===targetUid)
      fail("permission-denied","Explicit System Administrator authority and a separate demo identity are required.");
    if(!["status","check","save","set_password","resume_password","reveal","forget"].includes(action))fail("invalid-argument","Unknown demo credential operation.");
    const authTime=requireRecentAuth(request,now),actor=await liveUser(auth,ownerUid);
    if(actor.email.toLowerCase()!==String(request.auth.token.email||"").toLowerCase())
      fail("permission-denied","The System Administrator session requires review.");
    const validAfter=Date.parse(actor.tokensValidAfterTime||"");
    if(Number.isFinite(validAfter)&&authTime<Math.floor(validAfter/1000))
      fail("permission-denied","The System Administrator session requires review.");
    if(!["status","check"].includes(action)&&input.confirm!==true)
      fail("invalid-argument","Explicitly confirm this demo credential operation.");
    if(!["status","check"].includes(action)&&(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0))
      fail("invalid-argument","Refresh the saved credential status before continuing.");
    // Removal remains available to the owning administrator after a demo identity
    // has been quarantined, deleted or rebound. It never returns a password.
    const resetting=action==="set_password"||action==="resume_password";
    const needsBinding=["check","save","set_password","resume_password","reveal"].includes(action);
    const target=needsBinding?await liveUser(auth,targetUid):null;
    const schoolId=needsBinding?checkedSchoolId(input.schoolId):null;
    let material=null;
    if(needsBinding){
      try{material=keyMaterial(await resolveKey());}
      catch{fail("unavailable","The demo credential vault encryption key is unavailable.");}
    }
    if(action==="set_password"&&(typeof input.password!=="string"||input.password.length<12||Buffer.byteLength(input.password,"utf8")>MAX_PASSWORD_BYTES))
      fail("invalid-argument","Enter a new demo password of at least 12 characters.");
    const ref=db.doc("system_private/demo_credentials/owners/"+ownerUid+"/accounts/"+targetUid);
    // Global target fence serializes resets across different administrators.
    // No automatic lease expiry: a timed-out Auth call may still have executed.
    const resetRef=db.doc("system_private/demo_credentials/reset_targets/"+targetUid);
    const proposedGeneration=action==="set_password"?randomUUID():null,attemptId=resetting?randomUUID():null;
    const result=await db.runTransaction(async tx=>{
      requireRecentAuth(request,clock());
      const read=ref=>tx.get(ref);
      const [grant,ownerDesignation,stored,reset]=await Promise.all([
        read(db.doc("platform_admins/"+ownerUid)),read(db.doc("platform_test_accounts/"+ownerUid)),read(ref),read(resetRef)]);
      if(!grant.exists||grant.data()?.role!=="platform_admin"||grant.data()?.status!=="active"||
         (ownerDesignation.exists&&ownerDesignation.data()?.kind==="demo"))
        fail("permission-denied","Explicit System Administrator authority is required.");
      const record=stored.exists?stored.data():null,revision=record?.revision??0;
      const previous=record?.retired===true?null:record;
      const resetState=reset.exists?reset.data():null,resetPending=resetState?.state==="pending";
      const currentCopy=Boolean(previous)&&!resetPending&&(!resetState||resetState.state==="complete"&&previous.passwordGeneration===resetState.generation);
      if(resetState&&!["pending","complete"].includes(resetState.state))fail("failed-precondition","Demo password reset state requires review.");
      if(resetPending&&!["status","check","resume_password"].includes(action))fail("failed-precondition","A password update is unconfirmed. Do not start a different reset.");
      const ownedPending=resetPending&&resetState.ownerUid===ownerUid&&previous?.passwordGeneration===resetState.generation&&
        resetState.revision===revision&&Number.isSafeInteger(resetState.retryAfterMs);
      const retryReady=ownedPending&&clock()>=resetState.retryAfterMs;
      if(action==="resume_password"&&!retryReady)fail("failed-precondition","Only the initiating administrator can retry the pending password after its cooldown.");
      if(action==="save"&&resetState)fail("failed-precondition","Use Set & save password for this login.");
      if(!Number.isSafeInteger(revision)||revision<0||(stored.exists&&(revision<1||!record||record.retired!==true&&!record.envelope)))
        fail("failed-precondition","Saved credential metadata requires review.");
      if(!["status","check"].includes(action)&&input.expectedRevision!==revision)
        fail("failed-precondition","Saved credential changed. Refresh before continuing.");
      let binding=null;
      if(needsBinding){
        const schoolSnap=await read(db.doc("platform_schools/"+schoolId));
        if(!schoolSnap.exists||!isDraftDemoSchool(schoolSnap.data()))
          fail("permission-denied","Only a designated non-production demo draft is eligible.");
        const scope={db,read,schoolId,school:schoolSnap.data(),uid:targetUid,email:target.email.trim().toLowerCase()};
        const staged=input.role==="school_admin"?await readDemoAdminBinding({...scope,customClaims:target.customClaims}):await readStagedDemoBinding(scope);
        if((resetting||action==="check")&&input.role!=="school_admin")await assertStagedResetExclusive({...scope,customClaims:target.customClaims});
        if(resetting&&!target.providerData?.some(provider=>provider.providerId==="password"))fail("permission-denied","Only an existing email/password demo login can be reset here.");
        binding={ownerUid,targetUid,schoolId,personId:staged.personId,role:staged.role,
          emailHash:rosterEmailHash(target.email),reservationRevision:staged.reservationRevision};
        if(previous&&!exactBinding(previous.binding,binding))
          fail("failed-precondition","Demo identity binding changed. Remove the stale saved copy before saving again.");
      }
      requireRecentAuth(request,clock());
      if(action==="status"||action==="check")return {targetUid,revision,saved:Boolean(previous),currentCopy,resetPending,passwordVerified:false,...(binding?{schoolId,role:binding.role,eligible:true,canSet:!resetPending&&target.providerData?.some(provider=>provider.providerId==="password")===true,canResume:retryReady&&target.providerData?.some(provider=>provider.providerId==="password")===true,retryAfterMs:ownedPending?resetState.retryAfterMs:null}:{})};
      if(action==="forget"&&!previous)return {targetUid,revision,saved:false};
      if(action==="reveal"&&!previous)fail("not-found","No password has been saved for this demo account.");
      if(action==="reveal"&&!currentCopy)fail("failed-precondition","This saved copy is stale after a password change. Set a new password or remove the copy.");
      if(resetting){
        const generation=action==="resume_password"?resetState.generation:proposedGeneration;
        // Resume exactly the same candidate. Never accept replacement input on recovery.
        const envelope=action==="resume_password"?previous.envelope:encryptDemoPassword(input.password,binding,material);
        const password=action==="resume_password"?decryptDemoPassword(envelope,binding,material):input.password;
        tx.set(ref,{binding,envelope,revision:revision+1,passwordGeneration:generation,updatedAt:FieldValue.serverTimestamp()});
        tx.set(resetRef,{state:"pending",generation,attemptId,ownerUid,schoolId,revision:revision+1,
          retryAfterMs:clock()+RESET_RETRY_DELAY_MS,startedAt:FieldValue.serverTimestamp()});
        tx.create(db.collection("platform_audit").doc(),{actorUid:ownerUid,targetUid,schoolId,action:action==="resume_password"?"demo_password_reset_retried":"demo_password_reset_started",revision:revision+1,createdAt:FieldValue.serverTimestamp()});
        return {targetUid,schoolId,revision:revision+1,binding,generation,password,previousRecord:record,previousReset:resetState};
      }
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
    if(!resetting)return result;
    const {generation}=result;
    // Never perform an Auth mutation inside a retryable Firestore transaction.
    // The encrypted candidate and audit intent are committed before Auth changes.
    // Recheck live identities and the exact current binding just before mutation.
    let authAttempted=false;
    try{
      const freshActor=await liveUser(auth,ownerUid),freshTarget=await liveUser(auth,targetUid);
      const freshValidAfter=Date.parse(freshActor.tokensValidAfterTime||"");
      if(freshActor.email.toLowerCase()!==actor.email.toLowerCase()||
         (Number.isFinite(freshValidAfter)&&authTime<Math.floor(freshValidAfter/1000))||
         freshTarget.email.trim().toLowerCase()!==target.email.trim().toLowerCase()||
         !freshTarget.providerData?.some(provider=>provider.providerId==="password"))
        fail("permission-denied","The live account changed during the reset.");
      await db.runTransaction(async tx=>{
        requireRecentAuth(request,clock());
        const read=r=>tx.get(r);
        const [grant,designation,lock,school]=await Promise.all([read(db.doc("platform_admins/"+ownerUid)),
          read(db.doc("platform_test_accounts/"+ownerUid)),read(resetRef),read(db.doc("platform_schools/"+schoolId))]);
        if(!grant.exists||grant.data()?.role!=="platform_admin"||grant.data()?.status!=="active"||
           designation.exists&&designation.data()?.kind==="demo"||lock.data()?.generation!==generation||lock.data()?.attemptId!==attemptId||
           lock.data()?.state!=="pending"||!school.exists||!isDraftDemoSchool(school.data()))
          fail("permission-denied","Reset authorization changed.");
        const scope={db,read,schoolId,school:school.data(),uid:targetUid,email:freshTarget.email.trim().toLowerCase()};
        const staged=input.role==="school_admin"?await readDemoAdminBinding({...scope,customClaims:freshTarget.customClaims}):await readStagedDemoBinding(scope);
        if(input.role!=="school_admin")await assertStagedResetExclusive({...scope,customClaims:freshTarget.customClaims});
        if(!exactBinding(result.binding,{ownerUid,targetUid,schoolId,personId:staged.personId,role:staged.role,emailHash:rosterEmailHash(freshTarget.email),reservationRevision:staged.reservationRevision}))
          fail("permission-denied","Demo identity changed.");
      });
      requireRecentAuth(request,clock());
      authAttempted=true;
      await auth.updateUser(targetUid,{password:result.password});
      await db.runTransaction(async tx=>{
        const [lock,stored]=await Promise.all([tx.get(resetRef),tx.get(ref)]);
        if(lock.data()?.generation!==generation||lock.data()?.attemptId!==attemptId||lock.data()?.state!=="pending"||stored.data()?.passwordGeneration!==generation||
           stored.data()?.revision!==result.revision)fail("failed-precondition","Password reset outcome requires review.");
        tx.set(resetRef,{state:"complete",generation,ownerUid,schoolId,revision:result.revision,completedAt:FieldValue.serverTimestamp()});
        tx.create(db.collection("platform_audit").doc(),{actorUid:ownerUid,targetUid,schoolId,action:"demo_password_reset_completed",revision:result.revision,createdAt:FieldValue.serverTimestamp()});
      });
    }catch{
      // A pre-Auth denial has no external side effect. Restore the previous
      // ciphertext (if any) at a newer revision, never a replayable old revision.
      if(!authAttempted){
        try{
          await db.runTransaction(async tx=>{
            const [lock,stored]=await Promise.all([tx.get(resetRef),tx.get(ref)]);
            if(lock.data()?.generation!==generation||lock.data()?.attemptId!==attemptId||lock.data()?.state!=="pending"||stored.data()?.passwordGeneration!==generation||
               stored.data()?.revision!==result.revision)fail("failed-precondition","Password reset state requires review.");
            tx.set(ref,{...(result.previousRecord||{retired:true}),revision:result.revision+1,updatedAt:FieldValue.serverTimestamp()});
            if(result.previousReset)tx.set(resetRef,{...result.previousReset,...(action==="resume_password"?{revision:result.revision+1,retryAfterMs:clock()+RESET_RETRY_DELAY_MS}: {})});else tx.delete(resetRef);
            tx.create(db.collection("platform_audit").doc(),{actorUid:ownerUid,targetUid,schoolId,action:"demo_password_reset_cancelled",revision:result.revision+1,createdAt:FieldValue.serverTimestamp()});
          });
        }catch{fail("failed-precondition","Password update was not attempted but reset state requires review.");}
        fail("permission-denied","The password update was cancelled before changing the login. Review current eligibility.");
      }
      // Unknown outcome: leave the encrypted candidate and target fence intact.
      // Do not reveal a potentially incorrect password or retry Auth automatically.
      fail("failed-precondition","Password update outcome is unconfirmed. Recheck status; the initiating administrator may retry the same candidate after cooldown.");
    }
    return {targetUid,schoolId,revision:result.revision,saved:true,currentCopy:true,resetPending:false,passwordVerified:false,passwordSet:true};
  };
}
module.exports={parseDemoVaultKey,encryptDemoPassword,decryptDemoPassword,requireRecentAuth,readDemoAdminBinding,createDemoCredentialVault};
