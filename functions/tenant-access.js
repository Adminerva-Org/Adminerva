"use strict";
/**
 * Adminerva 4.0 school authority. Firebase Admin SDK only.
 * Never derive tenancy from an email domain, URL, cached role or a client-owned index.
 * This module does not migrate or modify legacy flat collections.
 */
class TenantAccessError extends Error {
  constructor(code, message) { super(message); this.code=code; this.name="TenantAccessError"; }
}
const VALID_ROLES=new Set(["student","teacher","registrar","school_admin"]);
const LEGACY_PLATFORM_ADMIN_EMAILS=new Set(["babaynike2013@gmail.com"]);
function verifiedAuthEmail(request){
  if(request?.auth?.token?.email_verified!==true)return "";
  return String(request?.auth?.token?.email||"").trim().toLowerCase();
}
function legacyPlatformAdmin(request){
  return LEGACY_PLATFORM_ADMIN_EMAILS.has(verifiedAuthEmail(request));
}
function activePlatformGrant(snapshot){
  const data=snapshot?.exists?snapshot.data():null;
  return Boolean(data?.status==="active"&&data?.role==="platform_admin");
}
function checkedSchoolId(value) {
  if(typeof value!=="string" || !/^[a-z][a-z0-9-]{1,63}$/.test(value))
    throw new TenantAccessError("invalid-argument","Select a valid school.");
  return value;
}
function verifiedUid(request) {
  const uid=request?.auth?.uid;
  if(typeof uid!=="string" || !uid || request?.auth?.token?.email_verified!==true)
    throw new TenantAccessError("unauthenticated","Sign in with a verified account.");
  return uid;
}
function activeRoles(membership) {
  if(membership?.status!=="active" || !Array.isArray(membership.roles)) return [];
  return [...new Set(membership.roles.filter(role=>VALID_ROLES.has(role)))];
}
// Demo reservations are stored in the existing server-owned test account registry.
// A reserved identity is not an institutional role, and malformed/retired demo
// designations remain fenced until a reviewed release workflow exists.
function isDemoIdentityReservation(data){return data?.kind==="demo";}
async function assertOrdinarySchoolIdentity({db,uid,read=ref=>ref.get()}){
  const designation=await read(db.doc("platform_test_accounts/"+uid));
  if(designation.exists&&isDemoIdentityReservation(designation.data()))
    throw new TenantAccessError("permission-denied","This login is reserved for controlled demonstration access. Ordinary school admission is not permitted.");
}
function schoolEnrollmentMode(school){
  return school?.compatibilityMode==="v4_only" && (school?.provisioningMode||"standard")==="standard"?
    "canonical":"compatibility";
}
function isDraftDemoSchool(data){
  return data?.tenantPurpose==="demo"&&data.state==="draft"&&data.productionAuthorized===false&&
    data.compatibilityMode==="v4_only"&&data.provisioningMode==="standard"&&!data.activatedAt&&!data.activatedByUid&&!data.pilot;
}
function isStagedDemoTeacher({school,schoolId,uid,membership,person,invitation,reservation}){
  return isDraftDemoSchool(school)&&reservation?.kind==="demo"&&reservation.status==="reserved"&&reservation.staged===true&&reservation.uid===uid&&reservation.schoolId===schoolId&&reservation.personId===membership?.personId&&reservation.role==="teacher"&&reservation.invitationId===membership.demoPreparation?.invitationId&&membership?.schoolId===schoolId&&membership.status==="suspended"&&
    Array.isArray(membership.roles)&&membership.roles.length===1&&membership.roles[0]==="teacher"&&membership.demoPreparation?.status==="staged"&&
    typeof membership.personId==="string"&&membership.personId===membership.demoPreparation.personId&&
    person?.schoolId===schoolId&&person.kind==="staff"&&person.status==="active"&&person.authUid===uid&&
    invitation?.schoolId===schoolId&&invitation.personId===membership.personId&&invitation.requestedRole==="teacher"&&
    invitation.status==="demo_staged"&&invitation.stagedUid===uid&&invitation.demoAdmissionReview?.status==="staged"&&
    invitation.demoAdmissionReview.uid===uid&&invitation.demoAdmissionReview.personId===membership.personId&&
    invitation.demoAdmissionReview.role==="teacher";
}
async function getSchoolContext({db,request,schoolId,roles=[],allowDraftAdmin=false}) {
  const uid=verifiedUid(request), id=checkedSchoolId(schoolId);
  const schoolRef=db.doc("platform_schools/"+id);
  const memberRef=db.doc("schools/"+id+"/memberships/"+uid);
  const [school,member,platform]=await Promise.all([
    schoolRef.get(),memberRef.get(),db.doc("platform_admins/"+uid).get(),assertOrdinarySchoolIdentity({db,uid})
  ]);
  const data=school.exists?school.data():null;
  const grant=member.exists?member.data():null;
  let memberRoles=activeRoles(grant);
  const demo=data?.tenantPurpose==="demo";
  if(demo&&!isDraftDemoSchool(data))
    throw new TenantAccessError("permission-denied","Demonstration school state requires platform review.");
  if(demo)memberRoles=memberRoles.filter(role=>role==="school_admin");
  const platformOverride=Boolean((activePlatformGrant(platform)||legacyPlatformAdmin(request))&&
    data&&["draft","pilot","active","suspended"].includes(data.state));
  if(platformOverride){
    const overrideRoles=["school_admin","registrar","teacher","student"];
    return Object.freeze({uid,schoolId:id,roles:overrideRoles,membershipRevision:0,
      schoolState:data.state,productionAuthorized:data.productionAuthorized===true,compatibilityMode:data.compatibilityMode||"legacy_allowed",
      enrollmentMode:schoolEnrollmentMode(data),demoDraftPreparation:demo,platformOverride:true});
  }
  const stateAllowed=(!demo&&["active","pilot"].includes(data?.state)) ||
    (allowDraftAdmin===true&&data?.state==="draft"&&memberRoles.includes("school_admin"));
  if(!stateAllowed || grant?.schoolId!==id || memberRoles.length===0)
    throw new TenantAccessError("permission-denied","Your access to this school is not active.");
  if(roles.length && !roles.some(role=>memberRoles.includes(role)))
    throw new TenantAccessError("permission-denied","This action is not granted for your school role.");
  return Object.freeze({uid,schoolId:id,roles:memberRoles,membershipRevision:grant.revision||0,
    schoolState:data.state,productionAuthorized:data.productionAuthorized===true,compatibilityMode:data.compatibilityMode||"legacy_allowed",
    enrollmentMode:schoolEnrollmentMode(data),demoDraftPreparation:demo,platformOverride:false});
}
async function platformAuthority({db,request}) {
  const uid=verifiedUid(request);
  const [snapshot,designation]=await Promise.all([db.doc("platform_admins/"+uid).get(),db.doc("platform_test_accounts/"+uid).get()]);
  if(designation.exists&&isDemoIdentityReservation(designation.data()))return Object.freeze({uid,platformAdmin:false,authoritySource:null,demoReserved:true});
  const explicit=activePlatformGrant(snapshot),legacy=legacyPlatformAdmin(request);
  return Object.freeze({uid,platformAdmin:Boolean(explicit||legacy),
    authoritySource:explicit?"platform_admin_grant":legacy?"verified_legacy_owner":null});
}
async function listVerifiedSchools({db,request}) {
  const uid=verifiedUid(request);
  const [platform,designation]=await Promise.all([db.doc("platform_admins/"+uid).get(),db.doc("platform_test_accounts/"+uid).get()]);
  if(designation.exists&&isDemoIdentityReservation(designation.data()))return [];
  if(activePlatformGrant(platform)||legacyPlatformAdmin(request)){
    const schools=await db.collection("platform_schools").orderBy("displayName").limit(100).get();
    return schools.docs.filter(doc=>doc.data().state!=="archived").map(doc=>({
      schoolId:doc.id,
      name:typeof doc.data().displayName==="string"&&doc.data().displayName.trim()?
        doc.data().displayName.trim().slice(0,120):doc.id,
      roles:["school_admin","registrar","teacher","student"],
      schoolState:doc.data().state,
      productionAuthorized:doc.data().productionAuthorized===true,
      compatibilityMode:doc.data().compatibilityMode||"legacy_allowed",
      enrollmentMode:schoolEnrollmentMode(doc.data()),
      platformOverride:true
    })).sort((a,b)=>a.name.localeCompare(b.name)||a.schoolId.localeCompare(b.schoolId));
  }
  const snapshot=await db.collection("platform_users").doc(uid).collection("memberships").limit(50).get();
  const options=await Promise.all(snapshot.docs.map(async entry=>{
    try {
      const ctx=await getSchoolContext({db,request,schoolId:entry.id,allowDraftAdmin:true});
      const school=await db.doc("platform_schools/"+ctx.schoolId).get();
      const label=school.data()?.displayName;
      return {
        schoolId:ctx.schoolId,
        name:typeof label==="string"&&label.trim()?label.trim().slice(0,120):ctx.schoolId,
        roles:ctx.roles,schoolState:ctx.schoolState,
        productionAuthorized:ctx.productionAuthorized,
        compatibilityMode:school.data()?.compatibilityMode||"legacy_allowed",
        enrollmentMode:schoolEnrollmentMode(school.data()),
        platformOverride:false
      };
    }catch(error) {
      if(error instanceof TenantAccessError)return null;
      throw error;
    }
  }));
  return options.filter(Boolean).sort((a,b)=>a.name.localeCompare(b.name)||a.schoolId.localeCompare(b.schoolId));
}
function selectVerifiedSchool(options,preferredId) {
  if(!Array.isArray(options) || options.length===0) return {state:"no_school",schoolId:null,showSwitcher:false};
  if(options.length===1) return {state:"ready",schoolId:options[0].schoolId,showSwitcher:false};
  const preferred=options.find(option=>option.schoolId===preferredId);
  return {state:preferred?"ready":"choose_school",schoolId:preferred?.schoolId||null,showSwitcher:true};
}
module.exports={isDraftDemoSchool,isStagedDemoTeacher,TenantAccessError,checkedSchoolId,verifiedUid,activeRoles,schoolEnrollmentMode,getSchoolContext,listVerifiedSchools,selectVerifiedSchool,platformAuthority,isDemoIdentityReservation,assertOrdinarySchoolIdentity};
