"use strict";
const {TenantAccessError,schoolEnrollmentMode}=require("./tenant-access.js");
const {rosterEmailHash}=require("./school-roster-identity.js");
const {transferIdentityMatches,recordId}=require("./school-transfer-handoff.js");
function deny(message){throw new TenantAccessError("failed-precondition",message);}
const valid=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const schoolIdValid=value=>typeof value==="string"&&/^[a-z][a-z0-9-]{1,63}$/.test(value);
const canonical=row=>row&&["active","pilot"].includes(row.state)&&schoolEnrollmentMode(row)==="canonical";
const studentRole=row=>Array.isArray(row?.roles)&&row.roles.length===1&&row.roles[0]==="student";
function transferAccountIdentityEligible({schoolId,personId,person,registration,sourcePerson,sourceMembership,sourceSchoolId,sourcePersonId,emailHash,uid}){
 return Boolean(person?.schoolId===schoolId&&person.kind==="student"&&person.status==="active"&&person.testAccount!==true&&person.source!=="platform_test_student"&&
   (!person.authUid||person.authUid===uid)&&registration?.schoolId===schoolId&&registration.personId===personId&&registration.status==="active"&&
   registration.accountResponsibility==="student"&&registration.studentEmailRequired===true&&
   sourcePerson?.schoolId===sourceSchoolId&&sourcePerson.kind==="student"&&["active","archived"].includes(sourcePerson.status)&&sourcePerson.testAccount!==true&&sourcePerson.source!=="platform_test_student"&&
   valid(uid)&&sourcePerson.authUid===uid&&sourceMembership?.schoolId===sourceSchoolId&&sourceMembership.personId===sourcePersonId&&
   ["active","suspended"].includes(sourceMembership.status)&&studentRole(sourceMembership)&&sourceMembership.testStudentAccess!==true&&
   person.activationEmailHash===emailHash&&transferIdentityMatches(sourcePerson,person));
}
// Every call revalidates live source and destination evidence. Only server
// code sees the UID and cross-school receipt; never return either to staff.
async function reviewTransferAccount({db,read,schoolId,personId,registrationId,email,expectedUid=null}){
 if(!schoolIdValid(schoolId)||!valid(personId)||!valid(registrationId))deny("Select an exact receiving registration.");
 const root="schools/"+schoolId+"/",regRef=db.doc(root+"student_registrations/"+registrationId);
 const [school,person,reg]=await Promise.all([read(db.doc("platform_schools/"+schoolId)),read(db.doc(root+"people/"+personId)),read(regRef)]);
 const target=reg.data(),p=person.data();
 if(!canonical(school.data())||!person.exists||!reg.exists||!target||target.schoolId!==schoolId||target.personId!==personId||
   !/^[a-f0-9]{40}$/.test(target.transferHandoffId||"")||!valid(target.applicationId))deny("An active reviewed incoming transfer is required.");
 const [receipt,app]=await Promise.all([read(db.doc("system_private/registrar_transfer_handoffs/records/"+target.transferHandoffId)),read(db.doc(root+"enrollment_applications/"+target.applicationId))]);
 const row=receipt.data(),a=app.data();
 if(!receipt.exists||row.state!=="linked"||row.destinationSchoolId!==schoolId||row.destinationPersonId!==personId||row.destinationRegistrationId!==registrationId||
   !schoolIdValid(row.sourceSchoolId)||row.sourceSchoolId===schoolId||!valid(row.sourcePersonId)||!valid(row.sourceRegistrationId)||
   recordId(row.sourceSchoolId,row.sourceRegistrationId)!==target.transferHandoffId||
   !app.exists||a.schoolId!==schoolId||a.personId!==personId||a.registrationId!==registrationId||a.status!=="enrolled"||a.applicationType!=="transferee")
   deny("The institutional transfer receipt requires Registrar review.");
 const src="schools/"+row.sourceSchoolId+"/";
 const [sourceSchool,sourcePerson,sourceReg]=await Promise.all([read(db.doc("platform_schools/"+row.sourceSchoolId)),read(db.doc(src+"people/"+row.sourcePersonId)),read(db.doc(src+"student_registrations/"+row.sourceRegistrationId))]);
 const sp=sourcePerson.data(),sr=sourceReg.data(),uid=sp?.authUid;
 if(!canonical(sourceSchool.data())||!sourcePerson.exists||!sourceReg.exists||sr.schoolId!==row.sourceSchoolId||sr.personId!==row.sourcePersonId||
   sr.status!=="ended"||sr.endReasonType!=="transfer_out"||(Number(sr.revision)||1)!==row.sourceRegistrationRevision||
   (Number(sp.revision)||1)!==row.sourcePersonRevision||!valid(uid)||(expectedUid!==null&&uid!==expectedUid))
   deny("The existing account or source registration changed. Both Registrars must review it.");
 const [sourceMember,destinationMember,designation,platform,uidMatches,emailMatches]=await Promise.all([
   read(db.doc(src+"memberships/"+uid)),read(db.doc(root+"memberships/"+uid)),read(db.doc("platform_test_accounts/"+uid)),read(db.doc("platform_admins/"+uid)),
   read(db.collection(root+"people").where("authUid","==",uid).limit(3)),
   read(db.collection(root+"people").where("activationEmailHash","==",rosterEmailHash(email)).limit(3))
 ]);
 if((designation.exists&&designation.data().kind==="student")||(platform.exists&&platform.data().status==="active")||
   destinationMember.exists||uidMatches.size>=3||uidMatches.docs.some(d=>d.id!==personId)||emailMatches.size!==1||emailMatches.docs[0].id!==personId||
   p.authUid||!transferAccountIdentityEligible({schoolId,personId,person:p,registration:target,sourcePerson:sp,sourceMembership:sourceMember.data(),sourceSchoolId:row.sourceSchoolId,sourcePersonId:row.sourcePersonId,emailHash:rosterEmailHash(email),uid}))
   deny("Account identity or school access requires reviewed recovery. No new school access was granted.");
 return {uid,registrationRef:regRef,registration:target,handoffId:target.transferHandoffId};
}
module.exports={reviewTransferAccount,transferAccountIdentityEligible};
