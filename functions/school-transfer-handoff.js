"use strict";
// Private, single-use institutional handoff. This is evidence of a reviewed
// transfer-out, not an account credential or a second enrollment authority.
const {createHash,randomBytes,timingSafeEqual}=require("node:crypto");
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError,checkedSchoolId,schoolEnrollmentMode}=require("./tenant-access.js");
const ACTIONS=new Set(["get_transfer_handoff","issue_transfer_handoff","revoke_transfer_handoff","link_transfer_handoff"]);
const TTL_MS=7*24*60*60*1000;
const hash=value=>createHash("sha256").update(value).digest("hex");
const recordId=(schoolId,registrationId)=>hash(JSON.stringify(["registrar_transfer",schoolId,registrationId])).slice(0,40);
const normalizedName=value=>typeof value==="string"?value.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase():"";
function deny(code,message){throw new TenantAccessError(code,message);}
function id(value){if(typeof value!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value))deny("invalid-argument","Select a valid student registration.");return value;}
function text(value,label,max,min=1){if(typeof value!=="string"||value.trim().length<min||value.trim().length>max)deny("invalid-argument",label+" is required.");return value.trim();}
function revision(value){if(!Number.isSafeInteger(value)||value<0)deny("invalid-argument","Refresh the transfer handoff before changing it.");return value;}
function officialSchool(row){return Boolean(row&&["active","pilot"].includes(row.state)&&schoolEnrollmentMode(row)==="canonical");}
function transferIdentityMatches(source,target){
 const name=normalizedName(source?.displayName),birth=source?.birthDate;
 if(!name||name!==normalizedName(target?.displayName)||typeof birth!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(birth)||birth!==target?.birthDate)return false;
 if(source.accountResponsibility!=="student"||target.accountResponsibility!=="student")return false;
 return typeof source.activationEmailHash==="string"&&/^[a-f0-9]{64}$/.test(source.activationEmailHash)&&source.activationEmailHash===target.activationEmailHash;
}
function codeParts(value){
 if(typeof value!=="string"||!/^([a-f0-9]{40})\.([a-f0-9]{64})$/.test(value.trim()))deny("invalid-argument","Enter the complete transfer handoff reference.");
 const [handoffId,secret]=value.trim().split(".");return {handoffId,secret};
}
function tokenMatches(row,secret,now){
 return row?.state==="issued"&&Number.isFinite(row.expiresAtMs)&&row.expiresAtMs>now&&
   typeof row.secretHash==="string"&&/^[a-f0-9]{64}$/.test(row.secretHash)&&
   timingSafeEqual(Buffer.from(row.secretHash,"hex"),Buffer.from(hash(secret),"hex"));
}
function summary(row,now){
 if(!row)return {state:"none",revision:0};
 return {state:row.state==="issued"&&row.expiresAtMs<=now?"expired":row.state,revision:row.revision,destinationSchoolId:row.destinationSchoolId,expiresAtMs:row.expiresAtMs||null,linkedAtMs:row.linkedAtMs||null};
}
async function registrarTransferHandoff({db,ctx,input,clock=Date.now,random=()=>randomBytes(32).toString("hex")}){
 if(!ACTIONS.has(input.action))deny("invalid-argument","Unknown transfer handoff operation.");
 // Never use platform preview/override for cross-school release.
 if(ctx.platformOverride||!ctx.roles.some(role=>role==="registrar"||role==="school_admin"))deny("permission-denied","An actual school Registrar or School Administrator membership is required.");
 const schoolId=ctx.schoolId,personId=id(input.personId),registrationId=id(input.registrationId),root="schools/"+schoolId+"/",
   schoolRef=db.doc("platform_schools/"+schoolId),memberRef=db.doc(root+"memberships/"+ctx.uid),
   personRef=db.doc(root+"people/"+personId),regRef=db.doc(root+"student_registrations/"+registrationId);
 const handoffRef=value=>db.doc("system_private/registrar_transfer_handoffs/records/"+value);
 const auditRef=()=>db.collection(root+"student_records_audit").doc();
 const own=(doc,school)=>doc.exists&&doc.data().schoolId===school;
 function checkPerson(person,school,expectedId){
   if(!own(person,school)||person.id!==expectedId||person.data().kind!=="student"||!["active","archived"].includes(person.data().status)||person.data().testAccount===true||person.data().source==="platform_test_student")
     deny("failed-precondition","The official student identity requires review.");
 }
 async function rejectTest(read,person){
   const uid=person.data().authUid;
   if(uid){if(typeof uid!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(uid))deny("failed-precondition","The student login reference requires review.");
     const designation=await read(db.doc("platform_test_accounts/"+uid));
     if(designation.exists&&designation.data().kind==="student")deny("failed-precondition","Controlled test identities cannot use ordinary transfer handoffs.");
   }
 }
 async function authority(read){
   const [school,member]=await Promise.all([read(schoolRef),read(memberRef)]);
   if(!officialSchool(school.data())||!own(member,schoolId)||member.data().status!=="active"||!Array.isArray(member.data().roles)||!member.data().roles.some(role=>role==="registrar"||role==="school_admin"))
     deny("permission-denied","The current school authority or canonical enrollment mode is unavailable.");
 }
 function sourceRegistration(reg,sourceSchool,sourcePerson){
   if(!own(reg,sourceSchool)||reg.data().personId!==sourcePerson||reg.data().status!=="ended"||reg.data().endReasonType!=="transfer_out")
     deny("failed-precondition","The source registration is not a current official transfer-out record.");
 }
 if(input.action!=="link_transfer_handoff"){
   const ref=handoffRef(recordId(schoolId,registrationId));
   const result=await db.runTransaction(async tx=>{
     const read=ref=>tx.get(ref);
     await authority(read);
     const [person,reg,stored]=await Promise.all([read(personRef),read(regRef),read(ref)]);
     checkPerson(person,schoolId,personId);sourceRegistration(reg,schoolId,personId);await rejectTest(read,person);
     const prior=stored.exists?stored.data():null;
     if(prior&&(prior.sourceSchoolId!==schoolId||prior.sourcePersonId!==personId||prior.sourceRegistrationId!==registrationId))deny("data-loss","Transfer handoff scope requires review.");
     const now=clock();
     if(input.action==="get_transfer_handoff")return summary(prior,now);
     const expected=revision(input.expectedRevision);
     if((prior?.revision||0)!==expected)deny("failed-precondition","The transfer handoff changed. Reopen it before saving.");
     if(prior?.state==="linked")deny("failed-precondition","The receiving school already recorded this handoff. Review any correction with both Registrars.");
     const reason=text(input.reason,"Institutional reason",300,12);
     if(input.action==="revoke_transfer_handoff"){
       if(prior?.state!=="issued")deny("failed-precondition","There is no issued handoff to revoke.");
       tx.update(ref,{state:"revoked",secretHash:null,revision:expected+1,revokedAtMs:now,revokedByUid:ctx.uid});
       tx.create(auditRef(),{schoolId,personId,registrationId,actorUid:ctx.uid,action:"transfer_handoff_revoked",handoffId:ref.id,reason,createdAt:FieldValue.serverTimestamp()});
       return summary({...prior,state:"revoked",revision:expected+1},now);
     }
     const destinationSchoolId=checkedSchoolId(input.destinationSchoolId),consentReference=text(input.consentReference,"Documented student or guardian authorization reference",160);
     if(destinationSchoolId===schoolId)deny("invalid-argument","Choose another receiving school.");
     const targetSchool=await read(db.doc("platform_schools/"+destinationSchoolId));
     if(!officialSchool(targetSchool.data()))deny("failed-precondition","The receiving school must be an active canonical enrollment school.");
     const p=person.data();
     if(!transferIdentityMatches(p,p))deny("failed-precondition","This first handoff workflow requires a student-managed identity with a recorded birth date and sign-in email hash. Use Registrar document review for other cases.");
     const secret=random();
     if(!/^[a-f0-9]{64}$/.test(secret))deny("unavailable","A secure transfer reference could not be created.");
     const row={sourceSchoolId:schoolId,sourcePersonId:personId,sourceRegistrationId:registrationId,
       sourceRegistrationRevision:Number(reg.data().revision)||1,sourcePersonRevision:Number(p.revision)||1,
       destinationSchoolId,consentReference,state:"issued",secretHash:hash(secret),revision:expected+1,issuedAtMs:now,expiresAtMs:now+TTL_MS,issuedByUid:ctx.uid};
     tx.set(ref,row);
     tx.create(auditRef(),{schoolId,personId,registrationId,actorUid:ctx.uid,action:"transfer_handoff_issued",handoffId:ref.id,destinationSchoolId,reason,revision:row.revision,createdAt:FieldValue.serverTimestamp()});
     return {...summary(row,now),code:ref.id+"."+secret};
   });
   return {schoolId,personId,registrationId,...result};
 }
 const {handoffId,secret}=codeParts(input.code),ref=handoffRef(handoffId);
 const reason=text(input.reason,"Receiving Registrar review reason",300,12),expected=revision(input.expectedRegistrationRevision);
 return db.runTransaction(async tx=>{
   const read=ref=>tx.get(ref);
   await authority(read);
   const [person,reg,stored]=await Promise.all([read(personRef),read(regRef),read(ref)]);
   checkPerson(person,schoolId,personId);await rejectTest(read,person);
   const target=reg.data(),row=stored.data(),now=clock();
   if(person.data().status!=="active"||!own(reg,schoolId)||target.personId!==personId||target.status!=="active"||(Number(target.revision)||1)!==expected||target.transferHandoffId||!target.applicationId)
     deny("failed-precondition","Choose the current official receiving registration and refresh its revision.");
   if(!stored.exists||row.destinationSchoolId!==schoolId||row.sourceSchoolId===schoolId||!tokenMatches(row,secret,now))
     deny("permission-denied","The transfer reference is unavailable, expired, already used, or not addressed to this school.");
   const sourceSchoolId=checkedSchoolId(row.sourceSchoolId),sourcePersonId=id(row.sourcePersonId),sourceRegistrationId=id(row.sourceRegistrationId);
   if(recordId(sourceSchoolId,sourceRegistrationId)!==handoffId)deny("data-loss","Transfer handoff identity requires review.");
   const sourceRoot="schools/"+sourceSchoolId+"/";
   const [sourceSchool,sourcePerson,sourceReg,application]=await Promise.all([
     read(db.doc("platform_schools/"+sourceSchoolId)),read(db.doc(sourceRoot+"people/"+sourcePersonId)),
     read(db.doc(sourceRoot+"student_registrations/"+sourceRegistrationId)),read(db.doc(root+"enrollment_applications/"+id(target.applicationId)))
   ]);
   if(!officialSchool(sourceSchool.data()))deny("failed-precondition","Source school authority is no longer available.");
   checkPerson(sourcePerson,sourceSchoolId,sourcePersonId);sourceRegistration(sourceReg,sourceSchoolId,sourcePersonId);
   await rejectTest(read,sourcePerson);
   if((Number(sourceReg.data().revision)||1)!==row.sourceRegistrationRevision||(Number(sourcePerson.data().revision)||1)!==row.sourcePersonRevision)
     deny("failed-precondition","Source records changed. Request a refreshed institutional handoff.");
   if(!own(application,schoolId)||application.data().applicationType!=="transferee"||application.data().status!=="enrolled"||application.data().personId!==personId||application.data().registrationId!==registrationId)
     deny("failed-precondition","The receiving registration must originate from its own reviewed enrolled transferee application.");
   if(!transferIdentityMatches(sourcePerson.data(),person.data()))
     deny("failed-precondition","The reviewed student identity does not match. Ask both Registrars to reconcile it without creating another account.");
   const timestamp=FieldValue.serverTimestamp();
   tx.update(regRef,{transferHandoffId:handoffId,transferHandoffVerifiedAt:timestamp,transferHandoffVerifiedByUid:ctx.uid,revision:expected+1,updatedAt:timestamp});
   tx.update(ref,{state:"linked",secretHash:null,linkedAtMs:now,linkedByUid:ctx.uid,destinationPersonId:personId,destinationRegistrationId:registrationId,revision:row.revision+1});
   tx.create(auditRef(),{schoolId,personId,registrationId,actorUid:ctx.uid,action:"incoming_transfer_handoff_verified",handoffId,reason,createdAt:timestamp});
   return {schoolId,personId,registrationId,state:"linked",revision:expected+1};
 });
}
module.exports={ACTIONS,registrarTransferHandoff,transferIdentityMatches,tokenMatches,recordId,TTL_MS};
