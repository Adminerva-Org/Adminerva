"use strict";
/**
 * Official-registration roster activation for standard schools.
 * Preserve the existing standard MCS path; other schools must already have
 * production authorization. A public link never grants school access.
 */
const {FieldValue}=require("firebase-admin/firestore");
const {TenantAccessError,checkedSchoolId,verifiedUid,assertOrdinarySchoolIdentity}=require("./tenant-access.js");
const {normalizedRosterEmail,rosterEmailHash}=require("./school-roster-identity.js");

const STANDARD_MCS_SCHOOL_ID="manila-cathedral-school";

function enabledStandardMcs(schoolId,school){
  return schoolId===STANDARD_MCS_SCHOOL_ID && school?.tenantPurpose!=="demo" &&
    school?.compatibilityMode==="v4_only" &&
    (school?.provisioningMode||"standard")==="standard";
}
function enabledRosterActivation(schoolId,school){
  if(!/^[a-z][a-z0-9-]{1,63}$/.test(schoolId||"")||!["active","pilot"].includes(school?.state)||school.tenantPurpose==="demo")return false;
  if(enabledStandardMcs(schoolId,school))return true;
  return school.state==="active"&&school.productionAuthorized===true&&
    school.compatibilityMode==="v4_only"&&(school.provisioningMode||"standard")==="standard";
}
function hasEligibleRegistration(rows,schoolId,personId){
 return rows.some(row=>row.schoolId===schoolId&&row.personId===personId&&row.status==="active"&&row.accountResponsibility==="student"&&row.studentEmailRequired===true);
}
function createSchoolRosterActivationService({db}){
  return async request=>{
    const uid=verifiedUid(request),input=request.data||{};
    const schoolId=checkedSchoolId(input.schoolId);
    const email=normalizedRosterEmail(request.auth?.token?.email);
    if(!email||request.auth?.token?.email_verified!==true)
      throw new TenantAccessError("unauthenticated","Use a verified school email account.");

    const schoolRef=db.doc("platform_schools/"+schoolId);
    const school=await schoolRef.get();
    if(!school.exists||!enabledRosterActivation(schoolId,school.data()))
      throw new TenantAccessError("failed-precondition",
        "Student roster activation is not enabled for this school state.");

    const activationEmailHash=rosterEmailHash(email);
    const matches=await db.collection("schools/"+schoolId+"/people")
      .where("activationEmailHash","==",activationEmailHash).limit(3).get();
    const candidates=matches.docs.filter(doc=>{
      const data=doc.data();
      return data.schoolId===schoolId&&data.kind==="student"&&data.status==="active";
    });
    if(!candidates.length)
      throw new TenantAccessError("permission-denied",
        "No eligible student account matches this verified email. Ask your Registrar to check your official registration.");
    if(matches.size===3||candidates.length!==1)
      throw new TenantAccessError("failed-precondition",
        "More than one student record matches this email. School administration must resolve the duplicate before activation.");

    const personRef=candidates[0].ref,personId=candidates[0].id;
    const memberRef=db.doc("schools/"+schoolId+"/memberships/"+uid);
    const indexRef=db.doc("platform_users/"+uid+"/memberships/"+schoolId);
    const auditRef=db.collection("schools/"+schoolId+"/directory_audit").doc();
    const registrationQuery=db.collection("schools/"+schoolId+"/student_registrations").where("personId","==",personId).where("status","==","active").limit(101);
    const matchQuery=db.collection("schools/"+schoolId+"/people").where("activationEmailHash","==",activationEmailHash).limit(3);
    const uidQuery=db.collection("schools/"+schoolId+"/people").where("authUid","==",uid).limit(3);
    let alreadyActive=false,displayName="Student";

    await db.runTransaction(async tx=>{
      const [freshSchool,person,member,registrations,freshMatches,uidMatches,index]=await Promise.all([
        tx.get(schoolRef),tx.get(personRef),tx.get(memberRef),tx.get(registrationQuery),tx.get(matchQuery),tx.get(uidQuery),tx.get(indexRef)
      ]);
      await assertOrdinarySchoolIdentity({db,uid,read:ref=>tx.get(ref)});
      const registrationDocs=registrations.docs,freshCandidates=freshMatches.docs.filter(doc=>doc.data().schoolId===schoolId&&doc.data().kind==="student"&&doc.data().status==="active");
      if(freshMatches.size===3||freshCandidates.length!==1||freshCandidates[0].id!==personId||uidMatches.size===3||uidMatches.docs.some(doc=>doc.id!==personId))
        throw new TenantAccessError("failed-precondition","Roster account identity requires administrator reconciliation.");
      if(!freshSchool.exists||!enabledRosterActivation(schoolId,freshSchool.data()))
        throw new TenantAccessError("failed-precondition","School onboarding mode changed. Ask the School Administrator to review access.");
      if(!person.exists||person.data().schoolId!==schoolId||person.data().kind!=="student"||
         person.data().status!=="active"||person.data().activationEmailHash!==activationEmailHash)
        throw new TenantAccessError("failed-precondition","Your roster identity changed. Ask the School Administrator to review the student record.");
      if(person.data().authUid&&person.data().authUid!==uid)
        throw new TenantAccessError("failed-precondition","This student record is already linked to another account.");

      const prior=member.exists?member.data():null;
      if(prior&&prior.schoolId!==schoolId)
        throw new TenantAccessError("failed-precondition","The existing membership belongs to another school.");
      if(prior&&prior.status!=="active")
        throw new TenantAccessError("failed-precondition","Your previous school access is suspended and requires administrator recovery.");
      if(prior?.personId&&prior.personId!==personId)
        throw new TenantAccessError("failed-precondition","This account is already linked to a different school person record.");
      const priorRoles=Array.isArray(prior?.roles)?prior.roles:[];
      if(priorRoles.some(role=>role!=="student"))
        throw new TenantAccessError("failed-precondition",
          "This account already has a staff or administrator role in this school. Use a separate student account for student testing.");

      displayName=String(person.data().displayName||"Student").slice(0,140);
      if(prior?.status==="active"&&priorRoles.includes("student")&&person.data().authUid===uid){
        alreadyActive=true;return;
      }
      if(index.exists&&(!prior||index.data().schoolId!==schoolId||index.data().status!=="active"||
          !Array.isArray(index.data().roles)||index.data().roles.length!==1||index.data().roles[0]!=="student"||
          index.data().revision!==prior.revision))
        throw new TenantAccessError("failed-precondition","Existing school access records require administrator reconciliation.");
      if(registrations.size===101||!hasEligibleRegistration(registrationDocs.map(doc=>doc.data()),schoolId,personId)||person.data().accountResponsibility==="guardian"||
         registrationDocs.some(doc=>{const row=doc.data();return row.schoolId!==schoolId||row.personId!==personId||row.status!=="active"||row.accountResponsibility!=="student"||row.studentEmailRequired!==true;}))
        throw new TenantAccessError("failed-precondition","An eligible active student-managed official registration is required before first account activation. Contact your Registrar.");
      const revision=(prior?.revision||0)+1,now=FieldValue.serverTimestamp(),roles=["student"];
      tx.set(memberRef,{schoolId,personId,status:"active",roles,revision,displayName,
        activationSource:"verified_roster_email",updatedByUid:uid,updatedAt:now},{merge:true});
      tx.set(indexRef,{schoolId,status:"active",roles,revision,updatedAt:now});
      tx.update(personRef,{authUid:uid,linkedAt:now,updatedAt:now,
        revision:(person.data().revision||0)+1});
      for(const registration of registrationDocs){
        if(!registration.exists||registration.data().schoolId!==schoolId||
           registration.data().personId!==personId||registration.data().status!=="active"||!hasEligibleRegistration([registration.data()],schoolId,personId))continue;
        tx.update(registration.ref,{accountLinked:true,updatedAt:now,
          revision:(registration.data().revision||0)+1});
      }
      tx.create(auditRef,{schoolId,actorUid:uid,personId,
        action:"student_roster_email_activated",createdAt:now});
    });

    return {schoolId,personId,displayName,status:"active",role:"student",alreadyActive};
  };
}
module.exports={createSchoolRosterActivationService,enabledRosterActivation,enabledStandardMcs,STANDARD_MCS_SCHOOL_ID,hasEligibleRegistration};
