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
// This narrowly scoped check verifies an account binding without returning a
// normal school context. No existing academic callable opts into demo access.
async function readStagedDemoBinding({db,read,schoolId,school,uid,email}){
  const deny=()=>{throw new TenantAccessError("permission-denied","The staged demo account requires review.");};
  if(!isDraftDemoSchool(school)||!/^[A-Za-z0-9_-]{1,128}$/.test(uid||"")||!email)deny();
  const {rosterEmailHash}=require("./school-roster-identity.js"),prefix="schools/"+schoolId+"/";
  const [reservationSnap,memberSnap,indexSnap,privileged]=await Promise.all([
    read(db.doc("platform_test_accounts/"+uid)),read(db.doc(prefix+"memberships/"+uid)),
    read(db.doc("platform_users/"+uid+"/memberships/"+schoolId)),read(db.doc("platform_admins/"+uid))]);
  const reservation=reservationSnap.data(),member=memberSnap.data(),pointer=indexSnap.data();
  if(!reservationSnap.exists||reservation?.kind!=="demo"||reservation.status!=="reserved"||reservation.staged!==true||
     reservation.uid!==uid||reservation.schoolId!==schoolId||reservation.emailHash!==rosterEmailHash(email)||
     privileged.exists||LEGACY_PLATFORM_ADMIN_EMAILS.has(String(email).trim().toLowerCase())||
     !["teacher","registrar","student"].includes(reservation.role)||!/^[A-Za-z0-9_-]{1,128}$/.test(reservation.personId||""))deny();
  const role=reservation.role,personId=reservation.personId;
  const matches=row=>row?.schoolId===schoolId&&row.status==="suspended"&&Array.isArray(row.roles)&&row.roles.length===1&&row.roles[0]===role&&
    row.demoPreparation?.status==="staged"&&row.demoPreparation.personId===personId;
  if(!memberSnap.exists||!indexSnap.exists||!matches(member)||!matches(pointer)||member.personId!==personId)deny();
  const personSnap=await read(db.doc(prefix+"people/"+personId)),person=personSnap.data();
  if(!personSnap.exists||person.schoolId!==schoolId||person.status!=="active"||person.authUid!==uid||
     person.kind!==(role==="student"?"student":"staff"))deny();
  if(role==="student"){
    const registrations=reservation.registrationIds;
    if(!Array.isArray(registrations)||registrations.length<1||registrations.length>50||
       new Set(registrations).size!==registrations.length||registrations.some(id=>typeof id!=="string"||!id||id.includes("/"))||
       JSON.stringify(member.demoPreparation.registrationIds)!==JSON.stringify(registrations)||
       JSON.stringify(pointer.demoPreparation.registrationIds)!==JSON.stringify(registrations)||
       person.accountResponsibility!=="student"||person.activationEmailHash!==reservation.emailHash)deny();
    const current=await read(db.collection(prefix+"student_registrations").where("personId","==",personId).where("status","==","active").limit(51));
    if(current.size!==registrations.length||current.docs.some(doc=>!registrations.includes(doc.id)||doc.data().schoolId!==schoolId||
       doc.data().personId!==personId||doc.data().status!=="active"||doc.data().accountResponsibility!=="student"||
       doc.data().studentEmailRequired!==true||doc.data().accountLinked!==true))deny();
  }else{
    const invitationId=reservation.invitationId;
    if(!/^[a-f0-9]{48}$/.test(invitationId||"")||member.demoPreparation.invitationId!==invitationId||pointer.demoPreparation.invitationId!==invitationId)deny();
    const snap=await read(db.doc(prefix+"invitations/"+invitationId)),invitation=snap.data();
    if(!snap.exists||invitation.schoolId!==schoolId||invitation.personId!==personId||invitation.requestedRole!==role||
       invitation.status!=="demo_staged"||invitation.stagedUid!==uid||rosterEmailHash(invitation.email)!==reservation.emailHash||
       invitation.demoAdmissionReview?.status!=="staged"||invitation.demoAdmissionReview.uid!==uid||
       invitation.demoAdmissionReview.personId!==personId||invitation.demoAdmissionReview.role!==role)deny();
  }
  const revisions=[reservation.revision,member.revision,pointer.revision,person.revision];
  if(revisions.some(n=>!Number.isSafeInteger(n)||n<1))deny();
  return {uid,personId,role,reservationRevision:revisions[0],membershipRevision:revisions[1],indexRevision:revisions[2],personRevision:revisions[3]};
}
// Narrow read-only projection from existing canonical class relationships.
// No ordinary school context, roster, score, external URL or write permission.
async function readDemoOwnClasses({db,read,schoolId,binding,includeSchedule=false}){
  const {uid,personId,role}=binding,prefix="schools/"+schoolId+"/";
  if(!["teacher","student"].includes(role))throw new TenantAccessError("permission-denied","Class preview is only available to staged teachers and students.");
  const invalid=()=>{throw new TenantAccessError("failed-precondition","Class relationships require administrative review.");};
  const validId=value=>typeof value==="string"&&value.length>=1&&value.length<=330&&!value.includes("/")&&value!=="."&&value!=="..";
  const fields=["yearId","termId","programId","sectionId","subjectId"];
  const matches=(left,right,keys)=>keys.every(key=>validId(left[key])&&left[key]===right[key]);
  const teacher=role==="teacher",relationField=teacher?"teacherUid":"personId",relationValue=teacher?uid:personId;
  const relations=await read(db.collection(prefix+(teacher?"staff_assignments":"enrollments")).where(relationField,"==",relationValue).where("status","==","active").limit(51));
  if(relations.size>50)throw new TenantAccessError("resource-exhausted","The class preview exceeds its current 50-class review limit.");
  if(relations.docs.some(doc=>{const row=doc.data();return row.schoolId!==schoolId||row[relationField]!==relationValue||row.status!=="active"||!validId(row.offeringId);}))invalid();
  const registrations=new Map();
  if(!teacher){
    const snap=await read(db.collection(prefix+"student_registrations").where("personId","==",personId).where("status","==","active").limit(51));
    if(snap.size>50)invalid();
    for(const doc of snap.docs){
      const row=doc.data();
      if(row.schoolId!==schoolId||row.personId!==personId||row.status!=="active"||row.accountLinked!==true||row.accountResponsibility!=="student"||row.studentEmailRequired!==true)invalid();
      registrations.set(doc.id,row);
    }
  }
  const offeringIds=[...new Set(relations.docs.map(doc=>doc.data().offeringId))];
  const courses=await Promise.all(offeringIds.map(id=>read(db.doc(prefix+"course_offerings/"+id))));
  const byId=new Map(offeringIds.map((id,i)=>[id,courses[i]])),selected=new Map();
  for(const doc of relations.docs){
    const row=doc.data(),snap=byId.get(row.offeringId),course=snap.data();
    if(!snap.exists||course.schoolId!==schoolId)invalid();
    if(course.status!=="active")continue;
    if(fields.some(key=>!validId(course[key])))invalid();
    if(teacher){
      // Existing grants may omit optional duplicated catalog keys. Conflicts
      // with the authoritative offering are never exposed.
      if(fields.some(key=>row[key]!=null&&row[key]!==""&&row[key]!==course[key]))invalid();
    }else{
      const registration=registrations.get(row.registrationId);
      if(!registration||!matches(row,course,fields)||
         !matches(registration,course,["yearId","termId","programId","sectionId"]))invalid();
    }
    selected.set(row.offeringId,course);
  }
  const catalog=[["academic_years","yearId","year"],["terms","termId","period"],["academic_programs","programId","division"],["sections","sectionId","section"],["subjects","subjectId","subject"]];
  const refs=new Map();
  for(const row of selected.values())for(const [collection,field] of catalog){
    const path=collection+"/"+row[field];
    if(!refs.has(path))refs.set(path,db.doc(prefix+path));
  }
  const keys=[...refs.keys()],docs=await Promise.all(keys.map(key=>read(refs.get(key)))),byPath=new Map(keys.map((key,i)=>[key,docs[i]]));
  // Read official timetables only for already authorized active offerings.
  // Never scan all school schedules or trust a client-supplied offering ID.
  const scheduleIds=includeSchedule?[...selected.keys()]:[];
  const scheduleDocs=await Promise.all(scheduleIds.map(id=>read(db.doc(prefix+"class_schedules/"+id))));
  const scheduleById=new Map(scheduleIds.map((id,i)=>[id,scheduleDocs[i]]));
  const dayOrder=["mon","tue","wed","thu","fri","sat"];
  const validClock=value=>typeof value==="string"&&/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
  const classes=[];
  for(const [offeringId,course] of selected){
    const item={offeringId};
    for(const [collection,field,label] of catalog){
      const snap=byPath.get(collection+"/"+course[field]),row=snap.data();
      if(!snap.exists||row.schoolId!==schoolId||row.status!=="active"||typeof row.name!=="string"||!row.name.trim())invalid();
      if(collection==="terms"&&(row.yearId!==course.yearId||row.programId!==course.programId)||collection==="sections"&&row.programId!==course.programId)invalid();
      item[label]=row.name.trim().slice(0,140);
    }
    if(includeSchedule){
      const snap=scheduleById.get(offeringId),schedule=snap?.exists?snap.data():null;
      item.schedule={state:"unscheduled",meetings:[]};
      if(snap?.exists){
        // Inconsistent schedule rows never expose raw stored content. Preserve
        // the authorized class list so the operator can diagnose just this class.
        if(!schedule||schedule.schoolId!==schoolId||schedule.offeringId!==offeringId||
           fields.some(key=>schedule[key]!==course[key])){
          item.schedule.state="review_required";
        }else if(schedule.status==="archived"){
          // Historical schedule is not a current timetable.
        }else if(schedule.status!=="active"||!Array.isArray(schedule.meetings)||schedule.meetings.length>18||
          schedule.meetings.some(slot=>!slot||!dayOrder.includes(slot.day)||!validClock(slot.startTime)||
            !validClock(slot.endTime)||slot.startTime>=slot.endTime||typeof slot.room!=="string"||slot.room.length>120)){
          item.schedule.state="review_required";
        }else{
          const meetings=schedule.meetings.map(({day,startTime,endTime,room})=>({day,startTime,endTime,room}))
            .sort((a,b)=>dayOrder.indexOf(a.day)-dayOrder.indexOf(b.day)||a.startTime.localeCompare(b.startTime));
          const overlaps=meetings.some((slot,i)=>i>0&&slot.day===meetings[i-1].day&&slot.startTime<meetings[i-1].endTime);
          if(overlaps)item.schedule.state="review_required";
          else if(meetings.length)item.schedule={state:"scheduled",meetings};
        }
      }
    }
    classes.push(item);
  }
  return classes.sort((a,b)=>(a.year+" "+a.period+" "+a.section+" "+a.subject).localeCompare(b.year+" "+b.period+" "+b.section+" "+b.subject)||a.offeringId.localeCompare(b.offeringId));
}
const DEMO_WINDOW_MAX_ACCOUNTS=24;
const DEMO_WINDOW_MINUTES=Object.freeze([15,60,120]);
// Accept the earlier exact single-UID window without migrating live data.
// The school-scoped window remains the only authority for this preview.
function demoWindowBindings(gate){
  if(!gate)return [];
  const rows=Array.isArray(gate.bindings)?gate.bindings:gate.bindings===undefined&&gate.uid?[gate]:[];
  const valid=row=>row&&/^[A-Za-z0-9_-]{1,128}$/.test(row.uid||"")&&
    /^[A-Za-z0-9_-]{1,128}$/.test(row.personId||"")&&["teacher","registrar","student"].includes(row.role)&&
    ["reservationRevision","membershipRevision","indexRevision","personRevision"].every(key=>Number.isSafeInteger(row[key])&&row[key]>0);
  if(rows.length>DEMO_WINDOW_MAX_ACCOUNTS||rows.some(row=>!valid(row))||new Set(rows.map(row=>row.uid)).size!==rows.length)
    throw new TenantAccessError("failed-precondition","Demo verification window requires administrative review.");
  return rows;
}
// Persistent authorization is explicit, never inferred from an expired or
// missing timestamp. It is still a restricted, revision-bound demo policy.
const DEMO_RECEIPT_LEASE_MS=120000;
function demoWindowDuration(gate){
  const minutes=gate?.durationMinutes===undefined?15:gate.durationMinutes;
  if(gate?.persistent===true&&minutes===0&&gate.expiresAt===0)return 0;
  if(gate?.persistent===true||!DEMO_WINDOW_MINUTES.includes(minutes))throw new TenantAccessError("failed-precondition","Demo verification duration requires administrative review.");
  return minutes;
}
function demoWindowIsOpen(gate,now=Date.now()){
  if(gate?.status!=="open")return false;
  const duration=demoWindowDuration(gate);
  return duration===0||(Number.isSafeInteger(gate.expiresAt)&&gate.expiresAt>now&&gate.expiresAt<=now+duration*60000);
}
async function demoAdmissionReceipt({db,auth,request,now=Date.now()}){
  const uid=verifiedUid(request),schoolId=checkedSchoolId(request.data?.schoolId);
  const email=verifiedAuthEmail(request),classroom=request.data?.classroom;
  if(classroom!==undefined&&(!classroom||typeof classroom!=="object"||!["list","publish","assessments"].includes(classroom.action)||
    typeof classroom.offeringId!=="string"||classroom.offeringId.length<1||classroom.offeringId.length>330||classroom.offeringId.includes("/")||
    !Number.isSafeInteger(classroom.expectedCheckRevision)))
    throw new TenantAccessError("invalid-argument","Review the selected classroom and current demo session.");
  const publishing=classroom?.action==="publish";
  return db.runTransaction(async tx=>{
    const read=ref=>tx.get(ref),snap=await read(db.doc("platform_schools/"+schoolId)),school=snap.data(),gate=school?.demoAdmissionCheck;
    const denied=()=>{throw new TenantAccessError("permission-denied","No current demo verification window for this account. Ask the System Administrator.");};
    if(!snap.exists||!isDraftDemoSchool(school)||!demoWindowIsOpen(gate,now)||gate.schoolRevision!==school.revision||
       !Number.isSafeInteger(gate.revision)||gate.revision<1)denied();
    const authorized=demoWindowBindings(gate).find(row=>row.uid===uid);
    if(!authorized)denied();
    // Token claims can outlive disablement, deletion and email changes.
    // The window is verification-only; require a current enabled Auth identity
    // in addition to the transactionally reviewed school binding.
    let account;
    try{account=await auth.getUser(uid);}catch{
      throw new TenantAccessError("permission-denied","The staged demo account requires review.");
    }
    if(!account||account.uid!==uid||account.disabled!==false||account.emailVerified!==true||
       typeof account.email!=="string"||account.email.trim().toLowerCase()!==email||
       !email)
      throw new TenantAccessError("permission-denied","The staged demo account requires review.");
    const binding=await readStagedDemoBinding({db,read,schoolId,school,uid,email});
    if(Object.entries(binding).some(([key,value])=>authorized[key]!==value))denied();
    const preview=request.data?.includeOwnClasses===true;
    if(preview&&gate.allowOwnClasses!==true)
      throw new TenantAccessError("permission-denied","The administrator did not enable class preview for this verification window.");
    const includeSchedule=request.data?.includeOwnSchedule===true;
    if(includeSchedule&&!preview)
      throw new TenantAccessError("invalid-argument","Request the authorized own-class preview with the timetable.");
    const classes=preview||classroom?await readDemoOwnClasses({db,read,schoolId,binding,includeSchedule}):null;
    let posts=null,publication=null,assessmentCatalog=null;
    if(classroom){
      if(gate.allowOwnClasses!==true||gate.allowDemoClassroom!==true||classroom.expectedCheckRevision!==gate.revision||
         !classes.some(row=>row.offeringId===classroom.offeringId))
        throw new TenantAccessError("permission-denied","This classroom or demo session is not authorized. Refresh before continuing.");
      const {readRestrictedDemoPosts,prepareRestrictedDemoPost}=require("./school-classroom-stream.js");
      if(publishing)publication=await prepareRestrictedDemoPost({db,read,schoolId,offeringId:classroom.offeringId,binding,input:classroom});
      else if(classroom.action==="assessments"){
        if(gate.allowDemoAssessmentList!==true)throw new TenantAccessError("permission-denied","Assessment catalog access is not enabled.");
        const {readRestrictedDemoAssessmentCatalog}=require("./school-assessments.js");
        assessmentCatalog=await readRestrictedDemoAssessmentCatalog({db,read,schoolId,offeringId:classroom.offeringId,now:Math.max(now,Date.now())});
      }else posts=await readRestrictedDemoPosts({db,read,schoolId,offeringId:classroom.offeringId});
    }
    const checkedAt=Math.max(now,Date.now());
    if(!demoWindowIsOpen(gate,checkedAt))denied();
    const persistent=gate.persistent===true;
    if(publication?.record){
      tx.create(publication.ref,publication.record);
      const {FieldValue}=require("firebase-admin/firestore");
      tx.create(db.collection("schools/"+schoolId+"/classroom_audit").doc(),{schoolId,offeringId:classroom.offeringId,
        actorUid:uid,action:"demo_classroom_text_published",postId:publication.postId,checkRevision:gate.revision,createdAt:FieldValue.serverTimestamp()});
    }
    return {schoolId,role:binding.role,status:"verified",checkRevision:gate.revision,
      validUntil:persistent?checkedAt+DEMO_RECEIPT_LEASE_MS:gate.expiresAt,...(persistent?{persistent:true}:{}),accessEnabled:false,
      ...(gate.allowOwnClasses===true&&["teacher","student"].includes(binding.role)?{classPreviewAllowed:true}:{}),
      ...(gate.allowOwnClasses===true&&gate.allowDemoClassroom===true&&["teacher","student"].includes(binding.role)?{demoClassroomAllowed:true}:{}),
      ...(gate.allowOwnClasses===true&&gate.allowDemoClassroom===true&&gate.allowDemoAssessmentList===true&&["teacher","student"].includes(binding.role)?{demoAssessmentListAllowed:true}:{}),
      ...(classroom?{classroom:{offeringId:classroom.offeringId,canPublish:binding.role==="teacher",
        ...(publishing?{publication:{postId:publication.postId,status:publication.status,alreadyPublished:publication.alreadyPublished}}:classroom.action==="assessments"?{assessments:assessmentCatalog}:{posts})}}:{}),
      ...(preview?{classPreview:{readOnly:true,classes}}:{})};
  },publishing?{}:{readOnly:true});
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
// Navigation only. A designation never authorizes the normal school context.
async function demoNavigationHint({db,request}){
  const uid=verifiedUid(request),snap=await db.doc("platform_test_accounts/"+uid).get(),row=snap.data();
  if(!snap.exists||!isDemoIdentityReservation(row))return null;
  if(row.uid!==uid||typeof row.schoolId!=="string"||!/^[a-z][a-z0-9-]{1,63}$/.test(row.schoolId))
    return {schoolId:null,role:null};
  return {schoolId:row.schoolId,role:row.status==="reserved"&&row.staged===true&&["teacher","student","registrar"].includes(row.role)?row.role:null};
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
module.exports={demoNavigationHint,DEMO_WINDOW_MAX_ACCOUNTS,DEMO_WINDOW_MINUTES,demoWindowBindings,demoWindowDuration,demoWindowIsOpen,readStagedDemoBinding,demoAdmissionReceipt,isDraftDemoSchool,isStagedDemoTeacher,TenantAccessError,checkedSchoolId,verifiedUid,activeRoles,schoolEnrollmentMode,getSchoolContext,listVerifiedSchools,selectVerifiedSchool,platformAuthority,isDemoIdentityReservation,assertOrdinarySchoolIdentity};
